// 미국 검색어 판정·계산 규칙(스펙 2026-12-12) — 순수 함수만. 일본판 규칙(searchIntent.ts)과 따로 둔다.
// 모든 낱말 판정은 낱말 경계로 한다(ipl·cost가 다른 낱말 속에서 걸리지 않게).
import { STATES } from './trendUsConfig.ts';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const words = (list: string[]) => new RegExp(`\\b(?:${list.join('|')})\\b`, 'i');

// ── 한국 관련 검색 판정 ──
const KOREA = words(['south korea', 'korea', 'korean', 'seoul', 'gangnam', 'myeongdong', 'apgujeong', 'sinsa', 'cheongdam', 'hongdae', 'busan', 'k-beauty', 'k beauty']);
const KOREA_PLACE = words(['south korea', 'korea', 'seoul', 'gangnam', 'myeongdong', 'apgujeong', 'sinsa', 'cheongdam', 'hongdae', 'busan']);
const PRODUCT = words(['serum', 'cream', 'mask', 'ampoule', 'toner', 'lotion', 'sunscreen', 'cleanser', 'products?', 'brands?', 'cosmetics?', 'amazon', 'sephora', 'buy', 'made in korea', 'from korea']);
const US_CITIES = ['los angeles', 'la', 'new york', 'nyc', 'chicago', 'houston', 'dallas', 'atlanta', 'seattle', 'san francisco', 'san diego', 'honolulu', 'las vegas', 'boston', 'miami'];
const US_LOCAL = words(['near me', 'korean speaking', ...US_CITIES, ...STATES.map((s) => esc(s.name.toLowerCase()))]);
const STATE_CODE = new RegExp(`\\b(?:${STATES.map((s) => s.code).join('|')})\\b`); // 대문자일 때만
const NON_DERM = words(['surgery', 'surgeon', 'rhinoplasty', 'blepharoplasty', 'eyelid', 'nose job', 'jaw', 'breast', 'liposuction', 'facelift', 'dental', 'teeth', 'veneers', 'hair transplant', 'stem cell', 'medical tourism', 'hospital',
  'mounjaro', 'wegovy', 'ozempic', 'zepbound', 'semaglutide', 'tirzepatide']);
// 시술 이름 자체가 피부과 밖인지(모발이식·체중 감량 약 등) — 미국 합계·분류·순위에서 뺀다
// 'liquid rhinoplasty', 'non surgical facelift'은 주사 시술이라 수술 낱말이 있어도 피부과로 본다
const INJECTABLE = /\b(?:liquid|non[- ]?surgical)\s+(?:rhinoplasty|nose job|face ?lift)\b/gi;
const nonDerm = (text: string) => NON_DERM.test(text.replace(INJECTABLE, ' '));
export const isNonDerm = (text: string) => nonDerm(text);
const GENERIC = words(['facials?', 'skin treatment', 'skin care', 'skincare', 'glass skin', 'laser treatment', 'laser facial', 'beauty treatment']);

export type KoreaKind = 'product' | 'usLocal' | 'nonDerm' | 'koreanStyle' | 'koreaBound';
export function koreaKind(text: string): KoreaKind | null {
  if (!KOREA.test(text)) return null;
  if (PRODUCT.test(text)) return 'product';
  if (US_LOCAL.test(text) || STATE_CODE.test(text)) return 'usLocal';
  if (nonDerm(text)) return 'nonDerm';
  // 일반 낱말 + 'korean'만(지명 없음) — 'korean facial'은 미국 안의 한국식 시술이 대부분이다(확인 17)
  if (GENERIC.test(text) && !KOREA_PLACE.test(text)) return 'koreanStyle';
  return 'koreaBound';
}

const ABROAD_RE: Array<['mexico' | 'turkey' | 'thailand' | 'colombia', RegExp]> = (['mexico', 'turkey', 'thailand', 'colombia'] as const).map((c) => [c, words([c])]);
export function abroadCountry(text: string) {
  return ABROAD_RE.find(([, re]) => re.test(text))?.[0] ?? null;
}

const COST = words(['prices?', 'costs?']);
export const isCost = (text: string) => COST.test(text);

export type Ask = 'price' | 'trust' | 'where';
const ASKS: Array<[Ask, RegExp]> = [
  ['price', words(['prices?', 'costs?', 'how much', 'cheap(?:er)?', 'affordable', 'deals?'])],
  ['trust', words(['safe', 'safety', 'legit', 'scam', 'reddit', 'reviews?', 'experience', 'worth it'])],
  ['where', words(['best', 'top', 'clinics?', 'dermatologists?', 'where'])],
];
export const askOf = (text: string): Ask | null => ASKS.find(([, re]) => re.test(text))?.[0] ?? null;

// 검색어의 주인 시술: 낱말로 들어 있는 이름 중 가장 긴 것(botox ⊂ skin botox)
export function ownerOfEn(text: string, names: string[]): string | null {
  let best: string | null = null;
  for (const n of names) if (new RegExp(`\\b${esc(n)}\\b`, 'i').test(text) && (!best || n.length > best.length)) best = n;
  return best;
}

// 동음이의 이름(potenza = 타이어 등): 이름 단독은 빼고 시술 맥락 말이 있을 때만 시술 수요로 센다
const HOMONYMS = new Set(['potenza', 'genius', 'scarlet', 'agnes', 'infini', 'sylfirm', 'oligio', 'density', 'titanium', 'shurink', 'ldm', 'ipl']);
const CONTEXT = words(['treatment', 'laser', 'microneedling', 'rf', 'lifting', 'skin', 'face', 'facial', 'before and after', 'cost', 'price', 'korea', 'seoul', 'clinic', 'dermatolog\\w*', 'downtime', 'side effects', 'reviews']);
export const isHomonymName = (name: string) => HOMONYMS.has(name.toLowerCase());
export function countsAsProcedure(text: string, name: string): boolean {
  if (!isHomonymName(name)) return true;
  return CONTEXT.test(text.replace(new RegExp(`\\b${esc(name)}\\b`, 'ig'), ' '));
}

// 미국 전체 합계·분류·순위에 넣는 행: 이름 검색량이 있고, 측정 변화 의심이 아니고, 분류표 기준 피부과 시술(derm)
export const inUsTotal = (r: { usSeries: number[] | null; artifact: number | null; derm: boolean }) => !!r.usSeries && r.artifact == null && r.derm;

// ── 계산 ──
// 4년치가 완전히 같으면 한 번만(어순 쌍 'X korea'·'korea X'가 같은 숫자로 온다). 일본판과 달리 크기와 관계없이.
export function dedupeExact<T extends { series: number[] }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => { const k = r.series.join(','); if (seen.has(k)) return false; seen.add(k); return true; });
}
const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
export const avg12 = (s: number[] | null) => (s ? mean(s.slice(-12)) : 0);
export const avg3 = (s: number[] | null) => (s ? mean(s.slice(-3)) : 0);
export function yoy(s: number[] | null): number | null {
  if (!s || s.length < 24) return null;
  const prev = s.slice(-24, -12).reduce((a, b) => a + b, 0);
  return prev ? r3(s.slice(-12).reduce((a, b) => a + b, 0) / prev - 1) : null;
}
export const yearlyAvgs = (s: number[]) => [0, 1, 2, 3].map((y) => Math.round(mean(s.slice(y * 12, y * 12 + 12))));

// 최근 3개월 대 1년 전 같은 3개월 — 계절을 맞춘 빠른 신호(확인 23·24)
export function recentChange(s: number[] | null, min: number): { dir: 'up' | 'down'; now: number; prev: number } | null {
  if (!s || s.length < 15) return null;
  const now = Math.round(mean(s.slice(-3))), prev = Math.round(mean(s.slice(-15, -12)));
  if (now >= min && now - prev >= min && prev > 0 && now / prev >= 1.5) return { dir: 'up', now, prev };
  if (prev >= min && prev - now >= min && now / prev <= 0.67) return { dir: 'down', now, prev };
  return null;
}

// 크기·증가·배수를 모두 넘어야 '새로 뜸'(작은 숫자의 배수는 믿기 어렵다, 확인 22)
export function isEmerging(s: number[] | null, rule: { now: number; gain: number; ratio: number }): boolean {
  if (!s || s.length < 24) return false;
  const now = mean(s.slice(-12)), prev = mean(s.slice(-24, -12));
  return now >= rule.now && now - prev >= rule.gain && (prev === 0 || now / prev >= rule.ratio);
}

const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
// 최근 24개월 안에서 중앙값의 3배를 넘는 달이 3개월 이상 이어진 가장 긴 구간
export function burstRange(s: number[]): [number, number] | null {
  const start = Math.max(0, s.length - 24), med = median(s.slice(start));
  if (med <= 0) return null;
  let best: [number, number] | null = null, run: number | null = null;
  for (let i = start; i <= s.length; i++) {
    const on = i < s.length && s[i] > 3 * med;
    if (on && run === null) run = i;
    if (!on && run !== null) { if (i - run >= 3 && (!best || i - run > best[1] - best[0] + 1)) best = [run, i - 1]; run = null; }
  }
  return best;
}

// 측정 변화 의심: 한 달 새 4배 뛰어 6개월 유지했는데 딸린 검색(near me·cost·price)은 그만큼 움직이지 않았다(확인 20)
export function artifactAt(s: number[], siblings: number[][]): number | null {
  for (let i = 6; i + 6 <= s.length; i++) {
    const m = median(s.slice(i - 6, i));
    if (m < 100 || s[i] < 4 * m || Math.min(...s.slice(i, i + 6)) < 3 * m) continue;
    const main = mean(s.slice(i, i + 6)) / m;
    const moved = siblings.some((t) => mean(t.slice(i, i + 6)) / (median(t.slice(i - 6, i)) || 1) >= main / 3);
    return moved ? null : i;
  }
  return null;
}

// 달마다 3개월 합 ÷ 3개월 합 — 상세의 한국 의존도 선
export const share3 = (korea: number[], base: number[]): (number | null)[] => korea.map((_, i) => {
  if (i < 2) return null;
  const b = base[i] + base[i - 1] + base[i - 2];
  return b ? Math.round(((korea[i] + korea[i - 1] + korea[i - 2]) / b) * 10000) / 10000 : null;
});

// 달별 흐름: 추세(가운데 맞춘 12개월 평균)를 빼고 해마다 따로(확인 29). months가 없으면 series[0]이 12월이라고 본다(키워드 플래너 창 12월~11월).
export function seasonByYear(s: number[], months?: string[]): { label: string; values: (number | null)[] }[] {
  const monthOf = (i: number) => (months ? Number(months[i].slice(5, 7)) - 1 : (i + 11) % 12);
  const out: { label: string; values: (number | null)[] }[] = [];
  for (let y = 0; 23 + 12 * y <= s.length; y++) { // 12개월 묶음 + 앞뒤 6개월
    const values: (number | null)[] = new Array(12).fill(null);
    for (let i = 6 + 12 * y; i < 18 + 12 * y; i++) {
      const c = mean(s.slice(i - 6, i + 6));
      if (c > 0) values[monthOf(i)] = Math.round((s[i] / c) * 100) / 100;
    }
    out.push({ label: months ? `${months[6 + 12 * y]}~${months[17 + 12 * y]}` : String(y + 1), values });
  }
  return out;
}
export function seasonIndex(s: number[], months?: string[]): (number | null)[] {
  const ys = seasonByYear(s, months);
  return new Array(12).fill(0).map((_, m) => { const v = ys.map((y) => y.values[m]).filter((x): x is number => x != null); return v.length ? Math.round(mean(v) * 100) / 100 : null; });
}
export function steadyMonths(years: { values: (number | null)[] }[]): { up: number[]; down: number[] } {
  const up: number[] = [], down: number[] = [];
  for (let m = 0; m < 12; m++) {
    const v = years.map((y) => y.values[m]);
    if (!v.length || v.some((x) => x == null)) continue;
    if (v.every((x) => x! >= 1.03)) up.push(m + 1);
    else if (v.every((x) => x! <= 0.97)) down.push(m + 1);
  }
  return { up, down };
}

// ── 숫자 표기(두 자리, 확인 15) ──
export function fmtCount(n: number): string {
  const a = Math.abs(n), s = n < 0 ? '−' : '';
  if (a >= 10000) { const v = a / 10000; return s + (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + '만'; }
  if (a < 10) return s + Math.round(a);
  const p = Math.pow(10, Math.floor(Math.log10(a)) - 1);
  return s + (Math.round(a / p) * p).toLocaleString('en-US');
}
export function ratioText(now: number, prev: number): string {
  if (!prev) return '—';
  const x = now / prev;
  if (x >= 2) return (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10) + '배';
  const c = Math.round((x - 1) * 100);
  return (c >= 0 ? '+' : '−') + Math.abs(c) + '%';
}
// 늘어난 수를 먼저, 비율은 괄호에(2배 이상은 배, 미만은 %)
export function changeText(now: number, prev: number): string {
  const d = now - prev;
  return `${d > 0 ? '+' : ''}${fmtCount(d)} (${ratioText(now, prev)})`;
}
