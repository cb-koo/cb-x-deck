import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstStatusSlotOfWeek, previousStatusSlot, slotLabel, summarizePlanChanges, changeCountText, planChangeText, type PlanEvent } from './planChanges.ts';

const kst = (s: string) => new Date(`${s}+09:00`);
const ev = (kind: PlanEvent['kind'], at: string, who: string | null, campaignId: string): PlanEvent =>
  ({ kind, at: kst(at).toISOString(), who, campaignId });
const TITLES: Record<string, string> = { m: '미모드림', s: '서울SY피부과', b: '백수약국', d: '더스퀘어치과', i: '잇프팅치과', v: '바우스의원', x: '마인드스킨클리닉' };
const title = (id: string) => TITLES[id] ?? id;

test('previousStatusSlot: 수 10:30 회차의 직전은 월 18:00', () => {
  assert.equal(previousStatusSlot(kst('2026-12-16T10:30:00')).toISOString(), kst('2026-12-14T18:00:00').toISOString());
});
test('previousStatusSlot: 월 18:00 회차의 직전은 지난 금 10:30, 목 → 수, 금 → 목', () => {
  assert.equal(previousStatusSlot(kst('2026-12-21T18:00:00')).toISOString(), kst('2026-12-18T10:30:00').toISOString());
  assert.equal(previousStatusSlot(kst('2026-12-17T10:30:00')).toISOString(), kst('2026-12-16T10:30:00').toISOString());
  assert.equal(previousStatusSlot(kst('2026-12-18T10:30:00')).toISOString(), kst('2026-12-17T10:30:00').toISOString());
});
test('previousStatusSlot: 예약이 몇 초 늦게 와도 지금 회차를 직전으로 잡지 않는다', () => {
  assert.equal(previousStatusSlot(kst('2026-12-16T10:30:40')).toISOString(), kst('2026-12-14T18:00:00').toISOString());
});
test('previousStatusSlot: 공휴일 회차(12/25 금)는 보내지 않았으니 건너뛴다', () => {
  // 12/28(월) 18:00의 직전 = 12/24(목) 10:30
  assert.equal(previousStatusSlot(kst('2026-12-28T18:00:00')).toISOString(), kst('2026-12-24T10:30:00').toISOString());
});
test('slotLabel', () => {
  assert.equal(slotLabel(kst('2026-12-18T10:30:00')), '12/18 (금) 10:30');
});

test('summarize: 같은 날 같은 사람은 한 줄, 캠페인은 많이 바뀐 순', () => {
  const events = [
    ...Array.from({ length: 2 }, () => ev('add', '2026-12-16T10:52:00', 'moeka aramaki', 's')),
    ...Array.from({ length: 5 }, () => ev('add', '2026-12-16T11:45:00', 'moeka aramaki', 'm')),
  ];
  const s = summarizePlanChanges(events, title);
  assert.equal(s.added, 7);
  assert.deepEqual(s.lines, ['12/16 moeka aramaki: 미모드림 +5, 서울SY피부과 +2']);
  assert.equal(changeCountText(s), '+7건');
  assert.equal(planChangeText('직전 알림 이후 계획 +7건', s), '📝 직전 알림 이후 계획 +7건\n• 12/16 moeka aramaki: 미모드림 +5, 서울SY피부과 +2');
});

test('summarize: 삭제는 −, 취소는 사람 대신 "진행 안 됨"으로 묶는다, 한 캠페인에 +와 −가 같이 있으면 둘 다', () => {
  const s = summarizePlanChanges([
    ev('add', '2026-12-17T16:36:00', '박구건', 'b'),
    ev('add', '2026-12-17T16:37:00', '박구건', 'b'),
    ev('delete', '2026-12-17T16:50:00', '박구건', 'b'),
    ev('cancel', '2026-12-17T18:00:00', null, 'd'),
  ], title);
  assert.deepEqual(s.lines, ['12/17 박구건: 백수약국 +2 −1', '12/17 진행 안 됨: 더스퀘어치과 −1']);
  assert.equal(s.removed, 2);
  assert.equal(changeCountText(s), '+2건, −2건');
});

test('summarize: 줄이 넘치면 4줄 + 외 N건(숨긴 줄의 작업 수)', () => {
  const s = summarizePlanChanges([
    ev('add', '2026-12-14T10:00:00', 'a', 'm'),
    ev('add', '2026-12-15T10:00:00', 'a', 'm'),
    ev('add', '2026-12-16T10:00:00', 'a', 'm'),
    ev('add', '2026-12-17T10:00:00', 'a', 'm'),
    ev('add', '2026-12-18T10:00:00', 'a', 'm'),
    ev('add', '2026-12-18T10:00:00', 'a', 's'),
    ev('add', '2026-12-19T10:00:00', 'b', 'm'),
  ], title);
  assert.equal(s.lines.length, 4);
  assert.equal(s.moreCount, 3);
  assert.match(planChangeText('h', s), /• 외 3건$/);
});

test('summarize: 상한+1줄까지는 다 보여준다("외 1줄"보다 그 줄이 낫다)', () => {
  const days = ['14', '15', '16', '17', '18'];
  const s = summarizePlanChanges(days.map((d) => ev('add', `2026-12-${d}T10:00:00`, 'a', 'm')), title);
  assert.equal(s.lines.length, 5);
  assert.equal(s.moreCount, 0);
});

test('summarize: 한 줄에 캠페인 4곳 넘으면 외 N곳으로 합친다', () => {
  const s = summarizePlanChanges(['m', 's', 'b', 'd', 'i', 'v'].map((c, k) =>
    ev('add', `2026-12-14T23:1${k}:00`, 'moeka aramaki', c)), title);
  assert.equal(s.lines.length, 1);
  assert.match(s.lines[0], /^12\/14 moeka aramaki: (.+ \+1, ){4}외 2곳 \+2$/);
});

test('summarize: 비어 있으면 변경 없음', () => {
  const s = summarizePlanChanges([], title);
  assert.equal(changeCountText(s), '변경 없음');
  assert.deepEqual(s.lines, []);
});

test('문구에 가운뎃점이 없다', () => {
  const s = summarizePlanChanges([ev('add', '2026-12-14T10:00:00', 'a', 'm'), ev('cancel', '2026-12-14T11:00:00', null, 's')], title);
  assert.ok(!planChangeText(`직전 알림(${slotLabel(kst('2026-12-18T10:30:00'))}) 이후 계획 ${changeCountText(s)}`, s).includes('·'));
});

test('firstStatusSlotOfWeek: 보통 월 18:00, 월요일이 공휴일이면 수 10:30', () => {
  assert.equal(firstStatusSlotOfWeek('2026-12-14').toISOString(), kst('2026-12-14T18:00:00').toISOString());
  assert.equal(firstStatusSlotOfWeek('2026-10-05').toISOString(), kst('2026-10-07T10:30:00').toISOString());   // 10/5 대체공휴일
});

test('summarize by person: 한 주를 사람별 한 줄, 날짜는 범위', () => {
  const s = summarizePlanChanges([
    ev('add', '2026-12-15T16:00:00', 'moeka aramaki', 'm'),
    ev('add', '2026-12-16T12:00:00', '박구건', 's'),
    ev('add', '2026-12-17T16:54:00', 'moeka aramaki', 'd'),
    ev('delete', '2026-12-18T11:00:00', 'moeka aramaki', 'd'),
    ev('cancel', '2026-12-18T12:00:00', null, 'b'),
  ], title, { by: 'person' });
  assert.deepEqual(s.lines, [
    'moeka aramaki (12/15~12/18): 더스퀘어치과 +1 −1, 미모드림 +1',
    '박구건 (12/16): 서울SY피부과 +1',
    '진행 안 됨 (12/18): 백수약국 −1',
  ]);
});
