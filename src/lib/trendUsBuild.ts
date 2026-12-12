// 미국 검색 트렌드 완성본(스펙 2026-12-12 '계산 규칙') — 순수 함수. DB에서 읽은 시술·검색어로 화면이 쓸 문서 하나를 만든다.
import { classifyUs } from './trendUsList.ts';
import { SHOW_MIN, GENERAL_ID, CLINIC_ID, EMERGE, RECENT_MIN, US_DISCOVER_MIN } from './trendUsConfig.ts';
import {
  koreaKind, abroadCountry, isCost, askOf, ownerOfEn, isHomonymName, countsAsProcedure, isNonDerm, dedupeExact,
  inUsTotal, avg12, avg3, yoy, yearlyAvgs, recentChange, burstRange, share3, isEmerging, artifactAt, seasonByYear, type Ask,
} from './trendUsRules.ts';

export type Pair = [text: string, avg: number];
export type StateRow = [code: string, koreaPct: number, basePct: number, ratio: number];
export interface UsRef { usCost?: string; rare?: boolean; sessions?: string; interval?: string; downtime?: string; lasts?: string; source?: string; note?: string }
export interface UsProcInput { id: string; name: string; en: string; major: string; middle: string; hidden: boolean; ref: UsRef | null }
export interface UsKeywordInput {
  text: string; procedureId: string | null; source: 'name' | 'template' | 'idea' | 'korea'; series: number[] | null;
  metrics: { bid?: { low: number; high: number } | null; competition?: string | null; states?: Record<string, number>; suggest?: string[] } | null;
}
type Recent = ReturnType<typeof recentChange>;
export interface UsProcRow {
  id: string; name: string; en: string; category: string;
  derm: boolean;      // 미국 합계에 넣는 피부과 시술(분류표 기준)
  terms: string[];    // 이 행에 묶인 미국 이름들
  usVolume: number | null; usSeries: number[] | null; yoy: number | null;
  korea: number; koreaShare: number | null; costShare: number | null;
  bid: { low: number; high: number } | null;
  koreaKeywords: Pair[]; topKeywords: Pair[]; suggest: string[]; localRef: number;
  usPrev: number | null; usOld: number | null;
  artifact: number | null;
  koreaPrev: number; koreaOld: number;
  koreaSeries: number[]; korea3: number; koreaYoy: number | null; burst: [number, number] | null;
  recentUs: Recent; recentKr: Recent;
  shareSeries: (number | null)[];
  states: StateRow[]; ref: UsRef | null; shown: boolean;
}
export interface UsViewDoc {
  market: 'us'; fetchedAt: string; months: string[]; currency: string;
  summary: {
    koreaMax: number; named: number; general: number; clinics: number; abroad: Record<'korea' | 'mexico' | 'turkey' | 'thailand' | 'colombia', number>;
    yearly: number[]; seasonKr: { label: string; values: (number | null)[] }[];
    yoy: number | null; times3y: number | null; growthTop: [en: string, share: number][];
    top5Share: number; top5: string[];
    us: { now: number; prev: number; rows: number; concern: { now: number; prev: number }; yearly: number[]; topGain: string[]; topLoss: string[] };
  };
  categories: { name: string; now: number; prev: number }[];
  usCandidates: { text: string; now: number; prev: number; series: number[] }[];
  koreanStyle: { total: number; keywords: Pair[] };
  discovered: { text: string; avg: number; prev: number; first12: number; emerging: boolean; series: number[] }[];
  procedures: UsProcRow[];
  general: { keywords: Pair[]; clinics: Pair[]; asks: Record<Ask, { total: number; keywords: Pair[] }> };
  states: StateRow[];
}

type K = UsKeywordInput & { series: number[] };
const has = (k: UsKeywordInput): k is K => !!k.series && k.series.length > 0;
const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const prev12 = (s: number[]) => mean(s.slice(-24, -12));
const first12 = (s: number[]) => mean(s.slice(0, 12));
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const sumSeries = (rows: number[][], n: number) => Array.from({ length: n }, (_, i) => rows.reduce((s, r) => s + (r[i] ?? 0), 0));
const pairs = (ks: K[], n = 10): Pair[] => dedupeExact(ks).map((k): Pair => [k.text, Math.round(avg12(k.series))]).sort((a, b) => b[1] - a[1]).slice(0, n);

export function buildUsView(input: { fetchedAt: string; months: string[]; currency: string; procedures: UsProcInput[]; keywords: UsKeywordInput[] }): UsViewDoc {
  const kws = input.keywords.filter(has);
  const len = kws[0]?.series.length ?? 48;
  const months = input.months.length === len ? input.months : undefined;
  // 한국식 검색어('korean facial')와 같은 숫자로 온 한국행 검색어('facials in korea')는 한국행 어디에도 세지 않는다(확인 17)
  const styleKws = kws.filter((k) => koreaKind(k.text) === 'koreanStyle');
  const styleKeys = new Set(styleKws.map((k) => k.series.join(',')));
  const isBound = (k: K) => koreaKind(k.text) === 'koreaBound' && !styleKeys.has(k.series.join(','));
  const byProc = new Map<string, K[]>();
  for (const k of kws) if (k.procedureId) byProc.set(k.procedureId, [...(byProc.get(k.procedureId) ?? []), k]);

  const procs = input.procedures.filter((p) => !p.hidden && p.id !== GENERAL_ID && p.id !== CLINIC_ID);
  // 한 행 = 한 시술(분류 + 한국어 이름). 같은 시술의 미국 이름 여러 개(thermage, thermage flx …)를 한 줄로 묶는다 — 일본판과 같은 단위(12/12 검토)
  const groups = new Map<string, UsProcInput[]>();
  for (const p of [...procs].sort((a, b) => a.id.localeCompare(b.id))) { const key = `${classifyUs(p).category}|${p.name}`; groups.set(key, [...(groups.get(key) ?? []), p]); }
  const nameByProc = new Map<string, K[]>();
  const koreaByProc = new Map<string, K[]>();
  const memberEns = new Map<string, string[]>();
  const memberIds = new Map<string, string[]>();
  const procsOf = (id: string) => memberIds.get(id) ?? [id];
  const rows: UsProcRow[] = [...groups.values()].map((ms) => {
    const head = ms[0];
    const parts = ms.map((p) => {
      const own = byProc.get(p.id) ?? [];
      const en = p.en.toLowerCase();
      const nameKw = own.find((k) => k.source === 'name' && k.text.toLowerCase() === en) ?? own.find((k) => k.source === 'name') ?? null;
      const nameRaw = input.keywords.find((k) => k.procedureId === p.id && k.source === 'name') ?? null;
      // 동음이의 이름은 단독 검색을 시술 수요로 세지 않는다(potenza = 타이어)
      const nameUsable = nameKw && !isHomonymName(en) ? nameKw : null;
      return { p, own, en, nameUsable, nameRaw };
    });
    // 대표 이름 = 이름 검색량이 가장 큰 것(없으면 첫 행)
    const lead = [...parts].sort((a, b) => avg12(b.nameUsable?.series ?? null) - avg12(a.nameUsable?.series ?? null))[0];
    const nameKws = dedupeExact(parts.flatMap((x) => (x.nameUsable ? [x.nameUsable] : [])));
    nameByProc.set(head.id, nameKws);
    memberEns.set(head.id, parts.map((x) => x.en));
    memberIds.set(head.id, ms.map((p) => p.id));
    const usSeries = nameKws.length ? sumSeries(nameKws.map((k) => k.series), len) : null;
    const usVolume = usSeries ? Math.round(avg12(usSeries)) : null;
    const all = (f: (k: K, en: string) => boolean) => dedupeExact(parts.flatMap((x) => x.own.filter((k) => f(k, x.en))));
    const kor = all((k, en) => isBound(k) && countsAsProcedure(k.text, en));
    koreaByProc.set(head.id, kor);
    const koreaSeries = sumSeries(kor.map((k) => k.series), len);
    const korea = Math.round(avg12(koreaSeries));
    const local = all((k) => koreaKind(k.text) === 'usLocal');
    const cost = all((k) => k.source === 'template' && isCost(k.text) && koreaKind(k.text) === null && !abroadCountry(k.text));
    const costAvg = cost.reduce((s, k) => s + avg12(k.series), 0);
    const siblings = parts.flatMap((x) => x.own).filter((k) => /\b(near me|cost|price)$/i.test(k.text) && koreaKind(k.text) === null).map((k) => k.series);
    const share = usVolume ? r3(korea / usVolume) : null;
    const topKw = all((k, en) => koreaKind(k.text) === null && !abroadCountry(k.text) && countsAsProcedure(k.text, en));
    const bigKorea = [...kor].sort((a, b) => avg12(b.series) - avg12(a.series))[0];
    // 분류표 판단은 분류표에 있는 이름에서 가져온다 — 미국에서 더한 별칭(jeuveau 등)은 분류표에 없어 판단이 비어 있다(대표가 누구든 같은 결과)
    const taxes = ms.map(classifyUs);
    const tax = taxes.find((t) => t.type) ?? taxes[0];
    // 미국 합계에 넣는 피부과 시술: 분류표 유형이 시술·시술 통칭이고 진료 영역이 피부과 일반(일본판 '피부과 시술만 보기'와 같은 기준). 분류표에 없는 미국 추가 시술은 이름으로만 판정.
    const derm = parts.every((x) => !isNonDerm(x.en)) && (tax.type === null || ((tax.type === '시술' || tax.type === '시술 통칭') && tax.area === '피부과 일반'));
    return {
      id: head.id, name: head.name, en: lead.p.en, category: tax.category, derm, terms: [lead, ...parts.filter((x) => x !== lead)].map((x) => x.p.en),
      usVolume, usSeries, yoy: yoy(usSeries),
      korea, koreaShare: share, costShare: usVolume ? r3(costAvg / usVolume) : null,
      bid: lead.nameRaw?.metrics?.bid ?? null,
      koreaKeywords: pairs(kor), topKeywords: pairs(topKw), suggest: bigKorea?.metrics?.suggest ?? [],
      localRef: Math.round(local.reduce((s, k) => s + avg12(k.series), 0)),
      usPrev: usSeries ? Math.round(prev12(usSeries)) : null, usOld: usSeries ? Math.round(first12(usSeries)) : null,
      artifact: usSeries ? artifactAt(usSeries, siblings) : null,
      koreaPrev: Math.round(prev12(koreaSeries)), koreaOld: Math.round(first12(koreaSeries)),
      koreaSeries, korea3: Math.round(avg3(koreaSeries)), koreaYoy: yoy(koreaSeries), burst: burstRange(koreaSeries),
      recentUs: recentChange(usSeries, RECENT_MIN.us), recentKr: recentChange(koreaSeries, RECENT_MIN.kr),
      shareSeries: usSeries ? share3(koreaSeries, usSeries) : [],
      states: [], ref: ms.find((p) => p.ref)?.ref ?? null, shown: korea >= SHOW_MIN,
    };
  });

  // ── 한국행 요약 ──
  const bundle = (id: string) => dedupeExact((byProc.get(id) ?? []).filter(isBound));
  const generalKws = bundle(GENERAL_ID), clinicKws = bundle(CLINIC_ID);
  const sumAvg = (ks: K[]) => Math.round(ks.reduce((s, k) => s + avg12(k.series), 0));
  const named = rows.reduce((s, r) => s + r.korea, 0);
  const general = sumAvg(generalKws), clinics = sumAvg(clinicKws);
  const krTotal = sumSeries(rows.map((r) => r.koreaSeries), len);
  const yearly = yearlyAvgs(krTotal);
  const gains = rows.map((r) => [r.en, r.korea - r.koreaPrev] as const);
  const totalGain = gains.reduce((s, [, g]) => s + g, 0);
  const growthTop: [string, number][] = totalGain > 0 ? [...gains].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([en, g]) => [en, r3(g / totalGain)]) : [];
  const ranked = [...rows].sort((a, b) => b.korea - a.korea);
  const top5 = ranked.slice(0, 5);

  // 해외 한 줄: 표에 보이는 시술만, '시술 + 나라' 검색
  const abroad = { korea: 0, mexico: 0, turkey: 0, thailand: 0, colombia: 0 };
  for (const r of rows.filter((x) => x.shown)) {
    const own = procsOf(r.id).flatMap((id) => byProc.get(id) ?? []);
    const combos = new Set((memberEns.get(r.id) ?? []).flatMap((en) => [`${en} korea`, `${en} in korea`, `korea ${en}`]));
    const kOnly = dedupeExact(own.filter((k) => combos.has(k.text.toLowerCase())));
    abroad.korea += sumAvg(kOnly);
    for (const c of ['mexico', 'turkey', 'thailand', 'colombia'] as const) abroad[c] += sumAvg(dedupeExact(own.filter((k) => abroadCountry(k.text) === c)));
  }

  // ── 미국 전체(피부과 밖·측정 변화 의심 제외) ──
  const usOk = rows.filter(inUsTotal);
  const concernRows = rows.filter((r) => r.usSeries && r.artifact === null && r.category === '피부 고민');
  const concern = { now: concernRows.reduce((s, r) => s + r.usVolume!, 0), prev: concernRows.reduce((s, r) => s + r.usPrev!, 0) };
  const usTotal = sumSeries(usOk.map((r) => r.usSeries!), len);
  const usNow = Math.round(avg12(usTotal)), usPrev = Math.round(prev12(usTotal));
  const byGain = [...usOk].sort((a, b) => (b.usVolume! - b.usPrev!) - (a.usVolume! - a.usPrev!));
  const cats = new Map<string, { now: number; prev: number }>();
  for (const r of usOk) { const c = cats.get(r.category) ?? { now: 0, prev: 0 }; c.now += r.usVolume!; c.prev += r.usPrev!; cats.set(r.category, c); }
  const categories = [...cats].map(([name, v]) => ({ name, now: v.now, prev: v.prev })).sort((a, b) => (b.now - b.prev) - (a.now - a.prev));

  // ── 목록 밖 ──
  const names = procs.map((p) => p.en.toLowerCase());
  const loose = kws.filter((k) => !k.procedureId);
  const usCandidates = dedupeExact(loose.filter((k) => k.source === 'idea' && koreaKind(k.text) === null && !ownerOfEn(k.text, names) && avg12(k.series) >= US_DISCOVER_MIN))
    .map((k) => ({ text: k.text, now: Math.round(avg12(k.series)), prev: Math.round(prev12(k.series)), series: k.series })).sort((a, b) => b.now - a.now).slice(0, 20);
  const discovered = dedupeExact(loose.filter(isBound))
    .map((k) => ({ text: k.text, avg: Math.round(avg12(k.series)), prev: Math.round(prev12(k.series)), first12: Math.round(first12(k.series)), emerging: isEmerging(k.series, EMERGE.kr), series: k.series }))
    .sort((a, b) => b.avg - a.avg).slice(0, 50);
  const styleUniq = dedupeExact(styleKws);

  // ── 붙는 말: 모든 한국행 검색어 ──
  const allBound = dedupeExact(kws.filter(isBound));
  const asks = { price: [] as K[], trust: [] as K[], where: [] as K[] };
  for (const k of allBound) { const a = askOf(k.text); if (a) asks[a].push(k); }

  // ── 주별: 한국행 검색어와 같은 시술 이름 검색어의 주별 값 ──
  const stateSum = (ks: K[]) => { const m = new Map<string, number>(); for (const k of ks) for (const [c, v] of Object.entries(k.metrics?.states ?? {})) m.set(c, (m.get(c) ?? 0) + v); return m; };
  const stateRows = (kor: K[], base: K[]): StateRow[] => {
    const km = stateSum(kor), bm = stateSum(base);
    const kt = [...km.values()].reduce((a, b) => a + b, 0), bt = [...bm.values()].reduce((a, b) => a + b, 0);
    if (!kt || !bt) return [];
    return [...km.keys()].map((c): StateRow => { const kp = (km.get(c) ?? 0) / kt, bp = (bm.get(c) ?? 0) / bt; return [c, r3(kp), r3(bp), bp ? r3(kp / bp) : 0]; }).sort((a, b) => b[1] - a[1]);
  };
  const korStates = (id: string) => (koreaByProc.get(id) ?? []).filter((k) => k.metrics?.states);
  const baseStates = (id: string) => (nameByProc.get(id) ?? []).filter((n) => n.metrics?.states);
  const withStates = rows.filter((r) => korStates(r.id).length);
  for (const r of withStates) r.states = stateRows(korStates(r.id), baseStates(r.id)).slice(0, 3);
  const states = stateRows(withStates.flatMap((r) => korStates(r.id)), withStates.flatMap((r) => baseStates(r.id)));

  return {
    market: 'us', fetchedAt: input.fetchedAt, months: input.months, currency: input.currency,
    summary: {
      koreaMax: named + general + clinics, named, general, clinics, abroad,
      yearly, seasonKr: seasonByYear(krTotal, months), yoy: yoy(krTotal), times3y: yearly[0] ? Math.round((yearly[3] / yearly[0]) * 100) / 100 : null,
      growthTop, top5Share: named ? r3(top5.reduce((s, r) => s + r.korea, 0) / named) : 0, top5: top5.map((r) => r.en),
      us: { now: usNow, prev: usPrev, rows: usOk.length, concern, yearly: yearlyAvgs(usTotal), topGain: byGain.slice(0, 3).map((r) => r.en), topLoss: byGain.slice(-3).reverse().map((r) => r.en) },
    },
    categories, usCandidates,
    koreanStyle: { total: sumAvg(styleUniq), keywords: pairs(styleUniq) },
    discovered,
    procedures: rows,
    general: {
      keywords: pairs(generalKws, 20), clinics: pairs(clinicKws, 20),
      asks: { price: { total: sumAvg(asks.price), keywords: pairs(asks.price) }, trust: { total: sumAvg(asks.trust), keywords: pairs(asks.trust) }, where: { total: sumAvg(asks.where), keywords: pairs(asks.where) } },
    },
    states,
  };
}
