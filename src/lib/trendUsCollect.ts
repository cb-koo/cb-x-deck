// 미국 검색 트렌드 수집(스펙 2026-12-12 '수집') — 이어 하기 방식. [지금 갱신] 버튼과 매달 예약이 같은 함수를 부른다.
// 한 번 부를 때 시간 한도 안에서 단계를 진행하고, 남은 일은 trend_run.detail의 { step, cursor }로 다음 호출에 넘긴다.
// 완성본(trend_view 'us')은 마지막 단계(done)에서만 바꾼다 — 도는 동안 화면은 지난 완성본을 보인다.
import type postgres from 'postgres';
import { addMonths, matchRows, toSeries, KpRateLimited, type KpClient, type KpRow } from './trendCollect.ts';
import { upsertKeywords, type KeywordWrite } from './trendStore.ts';
import { norm } from './searchIntent.ts';
import {
  sizeCombos, koreaCombos, abroadCombos, GENERAL_SEEDS, DISCOVER_SEEDS, US_DISCOVER_SEEDS, US_DISCOVER_SITES,
  GENERAL_ID, CLINIC_ID, STATE_KEYWORDS, DISCOVER_MIN, US_DISCOVER_MIN, STATES,
} from './trendUsConfig.ts';
import { koreaKind, ownerOfEn, avg12 } from './trendUsRules.ts';
import { buildUsView, type UsViewDoc, type UsProcInput, type UsKeywordInput } from './trendUsBuild.ts';

export type UsStep = 'size' | 'abroad' | 'ideas' | 'discover' | 'recheck' | 'suggest' | 'states' | 'done';
export interface UsRefreshState { runId: string; step: UsStep; cursor: number; latest: string }
export interface UsRefreshResult { status: 'running' | 'done' | 'fresh'; step: UsStep; stoppedBy?: 'deadline' | 'rate-limit' | 'busy'; latest: string | null }
export interface UsDeps {
  kp: KpClient;                                  // 미국·영어
  kpState: (code: string) => KpClient;           // 주별
  suggest: (q: string) => Promise<string[]>;     // 실패하면 빈 배열
  currency: string;
  pause?: (ms: number) => Promise<void>;         // 조회 사이 간격(테스트는 0)
}

const KIND = 'us-refresh';
const STEPS: UsStep[] = ['size', 'abroad', 'ideas', 'discover', 'recheck', 'suggest', 'states', 'done'];
type Detail = { step: UsStep; cursor: number; found?: string[] };
type Run = { id: string; latest_month: string; detail: Detail; started_at: Date };
const LETTERS = ['', ...'abcdefghijklmnopqrstuvwxyz'.split('').map((c) => ` ${c}`)];
const SUGGEST_QUERIES = DISCOVER_SEEDS.flatMap((s) => LETTERS.map((l) => s + l));
const KOREA_PLACE = /\b(korea|seoul|gangnam|busan)\b/i;

const windowOf = (latest: string) => ({ from: addMonths(latest, -47), to: latest });
const monthsOf = (latest: string) => Array.from({ length: 48 }, (_, i) => addMonths(latest, i - 47));
const prevMonth = (now: Date) => addMonths(`${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`, -1);

async function probeLatest(kp: KpClient, now: Date): Promise<string | null> {
  const cur = prevMonth(now);
  const [r] = await kp.historical(['botox'], addMonths(cur, -3), cur);
  return r?.months?.length ? r.months[r.months.length - 1][0] : null;
}

async function openRun(sql: postgres.Sql, now: Date): Promise<Run | null> {
  const [r] = await sql<Run[]>`select id, latest_month, detail, started_at from trend_run where market = 'us' and kind = ${KIND} and finished_at is null
    and started_at > ${new Date(now.getTime() - 7 * 864e5)} order by started_at desc limit 1`;
  return r ?? null;
}

// 동시에 두 호출이 같은 실행을 돌리지 않게 잠깐 쥐는 표시(lease). 끝나거나 멈추면 놓는다.
async function claim(sql: postgres.Sql, id: string, ms: number): Promise<boolean> {
  const r = await sql`update trend_run set detail = detail || jsonb_build_object('leaseUntil', now() + ${`${Math.ceil(ms / 1000) + 30} seconds`}::interval)
    where id = ${id} and (detail->>'leaseUntil' is null or (detail->>'leaseUntil')::timestamptz < now()) returning id`;
  return r.length > 0;
}
const release = (sql: postgres.Sql, id: string) => sql`update trend_run set detail = detail - 'leaseUntil' where id = ${id}`;

async function setMetrics(sql: postgres.Sql, text: string, m: Record<string, unknown>) {
  await sql`update trend_keyword set metrics = coalesce(metrics, '{}'::jsonb) || ${sql.json(m as postgres.JSONValue)} where market = 'us' and norm = ${norm(text)}`;
}
async function setState(sql: postgres.Sql, text: string, code: string, v: number) {
  await sql`update trend_keyword set metrics = jsonb_set(coalesce(metrics, '{}'::jsonb), '{states}', coalesce(metrics->'states', '{}'::jsonb) || ${sql.json({ [code]: v })})
    where market = 'us' and norm = ${norm(text)}`;
}

// ── 완성본 ──
async function loadInputs(sql: postgres.Sql, windowStart: string | null) {
  const procs = await sql<Array<{ id: string; name: string; en: string; major: string; middle: string; hidden: boolean; ref: UsProcInput['ref'] }>>`
    select id, name, en, major, middle, hidden, ref from trend_procedure where market = 'us'`;
  const kws = await sql<Array<{ text: string; procedure_id: string | null; source: UsKeywordInput['source']; series: number[] | null; metrics: UsKeywordInput['metrics']; start: string | null }>>`
    select text, procedure_id, source, series, metrics, to_char(series_start, 'YYYY-MM') as start from trend_keyword where market = 'us'`;
  return {
    procedures: procs.map((p): UsProcInput => ({ id: p.id, name: p.name, en: p.en, major: p.major, middle: p.middle, hidden: p.hidden, ref: p.ref })),
    // 다른 기간(지난달 창)의 4년치는 달이 어긋나므로 완성본에 넣지 않는다(다음 갱신의 recheck가 다시 받는다)
    keywords: kws.map((k): UsKeywordInput => ({ text: k.text, procedureId: k.procedure_id, source: k.source, series: windowStart && k.start !== windowStart ? null : k.series, metrics: k.metrics })),
  };
}
async function lastLatest(sql: postgres.Sql): Promise<string | null> {
  const [r] = await sql<Array<{ latest_month: string }>>`select latest_month from trend_run where market = 'us' and kind = ${KIND} and finished_at is not null and not (detail ? 'abandoned') order by finished_at desc limit 1`;
  return r?.latest_month ?? null;
}
async function computeUsView(sql: postgres.Sql, latest: string | null, currency: string): Promise<UsViewDoc> {
  const inp = await loadInputs(sql, latest ? windowOf(latest).from : null);
  return buildUsView({ fetchedAt: new Date().toISOString().slice(0, 10), months: latest ? monthsOf(latest) : [], currency, ...inp });
}
export async function rebuildUsView(sql: postgres.Sql, currency?: string, latest?: string): Promise<UsViewDoc> {
  const [prev] = await sql<Array<{ doc: UsViewDoc }>>`select doc from trend_view where market = 'us'`;
  const doc = await computeUsView(sql, latest ?? (await lastLatest(sql)), currency ?? prev?.doc.currency ?? '');
  await sql`insert into trend_view (market, built_at, doc) values ('us', now(), ${sql.json(doc as unknown as postgres.JSONValue)})
    on conflict (market) do update set built_at = now(), doc = excluded.doc`;
  return doc;
}

export async function usRefreshStatus(sql: postgres.Sql): Promise<{ running: boolean; step: UsStep | null; lastDone: string | null; latest: string | null }> {
  const open = await openRun(sql, new Date());
  const [done] = await sql<Array<{ finished_at: Date; latest_month: string }>>`select finished_at, latest_month from trend_run where market = 'us' and kind = ${KIND} and finished_at is not null and not (detail ? 'abandoned') order by finished_at desc limit 1`;
  return { running: !!open, step: open?.detail.step ?? null, lastDone: done ? done.finished_at.toISOString() : null, latest: done?.latest_month ?? null };
}

// ── 실행 ──
// 미국 시술이 아직 없으면(등록 전이거나 등록 중) 갱신을 시작하지 않는다 — 12/12 운영 첫 갱신이 등록 커밋 전에 시작돼
// 시술 이름 단계를 빈 목록으로 지나 '완료'가 된 일이 있었다(그 달은 'fresh'로 막혀 다시 받지도 못함)
export class UsListMissing extends Error { constructor() { super('미국 시술 목록이 아직 등록되지 않았어요. 등록한 뒤에 갱신해 주세요'); } }

export async function runUsRefresh(sql: postgres.Sql, deps: UsDeps, opts: { deadlineMs: number; now?: Date }): Promise<UsRefreshResult> {
  const now = opts.now ?? new Date();
  const t0 = Date.now();
  const left = () => opts.deadlineMs - (Date.now() - t0);
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const [list] = await sql<Array<{ n: number; bundles: number }>>`select count(*) filter (where id not in (${GENERAL_ID}, ${CLINIC_ID}) and not hidden and btrim(en) <> '')::int as n,
    count(*) filter (where id in (${GENERAL_ID}, ${CLINIC_ID}))::int as bundles from trend_procedure where market = 'us'`;
  if (!list.n || list.bundles < 2) throw new UsListMissing();

  let run = await openRun(sql, now);
  if (!run) {
    let latest: string | null;
    try { latest = await probeLatest(deps.kp, now); } catch (e) {
      if (e instanceof KpRateLimited) return { status: 'running', step: 'size', stoppedBy: 'rate-limit', latest: null };
      throw e;
    }
    if (!latest) throw new Error('키워드 플래너의 최신 달을 받지 못했어요');
    if ((await lastLatest(sql)) === latest) return { status: 'fresh', step: 'done', latest };
    // 7일 넘게 열린 채 버려진 실행은 닫는다 — 안 닫으면 유일 인덱스에 걸려 새 실행을 영영 못 만든다(12/12 최종 검토)
    await sql`update trend_run set finished_at = now(), detail = detail || ${sql.json({ abandoned: true })}
      where market = 'us' and kind = ${KIND} and finished_at is null and started_at <= ${new Date(now.getTime() - 7 * 864e5)}`;
    // 진행 중 실행은 하나만(부분 유일 인덱스) — 동시에 불려도 둘째는 아무것도 넣지 못한다
    await sql`insert into trend_run (market, kind, started_at, latest_month, detail) values ('us', ${KIND}, ${now}, ${latest}, ${sql.json({ step: 'size', cursor: 0 })}) on conflict do nothing`;
    run = await openRun(sql, now);
    if (!run) return { status: 'running', step: 'size', stoppedBy: 'busy', latest };
  }
  // 다른 호출이 쥐고 있으면 일하지 않고 'busy' — 화면은 상태만 지켜본다(다시 부르지 않는다)
  if (!(await claim(sql, run.id, opts.deadlineMs))) return { status: 'running', step: run.detail.step, stoppedBy: 'busy', latest: run.latest_month };

  const latest = run.latest_month;
  const { from, to } = windowOf(latest);
  const seriesStart = `${from}-01`;
  const d: Detail = { step: run.detail.step ?? 'size', cursor: run.detail.cursor ?? 0, found: run.detail.found ?? [] };
  const save = () => sql`update trend_run set detail = (detail - 'step' - 'cursor' - 'found') || ${sql.json(d as unknown as postgres.JSONValue)} where id = ${run!.id}`;
  const advance = () => { d.step = STEPS[STEPS.indexOf(d.step) + 1]; d.cursor = 0; };

  const procs = (await sql<Array<{ id: string; en: string }>>`select id, en from trend_procedure where market = 'us' and not hidden order by id`)
    .filter((p) => p.id !== GENERAL_ID && p.id !== CLINIC_ID && p.en.trim());
  const names = procs.map((p) => p.en.toLowerCase());
  let view: UsViewDoc | null = null;
  const current = async () => (view ??= await computeUsView(sql, latest, deps.currency));
  const shown = async () => (await current()).procedures.filter((p) => p.shown && p.id !== GENERAL_ID && p.id !== CLINIC_ID);

  async function ask(kp: KpClient, items: Array<{ text: string; source: KeywordWrite['source']; procedureId: string | null }>) {
    const texts = items.map((i) => i.text);
    const rows = await kp.historical(texts, from, to);
    const m = matchRows(texts, rows);
    await upsertKeywords(sql, 'us', items.map((i) => ({ text: i.text, source: i.source, procedureId: i.procedureId, series: toSeries(m.get(i.text), from, to), seriesStart })));
    for (const i of items) { const r = m.get(i.text); if (r && (r.bid || r.competition)) await setMetrics(sql, i.text, { bid: r.bid ?? null, competition: r.competition ?? null }); }
    return m;
  }
  const store = (rows: KpRow[], pick: (r: KpRow) => { procedureId: string | null } | null) => {
    const w: KeywordWrite[] = [];
    for (const r of rows) { const p = pick(r); const s = toSeries(r, from, to); if (p && s) w.push({ text: r.text, source: 'idea', procedureId: p.procedureId, series: s, seriesStart }); }
    return w.length ? upsertKeywords(sql, 'us', w) : Promise.resolve(0);
  };

  // 단계마다 한 묶음씩. true를 돌려주면 그 단계가 끝났다.
  const step: Record<Exclude<UsStep, 'done'>, () => Promise<boolean>> = {
    async size() {
      const batch: Array<{ text: string; source: KeywordWrite['source']; procedureId: string | null }> = [];
      let i = d.cursor;
      while (i < procs.length && batch.length < 1000) {
        const p = procs[i++];
        const en = p.en.toLowerCase();
        sizeCombos(en).forEach((t, k) => batch.push({ text: t, source: k === 0 ? 'name' : 'template', procedureId: p.id }));
        koreaCombos(en).forEach((t) => batch.push({ text: t, source: 'korea', procedureId: p.id }));
      }
      if (batch.length) await ask(deps.kp, batch);
      d.cursor = i;
      return i >= procs.length;
    },
    async abroad() {
      const list = await shown();
      const batch: Array<{ text: string; source: KeywordWrite['source']; procedureId: string | null }> = [];
      let i = d.cursor;
      while (i < list.length && batch.length < 1000) { const p = list[i++]; abroadCombos(p.en.toLowerCase()).forEach((t) => batch.push({ text: t, source: 'template', procedureId: p.id })); }
      if (batch.length) await ask(deps.kp, batch);
      d.cursor = i;
      return i >= list.length;
    },
    async ideas() {
      const seeds: Array<{ seed: string; procId: string | null; en: string | null }> = [
        ...(await shown()).map((p) => ({ seed: p.en.toLowerCase(), procId: p.id, en: p.en.toLowerCase() })),
        ...GENERAL_SEEDS.map((s) => ({ seed: s, procId: null, en: null })),
      ];
      const s = seeds[d.cursor];
      if (s) {
        const rows = await deps.kp.ideas(s.seed, from, to);
        await store(rows, (r) => {
          const owner = ownerOfEn(r.text, names);
          if (s.en) return owner === s.en ? { procedureId: s.procId } : null;
          if (koreaKind(r.text) !== 'koreaBound' || owner) return null;
          return { procedureId: /\bclinics?\b/i.test(r.text) && KOREA_PLACE.test(r.text) ? CLINIC_ID : GENERAL_ID };
        });
        d.cursor++;
        await pause(1500);
      }
      return d.cursor >= seeds.length;
    },
    async discover() {
      const usN = US_DISCOVER_SEEDS.length + US_DISCOVER_SITES.length;
      if (d.cursor < usN) {
        // 목록에 없는 미국 시술: 한국 관련 말이 없고 어느 시술에도 속하지 않고 월 1,000 이상
        const i = d.cursor;
        const rows = i < US_DISCOVER_SEEDS.length ? await deps.kp.ideas(US_DISCOVER_SEEDS[i], from, to)
          : (await deps.kp.ideasSite?.(US_DISCOVER_SITES[i - US_DISCOVER_SEEDS.length], from, to)) ?? [];
        await store(rows, (r) => {
          const s = toSeries(r, from, to);
          return s && koreaKind(r.text) === null && !ownerOfEn(r.text, names) && avg12(s) >= US_DISCOVER_MIN ? { procedureId: null } : null;
        });
        d.cursor++;
        await pause(1500);
        return false;
      }
      const qi = d.cursor - usN;
      if (qi < SUGGEST_QUERIES.length) {
        // 새 한국행 검색어: 자동완성에서 한국행이고 주인 없는 말을 모은다
        const found = new Set(d.found ?? []);
        for (const q of SUGGEST_QUERIES.slice(qi, qi + 27)) {
          for (const t of await deps.suggest(q)) if (koreaKind(t) === 'koreaBound' && !ownerOfEn(t, names)) found.add(t.toLowerCase());
          await pause(200);
        }
        d.found = [...found];
        d.cursor = usN + Math.min(qi + 27, SUGGEST_QUERIES.length);
        return false;
      }
      const have = new Set((await sql<Array<{ norm: string }>>`select norm from trend_keyword where market = 'us'`).map((r) => r.norm));
      const fresh = (d.found ?? []).filter((t) => !have.has(norm(t))).slice(0, 1000);
      if (fresh.length) {
        const rows = await deps.kp.historical(fresh, from, to);
        const m = matchRows(fresh, rows);
        const w: KeywordWrite[] = [];
        for (const t of fresh) { const s = toSeries(m.get(t), from, to); if (s && avg12(s) >= DISCOVER_MIN) w.push({ text: t, source: 'idea', procedureId: null, series: s, seriesStart }); }
        if (w.length) await upsertKeywords(sql, 'us', w);
      }
      d.found = [];
      return true;
    },
    // 이번 실행에서 다시 묻지 않은 검색어(목록 밖 한국행, 미국 후보, 이번에 안 나온 연관 검색어)를 이번 창으로 다시 받는다
    async recheck() {
      const stale = await sql<Array<{ text: string; procedure_id: string | null; source: KeywordWrite['source'] }>>`
        select text, procedure_id, source from trend_keyword where market = 'us' and series_start is distinct from ${seriesStart}::date
          and not (series is null and fetched_at >= ${run!.started_at}) order by norm limit 1000`;
      if (!stale.length) return true;
      const texts = stale.map((k) => k.text);
      const m = matchRows(texts, await deps.kp.historical(texts, from, to));
      await upsertKeywords(sql, 'us', stale.map((k) => ({ text: k.text, source: k.source, procedureId: k.procedure_id, series: toSeries(m.get(k.text), from, to), seriesStart })));
      return stale.length < 1000;
    },
    async suggest() {
      const list = await shown();
      const end = Math.min(d.cursor + 10, list.length);
      for (let i = d.cursor; i < end; i++) {
        const top = list[i].koreaKeywords[0]?.[0];
        if (top) { const s = await deps.suggest(top); if (s.length) await setMetrics(sql, top, { suggest: s.slice(0, 10) }); await pause(1000); }
      }
      d.cursor = end;
      return end >= list.length;
    },
    async states() {
      const doc = await current();
      const kor = doc.procedures.flatMap((p) => p.koreaKeywords.map(([t, v]) => ({ t, v, en: p.en.toLowerCase() }))).sort((a, b) => b.v - a.v).slice(0, STATE_KEYWORDS);
      const texts = [...new Set([...kor.map((k) => k.t), ...kor.map((k) => k.en)])];
      if (!texts.length) return true;
      const st = STATES[d.cursor];
      if (st) {
        const rows = await deps.kpState(st.code).historical(texts, from, to);
        const m = matchRows(texts, rows);
        for (const t of texts) { const s = toSeries(m.get(t), from, to); if (s) await setState(sql, t, st.code, Math.round(avg12(s))); }
        d.cursor++;
      }
      return d.cursor >= STATES.length;
    },
  };

  try {
    while (d.step !== 'done') {
      if (left() < 20_000) { await save(); await release(sql, run.id); return { status: 'running', step: d.step, stoppedBy: 'deadline', latest }; }
      const finished = await step[d.step]();
      if (finished) { advance(); view = null; }
      await save();
    }
    await rebuildUsView(sql, deps.currency, latest);
    await sql`update trend_run set finished_at = now(), detail = (detail - 'leaseUntil') || ${sql.json(d as unknown as postgres.JSONValue)} where id = ${run.id}`;
    return { status: 'done', step: 'done', latest };
  } catch (e) {
    await save(); await release(sql, run.id);
    if (e instanceof KpRateLimited) return { status: 'running', step: d.step, stoppedBy: 'rate-limit', latest };
    throw e;
  }
}
