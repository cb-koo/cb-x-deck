import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOverview, resolveWeek, type OverviewInput } from './campaignOverview.ts';
import { buildRecapMessage, recapNumbers, recapRows } from './campaignRecapSlack.ts';
import type { CampaignTaskItem, CampaignRow } from './campaignStore.ts';

let n = 0;
const task = (p: Partial<CampaignTaskItem>): CampaignTaskItem => ({
  id: `t${++n}`, campaignId: 'c', influencerHandle: null, type: 'post', draftId: null, targetTaskId: null, targetTweetUrl: null,
  postUrl: null, postedAt: null, postedSource: null, removedAt: null, removedReason: '', scheduledOn: null, visitOn: null, cost: null, note: '', otherKind: '', doneNote: '', guideMessage: '', guideMessageKo: null,
  proof: null, visitTime: null, scheduledTime: null, agreement: null, paymentMethodId: null, cancelledAt: null, cancelReason: null, cancelNote: '', cancelledDraftId: null, cancelledDraftTitle: null, settledElsewhereAt: null, settledElsewhereNote: '', settledElsewhereByName: null, costChangeCount: 0,
  createdAt: `2026-12-10T00:00:${String(n % 60).padStart(2, '0')}Z`, updatedAt: '', draftStatus: null, draftLabel: null, draftFirstLine: null,
  draftPreview: null, draftFirstImage: null, target: null,
  published: false, perf: null, replies: [], linkClicks: null, settlement: null, unseenSince: null, seenAfterRemovedAt: null, ...p,
});
const camp = (over: Partial<CampaignRow>): CampaignRow => ({
  id: 'c', clientId: null, clientName: null, name: '캠페인', nameEn: '', startsOn: '2026-12-14', endsOn: '2026-12-20',
  kind: null, note: '', createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z', closedAt: null, closedByName: null,
  taskCount: 0, progress: { planned: 0, posted: 0, assigned: 0, unassigned: 0 }, total: {}, influencerHandles: [], ...over,
});
const input = (c: Partial<CampaignRow>, tasks: CampaignTaskItem[]): OverviewInput =>
  ({ campaign: camp(c), tasks, points: [], visitPhases: {}, perfUpdatedAt: null });
// 결산은 월요일(12/21)을 '오늘'로 지난주(12/14 주)를 계산한다
const TODAY = '2026-12-21';
const week = resolveWeek('2026-12-14', TODAY);
const AT = new Date('2026-12-21T00:00:00Z');
const posted = (k: number) => Array.from({ length: k }, () => task({ postedAt: '2026-12-16' }));
const late = (k: number) => Array.from({ length: k }, () => task({ scheduledOn: '2026-12-18' }));
const undated = (k: number) => Array.from({ length: k }, () => task({}));
const carried = (k: number) => Array.from({ length: k }, () => task({ scheduledOn: '2026-12-23' }));

const o = buildOverview([
  input({ id: '1', clientId: 'A', clientName: '더스퀘어치과' }, [...posted(12), ...late(3)]),
  input({ id: '2', clientId: 'B', clientName: '잇프팅치과' }, [...posted(6), ...undated(2), ...carried(1)]),
  input({ id: '3', clientId: 'C', clientName: '바우스의원' }, posted(4)),
  input({ id: '4', clientId: 'D', clientName: '마인드' }, []),
], [], week, TODAY);

test('recapNumbers: 일요일까지 예정이던 미게시는 전부 지남, 미정과 이월은 따로', () => {
  const r = recapNumbers(o);
  assert.equal(r.planned, 28);
  assert.equal(r.posted, 22);
  assert.equal(r.overdue, 3);
  assert.deepEqual(r.overdueBy, [{ title: '더스퀘어치과', count: 3 }]);
  assert.equal(r.undated, 2);
  assert.deepEqual(r.undatedBy, [{ title: '잇프팅치과', count: 2 }]);
  assert.equal(r.carried, 1);
  assert.deepEqual(r.unset, ['마인드']);
});

test('결산 메시지: 제목, 요약, 변경 내역, 링크, 이미지, 안내', () => {
  const m = buildRecapMessage(o, AT, { pageUrl: 'https://x/campaigns/overview?week=2026-12-14', imageFileId: 'F1', changes: '📝 지난주 계획' });
  assert.deepEqual(m.blocks.map((b) => b.type), ['section', 'section', 'section', 'section', 'image', 'context']);
  const t = JSON.stringify(m.blocks);
  assert.match(t, /🧾 \*12월 3주차 캠페인 결산\*  12\/14~20\\n12\/21 \(월\) 09:00 기준 최종/);
  assert.match(t, /✅ 계획 대비 게시 완료  \*22 \/ 28건\* \(79%\)/);
  assert.match(t, /⏰ 예정일 지났는데 미게시  \*3건\*  더스퀘어치과 3건/);
  assert.match(t, /❔ 끝까지 예정일 미정  \*2건\*  잇프팅치과 2건/);
  assert.match(t, /➡️ 예정일이 이번 주 이후인 미게시  \*1건\*/);
  assert.match(t, /⚪ 작업 없이 끝난 캠페인  \*1개\*  마인드/);
  assert.match(t, /📝 지난주 계획/);
  assert.equal(m.text, '🧾 12월 3주차 캠페인 결산: 28건 중 22건 게시(79%), 예정일 지난 미게시 3건');
  assert.ok(!t.includes('·'));
});

test('결산 메시지: 이미지가 없으면 캠페인별 짧은 줄을 글로', () => {
  const m = buildRecapMessage(o, AT, { pageUrl: 'u', imageFileId: null, changes: null });
  assert.ok(!m.blocks.some((b) => b.type === 'image'));
  const t = JSON.stringify(m.blocks);
  assert.match(t, /\*캠페인별 결과\*/);
  assert.deepEqual(recapRows(o), [
    '• 바우스의원  4 / 4건 (100%)  완료',
    '• 더스퀘어치과  12 / 15건 (80%)  예정일 지남 3건',
    '• 잇프팅치과  6 / 9건 (67%)  미정 2건',
    '• 마인드  세팅 전',
  ]);
});

test('결산 메시지: 지난주 캠페인이 없으면 세 블록', () => {
  const empty = buildOverview([], [], week, TODAY);
  const m = buildRecapMessage(empty, AT, { pageUrl: 'u', imageFileId: null, changes: null });
  assert.equal(m.blocks.length, 3);
  assert.match(m.text, /지난주에 시작한 주차 캠페인이 없었어요/);
});
