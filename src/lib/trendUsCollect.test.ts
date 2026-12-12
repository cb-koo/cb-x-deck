// 미국 수집(이어 하기) — DB 테스트. 가짜 키워드 플래너는 표로 준 검색어에만 값을 준다. 각 테스트 전에 market='us' 표를 비운다.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { getSql } from './db.ts';
import { readView, upsertProcedures, updateProcedure } from './trendStore.ts';
import { addMonths, KpRateLimited, type KpClient, type KpRow } from './trendCollect.ts';
import { runUsRefresh, usRefreshStatus, rebuildUsView, UsListMissing } from './trendUsCollect.ts';
import { GENERAL_ID, CLINIC_ID } from './trendUsConfig.ts';
import type { UsViewDoc } from './trendUsBuild.ts';

const sql = getSql();
const LATEST = '2026-11';
const VALUES: Record<string, number> = {
  'botox': 100000, 'botox in korea': 4000, 'korea botox': 4000, 'skin botox': 1000, 'skin botox korea': 100,
  'korea dermatology': 700, 'ppeum clinic seoul': 118, 'glutathione injection in korea': 357,
};
function rowsFor(texts: string[], from: string, to: string): KpRow[] {
  const end = to < LATEST ? to : LATEST;
  return texts.filter((t) => t in VALUES).map((t) => {
    const months: Array<[string, number]> = [];
    for (let ym = from; ym <= end; ym = addMonths(ym, 1)) months.push([ym, VALUES[t]]);
    return { text: t, closeVariants: [], months, bid: t === 'botox' ? { low: 1.5, high: 6 } : null, competition: null };
  });
}
const IDEAS: Record<string, string[]> = { 'korea dermatology': ['korea dermatology', 'ppeum clinic seoul'] };
const fakeKp = (): KpClient => ({
  historical: async (ks, from, to) => rowsFor(ks, from, to),
  ideas: async (seed, from, to) => rowsFor(IDEAS[seed] ?? [], from, to),
  ideasSite: async () => [],
});
const suggest = async (q: string) => (q === 'korean injection g' ? ['glutathione injection in korea', 'korean injection gangnam botox', 'korean glass skin facial near me'] : []);
const deps = { kp: fakeKp(), kpState: () => fakeKp(), suggest, currency: 'KRW', pause: async () => {} };
const slowDeps = deps;
function rateLimitedAfter(n: number) {
  let calls = 0;
  const kp: KpClient = {
    historical: async (ks, from, to) => { if (++calls > n) throw new KpRateLimited('429'); return rowsFor(ks, from, to); },
    ideas: async () => [], ideasSite: async () => [],
  };
  return { ...deps, kp };
}
const NOW = new Date('2026-12-12T00:00:00Z');

beforeEach(async () => {
  await sql`delete from trend_run where market = 'us'`;
  await sql`delete from trend_keyword where market = 'us'`;
  await sql`delete from trend_view where market = 'us'`;
  await sql`delete from trend_procedure where market = 'us'`;
  const P = (id: string, en: string, name = en) => ({ id, market: 'us', major: '기타', majorOrder: 1, middle: '', name, kr: name, jp: en, en, hidden: false });
  await upsertProcedures(sql, [P('us-t-botox', 'botox'), P('us-t-skinbotox', 'skin botox'), P(GENERAL_ID, 'korea dermatology', '한국 피부과 일반'), P(CLINIC_ID, 'korea clinic', '한국 클리닉 이름')]);
});
after(async () => {
  await sql`delete from trend_run where market = 'us'`;
  await sql`delete from trend_keyword where market = 'us'`;
  await sql`delete from trend_view where market = 'us'`;
  await sql`delete from trend_procedure where market = 'us'`;
  await sql.end();
});
const view = async () => (await readView(sql, 'us'))!.doc as unknown as UsViewDoc;

test('a full refresh fills the view; shares and ownership are right', async () => {
  const r = await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.equal(r.status, 'done');
  const doc = await view();
  assert.equal(doc.procedures.find((p) => p.en === 'botox')!.korea, 4000);        // skin botox korea가 섞이지 않는다
  assert.equal(doc.procedures.find((p) => p.en === 'skin botox')!.korea, 100);
  assert.deepEqual(doc.procedures.find((p) => p.en === 'botox')!.bid, { low: 1.5, high: 6 });
  assert.equal(doc.summary.general, 700);
  assert.equal(doc.summary.clinics, 118);
  assert.equal(doc.months.length, 48);
  assert.equal(doc.months[47], LATEST);
});
test('a refresh stopped by the deadline resumes and leaves the old view in place', async () => {
  const before = await readView(sql, 'us');
  const r1 = await runUsRefresh(sql, slowDeps, { deadlineMs: 1, now: NOW });
  assert.deepEqual([r1.status, r1.stoppedBy], ['running', 'deadline']);
  assert.deepEqual((await readView(sql, 'us'))?.builtAt, before?.builtAt);
  const r2 = await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.equal(r2.status, 'done');
  assert.equal((await sql`select count(*)::int n from trend_run where market='us' and kind='us-refresh'`)[0].n, 1);   // 이어 했다 — 새 실행 없음
});
test('a rate limit stops the run without losing the cursor', async () => {
  const r = await runUsRefresh(sql, rateLimitedAfter(1), { deadlineMs: 600_000, now: NOW });
  assert.equal(r.stoppedBy, 'rate-limit');
  assert.equal((await usRefreshStatus(sql)).running, true);
});
test('refresh is a no-op when this month is already collected', async () => {
  await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.equal((await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW })).status, 'fresh');
});
test('suggest failures do not block the refresh', async () => {
  const r = await runUsRefresh(sql, { ...deps, suggest: async () => [] }, { deadlineMs: 600_000, now: NOW });
  assert.equal(r.status, 'done');
  assert.deepEqual((await view()).procedures[0].suggest, []);
});
test('discover keeps only unowned Korea-bound suggestions with volume', async () => {
  await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.deepEqual((await view()).discovered.map((d) => d.text), ['glutathione injection in korea']);   // botox 소유·near me는 빠진다
});
test('two refresh calls at once create one run', async () => {
  await Promise.all([runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW }), runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW })]);
  assert.equal((await sql`select count(*)::int n from trend_run where market='us' and kind='us-refresh'`)[0].n, 1);
});
test('japan rows are untouched by a us refresh', async () => {
  const jp = await sql`select count(*)::int n, max(fetched_at) f from trend_keyword where market='jp'`;
  await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.deepEqual(await sql`select count(*)::int n, max(fetched_at) f from trend_keyword where market='jp'`, jp);
});

test('a US reference note is saved on the procedure and reaches the view', async () => {
  const ref = { usCost: '$583', source: 'RealSelf 2025-10', rare: false };
  const r = await updateProcedure(sql, 'us', 'us-t-botox', { ref });
  assert.equal(r.found, true);
  assert.deepEqual((await sql`select ref from trend_procedure where id = 'us-t-botox'`)[0].ref, ref);
  await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.deepEqual((await view()).procedures.find((p) => p.id === 'us-t-botox')!.ref, ref);
  await updateProcedure(sql, 'us', 'us-t-botox', { ref: null });
  assert.equal((await rebuildUsView(sql)).procedures.find((p) => p.id === 'us-t-botox')!.ref, null);
});
test('a Japan procedure patch without ref leaves ref empty', async () => {
  const [p] = await sql<{ id: string }[]>`select id from trend_procedure where market = 'jp' limit 1`;
  if (!p) return;   // 일본 행이 없는 DB면 건너뛴다
  await updateProcedure(sql, 'jp', p.id, { hidden: false });
  assert.equal((await sql`select ref from trend_procedure where id = ${p.id}`)[0].ref, null);
});

// ── 최종 검토(12/12) 결함 재현 ──
test('F1: adding a US procedure keeps the general/clinic bundle owners', async () => {
  await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  const { createProcedure } = await import('./trendStore.ts');
  await createProcedure(sql, 'us', { name: '새 시술', kr: '새 시술', jp: 'new thing', en: 'new thing', major: '기타', middle: '' });
  const [k] = await sql`select procedure_id from trend_keyword where market = 'us' and text = 'ppeum clinic seoul'`;
  assert.equal(k.procedure_id, CLINIC_ID);   // 일본식 주인 판정이면 null이 된다
});
test('F2: a refresh left open for over 7 days does not block new refreshes', async () => {
  await sql`insert into trend_run (market, kind, started_at, latest_month, detail) values ('us', 'us-refresh', ${new Date(NOW.getTime() - 10 * 864e5)}, '2026-10', ${sql.json({ step: 'ideas', cursor: 0 })})`;
  const r = await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.equal(r.status, 'done');
  assert.equal((await sql`select count(*)::int n from trend_run where market = 'us' and kind = 'us-refresh' and finished_at is null`)[0].n, 0);
});
test('F3: a second caller while a run is held gets a busy marker', async () => {
  await runUsRefresh(sql, deps, { deadlineMs: 1, now: NOW });   // 실행만 열고 멈춘다
  const [run] = await sql`select id from trend_run where market = 'us' and finished_at is null`;
  await sql`update trend_run set detail = detail || jsonb_build_object('leaseUntil', now() + interval '5 minutes') where id = ${run.id}`;
  const r = await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  assert.deepEqual([r.status, r.stoppedBy], ['running', 'busy']);
});
test('F4: keywords from an older window are re-asked, and misaligned rows never reach the view', async () => {
  await upsertProcedures(sql, []);
  const { upsertKeywords } = await import('./trendStore.ts');
  await upsertKeywords(sql, 'us', [{ text: 'glutathione injection in korea', source: 'idea', procedureId: null, series: new Array(48).fill(999), seriesStart: '2022-11-01' }]);
  await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  const [k] = await sql`select series_start::text s, series[48] v from trend_keyword where market = 'us' and text = 'glutathione injection in korea'`;
  assert.deepEqual([k.s.slice(0, 7), k.v], ['2022-12', 357]);
  assert.equal((await view()).discovered.find((d) => d.text === 'glutathione injection in korea')!.avg, 357);
});
test('F5: a loose keyword becomes the name keyword when its procedure is added', async () => {
  const { upsertKeywords } = await import('./trendStore.ts');
  await upsertKeywords(sql, 'us', [{ text: 'skin botox', source: 'idea', procedureId: null, series: new Array(48).fill(5), seriesStart: '2022-12-01' }]);
  await runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW });
  const [k] = await sql`select procedure_id, source from trend_keyword where market = 'us' and text = 'skin botox'`;
  assert.deepEqual([k.procedure_id, k.source], ['us-t-skinbotox', 'name']);
  assert.equal((await view()).procedures.find((p) => p.id === 'us-t-skinbotox')!.usVolume, 1000);
});

test('refresh does not start while the US list is empty or missing its bundles', async () => {
  await sql`delete from trend_procedure where market = 'us'`;
  await assert.rejects(runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW }), UsListMissing);
  const P = (id: string, en: string) => ({ id, market: 'us', major: '기타', majorOrder: 1, middle: '', name: en, kr: en, jp: en, en, hidden: false });
  await upsertProcedures(sql, [P('us-t-botox', 'botox')]);                     // 묶음 2개가 아직 없음(등록 중)
  await assert.rejects(runUsRefresh(sql, deps, { deadlineMs: 600_000, now: NOW }), UsListMissing);
  assert.equal((await sql`select count(*)::int n from trend_run where market = 'us'`)[0].n, 0);
});
