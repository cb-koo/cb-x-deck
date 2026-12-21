// 익스텐션(CB ASSIST)의 공용 메모(정산팀과 함께, 094) — 웹 작업 패널·정산 API와 같은 저장 함수·같은 판 번호 규칙을 지난다.
// 경로(/api/extension/v1 기준, extensionProductDispatch가 넘긴다):
//   GET    /tasks/{id}/shared-memo                       → 메모
//   PATCH  /tasks/{id}/shared-memo                       { baseMemoVersion, text } + Idempotency-Key → { result, memo }
//   POST   /tasks/{id}/shared-memo/images                { contentType, data(base64) } + Idempotency-Key → 201 { image, memo }
//   GET    /tasks/{id}/shared-memo/images/{imageId}      → { id, contentType, data(base64) }
//   DELETE /tasks/{id}/shared-memo/images/{imageId}      → { memo }
// 판단:
//  - 판 번호는 If-Match가 아니라 본문 baseMemoVersion으로 받는다 — 메모의 판은 0(아직 안 씀)에서 시작하는데 If-Match는 1 이상만 받고,
//    작업 version과 다른 번호라 섞이면 안 된다(웹 내부 API·정산 API의 base_memo_version과 같은 자리).
//  - 쓰는 사람은 product 'x-deck' + 담당자 이름 — 정산 화면의 '마지막 수정: x-deck · 이름'이 그대로 맞는다(DB 제약도 두 값뿐).
//  - 응답에 저장소 경로·서명 주소를 싣지 않는다. 확장은 X 페이지 안(CSP: img-src에 우리 저장소 없음)에 그리므로 이미지는 바이트(base64)로 받아
//    data: 주소로 그린다. 저장 응답은 중복 방지 표(api_idempotency)에 그대로 남고 /operations/lookup이 되돌려 주므로, 만료되는 값이 없는 모양이어야 한다.
//  - 글 저장·이미지 추가는 productOperation(같은 키 재시도 = 같은 결과, 중복 업로드 없음). 이미지 삭제는 바깥 트랜잭션에 넣지 않는다 —
//    저장 함수가 행 삭제를 커밋한 뒤 파일을 지우는데, 바깥 트랜잭션 안이면 커밋 전에 파일이 지워진다. 삭제는 다시 보내도 404라 자연히 멱등이다.
import type postgres from 'postgres';
import type { Member } from './types.ts';
import { objectBody, ProductError, productMissing, productOperation } from './productCommand.ts';
import { findTaskHandle } from './extensionReadStore.ts';
import { addSharedMemoImage, deleteSharedMemoImage, getSharedMemo, getSharedMemoImage, saveSharedMemoText } from './sharedMemoStore.ts';
import { sharedMemoFiles } from './sharedMemoFiles.ts';
import {
  checkImageBytes, conflictMessage, memoTextLength, normalizeMime,
  SHARED_MEMO_LIMIT_MESSAGE, SHARED_MEMO_MAX_IMAGE_BYTES, SHARED_MEMO_MAX_TEXT, SHARED_MEMO_NOT_ASSIGNED_MESSAGE, SHARED_MEMO_TOO_LARGE_MESSAGE,
  type MemoActor, type MemoProduct, type SharedMemo, type SharedMemoImage, type SharedMemoMime,
} from './sharedMemo.ts';

export type ExtMemoActor = { product: MemoProduct; name: string };
export type ExtSharedMemoImage = { id: string; contentType: SharedMemoMime; sizeBytes: number; uploadedAt: string; uploadedBy: ExtMemoActor };
export type ExtSharedMemo = {
  taskId: string; memoVersion: number; text: string;
  updatedAt: string | null; updatedBy: ExtMemoActor | null;
  images: ExtSharedMemoImage[];
};

// 담당자 id는 싣지 않는다(화면은 제품·이름만 쓴다). 경로도 뺀다.
const actorOut = (a: MemoActor): ExtMemoActor => ({ product: a.product, name: a.name });
const toExtImage = (i: SharedMemoImage): ExtSharedMemoImage => ({
  id: i.id, contentType: i.contentType, sizeBytes: i.sizeBytes, uploadedAt: i.uploadedAt, uploadedBy: actorOut(i.uploadedBy),
});
export const toExtSharedMemo = (m: SharedMemo): ExtSharedMemo => ({
  taskId: m.taskId, memoVersion: m.memoVersion, text: m.text, updatedAt: m.updatedAt,
  updatedBy: m.updatedBy ? actorOut(m.updatedBy) : null, images: m.images.map(toExtImage),
});

const notAssigned = () => new ProductError('STATE_CHANGED', SHARED_MEMO_NOT_ASSIGNED_MESSAGE, 409);
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

// 이미지 본문 { contentType, data } — data는 순수 base64(data: 머리가 붙어 와도 받아 준다). 크기는 디코드 전에 가늠해 큰 값을 일찍 쳐낸다.
function parseImageBody(body: unknown): { contentType: SharedMemoMime; bytes: Uint8Array } {
  const input = objectBody(body);
  const contentType = normalizeMime(input.contentType);
  if (!contentType) throw new ProductError('UNSUPPORTED_FILE', 'PNG·JPG·WebP 이미지만 올릴 수 있어요', 422);
  if (typeof input.data !== 'string') throw new ProductError('INVALID_INPUT', '이미지 내용을 확인해 주세요.');
  const b64 = input.data.replace(/^data:[^,]*;base64,/i, '').replace(/\s+/g, '');
  if (!b64 || !B64_RE.test(b64)) throw new ProductError('INVALID_INPUT', '이미지 내용을 확인해 주세요.');
  if (Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0) > SHARED_MEMO_MAX_IMAGE_BYTES) {
    throw new ProductError('FILE_TOO_LARGE', SHARED_MEMO_TOO_LARGE_MESSAGE, 413);
  }
  const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
  const fail = checkImageBytes(bytes, contentType);
  if (fail?.code === 'image-too-large') throw new ProductError('FILE_TOO_LARGE', SHARED_MEMO_TOO_LARGE_MESSAGE, 413);
  if (fail?.field === 'content_type') throw new ProductError('UNSUPPORTED_FILE', '파일 내용이 PNG·JPG·WebP 이미지가 아니에요. 다른 파일을 골라 주세요.', 422);
  if (fail) throw new ProductError('INVALID_INPUT', '이미지 내용을 확인해 주세요.');
  return { contentType, bytes };
}

function parseTextBody(body: unknown): { baseMemoVersion: number; text: string } {
  const input = objectBody(body);
  const base = input.baseMemoVersion;
  if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) throw new ProductError('INVALID_INPUT', '최신 메모를 불러온 뒤 다시 저장해 주세요.');
  if (typeof input.text !== 'string') throw new ProductError('INVALID_INPUT', '메모 내용을 확인해 주세요.');
  if (memoTextLength(input.text) > SHARED_MEMO_MAX_TEXT) {
    throw new ProductError('INVALID_INPUT', `공용 메모는 ${SHARED_MEMO_MAX_TEXT.toLocaleString('ko-KR')}자까지 쓸 수 있어요.`);
  }
  return { baseMemoVersion: base, text: input.text };
}

// rest = 'shared-memo' 뒤 경로([] | ['images'] | ['images', imageId]). 확장이 볼 수 있는 작업(등록된 인플루언서의 작업)만 — 작업 상세 GET과 같은 기준.
export async function extensionSharedMemo(
  sql: postgres.Sql, req: Request, actor: Member, taskId: string, rest: string[], body: unknown,
): Promise<{ data: unknown; status?: number }> {
  const method = req.method;
  const [part, imageId, extra] = rest;
  if (extra !== undefined || (part !== undefined && part !== 'images')) throw productMissing();
  const owner = await findTaskHandle(sql, taskId);
  if (!owner?.handle || !owner.personId) throw productMissing();
  const memoActor: MemoActor = { product: 'x-deck', id: actor.id, name: actor.name };
  const files = sharedMemoFiles();

  if (part === undefined) {
    if (method === 'GET') return { data: toExtSharedMemo(await getSharedMemo(sql, taskId)) };
    if (method === 'PATCH') {
      const input = parseTextBody(body);
      return { data: await productOperation(sql, actor, req, body, async (tx) => {
        const r = await saveSharedMemoText(tx, taskId, { ...input, actor: memoActor, requireAssigned: true });
        if (r === 'task-not-found') throw productMissing();
        if (r === 'not-assigned') throw notAssigned();
        // 충돌은 저장하지 않는다(트랜잭션이 되돌아가 같은 키 재시도도 다시 판정). 화면은 내 글을 남기고 최신을 다시 불러온다.
        if (r.kind === 'conflict') throw new ProductError('VERSION_CONFLICT', conflictMessage(r.memo), 409);
        return { result: r.kind, memo: toExtSharedMemo(r.memo) };
      }) };
    }
    throw productMissing();
  }

  if (imageId === undefined) {
    if (method !== 'POST') throw productMissing();
    const image = parseImageBody(body);
    return { status: 201, data: await productOperation(sql, actor, req, body, async (tx) => {
      const r = await addSharedMemoImage(tx, taskId, { ...image, actor: memoActor, requireAssigned: true }, files);
      if (r === 'task-not-found') throw productMissing();
      if (r === 'not-assigned') throw notAssigned();
      if (r === 'limit') throw new ProductError('STATE_CHANGED', SHARED_MEMO_LIMIT_MESSAGE, 409);
      return { image: toExtImage(r.image), memo: toExtSharedMemo(r.memo) };
    }) };
  }

  if (method === 'GET') {
    const image = await getSharedMemoImage(sql, taskId, imageId);
    if (!image) throw new ProductError('RESOURCE_NOT_FOUND', '지워진 이미지예요. 메모를 새로 불러와 주세요.', 404);
    const file = await files.download(image.path);
    if (!file) throw new ProductError('PROVIDER_UNAVAILABLE', '이미지를 불러오지 못했어요. 잠시 후 다시 열어 주세요.', 503);
    const data = Buffer.from(await file.body.arrayBuffer()).toString('base64');
    return { data: { id: image.id, contentType: image.contentType, data } };
  }
  if (method === 'DELETE') {
    const r = await deleteSharedMemoImage(sql, taskId, imageId, { actor: memoActor, requireAssigned: true }, files);
    if (r === 'image-not-found') throw new ProductError('RESOURCE_NOT_FOUND', '이미 지워진 이미지예요. 메모를 새로 불러왔어요.', 404);
    if (r === 'task-not-found') throw productMissing();
    if (r === 'not-assigned') throw notAssigned();
    return { data: { memo: toExtSharedMemo(r.memo) } };
  }
  throw productMissing();
}
