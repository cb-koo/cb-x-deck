// 미국 검색 트렌드 설정(스펙 2026-12-12) — 조회 조건, 조합 틀, 씨앗 검색어, 묶음 id, 기준값을 한곳에 둔다.
// 일본판 설정(trendCollect.ts의 MODS·KOREA)과 섞지 않는다.
import states from './usStates.json' with { type: 'json' };

export const US_TARGET = { geo: '2840', lang: '1000' } as const; // 미국, 영어

export const STATES: ReadonlyArray<{ code: string; name: string; geo: string }> = states;
export function stateTarget(code: string): { geo: string; lang: string } {
  const s = STATES.find((x) => x.code === code);
  if (!s) throw new Error(`모르는 주 코드: ${code}`);
  return { geo: s.geo, lang: US_TARGET.lang };
}

// 미국 크기: 이름과 가격 검색
export const sizeCombos = (x: string) => [x, `${x} cost`, `${x} price`];
// 한국 조합: 어순 양쪽(키워드 플래너가 'korean X'와 'X korea'를 합쳐 준다 — 그래서 한국행은 최대값)
export const koreaCombos = (x: string) => [
  `${x} korea`, `${x} in korea`, `korea ${x}`, `${x} seoul`, `${x} in seoul`, `${x} gangnam`,
  `${x} korea price`, `${x} korea cost`, `${x} korea reddit`,
];
// 다른 나라: 표에 보이는 시술만(요약의 해외 한 줄)
export const ABROAD = ['mexico', 'turkey', 'thailand', 'colombia'] as const;
export const abroadCombos = (x: string) => ABROAD.flatMap((c) => [`${x} in ${c}`, `${x} ${c}`]);

// 한국 피부과 일반(시술 이름 없는 한국행 검색)의 연관 검색어 씨앗
export const GENERAL_SEEDS = ['korea dermatology', 'seoul skin clinic', 'korea skin clinic', 'gangnam dermatology', 'skin treatment in korea', 'facials in korea', 'korea skin care clinic', 'laser treatment in korea'];
// 새 한국행 검색어 찾기: 이 씨앗 × (빈칸, ' a'~' z')를 구글 자동완성에 묻는다(12/12 시험 405회)
export const DISCOVER_SEEDS = ['korean facial', 'facial in korea', 'skin treatment in korea', 'korean skin treatment', 'korean laser', 'korean injection', 'korean skin booster', 'korea dermatology', 'seoul skin clinic', 'in korea skin', 'korean glass skin', 'k beauty treatment', 'skin clinic seoul', 'korea botox', 'korean face'];

// 목록에 없는 미국 시술 찾기: 분류마다 영어 씨앗 하나 + 미국 시술 체인 사이트(사이트로 찾기)
export const US_DISCOVER_SEEDS = ['skin tightening treatment', 'botox', 'dermal fillers', 'skin booster', 'pigmentation laser', 'acne scar treatment', 'chemical peel', 'anti aging injections', 'body contouring', 'laser hair removal', 'dermatology treatment', 'skin rejuvenation'];
export const US_DISCOVER_SITES = ['laseraway.com', 'skinspirit.com', 'idealimage.com'];

export const GENERAL_ID = 'us-korea-general';
export const CLINIC_ID = 'us-korea-clinics';

export const SHOW_MIN = 50;          // 한국행 월 이 값 이상인 시술만 한국행 표·지도에
export const STATE_KEYWORDS = 30;    // 주별로 물을 한국행 상위 검색어 수
export const DISCOVER_MIN = 20;      // 새로 찾은 한국행 검색어를 저장할 최소 월 검색
export const US_DISCOVER_MIN = 1000; // 목록에 없는 미국 시술 후보의 최소 월 검색
// '새로 뜸'(12개월 대 직전 12개월): 크기, 증가, 배수를 모두 넘어야 한다
export const EMERGE = { us: { now: 1000, gain: 1000, ratio: 1.5 }, kr: { now: 50, gain: 50, ratio: 2 } } as const;
// '최근 오름/내림'(최근 3개월 대 1년 전 같은 3개월)의 크기 문턱
export const RECENT_MIN = { us: 1000, kr: 50 } as const;

// 상세 차트의 사건 점선 — 사람이 관리한다. 원인을 말하지 않고 '그때 이런 일이 있었다'만.
export const TREND_EVENTS: ReadonlyArray<{ month: string; label: string; source: string; unconfirmed?: boolean }> = [
  { month: '2023-04', label: '미국인 전자여행허가 면제', source: 'https://www.fragomen.com/insights/south-korea-visit-korea-year-temporarily-exempts-22-countries-from-k-eta.html' },
  { month: '2026-01', label: '외국인 미용 시술 부가세 환급 종료', source: 'https://www.koreaherald.com/article/10947687', unconfirmed: true },
];
