import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getSql } from './db.ts';
import { createClient } from './clientStore.ts';
import { createCampaign, deleteCampaign } from './campaignStore.ts';
import { createTasks, deleteTask, createSameVisitTask, undoSameVisitTask } from './campaignTaskStore.ts';
import {
  getSharedMemo, saveSharedMemoText, addSharedMemoImage, deleteSharedMemoImage, getSharedMemoImage, listSharedMemoHistory,
  withSharedMemoFileCleanup, sharedMemoPathsOfTasks, sharedMemoPathsOfCampaign, toScreenMemo,
} from './sharedMemoStore.ts';
import type { SharedMemoFiles } from './sharedMemoFiles.ts';
import type { MemoActor } from './sharedMemo.ts';

// 공용 메모(094) 저장소 — 판 번호 규칙·이미지 5장·이력·작업/캠페인 삭제 때 정리. 저장소(Storage)는 가짜(메모리)로 돈다.
const sql = getSql();
const P = 'tsms' + process.pid;
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
const xdeck: MemoActor = { product: 'x-deck', id: null, name: P + '김' };
const settle: MemoActor = { product: 'settlement', id: 'p-1', name: '홍길동' };

function fakeFiles(): SharedMemoFiles & { store: Map<string, Uint8Array>; removed: string[] } {
  const store = new Map<string, Uint8Array>();
  const removed: string[] = [];
  return {
    store, removed,
    async upload(path, bytes) { store.set(path, bytes); },
    async remove(paths) { for (const p of paths) { store.delete(p); removed.push(p); } },
    async download(path) { const b = store.get(path); return b ? { body: new Blob([Buffer.from(b)]), contentType: 'image/png' } : null; },
    async sign(paths) { return new Map(paths.map((p) => [p, `https://signed.example/${p}?t=1`])); },
  };
}

after(async () => {
  await sql`delete from task_shared_memo_history where by_name like ${P + '%'} or task_id in (select id from campaign_task where campaign_id in (select id from campaign where name like ${P + '%'}))`;
  await sql`delete from campaign_task where campaign_id in (select id from campaign where name like ${P + '%'})`;
  await sql`delete from campaign where name like ${P + '%'}`;
  await sql`delete from client where name like ${P + '%'}`;
  await sql.end();
});

const baseInput = { targetTaskId: null, targetTweetUrl: null, draftId: null, scheduledOn: null, visitOn: null, note: '', createdBy: null };
let n = 0;
async function mkTask(opts: { handle?: string | null; type?: 'post' | 'visit' } = {}) {
  n += 1;
  const c = await createClient(sql, `${P}클라${n}`);
  const camp = await createCampaign(sql, { clientId: c.id, clientName: c.name, name: `${P}캠${n}`, nameEn: `${P}-c${n}`, startsOn: '2026-12-01', endsOn: '2026-12-31', kind: null, note: '', createdBy: null });
  const handle = opts.handle === undefined ? `${P}_inf${n}` : opts.handle;
  const [t] = await createTasks(sql, camp.id, { ...baseInput, type: opts.type ?? 'post', items: handle ? [{ handle, cost: null }] : [] });
  return { task: t, campaign: camp };
}

test('아직 안 쓴 메모 — 판 0·빈 글·작성자 없음·이미지 없음(행이 없어도 같은 모양)', async () => {
  const { task } = await mkTask();
  const m = await getSharedMemo(sql, task.id);
  assert.deepEqual(m, { taskId: task.id, memoVersion: 0, text: '', updatedAt: null, updatedBy: null, images: [] });
});

test('글 저장 — 판이 맞으면 +1, 옛 판이면 충돌(최신 메모를 돌려줌), 같은 글 재전송은 판과 상관없이 그대로 성공', async () => {
  const { task } = await mkTask();
  const a = await saveSharedMemoText(sql, task.id, { baseMemoVersion: 0, text: '첫 글', actor: xdeck });
  assert.ok(typeof a !== 'string' && a.kind === 'saved');
  if (typeof a === 'string') return;
  assert.equal(a.memo.memoVersion, 1);
  assert.equal(a.memo.text, '첫 글');
  assert.deepEqual(a.memo.updatedBy, xdeck);
  assert.ok(a.memo.updatedAt);
  // 정산이 판 1로 고친다
  const b = await saveSharedMemoText(sql, task.id, { baseMemoVersion: 1, text: '정산이 고침', actor: settle });
  assert.ok(typeof b !== 'string' && b.kind === 'saved' && b.memo.memoVersion === 2);
  // 우리가 옛 판(1)으로 저장 → 충돌, 최신(정산이 쓴 글)을 돌려준다
  const c = await saveSharedMemoText(sql, task.id, { baseMemoVersion: 1, text: '내가 쓴 글', actor: xdeck });
  assert.ok(typeof c !== 'string' && c.kind === 'conflict');
  if (typeof c === 'string') return;
  assert.equal(c.memo.text, '정산이 고침');
  assert.equal(c.memo.memoVersion, 2);
  assert.equal(c.memo.updatedBy?.product, 'settlement');
  // 정산 재시도(같은 글, 옛 판) → 바뀐 것 없이 성공
  const d = await saveSharedMemoText(sql, task.id, { baseMemoVersion: 1, text: '정산이 고침', actor: settle });
  assert.ok(typeof d !== 'string' && d.kind === 'unchanged' && d.memo.memoVersion === 2);
  // 빈 글로 지우기도 판 +1
  const e = await saveSharedMemoText(sql, task.id, { baseMemoVersion: 2, text: '', actor: xdeck });
  assert.ok(typeof e !== 'string' && e.kind === 'saved' && e.memo.memoVersion === 3 && e.memo.text === '');
  // 이력 — 글 저장만 3건(충돌·재전송은 남기지 않는다), 이전 판의 글을 되찾을 수 있다
  const h = await listSharedMemoHistory(sql, task.id);
  assert.deepEqual(h.map((x) => [x.kind, x.memoVersion, x.text, x.by.product]), [
    ['text', 1, '첫 글', 'x-deck'], ['text', 2, '정산이 고침', 'settlement'], ['text', 3, '', 'x-deck'],
  ]);
});

test('같은 판으로 동시에 저장하면 하나만 이긴다(나머지는 충돌)', async () => {
  const { task } = await mkTask();
  const rs = await Promise.all([1, 2, 3, 4].map((i) => saveSharedMemoText(sql, task.id, { baseMemoVersion: 0, text: `글${i}`, actor: xdeck })));
  const kinds = rs.map((r) => (typeof r === 'string' ? r : r.kind)).sort();
  assert.deepEqual(kinds, ['conflict', 'conflict', 'conflict', 'saved']);
  assert.equal((await getSharedMemo(sql, task.id)).memoVersion, 1);
});

test('배정 전 작업 — 우리 화면 경로(requireAssigned)는 쓰지 못한다, 없는 작업은 task-not-found', async () => {
  const { task } = await mkTask({ handle: null });
  assert.equal(await saveSharedMemoText(sql, task.id, { baseMemoVersion: 0, text: 'a', actor: xdeck, requireAssigned: true }), 'not-assigned');
  const files = fakeFiles();
  assert.equal(await addSharedMemoImage(sql, task.id, { contentType: 'image/png', bytes: PNG, actor: xdeck, requireAssigned: true }, files), 'not-assigned');
  assert.equal(files.store.size, 0);   // 사전 확인에서 끊겨 올리지도 않았다
  assert.equal(await saveSharedMemoText(sql, '00000000-0000-0000-0000-000000000000', { baseMemoVersion: 0, text: 'a', actor: settle }), 'task-not-found');
  assert.equal(await saveSharedMemoText(sql, 'not-a-uuid', { baseMemoVersion: 0, text: 'a', actor: settle }), 'task-not-found');
});

test('이미지 — 5장까지, 판 번호는 그대로·마지막 수정은 갱신, 지우면 파일도 지운다, 다른 작업의 이미지 id는 못 쓴다', async () => {
  const { task } = await mkTask();
  const other = await mkTask();
  const files = fakeFiles();
  await saveSharedMemoText(sql, task.id, { baseMemoVersion: 0, text: '글', actor: xdeck });
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await addSharedMemoImage(sql, task.id, { contentType: 'image/png', bytes: PNG, actor: i === 4 ? settle : xdeck }, files);
    assert.ok(typeof r !== 'string' && r.kind === 'added');
    if (typeof r !== 'string') ids.push(r.image.id);
  }
  assert.equal(files.store.size, 5);
  const m = await getSharedMemo(sql, task.id);
  assert.equal(m.images.length, 5);
  assert.equal(m.memoVersion, 1);                  // 이미지는 판 번호를 올리지 않는다(31 §4)
  assert.equal(m.updatedBy?.product, 'settlement'); // 마지막 변경은 정산의 이미지
  assert.match(m.images[0].path, new RegExp(`^task/${task.id}/[0-9a-f-]{36}\\.png$`));
  // 6장째 → limit, 저장소에는 아무것도 남지 않는다(사전 확인에서 끊김)
  assert.equal(await addSharedMemoImage(sql, task.id, { contentType: 'image/png', bytes: PNG, actor: xdeck }, files), 'limit');
  assert.equal(files.store.size, 5);
  // 이미지가 판 번호를 올리지 않으므로, 이미지를 올린 뒤에도 판 1로 글을 저장할 수 있다(31 §4의 구멍이 없다)
  const s = await saveSharedMemoText(sql, task.id, { baseMemoVersion: 1, text: '글2', actor: xdeck });
  assert.ok(typeof s !== 'string' && s.kind === 'saved');
  // 다른 작업의 이미지 id로는 받거나 지울 수 없다
  assert.equal(await getSharedMemoImage(sql, other.task.id, ids[0]), null);
  assert.equal(await deleteSharedMemoImage(sql, other.task.id, ids[0], { actor: settle }, files), 'image-not-found');
  // 지우기 — 행이 사라지고 파일도 지운다. 두 번째는 image-not-found
  const path0 = m.images[0].path;
  const d = await deleteSharedMemoImage(sql, task.id, ids[0], { actor: settle }, files);
  assert.ok(typeof d !== 'string' && d.memo.images.length === 4 && d.memo.memoVersion === 2);
  assert.deepEqual(files.removed, [path0]);
  assert.equal(await deleteSharedMemoImage(sql, task.id, ids[0], { actor: settle }, files), 'image-not-found');
  const h = (await listSharedMemoHistory(sql, task.id)).map((x) => x.kind);
  assert.deepEqual(h, ['text', 'image-added', 'image-added', 'image-added', 'image-added', 'image-added', 'text', 'image-deleted']);
  // 화면용 — 경로 대신 서명 주소
  const screen = await toScreenMemo(await getSharedMemo(sql, task.id), files);
  assert.equal(screen.images.length, 4);
  assert.ok(screen.images.every((i) => i.url?.startsWith('https://signed.example/') && !('path' in i)));
});

test('이미지 — 동시에 여러 장 올려도 5장을 넘지 않고, 거절된 업로드 파일은 지운다', async () => {
  const { task } = await mkTask();
  const files = fakeFiles();
  const rs = await Promise.all(Array.from({ length: 8 }, () => addSharedMemoImage(sql, task.id, { contentType: 'image/png', bytes: PNG, actor: settle }, files)));
  assert.equal(rs.filter((r) => typeof r !== 'string').length, 5);
  assert.equal((await getSharedMemo(sql, task.id)).images.length, 5);
  assert.equal(files.store.size, 5);   // 잠근 뒤 거절된 것은 올렸다가 지웠다
});

test('작업 삭제 — 메모·이미지 행은 함께 지워지고, 삭제 기록(073)과 메모 이력에 지워지기 전 내용이 남고, 파일은 커밋 뒤 정리', async () => {
  const { task, campaign } = await mkTask();
  const files = fakeFiles();
  await saveSharedMemoText(sql, task.id, { baseMemoVersion: 0, text: '지워질 메모', actor: settle });
  const img = await addSharedMemoImage(sql, task.id, { contentType: 'image/png', bytes: PNG, actor: xdeck }, files);
  assert.ok(typeof img !== 'string');
  const actor = { id: null as unknown as string, name: P + '삭제자' };
  const deleted = await withSharedMemoFileCleanup(sql, () => sharedMemoPathsOfTasks(sql, [task.id]), () => deleteTask(sql, task.id, { actor }), files);
  assert.equal(deleted, true);
  assert.equal(files.store.size, 0);
  const [{ n: memoRows }] = await sql<Array<{ n: number }>>`select count(*)::int as n from task_shared_memo where task_id = ${task.id}`;
  assert.equal(memoRows, 0);
  const [rec] = await sql<Array<{ snapshot: { sharedMemo?: { text: string; memoVersion: number; images: unknown[] } } }>>`
    select snapshot from campaign_task_deletion where task_id = ${task.id}`;
  assert.equal(rec.snapshot.sharedMemo?.text, '지워질 메모');
  assert.equal(rec.snapshot.sharedMemo?.memoVersion, 1);
  assert.equal(rec.snapshot.sharedMemo?.images.length, 1);
  const h = await listSharedMemoHistory(sql, task.id);
  const last = h[h.length - 1];
  assert.equal(last.kind, 'deleted');
  assert.equal(last.text, '지워질 메모');
  assert.equal(last.by.name, P + '삭제자');
  // 메모가 없던 작업의 삭제 기록에는 sharedMemo가 없다
  const [t2] = await createTasks(sql, campaign.id, { ...baseInput, type: 'post', items: [{ handle: `${P}_x`, cost: null }] });
  await deleteTask(sql, t2.id, {});
  const [rec2] = await sql<Array<{ snapshot: Record<string, unknown> }>>`select snapshot from campaign_task_deletion where task_id = ${t2.id}`;
  assert.equal('sharedMemo' in rec2.snapshot, false);
});

test('삭제가 실패(롤백)하면 파일은 건드리지 않는다', async () => {
  const { task } = await mkTask();
  const files = fakeFiles();
  await addSharedMemoImage(sql, task.id, { contentType: 'image/png', bytes: PNG, actor: xdeck }, files);
  await assert.rejects(withSharedMemoFileCleanup(sql, () => sharedMemoPathsOfTasks(sql, [task.id]), async () => {
    await sql.begin(async (tx) => { await tx`delete from campaign_task where id = ${task.id}`; throw new Error('롤백'); });
  }, files), /롤백/);
  assert.equal(files.store.size, 1);
  assert.equal(files.removed.length, 0);
  assert.equal((await getSharedMemo(sql, task.id)).images.length, 1);
});

test('캠페인 삭제 — 작업마다 메모 이력(deleted)이 남고(캠페인과 함께 사라지지 않는다), 이미지 파일은 정리된다', async () => {
  const { task, campaign } = await mkTask();
  const files = fakeFiles();
  const [t2] = await createTasks(sql, campaign.id, { ...baseInput, type: 'post', items: [{ handle: `${P}_y`, cost: null }] });
  await saveSharedMemoText(sql, task.id, { baseMemoVersion: 0, text: '캠페인 메모', actor: xdeck });
  await addSharedMemoImage(sql, t2.id, { contentType: 'image/png', bytes: PNG, actor: settle }, files);
  const r = await withSharedMemoFileCleanup(sql, () => sharedMemoPathsOfCampaign(sql, campaign.id),
    () => deleteCampaign(sql, campaign.id, { id: null as unknown as string, name: P + '캠삭제' }), files);
  assert.equal(r.deleted, true);
  assert.equal(files.store.size, 0);
  const rows = await sql<Array<{ task_id: string; kind: string; text: string; campaign_id: string }>>`
    select task_id, kind, text, campaign_id from task_shared_memo_history where kind = 'deleted' and task_id in (${task.id}, ${t2.id}) order by id`;
  const got = new Map(rows.map((x) => [x.task_id, x]));
  assert.equal(got.get(task.id)?.text, '캠페인 메모');
  assert.equal(got.get(t2.id)?.text, '');           // 이미지만 있던 메모도 남는다
  assert.ok(rows.every((x) => x.campaign_id === campaign.id));
  assert.equal(rows.length, 2);
});

test('같은 방문 연결 작업 — 공용 메모를 쓴 연결 작업은 [되돌리기]로 지우지 않는다, 원래 작업과 함께 지우면 파일도 정리', async () => {
  const { task, campaign } = await mkTask({ type: 'visit' });
  const files = fakeFiles();
  const linked = await createSameVisitTask(sql, campaign.id, task.id, null);
  await saveSharedMemoText(sql, linked.task.id, { baseMemoVersion: 0, text: '게시물 2 메모', actor: xdeck });
  await assert.rejects(undoSameVisitTask(sql, campaign.id, linked.task.id, null), (e: Error) => /되돌릴 수 없어요/.test(e.message));
  await addSharedMemoImage(sql, linked.task.id, { contentType: 'image/png', bytes: PNG, actor: xdeck }, files);
  // 원래 작업의 경로 모음에 연결 작업 이미지도 들어간다(함께 지워질 작업)
  assert.equal((await sharedMemoPathsOfTasks(sql, [task.id])).length, 1);
  await withSharedMemoFileCleanup(sql, () => sharedMemoPathsOfTasks(sql, [task.id]), () => deleteTask(sql, task.id, { withSameVisit: true }), files);
  assert.equal(files.store.size, 0);
});
