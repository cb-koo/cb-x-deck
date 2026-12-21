import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayName, firstStatusSlotOfWeek, previousStatusSlot, slotLabel, summarizePlanChanges, planChangeText, type PlanEvent } from './planChanges.ts';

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
test('slotLabel: 요일과 시각만', () => {
  assert.equal(slotLabel(kst('2026-12-18T10:30:00')), '금 10:30');
});

test('displayName: 한글은 그대로, 영문은 표, 표에 없으면 첫 단어', () => {
  assert.equal(displayName('moeka aramaki'), '모에카');
  assert.equal(displayName('박구건'), '박구건');
  assert.equal(displayName('john smith'), 'john');
  assert.equal(displayName(null), '알 수 없음');
});

test('summarize: 쿠님 예시 그대로 — 추가(사람별, 캠페인별), 삭제(사람별), 취소(캠페인별)', () => {
  const events = [
    ...Array.from({ length: 5 }, () => ev('add', '2026-12-17T16:36:00', '박구건', 'b')),
    ev('add', '2026-12-17T14:26:00', '박구건', 's'),
    ...Array.from({ length: 5 }, () => ev('add', '2026-12-17T18:31:00', 'moeka aramaki', 'd')),
    ev('delete', '2026-12-17T18:43:00', 'moeka aramaki', 'd'),
    ev('cancel', '2026-12-17T14:26:00', null, 'b'),
    ev('cancel', '2026-12-17T16:04:00', null, 'b'),
    ev('cancel', '2026-12-17T18:31:00', null, 'd'),
    ev('cancel', '2026-12-17T23:19:00', null, 's'),
  ];
  const s = summarizePlanChanges(events, title);
  assert.deepEqual(s.lines, [
    '추가 11건: 박구건 6 (백수약국 5, 서울SY피부과 1) · 모에카 5 (더스퀘어치과 5)',
    '삭제 1건: 모에카 (더스퀘어치과 1)',
    '취소 4건: 백수약국 2, 더스퀘어치과 1, 서울SY피부과 1',
  ]);
  assert.equal(planChangeText('직전 알림(목 10:30)', '지금', 61, s),
    '📝 계획 변경: 직전 알림(목 10:30) 때 55건 → 지금 61건\n'
    + '• 추가 11건: 박구건 6 (백수약국 5, 서울SY피부과 1) · 모에카 5 (더스퀘어치과 5)\n'
    + '• 삭제 1건: 모에카 (더스퀘어치과 1)\n'
    + '• 취소 4건: 백수약국 2, 더스퀘어치과 1, 서울SY피부과 1');
});

test('summarize: 0건인 줄은 뺀다', () => {
  const s = summarizePlanChanges([ev('cancel', '2026-12-17T14:26:00', null, 'b')], title);
  assert.deepEqual(s.lines, ['취소 1건: 백수약국 1']);
});

test('summarize: 넘치면 외 N곳, 외 N명', () => {
  const s = summarizePlanChanges([
    ...['m', 's', 'b', 'd', 'i'].map((c) => ev('add', '2026-12-14T23:18:00', 'moeka aramaki', c)),
    ev('add', '2026-12-15T10:00:00', 'moeka aramaki', 'm'),
    ev('add', '2026-12-15T10:00:00', '가', 'm'), ev('add', '2026-12-15T10:00:00', '나', 'm'), ev('add', '2026-12-15T10:00:00', '다', 'm'),
    ...['m', 's', 'b', 'd', 'i', 'v', 'x'].map((c) => ev('cancel', '2026-12-16T10:00:00', null, c)),
  ], title);
  assert.equal(s.lines[0], '추가 9건: 모에카 6 (미모드림 2, 더스퀘어치과 1, 백수약국 1, 외 2곳) · 가 1 (미모드림 1) · 나 1 (미모드림 1) · 외 1명 1');
  assert.match(s.lines[1], /^취소 7건: (.+ 1, ){5}외 2곳$/);
});

test('planChangeText: 변경이 없으면 한 줄, 기준점은 음수가 되지 않는다', () => {
  assert.equal(planChangeText('직전 알림(목 10:30)', '지금', 66, summarizePlanChanges([], title)), '📝 계획 변경 없음: 직전 알림(목 10:30) 때와 같은 66건');
  const s = summarizePlanChanges([ev('add', '2026-12-14T10:00:00', 'a', 'm'), ev('add', '2026-12-14T10:00:00', 'a', 'm')], title);
  assert.match(planChangeText('첫 알림(월 18:00)', '결산', 1, s), /때 0건 → 결산 1건/);
});

test('firstStatusSlotOfWeek: 보통 월 18:00, 월요일이 공휴일이면 수 10:30', () => {
  assert.equal(firstStatusSlotOfWeek('2026-12-14').toISOString(), kst('2026-12-14T18:00:00').toISOString());
  assert.equal(firstStatusSlotOfWeek('2026-10-05').toISOString(), kst('2026-10-07T10:30:00').toISOString());   // 10/5 대체공휴일
});
