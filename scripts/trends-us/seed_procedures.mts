// 미국 시술 행 등록(스펙 2026-12-12 '시술 목록'). 기본은 미리 보기 — --write일 때만 쓴다.
// 일본 행을 읽어 id = 'us-' + 일본 id, 이름·분류는 일본 행 그대로, jp·en = 영어 대표 검색어(소문자).
// names.json(일본 id → 영어 | null)이 DB의 en보다 우선하고, extra.json은 일본 목록에 없는 미국 시술을 더한다.
// 실행: node --import tsx --env-file=<env> scripts/trends-us/seed_procedures.mts [--write]
import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { upsertProcedures, type ProcedureWrite } from '../../src/lib/trendStore.ts';
import { GENERAL_ID, CLINIC_ID } from '../../src/lib/trendUsConfig.ts';

const write = process.argv.includes('--write');
const names: Record<string, string | null> = JSON.parse(readFileSync(new URL('./names.json', import.meta.url), 'utf8'));
const extra: { items: Array<{ en: string; name: string; major: string }> } = JSON.parse(readFileSync(new URL('./extra.json', import.meta.url), 'utf8'));
const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 1 }) : postgres({ max: 1, ssl: 'require' }); // 로컬은 PG* 환경변수

type Jp = { id: string; major: string; major_order: number; middle: string; name: string; kr: string; jp: string; en: string | null; hidden: boolean };
const jp = await sql.begin('read only', (tx) => tx<Jp[]>`select id, major, major_order, middle, name, kr, jp, en, hidden from trend_procedure where market = 'jp' and not hidden order by major_order, id`);

const rows: ProcedureWrite[] = [];
const skipped: string[] = [];
const seen = new Set<string>();
for (const p of jp) {
  const over = Object.prototype.hasOwnProperty.call(names, p.id) ? names[p.id] : undefined;
  if (over === null) { skipped.push(`${p.id} ${p.name}: names.json에서 뺌`); continue; }
  const en = (over ?? p.en ?? '').trim().toLowerCase();
  if (!en) { skipped.push(`${p.id} ${p.name}: 영어 이름 없음`); continue; }
  if (seen.has(en)) { skipped.push(`${p.id} ${p.name}: '${en}' 중복`); continue; }
  seen.add(en);
  rows.push({ id: `us-${p.id}`, market: 'us', major: p.major, majorOrder: p.major_order, middle: p.middle, name: p.name, kr: p.kr, jp: en, en, hidden: false });
}
for (const x of extra.items) {
  const en = x.en.trim().toLowerCase();
  if (seen.has(en)) { skipped.push(`extra ${x.name}: '${en}' 중복`); continue; }
  seen.add(en);
  rows.push({ id: `us-x-${en.replace(/[^a-z0-9]+/g, '-')}`, market: 'us', major: x.major, majorOrder: 99, middle: '', name: x.name, kr: x.name, jp: en, en, hidden: false });
}
const bundles: ProcedureWrite[] = [
  { id: GENERAL_ID, market: 'us', major: '기타', majorOrder: 100, middle: '', name: '한국 피부과 일반', kr: '한국 피부과 일반', jp: 'korea dermatology', en: 'korea dermatology', hidden: false },
  { id: CLINIC_ID, market: 'us', major: '기타', majorOrder: 100, middle: '', name: '한국 클리닉 이름', kr: '한국 클리닉 이름', jp: 'korea clinic', en: 'korea clinic', hidden: false },
];

console.log(`일본 행 ${jp.length}개 → 미국 시술 ${rows.length}개(+ 묶음 2개), 건너뜀 ${skipped.length}개`);
for (const s of skipped) console.log('  건너뜀', s);
console.log(rows.slice(0, 15).map((r) => `  ${r.id}\t${r.en}\t${r.name}\t${r.major}`).join('\n'), rows.length > 15 ? `\n  … ${rows.length - 15}개 더` : '');
if (write) {
  await sql.begin(async (tx) => { await upsertProcedures(tx as unknown as postgres.Sql, [...rows, ...bundles]); });
  console.log('썼어요:', rows.length + bundles.length);
} else console.log('미리 보기만 했어요. 쓰려면 --write');
await sql.end();
