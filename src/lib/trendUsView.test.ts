import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UsProcRow } from './trendUsBuild.ts';
import { heroLines, recentText, detailSentence, nameLabel, abroadLine, sortRows, visibleRows, parsePicked, pickedQuery, fmtVolume, fmtPct, fmtBid, changeCell, shareCell, movers, mapLabels } from './trendUsView.ts';

test('heroLines tells the change first', () => {
  const h = heroLines({ named: 15362, yearly: [5458, 8482, 11414, 15362], yoy: 0.346, times3y: 2.81, growthTop: [['botox', 0.398], ['skin booster', 0.207]], top5Share: 0.51,
    top5: ['botox', 'skin booster', 'lip filler', 'hair transplant', 'pdrn'] } as never);
  assert.equal(h.big, '월 1.5만회');   // 두 자리 표기(1만 이상은 '만')
  assert.equal(h.change, '1년 전보다 +35%');
  assert.deepEqual(h.lines, [['증가분', '61%가 botox, skin booster'], ['상위 5개', '51%']]);   // 3년 배수는 문장에 넣지 않는다(기준 해가 여행 회복기)
});
test('recentText and detailSentence describe a finished burst against last year', () => {
  assert.equal(recentText({ dir: 'up', now: 22467, prev: 14800 }), '최근 오름 +52%');
  assert.equal(recentText(null), null);
  const sb = [30,40,30,30,10,50,30,40,50,50,50,70,90,90,70,90,110,90,90,140,140,140,140,90,70,170,140,260,210,210,210,170,260,590,320,260,1300,1900,1300,1900,1900,1600,720,480,480,320,390,320];
  const row = { en: "skin booster", korea: 1062, korea3: 343, koreaSeries: sb, burst: [36, 41], koreaShare: 0.248, recentKr: null, artifact: null } as unknown as UsProcRow;
  const MONTHS_2022_12 = Array.from({ length: 48 }, (_, i) => `${2022 + Math.floor((i + 11) / 12)}-${String(((i + 11) % 12) + 1).padStart(2, '0')}`);
  assert.equal(detailSentence(row, MONTHS_2022_12), '한국행 급증(2025-12~2026-05) 뒤 작년 수준으로 돌아옴: 최근 3개월 월 340, 1년 전 390. 의존도 25%는 급증 기간 영향.');
  assert.equal(detailSentence({ ...row, burst: null, usVolume: 63292, usPrev: 17858, korea: 750, koreaPrev: 279 }, MONTHS_2022_12), null);   // pdrn: 둘 다 늘었다 — 숫자 줄로 충분
});
test('nameLabel puts English first and drops a same-name bracket', () => {
  assert.deepEqual(nameLabel('skin booster', '스킨부스터'), { main: 'skin booster', sub: '스킨부스터' });
  assert.deepEqual(nameLabel('pdrn', 'PDRN'), { main: 'pdrn', sub: null });
});
test('abroadLine names Korea and the next two countries, or nothing when empty', () => {
  assert.equal(abroadLine({ abroad: { korea: 12353, mexico: 1115, turkey: 660, thailand: 580, colombia: 312 } } as never),
    '한국 1.2만, 멕시코 1,100, 튀르키예 660, 태국 580');   // 스펙 '문구 원칙': 문장 대신 값 줄(라벨은 화면이 붙인다)
  assert.equal(abroadLine({ abroad: { korea: 0, mexico: 0, turkey: 0, thailand: 0, colombia: 0 } } as never), null);
});
test('sortRows keeps empty values at the bottom in both directions', () => {
  const rows = [{ id: 'a', koreaShare: null }, { id: 'b', koreaShare: 0.1 }, { id: 'c', koreaShare: 0.3 }] as never;
  assert.deepEqual(sortRows(rows, 'koreaShare', 'desc').map((r) => r.id), ['c', 'b', 'a']);
  assert.deepEqual(sortRows(rows, 'koreaShare', 'asc').map((r) => r.id), ['b', 'c', 'a']);
});
test('visibleRows: picked overrides the shown cut', () => {
  const rows = [{ id: 'a', shown: true, category: '리프팅' }, { id: 'b', shown: false, category: '리프팅' }] as never;
  assert.deepEqual(visibleRows(rows, { category: null, picked: null, showAll: false }).map((r) => r.id), ['a']);
  assert.deepEqual(visibleRows(rows, { category: null, picked: new Set(['b']), showAll: false }).map((r) => r.id), ['b']);
});
test('picked ids round-trip through the address', () => {
  assert.deepEqual([...parsePicked('?market=us&' + pickedQuery(new Set(['us-p1', 'us-p2'])))!], ['us-p1', 'us-p2']);
  assert.equal(parsePicked('?market=us'), null);
});
test('formatters', () => {
  assert.equal(fmtVolume(177417), '18만'); assert.equal(fmtVolume(62250), '6.2만'); assert.equal(fmtVolume(4294), '4,300'); assert.equal(fmtVolume(357), '360'); assert.equal(fmtVolume(null), '—');
  assert.equal(fmtPct(0.248), '25%'); assert.equal(fmtPct(0.0242), '2.4%'); assert.equal(fmtPct(0.0015), '0.15%'); assert.equal(fmtPct(null), '—');
  assert.equal(fmtBid({ low: 1500, high: 6200 }, 'KRW'), '1,500~6,200원'); assert.equal(fmtBid(null, 'KRW'), '—');
});

test('changeCell hides one-bucket wobble and tiny changes', () => {
  assert.equal(changeCell(29, 20), '변화 없음');          // 직전 100 미만, 10 이하 — 구간 한 칸
  assert.equal(changeCell(53125, 53333), '변화 없음');    // 2% 미만
  assert.equal(changeCell(63292, 17858), '+4.5만 (3.5배)');
});
test('shareCell adds the recent share after a finished burst and blanks artifacts', () => {
  const sb = { koreaShare: 0.248, burst: [36, 41], shareSeries: [...new Array(47).fill(0.2), 0.092], artifact: null } as never;
  assert.deepEqual(shareCell(sb), { text: '25%', recent: '9.2%', tip: null });
  assert.deepEqual(shareCell({ koreaShare: 0.002, burst: null, shareSeries: [], artifact: 26 } as never).text, '—');
  assert.deepEqual(shareCell({ koreaShare: 0.024, burst: null, shareSeries: [], artifact: null } as never), { text: '2.4%', recent: null, tip: null });
});
test('movers rank by added searches and skip artifacts and non-derm rows', () => {
  const R = (en: string, us: number, prev: number, artifact: number | null = null, derm = true) => ({ en, usVolume: us, usPrev: prev, artifact, derm, usSeries: [...new Array(36).fill(prev), ...new Array(12).fill(us)] }) as never;
  const m = movers([R('a', 63000, 18000), R('b', 210000, 190000), R('c', 300000, 33000, 26), R('d', 100, 200), R('iv therapy', 90000, 10000, null, false)], 2);
  assert.deepEqual(m.gain.map((r) => r.en), ['a', 'b']);
  assert.deepEqual(m.loss.map((r) => r.en), ['d']);
  assert.deepEqual(m.emerging.map((r) => r.en), ['a']);
});
test('mapLabels picks the top Korea rows and the extremes', () => {
  const rows = [{ en: 'botox', korea: 4300, koreaShare: 0.024, usVolume: 177000, shown: true }, { en: 'skin booster', korea: 1100, koreaShare: 0.25, usVolume: 4300, shown: true },
    { en: 'microneedling', korea: 570, koreaShare: 0.003, usVolume: 210000, shown: true }, { en: 'aqua peel', korea: 90, koreaShare: 0.15, usVolume: 600, shown: true }] as never;
  assert.deepEqual([...mapLabels(rows, 1)].sort(), ['botox', 'microneedling', 'skin booster']);
});
