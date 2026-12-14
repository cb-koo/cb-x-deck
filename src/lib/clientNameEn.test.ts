import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkClientNameEn } from './clientNameEn.ts';
import { suggestCampaignCode } from './campaignJudgment.ts';

test('영문 이름 — 비었거나 공백뿐이면 거절', () => {
  for (const raw of ['', '   ', undefined, null, 3]) assert.equal(checkClientNameEn(raw).ok, false);
});

test('영문 이름 — 영어·숫자 밖의 글자는 거절, 기호만 있어도 거절', () => {
  for (const raw of ['잇프팅', 'itfting치과', 'a/b', '---', '._']) assert.equal(checkClientNameEn(raw).ok, false);
});

test('영문 이름 — 앞뒤 공백을 지우고 통과', () => {
  assert.deepEqual(checkClientNameEn('  itfting '), { ok: true, value: 'itfting' });
  assert.deepEqual(checkClientNameEn('The Square'), { ok: true, value: 'The Square' });
});

test('통과한 영문 이름은 캠페인 코드에 클라이언트 이름이 들어간다', () => {
  for (const raw of ['itfting', 'The Square', 'velyb.clinic', 'a_b-c']) {
    const r = checkClientNameEn(raw);
    assert.ok(r.ok);
    assert.notEqual(suggestCampaignCode(r.value, '2026-12-14'), '20261214', raw);
  }
});
