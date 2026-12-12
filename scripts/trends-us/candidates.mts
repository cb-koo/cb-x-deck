// 미국 시술 보강 후보 뽑기(스펙 2026-12-12 '시술 목록') — 미국 시술 체인 사이트를 키워드 플래너 '사이트로 찾기'에 넣는다(읽기만).
// 월 5,000 이상이고 우리 영어 이름이 낱말로 들어 있지 않고 제품·near me가 아닌 검색어를 CSV로 쓴다. 같은 4년치 숫자는 한 줄만.
// 실행: node --import tsx --env-file=<운영 env 임시 파일> scripts/trends-us/candidates.mts <out.csv> laseraway.com skinspirit.com …
import { writeFileSync } from 'node:fs';
import postgres from 'postgres';
import { composioFromEnv, googleAdsFromEnv } from '../../src/lib/composio.ts';
import { parseKpRow } from '../../src/lib/trendCollect.ts';
import { US_TARGET } from '../../src/lib/trendUsConfig.ts';
import { ownerOfEn, koreaKind } from '../../src/lib/trendUsRules.ts';

const [out, ...sites] = process.argv.slice(2);
if (!out || !sites.length) { console.error('사용: candidates.mts <out.csv> <사이트> …'); process.exit(1); }
const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 1 }) : postgres({ max: 1, ssl: 'require' });
const names = (await sql.begin('read only', (tx) => tx<{ en: string }[]>`select en from trend_procedure where market in ('us', 'jp') and en <> ''`)).map((r) => r.en.toLowerCase());
await sql.end();
const c = composioFromEnv(); const g = googleAdsFromEnv();
const SKIP = /\b(near me|serum|cream|products?|reviews?|jobs?|coupon|groupon|stock|careers?)\b/i;
const seen = new Set<string>(); const rows: Array<[string, number, string]> = [];
for (const site of sites) {
  const d = await c.proxy<{ results?: unknown[] }>({ endpoint: `https://googleads.googleapis.com/v25/customers/${g.customerId}:generateKeywordIdeas`, method: 'POST', connectedAccountId: g.connectedAccountId,
    body: { geoTargetConstants: [`geoTargetConstants/${US_TARGET.geo}`], language: `languageConstants/${US_TARGET.lang}`, keywordPlanNetwork: 'GOOGLE_SEARCH', siteSeed: { site }, pageSize: 1000 } });
  for (const raw of d.results ?? []) {
    const r = parseKpRow(raw as never);
    if (!r.months) continue;
    const avg = Math.round(r.months.slice(-12).reduce((s, [, v]) => s + v, 0) / Math.min(12, r.months.length));
    const key = r.months.map(([, v]) => v).join(',');
    if (avg < 5000 || seen.has(key) || SKIP.test(r.text) || koreaKind(r.text) || ownerOfEn(r.text, names)) continue;
    seen.add(key); rows.push([r.text, avg, site]);
  }
  await new Promise((res) => setTimeout(res, 1600));
}
rows.sort((a, b) => b[1] - a[1]);
writeFileSync(out, 'keyword,monthly,site\n' + rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n');
console.log(rows.length, '줄 →', out);
