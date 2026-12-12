import { test } from 'node:test';
import assert from 'node:assert/strict';
import { koreaCombos, sizeCombos, abroadCombos, STATES, stateTarget, US_TARGET } from './trendUsConfig.ts';

test('koreaCombos asks both word orders and never repeats', () => {
  assert.deepEqual(koreaCombos('botox'), ['botox korea', 'botox in korea', 'korea botox', 'botox seoul', 'botox in seoul', 'botox gangnam', 'botox korea price', 'botox korea cost', 'botox korea reddit']);
});

test('sizeCombos and abroadCombos', () => {
  assert.deepEqual(sizeCombos('botox'), ['botox', 'botox cost', 'botox price']);
  assert.deepEqual(abroadCombos('botox'), ['botox in mexico', 'botox mexico', 'botox in turkey', 'botox turkey', 'botox in thailand', 'botox thailand', 'botox in colombia', 'botox colombia']);
});

test('usStates has 51 entries and California is 21137', () => {
  assert.equal(STATES.length, 51);
  assert.equal(STATES.find((s) => s.code === 'CA')!.geo, '21137');
  assert.equal(new Set(STATES.map((s) => s.geo)).size, 51);
});

test('stateTarget uses the state geo and English', () => {
  assert.deepEqual(stateTarget('CA'), { geo: '21137', lang: US_TARGET.lang });
  assert.throws(() => stateTarget('ZZ'));
});
