import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getSql } from '@/lib/db';
import { createClient } from '@/lib/clientStore';
import { createCampaign } from '@/lib/campaignStore';
import { createTasks, updateTask } from '@/lib/campaignTaskStore';
import { createInfluencer, updatePaymentMethods } from '@/lib/influencerStore';
import { SETTLEMENT_DEFAULTS, type SettlementSettings } from '@/lib/settlementSettings';
import { listCandidates, createRequests, getSettlementSettings, saveSettlementSettings } from '@/lib/settlementStore';
import { setSharedMemoFilesForTest, type SharedMemoFiles } from '@/lib/sharedMemoFiles';
import { SHARED_MEMO_MAX_IMAGE_BYTES } from '@/lib/sharedMemo';
import { GET as getMemo, PUT as putMemo } from './route.ts';
import { POST as postImage } from './images/route.ts';
import { GET as getImage, DELETE as deleteImage } from './images/[imageId]/route.ts';

// 정산용 공용 메모 외부 API 5개(094, 계약 docs/api/settlement-shared-memo-api.md) — 핸들러를 직접 불러 끝까지 돌린다(proof 라우트 테스트와 같은 방식).
// 저장소(Storage)는 가짜(메모리)로 바꿔 끼운다. 요청 픽스처는 접두어 tsmm(settlementTestFixture에 등록 — 정산 목록에 나가지 않는다).
const sql = getSql();
const P = 'tsmm' + process.pid;
const H = (s: string) => `${P}_${s}`;
const TEST_KEY = P + '_key';
process.env.SETTLEMENT_API_KEY = TEST_KEY;
const AUTH = { Authorization: `Bearer ${TEST_KEY}` };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

const store = new Map<string, Uint8Array>();
const fake: SharedMemoFiles = {
  async upload(path, bytes) { store.set(path, bytes); },
  async remove(paths) { for (const p of paths) store.delete(p); },
  async download(path) { const b = store.get(path); return b ? { body: new Blob([Buffer.from(b)]), contentType: 'image/png' } : null; },
  async sign(paths) { return new Map(paths.map((p) => [p, `https://signed/${p}`])); },
};

let savedBefore: SettlementSettings | null = null;
before(async () => {
  setSharedMemoFilesForTest(fake);
  await sql`delete from settlement_setting_version where settings->>'marker' = ${P}`;
  savedBefore = await getSettlementSettings(sql);
  await saveSettlementSettings(sql, { ...SETTLEMENT_DEFAULTS, marker: P } as SettlementSettings & { marker: string }, null);
});
after(async () => {
  setSharedMemoFilesForTest(null);
  if (savedBefore) await saveSettlementSettings(sql, savedBefore, null);
  await sql`delete from settlement_setting_version where settings->>'marker' = ${P}`;
  await sql`delete from external_api_log where path like ${'%/shared-memo%'} and user_agent = ${P}`;   // 이 파일의 호출만(공용 DB의 다른 기록은 건드리지 않는다)
  await sql`delete from task_shared_memo_history where task_id in (select id from campaign_task where campaign_id in (select id from campaign where name like ${P + '%'}))`;
  await sql`delete from payment_request where influencer_handle like ${P + '%'}`;
  await sql`delete from campaign_task where campaign_id in (select id from campaign where name like ${P + '%'})`;
  await sql`delete from campaign where name like ${P + '%'}`;
  await sql`delete from client where name like ${P + '%'}`;
  await sql`delete from influencer_log where influencer_id in (select id from influencer where handle like ${P + '%'})`;
  await sql`delete from influencer where handle like ${P + '%'}`;
  await sql`delete from member where name like ${P + '%'}`;
  await sql.end();
});

let memberId = '';
async function ensureMember() {
  if (!memberId) memberId = (await sql<Array<{ id: string }>>`insert into member (name, color) values (${P + '멤버'}, '#000') returning id`)[0].id;
  return { id: memberId, name: P + '멤버' };
}
let n = 0;
// RT 작업 1건 + 정산 요청 1건(증빙 있음) — proof 라우트 테스트와 같은 길로 만든다
async function mkRequest() {
  n += 1;
  const m = await ensureMember();
  const c = await createClient(sql, `${P}클라${n}`);
  const camp = await createCampaign(sql, { clientId: c.id, clientName: c.name, name: `${P}캠${n}`, nameEn: `${P}-c${n}`, startsOn: '2026-08-31', endsOn: '2026-09-06', kind: 'visit', note: '', createdBy: null });
  const { row: inf } = await createInfluencer(sql, { handle: H(`inf${n}`), createdBy: null });
  await updatePaymentMethods(sql, inf.id, { kind: 'add', input: { type: 'paypal', holder: 'TEST', currency: 'JPY', email: `${H(`inf${n}`)}@x.com`, fee: { mode: 'grossUp', percent: 5 } }, makeDefault: true }, null);
  const [t] = await createTasks(sql, camp.id, { targetTaskId: null, targetTweetUrl: 'https://x.com/target/status/1', draftId: null, scheduledOn: null, visitOn: null, note: '', createdBy: null,
    type: 'rt', items: [{ handle: H(`inf${n}`), cost: { amount: 30000, currency: 'KRW' } }] });
  await updateTask(sql, t.id, { postedAt: '2026-08-27', postedSource: 'manual', proof: { url: `task/${t.id}/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.png`, by: null, byName: '픽스처', at: '2026-08-27T01:00:00.000Z' } });
  const cand = (await listCandidates(sql, SETTLEMENT_DEFAULTS, m.id, '2026-08-28')).find((x) => x.taskId === t.id)!;
  const fee = SETTLEMENT_DEFAULTS.categories.find((k) => k.id === 'fee')!;
  const [created] = await createRequests(sql, [{ taskId: cand.taskId, category: fee.sendAs, deadlineOn: cand.deadlineDefault, referenceUrl: cand.referenceDefault,
    expected: { amountGross: cand.money!.amountGross, payoutCurrency: cand.money!.payoutCurrency, paymentMethodId: cand.method!.id } }], m, '2026-08-28');
  return { requestId: created.id, taskId: t.id };
}

const ORIGIN = 'https://deck.example';
const url = (id: string, rest = '') => `${ORIGIN}/api/external/settlement/requests/${id}/shared-memo${rest}`;
const call = (method: string, u: string, body?: unknown, headers: Record<string, string> = AUTH) =>
  new Request(u, { method, headers: { ...headers, 'user-agent': P, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const ictx = (id: string, imageId: string) => ({ params: Promise.resolve({ id, imageId }) });
const updatedAtOf = async (id: string) => (await sql<Array<{ us: string }>>`select (extract(epoch from updated_at) * 1000000)::bigint::text as us from payment_request where id = ${id}`)[0].us;
const editor = { id: 'p-7', name: '홍길동' };

test('키 없음·틀림 → 401 본문 없음(다섯 경로 모두)', async () => {
  const id = '00000000-0000-0000-0000-000000000001';
  const img = '00000000-0000-0000-0000-000000000002';
  for (const res of [
    await getMemo(call('GET', url(id), undefined, {}), ctx(id)),
    await putMemo(call('PUT', url(id), { base_memo_version: 0, text: 'a', editor }, { Authorization: 'Bearer nope' }), ctx(id)),
    await postImage(call('POST', url(id, '/images'), {}, {}), ctx(id)),
    await getImage(call('GET', url(id, `/images/${img}`), undefined, {}), ictx(id, img)),
    await deleteImage(call('DELETE', url(id, `/images/${img}`), undefined, {}), ictx(id, img)),
  ]) {
    assert.equal(res.status, 401);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});

test('요청 없음 → 404 request-not-found, 작업이 지워진 요청 → 404 task-deleted', async () => {
  const missing = '00000000-0000-0000-0000-0000000000aa';
  const r1 = await getMemo(call('GET', url(missing)), ctx(missing));
  assert.equal(r1.status, 404);
  assert.deepEqual(await r1.json(), { code: 'request-not-found' });
  const bad = await getMemo(call('GET', url('not-a-uuid')), ctx('not-a-uuid'));
  assert.deepEqual(await bad.json(), { code: 'request-not-found' });
  const { requestId } = await mkRequest();
  await sql`update payment_request set task_id = null where id = ${requestId}`;   // 작업이 지워지면 FK가 set null 한다
  for (const res of [
    await getMemo(call('GET', url(requestId)), ctx(requestId)),
    await putMemo(call('PUT', url(requestId), { base_memo_version: 0, text: 'a', editor }), ctx(requestId)),
    await postImage(call('POST', url(requestId, '/images'), { content_type: 'image/png', data_base64: PNG.toString('base64'), editor }), ctx(requestId)),
  ]) {
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { code: 'task-deleted' });
  }
});

test('GET·PUT — 아직 안 쓴 메모, 판 맞으면 저장(정산으로 기록), 옛 판이면 409+최신, 같은 글 재전송 200, 요청 수정 시각은 그대로', async () => {
  const { requestId, taskId } = await mkRequest();
  const before = await updatedAtOf(requestId);
  const g = await getMemo(call('GET', url(requestId)), ctx(requestId));
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await g.json(), { task_id: taskId, memo_version: 0, text: '', updated_at: null, updated_by: null, images: [] });

  const p1 = await putMemo(call('PUT', url(requestId), { base_memo_version: 0, text: '정산 첫 글', editor }), ctx(requestId));
  assert.equal(p1.status, 200);
  const m1 = await p1.json();
  assert.equal(m1.memo_version, 1);
  assert.equal(m1.text, '정산 첫 글');
  assert.deepEqual(m1.updated_by, { product: 'settlement', name: '홍길동' });   // product는 키로 정한다(본문 값을 믿지 않는다)
  assert.deepEqual(Object.keys(m1).sort(), ['images', 'memo_version', 'task_id', 'text', 'updated_at', 'updated_by']);

  // 우리 화면이 판 1로 고친다(x-deck) — 같은 저장 함수
  const { saveSharedMemoText } = await import('@/lib/sharedMemoStore');
  await saveSharedMemoText(sql, taskId, { baseMemoVersion: 1, text: 'x-deck이 고침', actor: { product: 'x-deck', id: null, name: '김' } });

  const stale = await putMemo(call('PUT', url(requestId), { base_memo_version: 1, text: '정산 두 번째', editor }), ctx(requestId));
  assert.equal(stale.status, 409);
  const sj = await stale.json();
  assert.equal(sj.code, 'memo-version-conflict');
  assert.equal(sj.memo.text, 'x-deck이 고침');
  assert.equal(sj.memo.memo_version, 2);
  assert.deepEqual(sj.memo.updated_by, { product: 'x-deck', name: '김' });
  assert.deepEqual(Object.keys(sj).sort(), ['code', 'memo']);

  const again = await putMemo(call('PUT', url(requestId), { base_memo_version: 0, text: 'x-deck이 고침', editor }), ctx(requestId));
  assert.equal(again.status, 200);
  assert.equal((await again.json()).memo_version, 2);

  const badBody = await putMemo(call('PUT', url(requestId), { base_memo_version: 2, text: 'a'.repeat(2001), editor }), ctx(requestId));
  assert.equal(badBody.status, 400);
  assert.deepEqual(await badBody.json(), { code: 'bad-request', field: 'text' });
  const noEditor = await putMemo(call('PUT', url(requestId), { base_memo_version: 2, text: 'a' }), ctx(requestId));
  assert.deepEqual(await noEditor.json(), { code: 'bad-request', field: 'editor' });

  assert.equal(await updatedAtOf(requestId), before);   // 31 §10 — 정산 폴링에 다시 흘러가지 않는다
});

test('이미지 — 올리기 201(고정 주소)·받기(바이트)·지우기, 5장 409, 2MB 413, 형식 400, 다른 요청의 이미지 id 404, 요청 수정 시각은 그대로', async () => {
  const { requestId, taskId } = await mkRequest();
  const other = await mkRequest();
  const before = await updatedAtOf(requestId);
  const body = { filename: 'memo.png', content_type: 'image/png', data_base64: PNG.toString('base64'), editor };
  const up = await postImage(call('POST', url(requestId, '/images'), body), ctx(requestId));
  assert.equal(up.status, 201);
  const { image } = await up.json();
  assert.deepEqual(Object.keys(image).sort(), ['content_type', 'id', 'size_bytes', 'uploaded_at', 'uploaded_by', 'url']);
  assert.equal(image.url, url(requestId, `/images/${image.id}`));
  assert.equal(image.size_bytes, PNG.length);
  assert.deepEqual(image.uploaded_by, { product: 'settlement', name: '홍길동' });
  assert.equal(store.size, 1);

  // 이미지는 판 번호를 바꾸지 않는다
  const g = await (await getMemo(call('GET', url(requestId)), ctx(requestId))).json();
  assert.equal(g.memo_version, 0);
  assert.equal(g.images.length, 1);
  assert.deepEqual(g.updated_by, { product: 'settlement', name: '홍길동' });

  const bytes = await getImage(call('GET', url(requestId, `/images/${image.id}`)), ictx(requestId, image.id));
  assert.equal(bytes.status, 200);
  assert.equal(bytes.headers.get('content-type'), 'image/png');
  assert.equal(bytes.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), PNG);

  // 다른 요청 경로로는 이 이미지를 받거나 지울 수 없다
  const cross = await getImage(call('GET', url(other.requestId, `/images/${image.id}`)), ictx(other.requestId, image.id));
  assert.equal(cross.status, 404);
  assert.deepEqual(await cross.json(), { code: 'image-not-found' });
  const crossDel = await deleteImage(call('DELETE', url(other.requestId, `/images/${image.id}`)), ictx(other.requestId, image.id));
  assert.equal(crossDel.status, 404);

  for (let i = 0; i < 4; i++) assert.equal((await postImage(call('POST', url(requestId, '/images'), body), ctx(requestId))).status, 201);
  const sixth = await postImage(call('POST', url(requestId, '/images'), body), ctx(requestId));
  assert.equal(sixth.status, 409);
  assert.deepEqual(await sixth.json(), { code: 'image-limit' });

  const big = Buffer.alloc(SHARED_MEMO_MAX_IMAGE_BYTES + 10); PNG.copy(big);
  const tooBig = await postImage(call('POST', url(other.requestId, '/images'), { ...body, data_base64: big.toString('base64') }), ctx(other.requestId));
  assert.equal(tooBig.status, 413);
  assert.deepEqual(await tooBig.json(), { code: 'image-too-large' });
  const gif = await postImage(call('POST', url(other.requestId, '/images'), { ...body, content_type: 'image/gif' }), ctx(other.requestId));
  assert.equal(gif.status, 400);
  assert.deepEqual(await gif.json(), { code: 'bad-request', field: 'content_type' });

  // 지우기 — 본문 없이도 된다(이름 '정산'으로 남는다), 두 번째는 404
  const del = await deleteImage(new Request(url(requestId, `/images/${image.id}`), { method: 'DELETE', headers: { ...AUTH, 'user-agent': P } }), ictx(requestId, image.id));
  assert.equal(del.status, 200);
  assert.deepEqual(await del.json(), { deleted: true });
  const [h] = await sql<Array<{ by_name: string; by_product: string }>>`select by_name, by_product from task_shared_memo_history where task_id = ${taskId} and kind = 'image-deleted'`;
  assert.deepEqual(h, { by_name: '정산', by_product: 'settlement' });
  const del2 = await deleteImage(call('DELETE', url(requestId, `/images/${image.id}`), { editor }), ictx(requestId, image.id));
  assert.equal(del2.status, 404);
  assert.deepEqual(await del2.json(), { code: 'image-not-found' });
  const gone = await getImage(call('GET', url(requestId, `/images/${image.id}`)), ictx(requestId, image.id));
  assert.equal(gone.status, 404);
  assert.equal(store.size, 4);

  assert.equal(await updatedAtOf(requestId), before);
});

test('취소된 요청에서도 읽고 고칠 수 있다(편집 범위: 양쪽 누구나·언제나)', async () => {
  const { requestId } = await mkRequest();
  await sql`update payment_request set status = 'cancelled' where id = ${requestId}`;
  const p = await putMemo(call('PUT', url(requestId), { base_memo_version: 0, text: '취소 뒤 메모', editor }), ctx(requestId));
  assert.equal(p.status, 200);
  assert.equal((await p.json()).text, '취소 뒤 메모');
});

test('호출 기록 — 메모 글과 이미지 base64는 본문 기록에 남지 않는다', async () => {
  const { requestId } = await mkRequest();
  await putMemo(call('PUT', url(requestId), { base_memo_version: 0, text: '비밀 메모 글', editor }), ctx(requestId));
  await postImage(call('POST', url(requestId, '/images'), { content_type: 'image/png', data_base64: PNG.toString('base64'), editor }), ctx(requestId));
  let rows: Array<{ body: string | null; outcome: string; detail: string | null }> = [];
  for (let i = 0; i < 20 && rows.length < 2; i++) {
    rows = await sql`select body, outcome, detail from external_api_log where request_id = ${requestId} order by at`;
    if (rows.length < 2) await new Promise((r) => setTimeout(r, 100));
  }
  if (!rows.length) return;   // 기록은 PGHOST가 있을 때만 남는다(로컬 실행 환경 차이) — 남았다면 본문이 비어 있어야 한다
  assert.ok(rows.every((r) => r.body === null));
  assert.deepEqual(rows.map((r) => [r.outcome, r.detail]), [['applied', 'saved'], ['applied', 'image-added']]);
});
