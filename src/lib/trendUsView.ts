// 미국 검색 트렌드 화면의 문구·정렬·표기(순수 함수) — 화면 컴포넌트는 이 결과를 그리기만 한다.
// 문구 원칙(스펙 2026-12-12): 라벨은 명사, 숫자 묶음은 '라벨 값' 줄, 상세 첫 문장은 이야기가 있을 때만.
import type { UsProcRow, UsViewDoc } from './trendUsBuild.ts';
import { fmtCount, ratioText, changeText, isEmerging, isNonDerm, type recentChange } from './trendUsRules.ts';
import { EMERGE } from './trendUsConfig.ts';

export const fmtVolume = (n: number | null | undefined) => (n == null ? '—' : fmtCount(n));
export function fmtPct(x: number | null | undefined): string {
  if (x == null) return '—';
  const p = x * 100, a = Math.abs(p);
  return (a >= 10 ? Math.round(p) : a >= 1 ? Math.round(p * 10) / 10 : Math.round(p * 100) / 100) + '%';
}
export function fmtBid(b: { low: number; high: number } | null | undefined, currency: string): string {
  if (!b) return '—';
  if (currency === 'KRW') return `${Math.round(b.low).toLocaleString('en-US')}~${Math.round(b.high).toLocaleString('en-US')}원`;
  const f = (v: number) => (Math.round(v * 100) / 100).toLocaleString('en-US');
  return `${f(b.low)}~${f(b.high)}${currency ? ` ${currency}` : ''}`;
}

export function nameLabel(en: string, ko: string): { main: string; sub: string | null } {
  return { main: en, sub: ko && ko.trim().toLowerCase() !== en.trim().toLowerCase() ? ko : null };
}

// 구간 한 칸(10) 흔들림과 2% 미만은 변화로 보이지 않는다(확인 15·22)
export function changeCell(now: number | null, prev: number | null): string {
  if (now == null || prev == null) return '—';
  if (prev < 100 && Math.abs(now - prev) <= 10) return '변화 없음';
  if (prev && Math.abs(now / prev - 1) < 0.02) return '변화 없음';
  return changeText(now, prev);
}

export const recentText = (rc: ReturnType<typeof recentChange>) => (rc ? `최근 ${rc.dir === 'up' ? '오름' : '내림'} ${ratioText(rc.now, rc.prev)}` : null);

const endedBurst = (r: Pick<UsProcRow, 'burst' | 'koreaSeries'>) => !!r.burst && r.burst[1] < (r.koreaSeries?.length ?? 48) - 3;

export function shareCell(r: Pick<UsProcRow, 'koreaShare' | 'burst' | 'shareSeries' | 'artifact'> & { koreaSeries?: number[] }): { text: string; recent: string | null; tip: string | null } {
  if (r.artifact != null) return { text: '—', recent: null, tip: '미국 숫자가 측정 변화 의심이라 비율을 내지 않아요.' };
  const last = r.shareSeries?.length ? r.shareSeries[r.shareSeries.length - 1] : null;
  const ended = !!r.burst && r.burst[1] < (r.koreaSeries?.length ?? r.shareSeries.length ?? 48) - 3;
  return { text: fmtPct(r.koreaShare), recent: ended && last != null ? fmtPct(last) : null, tip: null };
}

const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
export function detailSentence(r: UsProcRow, months: string[]): string | null {
  const m = (i: number) => months[i] ?? String(i);
  if (r.artifact != null) return `측정 변화 의심: 미국 검색이 ${m(r.artifact)}에 한 달 새 4배, near me와 cost 검색은 그대로. 합계와 순위에서 뺐어요.`;
  if (endedBurst(r)) {
    const s = r.koreaSeries, n = Math.round(mean(s.slice(-3))), p = Math.round(mean(s.slice(-15, -12)));
    const same = p > 0 && Math.abs(n / p - 1) < 0.2;
    return `한국행 급증(${m(r.burst![0])}~${m(r.burst![1])}) 뒤 ${same ? '작년 수준으로 돌아옴' : '작년과 다른 수준'}: 최근 3개월 월 ${fmtVolume(n)}, 1년 전 ${fmtVolume(p)}. 의존도 ${fmtPct(r.koreaShare)}는 급증 기간 영향.`;
  }
  if (r.usVolume && r.usPrev && r.korea && r.koreaPrev) {
    const u = r.usVolume / r.usPrev - 1, k = r.korea / r.koreaPrev - 1;
    if (u < -0.03 && k > 0.2) return `미국 전체는 줄고(${ratioText(r.usVolume, r.usPrev)}) 한국행은 늘었어요(${ratioText(r.korea, r.koreaPrev)}).`;
    if (u > 0.2 && k < -0.03) return `미국 전체는 늘고(${ratioText(r.usVolume, r.usPrev)}) 한국행은 줄었어요(${ratioText(r.korea, r.koreaPrev)}).`;
  }
  return null;
}

export function heroLines(s: UsViewDoc['summary']): { big: string; change: string | null; lines: [label: string, value: string][] } {
  const lines: [string, string][] = [];
  if (s.growthTop.length) lines.push(['증가분', `${Math.round(s.growthTop.reduce((a, [, v]) => a + v, 0) * 100)}%가 ${s.growthTop.map(([en]) => en).join(', ')}`]);
  if (s.top5Share) lines.push(['상위 5개', fmtPct(s.top5Share)]);
  return { big: `월 ${fmtVolume(s.named)}회`, change: s.yoy == null ? null : `1년 전보다 ${s.yoy >= 0 ? '+' : '−'}${Math.abs(Math.round(s.yoy * 100))}%`, lines };
}

export function abroadLine(s: Pick<UsViewDoc['summary'], 'abroad'>): string | null {
  const a = s.abroad;
  if (!a?.korea) return null;
  return [['한국', a.korea], ['멕시코', a.mexico], ['튀르키예', a.turkey], ['태국', a.thailand]].map(([k, v]) => `${k} ${fmtVolume(v as number)}`).join(', ');
}

type SortKey = 'korea' | 'usVolume' | 'usGain' | 'koreaShare' | 'koreaGain' | 'bid';
const keyOf = (r: UsProcRow, k: SortKey): number | null => {
  switch (k) {
    case 'usGain': return r.usVolume != null && r.usPrev != null ? r.usVolume - r.usPrev : null;
    case 'koreaGain': return r.korea - r.koreaPrev;
    case 'bid': return r.bid ? r.bid.high : null;
    default: return (r[k] as number | null) ?? null;
  }
};
export function sortRows(rows: UsProcRow[], key: SortKey, dir: 'asc' | 'desc'): UsProcRow[] {
  return [...rows].sort((a, b) => {
    const x = keyOf(a, key), y = keyOf(b, key);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return dir === 'asc' ? x - y : y - x;
  });
}

export function visibleRows(rows: UsProcRow[], o: { category: string | null; picked: ReadonlySet<string> | null; showAll: boolean }): UsProcRow[] {
  return rows.filter((r) => (!o.category || r.category === o.category) && (o.picked ? o.picked.has(r.id) : o.showAll || r.shown));
}

// 미국 시장 흐름: 늘어난 수 순(측정 변화 의심, 피부과 밖 제외)
export function movers(rows: UsProcRow[], n: number): { gain: UsProcRow[]; loss: UsProcRow[]; emerging: UsProcRow[] } {
  const ok = rows.filter((r) => r.usSeries && r.usVolume != null && r.usPrev != null && r.artifact == null && !isNonDerm(r.en));
  const g = (r: UsProcRow) => r.usVolume! - r.usPrev!;
  return {
    gain: ok.filter((r) => g(r) > 0).sort((a, b) => g(b) - g(a)).slice(0, n),
    loss: ok.filter((r) => g(r) < 0).sort((a, b) => g(a) - g(b)).slice(0, n),
    emerging: ok.filter((r) => isEmerging(r.usSeries, EMERGE.us)),
  };
}

export function mapLabels(rows: UsProcRow[], n = 6): Set<string> {
  const pts = rows.filter((r) => r.shown && r.koreaShare && r.usVolume);
  const out = new Set([...pts].sort((a, b) => b.korea - a.korea).slice(0, n).map((r) => r.en));
  const top = (f: (r: UsProcRow) => number) => pts.reduce<UsProcRow | null>((a, r) => (!a || f(r) > f(a) ? r : a), null);
  const s = top((r) => r.koreaShare!), v = top((r) => r.usVolume!);
  if (s) out.add(s.en);
  if (v) out.add(v.en);
  return out;
}

export function parsePicked(search: string): Set<string> | null {
  const v = new URLSearchParams(search).get('pick');
  return v ? new Set(v.split(',').filter(Boolean)) : null;
}
export const pickedQuery = (ids: ReadonlySet<string>) => `pick=${[...ids].map(encodeURIComponent).join(',')}`;
