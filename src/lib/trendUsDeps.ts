// 미국 수집이 쓰는 바깥 연결(키워드 플래너 미국·주별, 구글 자동완성, 광고 계정 통화)을 운영 환경변수로 묶는다.
import { composioFromEnv, googleAdsFromEnv } from './composio.ts';
import { kpFromComposio } from './trendCollect.ts';
import { googleSuggest } from './googleSuggest.ts';
import { US_TARGET, stateTarget } from './trendUsConfig.ts';
import type { UsDeps } from './trendUsCollect.ts';

// 광고 단가의 단위 — 광고 계정 통화(예: KRW). 못 받으면 '' → 호출한 쪽이 지난 완성본 값으로 대신한다.
export async function adsCurrency(): Promise<string> {
  try {
    const c = composioFromEnv(); const g = googleAdsFromEnv();
    const d = await c.proxy<Array<{ results?: Array<{ customer?: { currencyCode?: string } }> }> | { results?: Array<{ customer?: { currencyCode?: string } }> }>({
      endpoint: `https://googleads.googleapis.com/v25/customers/${g.customerId}/googleAds:search`, method: 'POST', connectedAccountId: g.connectedAccountId,
      body: { query: 'SELECT customer.currency_code FROM customer LIMIT 1' } });
    const res = Array.isArray(d) ? d[0]?.results : d.results;
    return res?.[0]?.customer?.currencyCode ?? '';
  } catch { return ''; }
}

export async function usDepsFromEnv(): Promise<UsDeps> {
  return { kp: kpFromComposio(US_TARGET), kpState: (code) => kpFromComposio(stateTarget(code)), suggest: (q) => googleSuggest(q), currency: await adsCurrency() };
}
