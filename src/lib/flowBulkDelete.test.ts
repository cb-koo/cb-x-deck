import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planBulkDelete, bulkDeleteConfirmMessage, pruneSelection, bulkDeleteUrls, withoutPending, type BulkTask } from './flowBulkDelete.ts';

const t = (id: string, o: Partial<BulkTask> = {}): BulkTask => ({ id, draftId: null, sameVisitOf: null, ...o });

test('planBulkDelete skips reservation-linked visit tasks', () => {
  const p = planBulkDelete(new Set(['a', 'b']), [t('a', { reservation: 'waiting' }), t('b')]);
  assert.deepEqual(p.targets, [{ id: 'b', withSameVisit: false }]);
  assert.equal(p.skippedReservation, 1);
  assert.deepEqual(p.hiddenIds, ['b']);
});

test('planBulkDelete deletes linked same-visit tasks via the original', () => {
  const p = planBulkDelete(new Set(['o', 'c']), [t('o'), t('c', { sameVisitOf: 'o' })]);
  assert.deepEqual(p.targets, [{ id: 'o', withSameVisit: true }]);
  assert.deepEqual([...p.hiddenIds].sort(), ['c', 'o']);
  assert.equal(p.linkedCount, 0);
});

test('planBulkDelete counts unselected linked tasks', () => {
  const p = planBulkDelete(new Set(['o']), [t('o'), t('c', { sameVisitOf: 'o' })]);
  assert.equal(p.linkedCount, 1);
  assert.deepEqual([...p.hiddenIds].sort(), ['c', 'o']);
});

test('planBulkDelete keeps a lone linked task as a normal target', () => {
  const p = planBulkDelete(new Set(['c']), [t('o'), t('c', { sameVisitOf: 'o' })]);
  assert.deepEqual(p.targets, [{ id: 'c', withSameVisit: false }]);
  assert.deepEqual(p.hiddenIds, ['c']);
});

test('planBulkDelete keepsDraft when any target has a draft', () => {
  assert.equal(planBulkDelete(new Set(['a']), [t('a', { draftId: 'd1' })]).keepsDraft, true);
  assert.equal(planBulkDelete(new Set(['a']), [t('a')]).keepsDraft, false);
});

test('planBulkDelete ignores selected ids that no longer exist', () => {
  const p = planBulkDelete(new Set(['gone', 'a']), [t('a')]);
  assert.deepEqual(p.targets, [{ id: 'a', withSameVisit: false }]);
});

test('bulkDeleteConfirmMessage includes only applicable lines', () => {
  const plain = planBulkDelete(new Set(['a', 'b']), [t('a'), t('b')]);
  assert.equal(bulkDeleteConfirmMessage(plain), '고른 작업 2개를 삭제할까요?\n\n삭제 후 5초 안에는 되돌릴 수 있어요.');
  const rich = planBulkDelete(new Set(['o', 'r']), [t('o', { draftId: 'd' }), t('c', { sameVisitOf: 'o' }), t('r', { reservation: 'confirmed' })]);
  const m = bulkDeleteConfirmMessage(rich);
  assert.ok(m.startsWith('고른 작업 1개를 삭제할까요?'));
  assert.ok(m.includes('· 붙어 있던 원고는 남아요'));
  assert.ok(m.includes('· 추가 게시물 작업 1개도 함께 지워져요'));
  assert.ok(m.includes('· 방문 예약이 연결된 작업 1개는 빼고 지워요 — 행 메뉴에서 한 건씩 지워 주세요'));
  assert.ok(m.endsWith('삭제 후 5초 안에는 되돌릴 수 있어요.'));
});

test('pruneSelection drops ids not visible and returns same set when unchanged', () => {
  const s = new Set(['a', 'b']);
  assert.equal(pruneSelection(s, ['a', 'b', 'c']), s);
  assert.deepEqual([...pruneSelection(s, ['a'])], ['a']);
});

test('bulkDeleteUrls builds one DELETE url per target, never withReservation', () => {
  const urls = bulkDeleteUrls('c1', [{ id: 'a', withSameVisit: false }, { id: 'o', withSameVisit: true }]);
  assert.deepEqual(urls, ['/api/campaigns/c1/tasks/a', '/api/campaigns/c1/tasks/o?withSameVisit=1']);
  assert.ok(urls.every((u) => !u.includes('withReservation')));
});

test('withoutPending hides pending rows from a reload and keeps the array when nothing is pending', () => {
  const rows = [t('a'), t('b'), t('c')];
  assert.deepEqual(withoutPending(rows, new Set(['b'])).map((r) => r.id), ['a', 'c']);
  assert.equal(withoutPending(rows, new Set()), rows);
});
