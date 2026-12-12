import { test } from 'node:test';
import assert from 'node:assert/strict';
import { koreaKind, askOf, isCost, ownerOfEn, countsAsProcedure, dedupeExact, yoy, recentChange, burstRange, seasonIndex, seasonByYear, steadyMonths, yearlyAvgs, share3, isEmerging, artifactAt, changeText, abroadCountry, isNonDerm } from './trendUsRules.ts';

test('koreaKind sorts real keywords', () => {
  assert.equal(koreaKind('botox in korea'), 'koreaBound');
  assert.equal(koreaKind('korean botox'), 'koreaBound');           // 키워드 플래너가 한 숫자로 줘서 가를 수 없다 — 최대값에 포함
  assert.equal(koreaKind('botox korea price'), 'koreaBound');
  assert.equal(koreaKind('ppeum clinic seoul'), 'koreaBound');
  assert.equal(koreaKind('korean dermatology near me'), 'usLocal');
  assert.equal(koreaKind('korean speaking dermatologist'), 'usLocal');
  assert.equal(koreaKind('korean skin clinic los angeles'), 'usLocal');
  assert.equal(koreaKind('rejuran mask korea'), 'product');
  assert.equal(koreaKind('botox made in korea'), 'product');
  assert.equal(koreaKind('best whitening cream in south korea'), 'product');
  assert.equal(koreaKind('korea rhinoplasty'), 'nonDerm');
  assert.equal(koreaKind('korea plastic surgery'), 'nonDerm');
  assert.equal(koreaKind('mounjaro korea'), 'nonDerm');            // 체중 감량 약
  assert.equal(koreaKind('korean facial'), 'koreanStyle');          // 일반 낱말 + korean, 지명 없음 — 미국 안 한국식 시술
  assert.equal(koreaKind('korean glass skin facial'), 'koreanStyle');
  assert.equal(koreaKind('facials in korea'), 'koreaBound');        // 지명이 있으면 한국행
  assert.equal(koreaKind('glutathione injection in korea'), 'koreaBound');
  assert.equal(koreaKind('botox near me'), null);
  assert.equal(koreaKind('koreatown skin care'), null);            // 낱말 경계 — koreatown은 한국 관련 말이 아니다
});
test('askOf groups what people add to a Korea search', () => {
  assert.equal(askOf('botox in korea price'), 'price');
  assert.equal(askOf('how much is botox in korea'), 'price');
  assert.equal(askOf('botox in korea reddit'), 'trust');
  assert.equal(askOf('is botox in korea safe'), 'trust');
  assert.equal(askOf('best skin clinic in seoul'), 'where');
  assert.equal(askOf('botox in korea'), null);
});
test('isCost uses word boundaries', () => {
  assert.equal(isCost('botox cost'), true);
  assert.equal(isCost('botox price'), true);
  assert.equal(isCost('botox costco'), false);
});
test('ownerOfEn picks the longest whole-word name', () => {
  const names = ['botox', 'skin botox', 'ipl', 'prp'];
  assert.equal(ownerOfEn('skin botox korea', names), 'skin botox');
  assert.equal(ownerOfEn('botox korea', names), 'botox');
  assert.equal(ownerOfEn('triple lipid restore', names), null);     // 'ipl'이 낱말 속에 있어도 걸리지 않는다
});
test('homonym names only count with treatment context', () => {
  assert.equal(countsAsProcedure('potenza tires', 'potenza'), false);
  assert.equal(countsAsProcedure('potenza microneedling', 'potenza'), true);
  assert.equal(countsAsProcedure('potenza', 'potenza'), false);
  assert.equal(countsAsProcedure('botox', 'botox'), true);
});
test('dedupeExact drops same-series rows even when small', () => {
  const s = new Array(48).fill(20);
  assert.equal(dedupeExact([{ t: 'skin botox korea', series: s }, { t: 'korea skin botox', series: [...s] }, { t: 'x', series: new Array(48).fill(10) }]).length, 2);
});
test('yoy compares last 12 months with the 12 before', () => {
  assert.equal(yoy([...new Array(24).fill(0), ...new Array(12).fill(100), ...new Array(12).fill(121)]), 0.21);
  assert.equal(yoy([...new Array(36).fill(0), ...new Array(12).fill(5)]), null);
  assert.equal(yoy(null), null);
});
test('recent flags and bursts (skin booster 12/12 series)', () => {
  const sb = [30,40,30,30,10,50,30,40,50,50,50,70,90,90,70,90,110,90,90,140,140,140,140,90,70,170,140,260,210,210,210,170,260,590,320,260,1300,1900,1300,1900,1900,1600,720,480,480,320,390,320];
  assert.equal(recentChange(sb, 50), null);           // 최근 3개월 343 대 1년 전 같은 3개월 390 — 급증 구간은 1년 비교에 안 섞인다
  assert.deepEqual(burstRange(sb), [36, 41]);         // 2025-12 ~ 2026-05
  const lhr = [...new Array(33).fill(15000), 12100, 12100, 12100, ...new Array(9).fill(16000), 28600, 28600, 28500];
  assert.deepEqual(recentChange(lhr, 1000), { dir: 'up', now: 28567, prev: 12100 });   // brazilian laser hair removal 모양
  const winter = Array.from({ length: 48 }, (_, i) => ((i + 11) % 12) >= 8 ? 80 : 110);  // 9~12월이 낮은 계절
  assert.equal(recentChange(winter, 50), null);       // 비수기를 '내림'으로 잡지 않는다
  assert.deepEqual(seasonIndex(winter).slice(8), seasonIndex(winter).slice(8).map(() => seasonIndex(winter)[8]));
  assert.deepEqual(steadyMonths(seasonByYear(winter)).down, [9, 10, 11, 12]);
  assert.deepEqual(yearlyAvgs([...new Array(12).fill(1), ...new Array(12).fill(2), ...new Array(12).fill(3), ...new Array(12).fill(4)]), [1, 2, 3, 4]);
});
test('share3 and isEmerging', () => {
  const s = share3([0, 0, 30, 30, 30], [100, 100, 100, 100, 0]);
  assert.deepEqual(s, [null, null, 0.1, 0.2, 0.45]);
  const KR = { now: 50, gain: 50, ratio: 2 };
  assert.equal(isEmerging([...new Array(24).fill(35), ...new Array(12).fill(46), ...new Array(12).fill(357)], KR), true);   // glutathione injection in korea
  assert.equal(isEmerging([...new Array(36).fill(11), ...new Array(12).fill(24)], KR), false);                          // mirajet: 2.2배지만 월 24
  assert.equal(isEmerging([...new Array(24).fill(27), ...new Array(12).fill(190), ...new Array(12).fill(108)], KR), false); // korean exosome: 3년 전보다 크지만 1년 새 줄었다
  assert.equal(isEmerging(new Array(48).fill(600), KR), false);
});
test('artifactAt separates a re-grouping jump from a real launch', () => {
  const hair = [...new Array(26).fill(33100), 135000, 368000, 301000, 368000, 301000, 368000, 368000, ...new Array(15).fill(301000)];
  assert.equal(artifactAt(hair, [new Array(48).fill(4000), new Array(48).fill(465)]), 26);           // near me·cost는 그대로 — 측정 변화
  const xerf = [...new Array(32).fill(170), ...new Array(16).fill(27100)];
  assert.equal(artifactAt(xerf, [[...new Array(32).fill(0), ...new Array(16).fill(700)]]), null);    // near me도 같이 뛰었다 — 실제 출시
  assert.equal(artifactAt(new Array(48).fill(1000), []), null);
});
test('changeText puts the count first', () => {
  assert.equal(changeText(63292, 17858), '+4.5만 (3.5배)');
  assert.equal(changeText(210750, 189750), '+2.1만 (+11%)');
  assert.equal(changeText(205500, 254917), '−4.9만 (−19%)');
});
test('abroadCountry', () => {
  assert.equal(abroadCountry('botox in mexico'), 'mexico');
  assert.equal(abroadCountry('hair transplant turkey'), 'turkey');
  assert.equal(abroadCountry('botox'), null);
});
test('injectable look-alikes of surgery stay in dermatology', () => {
  assert.equal(isNonDerm('liquid rhinoplasty'), false);
  assert.equal(isNonDerm('non surgical facelift'), false);
  assert.equal(isNonDerm('liquid facelift korea'), false);
  assert.equal(isNonDerm('rhinoplasty korea'), true);
  assert.equal(koreaKind('liquid rhinoplasty korea'), 'koreaBound');
});
