// 미국 시술 목록 만들기와 검사(12/12 검토 뒤 재발 방지). 순수 함수 — seed_procedures.mts가 미리 보기와 --write 전에 부른다.
// 검사가 'error'를 내면 --write를 막는다. 'warn'은 사람이 볼 목록으로만 보인다.
import { isNonDerm } from './trendUsRules.ts';
import { classify, masterOf, type Category } from './procedureTaxonomy.ts';

// 미국 행 id는 'us-' + 일본 id다. 분류표(procedureMaster.json)는 일본 id로 찾으므로 접두어를 떼고 찾는다.
// (12/12 검토: 'us-' id 그대로 찾으면 분류표에 안 걸려 고민어가 '기타'로, 다른 과 시술이 피부과로 섞였다)
export const jpIdOf = (usId: string) => usId.replace(/^us-/, '');
export function classifyUs(p: { id: string; name: string; major: string; middle: string }): { category: Category; type: string | null; area: string | null } {
  const m = masterOf({ id: jpIdOf(p.id), jp: '' });
  const c = classify({ id: jpIdOf(p.id), jp: '', major: p.major, middle: p.middle, name: p.name });
  return { category: c.category, type: m?.type ?? null, area: m?.area ?? null };
}

export type JpRow = { id: string; major: string; major_order: number; middle: string; name: string; kr: string; en: string | null };
export type ExtraItem = { en: string; name: string; major: string };
export type UsListRow = { id: string; major: string; majorOrder: number; middle: string; name: string; kr: string; en: string; from: 'names' | 'jp' | 'extra' };
export type Issue = { level: 'error' | 'warn'; code: string; name: string; en: string; msg: string };

const words = (list: string[]) => new RegExp(`\\b(?:${list.join('|')})\\b`, 'i');

export function buildUsList(jp: JpRow[], names: Record<string, string | null>, extra: ExtraItem[]): { rows: UsListRow[]; skipped: string[] } {
  const rows: UsListRow[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const p of jp) {
    const over = Object.prototype.hasOwnProperty.call(names, p.id) ? names[p.id] : undefined;
    if (over === null) { skipped.push(`${p.id} ${p.name}: names.json에서 뺌`); continue; }
    const en = (over ?? p.en ?? '').trim().toLowerCase();
    if (!en) { skipped.push(`${p.id} ${p.name}: 영어 이름 없음`); continue; }
    if (seen.has(en)) { skipped.push(`${p.id} ${p.name}: '${en}' 중복`); continue; }
    seen.add(en);
    rows.push({ id: `us-${p.id}`, major: p.major, majorOrder: p.major_order, middle: p.middle, name: p.name, kr: p.kr, en, from: over === undefined ? 'jp' : 'names' });
  }
  for (const x of extra) {
    const en = x.en.trim().toLowerCase();
    if (seen.has(en)) { skipped.push(`extra ${x.name}: '${en}' 중복`); continue; }
    seen.add(en);
    rows.push({ id: `us-x-${en.replace(/[^a-z0-9]+/g, '-')}`, major: x.major, majorOrder: 99, middle: '', name: x.name, kr: x.name, en, from: 'extra' });
  }
  return { rows, skipped };
}

// 범위 밖(수술·약·세포 치료·치과·모발이식) — 이름 자체가 걸리면 목록에 두지 않는다. 'liquid rhinoplasty'·'liquid facelift'는 주사 시술이라 허용.
const OUT_OF_SCOPE = words(['surgery', 'surgical', 'transplant', 'implants?', 'blepharoplasty', 'liposuction', 'tummy tuck', 'fat repositioning', 'fat grafting',
  'svf', 'nk cells?', 'exosome iv', 'minoxidil', 'finasteride', 'dutasteride', 'isotretinoin', 'accutane', 'spironolactone', 'tretinoin',
  'saxenda', 'liraglutide']);
const INJECTABLE_ALIAS = /^liquid (rhinoplasty|facelift|nose job)$/i;
// 한국·일본식 별칭: 미국 소비자가 쓰지 않는 말(검토 12/12: baby face, girl group, v-line injection …)
const LOCAL_ALIAS = words(['baby face', 'girl group', 'cinderella', 'v-?line', 'whitening injection', 'aqua ?lifting', '\\d line hifu', 'idol']);
// 증상·부위 이름만(시술 말이 없음) — 미국 합계에 '시술 검색'으로 넣으면 뜻이 섞인다
const PROCEDURE_WORD = words(['treatment', 'removal', 'laser', 'filler', 'botox', 'injections?', 'peel', 'facial', 'lift(?:ing)?', 'therapy', 'rf', 'microneedling', 'iv', 'drip',
  'tightening', 'resurfacing', 'reduction', 'sculpting', 'contouring', 'hifu', 'booster', 'thread', 'pdo', 'photofacial', 'dissolving', 'flip', 'tox', 'peeling', 'hydrafacial']);
const CONCERN = words(['wrinkles?', 'folds?', 'double chin', 'sagging \\w+', 'dark circles?', 'freckles?', 'melasma', 'rosacea', 'acne scars?', 'stretch marks?', 'cellulite', 'hyperhidrosis',
  'hyperpigmentation', 'age spots?', 'sun spots?', 'spider veins', 'broken capillaries', 'jowls', 'eye bags', 'large pores', 'hair loss', 'moles?', 'warts?', 'skin tags?']);
// 이미 다른 뜻으로 많이 쓰이는 짧은 말(크리켓 IPL·물리치료 PRP 등). isHomonymName과 따로 — 이쪽은 사람이 고쳐야 할 이름.
const SHORT_ACRONYM = /^[a-z0-9+]{2,4}$/i;
const KNOWN_SHORT = new Set(['pdrn', 'nctf', 'bbl', 'hifu', 'mts']);

export function checkUsList(rows: UsListRow[], opts: { jpIds: Set<string>; nameKeys: string[]; series?: Record<string, number[]> }): Issue[] {
  const out: Issue[] = [];
  const add = (level: Issue['level'], code: string, r: { name: string; en: string }, msg: string) => out.push({ level, code, name: r.name, en: r.en, msg });

  for (const id of opts.nameKeys) if (!opts.jpIds.has(id)) add('error', 'stale-id', { name: id, en: '' }, 'names.json의 id가 일본 목록에 없어요(일본 쪽에서 지워졌거나 오타)');

  for (const r of rows) {
    const bare = r.en.replace(/\bnon[- ]?surgical\b/gi, ' ');
    if (OUT_OF_SCOPE.test(bare) && !INJECTABLE_ALIAS.test(r.en)) add('error', 'out-of-scope', r, '수술·약·세포 치료 등 범위 밖 이름');
    else if (isNonDerm(bare)) add('warn', 'non-derm', r, '화면 규칙상 피부과 밖으로 빠지는 이름 — 어디에도 안 보이는 행');
    // 분류표(koo 확정 10-22)가 시술이 아니라고 본 행: 고민어·병변·약·일반어·다른 뜻 섞임·다른 과
    const t = classifyUs(r);
    if (t.type && !(t.type === '시술' || t.type === '시술 통칭')) add('warn', 'taxonomy-type', r, `분류표 유형 '${t.type}' — 시술 이름 검색이 아님`);
    else if (t.area === '다른 과') add('warn', 'taxonomy-area', r, "분류표 진료 영역 '다른 과'");
    if (LOCAL_ALIAS.test(r.en)) add('warn', 'local-alias', r, '한국·일본식 별칭 — 미국에서 쓰는 이름인지 확인');
    if (SHORT_ACRONYM.test(r.en) && !KNOWN_SHORT.has(r.en)) add('warn', 'short-acronym', r, '짧은 약어 단독 — 다른 뜻 검색이 섞이기 쉬움(맥락 말을 붙인 검색어 권장)');
    if (CONCERN.test(r.en) && !PROCEDURE_WORD.test(r.en)) add('warn', 'concern-only', r, '증상 이름만 — 시술 검색이 아니라 고민 검색(분류표에 없으면 미국 합계에 섞임)');
  }

  // 같은 한국어 이름 안에서 4년치가 똑같은 두 검색어 = 키워드 플래너가 한 검색어로 합친 것 — 하나만 둔다
  if (opts.series) {
    const byName = new Map<string, UsListRow[]>();
    for (const r of rows) byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
    for (const [, rs] of byName) {
      const sig = new Map<string, UsListRow>();
      for (const r of rs) {
        const s = opts.series[r.en];
        if (!s || !s.some((v) => v > 0)) continue;
        const k = s.join(',');
        const first = sig.get(k);
        if (first) add('error', 'same-series', r, `'${first.en}'과 4년치가 똑같음 — 같은 검색어로 묶여 오므로 하나만 둬요`);
        else sig.set(k, r);
      }
    }
    // 분류 하나에서 한 검색어가 35%를 넘으면 그 분류의 증감이 사실상 그 검색어 하나다 — 뜻이 맞는지 사람이 본다
    const avg = (s: number[]) => s.slice(-12).reduce((a, b) => a + b, 0) / 12;
    const byCat = new Map<string, Array<[UsListRow, number]>>();
    for (const r of rows) { const s = opts.series[r.en]; if (!s || isNonDerm(r.en)) continue; const c = classifyUs(r).category; byCat.set(c, [...(byCat.get(c) ?? []), [r, avg(s)]]); }
    for (const [cat, list] of byCat) {
      const total = list.reduce((a, [, v]) => a + v, 0);
      for (const [r, v] of list) if (total > 0 && list.length >= 3 && v / total > 0.35) add('warn', 'dominates-category', r, `분류 '${cat}' 검색의 ${Math.round((100 * v) / total)}% — 이 검색어 뜻이 그 분류가 맞는지 확인`);
    }
    // 측정했는데 월 50 미만 — 미국에서 거의 안 쓰는 이름이거나 철자가 틀림(isotinone)
    for (const r of rows) { const s = opts.series[r.en]; if (s && avg(s) < 50) add('warn', 'tiny-volume', r, `미국 검색 월 ${Math.round(avg(s))} — 철자나 미국식 이름 확인`); }
  }
  return out;
}

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.level === 'error');
