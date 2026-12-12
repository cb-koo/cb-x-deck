// 미국 주 51개(DC 포함)의 키워드 플래너 지역 id를 받아 src/lib/usStates.json에 쓴다(읽기만 하는 조회).
// id를 손으로 적지 않는다 — 시험 때 추측한 id 하나가 다른 주였다(스펙 2026-12-12).
// 실행: node --import tsx --env-file=<운영 env 임시 파일> scripts/trends-us/fetch_states.mts
import { writeFileSync } from 'node:fs';
import { composioFromEnv, googleAdsFromEnv } from '../../src/lib/composio.ts';

const NAMES: Array<[string, string]> = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'],
  ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'],
  ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'],
  ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'],
  ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'],
  ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'],
];
type Suggest = { geoTargetConstant?: { resourceName?: string; name?: string; countryCode?: string; targetType?: string; canonicalName?: string } };
const c = composioFromEnv();
const g = googleAdsFromEnv();
void g;
const out: Array<{ code: string; name: string; geo: string }> = [];
for (const [code, name] of NAMES) {
  const d = await c.proxy<{ geoTargetConstantSuggestions?: Suggest[] }>({ endpoint: 'https://googleads.googleapis.com/v25/geoTargetConstants:suggest', method: 'POST', connectedAccountId: g.connectedAccountId,
    body: { locale: 'en', countryCode: 'US', locationNames: { names: [name] } } });
  const hit = (d.geoTargetConstantSuggestions ?? []).map((s) => s.geoTargetConstant).find((t) => t && t.countryCode === 'US' && t.name === name
    && (t.targetType === 'State' || (code === 'DC' && (t.targetType === 'Federal District' || t.targetType === 'District' || t.targetType === 'Territory'))));
  if (!hit?.resourceName) throw new Error(`못 찾음: ${name}`);
  out.push({ code, name, geo: hit.resourceName.split('/')[1] });
  await new Promise((r) => setTimeout(r, 300));
}
writeFileSync(new URL('../../src/lib/usStates.json', import.meta.url), JSON.stringify(out, null, 1) + '\n');
console.log(out.length, out.find((s) => s.code === 'CA'));
