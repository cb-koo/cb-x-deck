// 익스텐션 공용 메모(094) — 합성 담당자로 extensionProductDispatch를 직접 부른다(Bearer·웹 쿠키 경계는 같은 디스패치를 지난다).
// 저장소(Storage)는 가짜(메모리). 판 번호 규칙·중복 방지 키·이미지 5장·바이트 내려받기·카드 미리보기를 본다.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getSql } from './db.ts';
import { createClient } from './clientStore.ts';
import { createCampaign } from './campaignStore.ts';
import { createInfluencer } from './influencerStore.ts';
import { createMember } from './workspaceStore.ts';
import { createTasks } from './campaignTaskStore.ts';
import { extensionProductDispatch } from './extensionProductApi.ts';
import { ProductError } from './productCommand.ts';
import { saveSharedMemoText, listSharedMemoHistory, sharedMemoPreviews } from './sharedMemoStore.ts';
import { setSharedMemoFilesForTest, type SharedMemoFiles } from './sharedMemoFiles.ts';
import type { Member } from './types.ts';

delete process.env.EXTENSION_PRODUCT_ENABLED;

const sql = getSql();
const P = 'tesm' + process.pid;
const ORIGIN = 'http://127.0.0.1:3000';
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function fakeFiles(): SharedMemoFiles & { store: Map<string, Uint8Array>; removed: string[] } {
  const store = new Map<string, Uint8Array>();
  const removed: string[] = [];
  return {
    store, removed,
    async upload(path, bytes) { store.set(path, bytes); },
    async remove(paths) { for (const p of paths) { store.delete(p); removed.push(p); } },
    async download(path) { const b = store.get(path); return b ? { body: new Blob([Buffer.from(b)]), contentType: 'image/png' } : null; },
    async sign(paths) { return new Map(paths.map((p) => [p, `https://signed.example/${p}`])); },
  };
}
const files = fakeFiles();
setSharedMemoFilesForTest(files);

after(async () => {
  setSharedMemoFilesForTest(null);
  const tasks = sql`select id from campaign_task where campaign_id in (select id from campaign where name like ${P + '%'})`;
  await sql`delete from task_shared_memo_history where by_name like ${P + '%'} or task_id in (${tasks})`;
  await sql`delete from campaign_task where campaign_id in (select id from campaign where name like ${P + '%'})`;
  await sql`delete from campaign where name like ${P + '%'}`;
  await sql`delete from client where name like ${P + '%'}`;
  await sql`delete from influencer where handle like ${P + '%'}`;
  await sql`delete from api_idempotency where subject in (select id::text from member where name like ${P + '%'})`;
  await sql`delete from member where name like ${P + '%'}`;
  await sql.end();
});

let actor: Member;
let n = 0;
const baseInput = { targetTaskId: null, targetTweetUrl: null, draftId: null, scheduledOn: null, visitOn: null, note: '', createdBy: null };
// register = 확장이 아는 인플루언서(명부에 있음). false면 작업에 핸들만 있고 명부에는 없다.
async function mkTask(opts: { register?: boolean; handle?: string | null } = {}) {
  actor ??= await createMember(sql, P + '담당', '#1d9bf0');
  n += 1;
  const c = await createClient(sql, `${P}클라${n}`);
  const camp = await createCampaign(sql, { clientId: c.id, clientName: c.name, name: `${P}캠${n}`, nameEn: `${P}-c${n}`, startsOn: '2026-12-01', endsOn: '2026-12-31', kind: null, note: '', createdBy: null });
  const handle = opts.handle === undefined ? `${P}i${n}` : opts.handle;
  if (handle && opts.register !== false) await createInfluencer(sql, { handle, createdBy: actor.id });
  const [t] = await createTasks(sql, camp.id, { ...baseInput, type: 'post', items: handle ? [{ handle, cost: null }] : [] });
  return t;
}

type CallOpts = { body?: unknown; key?: string };
async function call<T = Record<string, unknown>>(method: string, path: string, opts: CallOpts = {}): Promise<{ data: T; status?: number }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.key) headers['idempotency-key'] = opts.key;
  const hasBody = method !== 'GET' && method !== 'DELETE';
  const req = new Request(`${ORIGIN}/api/extension/v1/${path}`, { method, headers, ...(hasBody ? { body: JSON.stringify(opts.body ?? {}) } : {}) });
  const r = await extensionProductDispatch(req, path.split('/'), actor);
  return { data: r.data as T, status: r.status };
}
async function rejects(run: Promise<unknown>, code: string, status?: number) {
  await assert.rejects(run, (e: unknown) => {
    assert.ok(e instanceof ProductError, `ProductError가 아니라 ${String(e)}`);
    assert.equal(e.code, code);
    if (status !== undefined) assert.equal(e.status, status);
    return true;
  });
}
type Memo = { taskId: string; memoVersion: number; text: string; updatedAt: string | null; updatedBy: { product: string; name: string } | null;
  images: Array<{ id: string; contentType: string; sizeBytes: number; uploadedAt: string; uploadedBy: { product: string; name: string } }> };

test('글 — 판 0에서 저장하면 1, 같은 키 재시도는 같은 결과, 옛 판은 VERSION_CONFLICT(정산이 먼저 고친 사람·시각을 말한다)', async () => {
  const task = await mkTask();
  const empty = await call<Memo>('GET', `tasks/${task.id}/shared-memo`);
  assert.deepEqual(empty.data, { taskId: task.id, memoVersion: 0, text: '', updatedAt: null, updatedBy: null, images: [] });

  const key = randomUUID();
  const body = { baseMemoVersion: 0, text: '2건 중 1건째만 정산' };
  const saved = await call<{ result: string; memo: Memo }>('PATCH', `tasks/${task.id}/shared-memo`, { body, key });
  assert.equal(saved.data.result, 'saved');
  assert.equal(saved.data.memo.memoVersion, 1);
  assert.deepEqual(saved.data.memo.updatedBy, { product: 'x-deck', name: actor.name });   // 담당자 id는 싣지 않는다
  // 같은 키·같은 본문 재시도 — 다시 저장하지 않고 처음 결과(판 1)
  const again = await call<{ result: string; memo: Memo }>('PATCH', `tasks/${task.id}/shared-memo`, { body, key });
  assert.deepEqual(again.data, saved.data);
  assert.equal((await listSharedMemoHistory(sql, task.id)).filter((h) => h.kind === 'text').length, 1);
  // 같은 키·다른 본문은 거절
  await rejects(call('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: 0, text: '딴 글' }, key }), 'IDEMPOTENCY_KEY_REUSED', 409);

  // 정산이 판 1로 고친 뒤 확장이 옛 판(1)으로 저장 → 충돌. 문구가 누가 고쳤는지 말한다
  await saveSharedMemoText(sql, task.id, { baseMemoVersion: 1, text: '정산이 고침', actor: { product: 'settlement', id: 'p-1', name: '홍길동' } });
  await assert.rejects(call('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: 1, text: '내 글' }, key: randomUUID() }), (e: unknown) => {
    assert.ok(e instanceof ProductError && e.code === 'VERSION_CONFLICT' && e.status === 409);
    assert.match(e.message, /정산 · 홍길동/);
    return true;
  });
  // 충돌은 저장하지 않았다 — 최신은 정산 글·판 2, 마지막 수정은 정산
  const latest = await call<Memo>('GET', `tasks/${task.id}/shared-memo`);
  assert.equal(latest.data.text, '정산이 고침');
  assert.equal(latest.data.memoVersion, 2);
  assert.deepEqual(latest.data.updatedBy, { product: 'settlement', name: '홍길동' });
  // 지금과 같은 글이면 판과 상관없이 unchanged
  const same = await call<{ result: string; memo: Memo }>('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: 0, text: '정산이 고침' }, key: randomUUID() });
  assert.equal(same.data.result, 'unchanged');
  assert.equal(same.data.memo.memoVersion, 2);
});

test('글 입력 검사 — 2,000자 넘음·판 번호 없음·저장 요청 번호 없음', async () => {
  const task = await mkTask();
  await rejects(call('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: 0, text: '가'.repeat(2001) }, key: randomUUID() }), 'INVALID_INPUT', 400);
  // 이모지는 코드 포인트로 센다(DB char_length와 같은 기준) — 2,000개는 통과
  const ok = await call<{ memo: Memo }>('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: 0, text: '😀'.repeat(2000) }, key: randomUUID() });
  assert.equal(ok.data.memo.memoVersion, 1);
  await rejects(call('PATCH', `tasks/${task.id}/shared-memo`, { body: { text: '판 없음' }, key: randomUUID() }), 'INVALID_INPUT', 400);
  await rejects(call('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: -1, text: 'x' }, key: randomUUID() }), 'INVALID_INPUT', 400);
  await rejects(call('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: 1, text: 'x' } }), 'IDEMPOTENCY_KEY_REQUIRED', 400);
});

test('확장이 볼 수 없는 작업 — 명부에 없는 인플루언서·배정 전·없는 작업은 RESOURCE_NOT_FOUND', async () => {
  const unregistered = await mkTask({ register: false });
  await rejects(call('GET', `tasks/${unregistered.id}/shared-memo`), 'RESOURCE_NOT_FOUND', 404);
  const unassigned = await mkTask({ handle: null });
  await rejects(call('PATCH', `tasks/${unassigned.id}/shared-memo`, { body: { baseMemoVersion: 0, text: 'x' }, key: randomUUID() }), 'RESOURCE_NOT_FOUND', 404);
  await rejects(call('GET', `tasks/${randomUUID()}/shared-memo`), 'RESOURCE_NOT_FOUND', 404);
  const task = await mkTask();
  await rejects(call('GET', `tasks/${task.id}/shared-memo/history`), 'RESOURCE_NOT_FOUND', 404);
  await rejects(call('POST', `tasks/${task.id}/shared-memo`, { body: {}, key: randomUUID() }), 'RESOURCE_NOT_FOUND', 404);
});

test('이미지 — base64로 올리고(같은 키 재시도는 한 장), 바이트로 받고, 5장까지, 형식·크기 검사, 지우면 파일도 지운다', async () => {
  const task = await mkTask();
  const key = randomUUID();
  const up = await call<{ image: Memo['images'][number]; memo: Memo }>('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: PNG_B64 }, key });
  assert.equal(up.status, 201);
  assert.equal(up.data.memo.images.length, 1);
  assert.equal(up.data.memo.memoVersion, 0);   // 이미지는 판 번호를 올리지 않는다
  assert.deepEqual(up.data.image.uploadedBy, { product: 'x-deck', name: actor.name });
  assert.ok(!('path' in up.data.image) && !('url' in up.data.image), '저장소 경로·서명 주소를 싣지 않는다');
  const before = files.store.size;
  const retry = await call<{ image: { id: string } }>('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: PNG_B64 }, key });
  assert.equal(retry.data.image.id, up.data.image.id);
  assert.equal(files.store.size, before, '재시도가 파일을 또 올리지 않는다');

  // 바이트 내려받기 — 올린 그대로
  const got = await call<{ id: string; contentType: string; data: string }>('GET', `tasks/${task.id}/shared-memo/images/${up.data.image.id}`);
  assert.equal(got.data.contentType, 'image/png');
  assert.equal(got.data.data, PNG_B64);
  // 다른 작업의 이미지 id로는 못 받는다
  const other = await mkTask();
  await rejects(call('GET', `tasks/${other.id}/shared-memo/images/${up.data.image.id}`), 'RESOURCE_NOT_FOUND', 404);

  // 형식·크기 — 선언과 실제가 다르면 UNSUPPORTED_FILE, 2MB 넘으면 FILE_TOO_LARGE, 이미지가 아닌 형식은 UNSUPPORTED_FILE
  await rejects(call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/jpeg', data: PNG_B64 }, key: randomUUID() }), 'UNSUPPORTED_FILE', 422);
  await rejects(call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'application/pdf', data: PNG_B64 }, key: randomUUID() }), 'UNSUPPORTED_FILE', 422);
  await rejects(call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: 'A'.repeat(2_900_000) }, key: randomUUID() }), 'FILE_TOO_LARGE', 413);
  await rejects(call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: '!!' }, key: randomUUID() }), 'INVALID_INPUT', 400);
  // data: 머리가 붙어 와도 받는다 → 2장째
  await call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: `data:image/png;base64,${PNG_B64}` }, key: randomUUID() });
  for (let i = 0; i < 3; i += 1) await call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: PNG_B64 }, key: randomUUID() });
  const sizeAtFive = files.store.size;
  await rejects(call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: PNG_B64 }, key: randomUUID() }), 'STATE_CHANGED', 409);
  assert.equal(files.store.size, sizeAtFive, '거절된 6장째 파일은 남지 않는다');

  // 지우기 — 메모에서 빠지고 파일도 지운다. 다시 지우면 404(이미 지워짐)
  const del = await call<{ memo: Memo }>('DELETE', `tasks/${task.id}/shared-memo/images/${up.data.image.id}`);
  assert.equal(del.data.memo.images.length, 4);
  assert.ok(files.removed.some((p) => p.includes(up.data.image.id)));
  await rejects(call('DELETE', `tasks/${task.id}/shared-memo/images/${up.data.image.id}`), 'RESOURCE_NOT_FOUND', 404);
  await rejects(call('GET', `tasks/${task.id}/shared-memo/images/${up.data.image.id}`), 'RESOURCE_NOT_FOUND', 404);
  // 이력 — 확장에서 한 일은 x-deck · 담당자 이름으로 남는다
  const history = await listSharedMemoHistory(sql, task.id);
  assert.ok(history.every((h) => h.by.product === 'x-deck' && h.by.name === actor.name && h.by.id === actor.id));
  assert.deepEqual(history.map((h) => h.kind), ['image-added', 'image-added', 'image-added', 'image-added', 'image-added', 'image-deleted']);
});

test('카드 미리보기 — 글은 공백을 접어 100자까지, 이미지 수, 빈 메모는 null, 작업 상세에도 같은 칸', async () => {
  const task = await mkTask();
  const empty = await mkTask();
  const long = '첫 줄\n\n  둘째 줄 ' + '가'.repeat(120);
  await call('PATCH', `tasks/${task.id}/shared-memo`, { body: { baseMemoVersion: 0, text: long }, key: randomUUID() });
  await call('POST', `tasks/${task.id}/shared-memo/images`, { body: { contentType: 'image/png', data: PNG_B64 }, key: randomUUID() });
  const map = await sharedMemoPreviews(sql, [task.id, empty.id, 'not-a-uuid']);
  assert.ok(map);
  const p = map!.get(task.id)!;
  assert.equal(p.excerpt, ('첫 줄 둘째 줄 ' + '가'.repeat(120)).slice(0, 100));
  assert.equal(p.truncated, true);
  assert.equal(p.imageCount, 1);
  assert.equal(p.memoVersion, 1);
  assert.deepEqual(p.updatedBy, { product: 'x-deck', name: actor.name });
  assert.equal(map!.has(empty.id), false);
  // 이미지만 있는 메모도 미리보기에 잡힌다(행은 이미지를 올릴 때 생긴다)
  const imageOnly = await mkTask();
  await call('POST', `tasks/${imageOnly.id}/shared-memo/images`, { body: { contentType: 'image/png', data: PNG_B64 }, key: randomUUID() });
  const m2 = await sharedMemoPreviews(sql, [imageOnly.id]);
  assert.deepEqual({ excerpt: m2!.get(imageOnly.id)!.excerpt, imageCount: m2!.get(imageOnly.id)!.imageCount }, { excerpt: '', imageCount: 1 });
  // 작업 상세(디스패치 GET — 웹의 /api/extension-product 경로)에도 같은 칸
  const detail = await call<{ sharedMemo: unknown }>('GET', `tasks/${task.id}`);
  assert.deepEqual(detail.data.sharedMemo, p);
  const none = await call<{ sharedMemo: unknown }>('GET', `tasks/${empty.id}`);
  assert.equal(none.data.sharedMemo, null);
});
