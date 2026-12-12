// 미국 시술 행 등록(스펙 2026-12-12 '시술 목록'). 기본은 미리 보기 — --write일 때만 쓴다.
// 일본 행을 읽어 id = 'us-' + 일본 id, 이름·분류는 일본 행 그대로, jp·en = 영어 대표 검색어(소문자).
// names.json(일본 id → 영어 | null)이 DB의 en보다 우선하고, extra.json은 일본 목록에 없는 미국 시술을 더한다.
// 쓰기 전에 목록 검사(trendUsList.ts)를 돌린다. 'error'가 하나라도 있으면 --write를 거절한다(12/12 검토 뒤 재발 방지).
// 검사의 숫자 기준(같은 4년치, 분류 쏠림, 아주 작은 검색량)은 DB에 이미 받은 미국 이름 검색어 + --series=<json>(키워드 → 48개월)로 본다.
// 실행: node --import tsx --env-file=<env> scripts/trends-us/seed_procedures.mts [--write] [--series=a.json,b.json]
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { upsertProcedures, type ProcedureWrite } from '../../src/lib/trendStore.ts';
import { GENERAL_ID, CLINIC_ID } from '../../src/lib/trendUsConfig.ts';
import { buildUsList, checkUsList, hasErrors, type JpRow, type ExtraItem } from '../../src/lib/trendUsList.ts';

const write = process.argv.includes('--write');
const seriesFiles = (process.argv.find((a) => a.startsWith('--series='))?.slice(9) ?? '').split(',').filter(Boolean);
const names: Record<string, string | null> = JSON.parse(readFileSync(new URL('./names.json', import.meta.url), 'utf8'));
const extra: { items: ExtraItem[] } = JSON.parse(readFileSync(new URL('./extra.json', import.meta.url), 'utf8'));
const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 1 }) : postgres({ max: 1, ssl: 'require' }); // 로컬은 PG* 환경변수

const jp = await sql.begin('read only', (tx) => tx<JpRow[]>`select id, major, major_order, middle, name, kr, en from trend_procedure where market = 'jp' and not hidden order by major_order, id`);
const known = await sql.begin('read only', (tx) => tx<Array<{ text: string; series: number[] }>>`select text, series from trend_keyword where market = 'us' and source = 'name' and series is not null`);
const series: Record<string, number[]> = Object.fromEntries(known.map((k) => [k.text.toLowerCase(), k.series]));
for (const f of seriesFiles) { const j = JSON.parse(readFileSync(f, 'utf8')); Object.assign(series, j.out ?? j); }

const { rows: list, skipped } = buildUsList(jp, names, extra.items);
const issues = checkUsList(list, { jpIds: new Set(jp.map((p) => p.id)), nameKeys: Object.keys(names).filter((k) => !k.startsWith('_')), series: Object.keys(series).length ? series : undefined });
const rows: ProcedureWrite[] = list.map((r) => ({ id: r.id, market: 'us', major: r.major, majorOrder: r.majorOrder, middle: r.middle, name: r.name, kr: r.kr, jp: r.en, en: r.en, hidden: false }));
const bundles: ProcedureWrite[] = [
  { id: GENERAL_ID, market: 'us', major: '기타', majorOrder: 100, middle: '', name: '한국 피부과 일반', kr: '한국 피부과 일반', jp: 'korea dermatology', en: 'korea dermatology', hidden: false },
  { id: CLINIC_ID, market: 'us', major: '기타', majorOrder: 100, middle: '', name: '한국 클리닉 이름', kr: '한국 클리닉 이름', jp: 'korea clinic', en: 'korea clinic', hidden: false },
];

console.log(`일본 행 ${jp.length}개 → 미국 시술 ${rows.length}개(+ 묶음 2개), 건너뜀 ${skipped.length}개, 숫자 기준 검색어 ${Object.keys(series).length}개`);
for (const s of skipped) console.log('  건너뜀', s);
const errs = issues.filter((i) => i.level === 'error'), warns = issues.filter((i) => i.level === 'warn');
const stale = await sql.begin('read only', (tx) => tx`select id from trend_procedure where market = 'us' and not hidden and id <> all(${[...rows, ...bundles].map((r) => r.id)})`);
if (stale.length) console.log(`목록에서 빠져 숨길 미국 행 ${stale.length}개: ${stale.map((r) => r.id).join(', ')}`);
console.log(`\n목록 검사: 막는 문제 ${errs.length}개, 볼 것 ${warns.length}개`);
for (const i of [...errs, ...warns]) console.log(`  ${i.level === 'error' ? '✗' : '·'} ${i.code}\t${i.en} (${i.name})\t${i.msg}`);
if (write) {
  if (hasErrors(issues)) { console.error('\n막는 문제가 있어 쓰지 않았어요. names.json·extra.json을 고친 뒤 다시 돌려 주세요.'); await sql.end(); process.exit(1); }
  const keep = [...rows, ...bundles].map((r) => r.id);
  const hidden = await sql.begin(async (tx) => {
    await upsertProcedures(tx as unknown as postgres.Sql, [...rows, ...bundles]);
    // 목록에서 빠진 미국 행은 지우지 않고 숨긴다(검색어 기록은 남김) — 다시 넣으면 upsert가 hidden=false로 되살린다
    return tx`update trend_procedure set hidden = true where market = 'us' and not hidden and id <> all(${keep}) returning id`;
  });
  console.log('썼어요:', rows.length + bundles.length, '숨김:', hidden.length);
} else console.log('\n미리 보기만 했어요. 쓰려면 --write');
await sql.end();
