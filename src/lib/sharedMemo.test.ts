import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMemoPut, parseImagePost, parseOptionalEditor, parseEditor, memoTextLength, sniffImageMime, toExternalSharedMemo,
  lastEditedLine, imageUploadedLine, conflictMessage, sharedMemoFileError, emptySharedMemo, externalSharedMemoImageUrl,
  SHARED_MEMO_MAX_TEXT, SHARED_MEMO_MAX_IMAGE_BYTES, type SharedMemo,
} from './sharedMemo.ts';
import { describeExternalCall, type ExternalLogRow } from './externalLogCopy.ts';

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const JPG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_HEAD = Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'binary');

test('parseMemoPut — 판 번호·글·작성자 검사, 2000자는 글자(코드 포인트) 기준', () => {
  const ok = parseMemoPut({ base_memo_version: 3, text: '안녕', editor: { id: 'u1', name: ' 홍길동 ' } });
  assert.deepEqual(ok, { ok: true, value: { baseMemoVersion: 3, text: '안녕', editor: { id: 'u1', name: '홍길동' } } });
  // id는 선택, 숫자도 문자열로
  assert.deepEqual(parseMemoPut({ base_memo_version: 0, text: '', editor: { name: 'a' } }), { ok: true, value: { baseMemoVersion: 0, text: '', editor: { id: null, name: 'a' } } });
  assert.equal((parseMemoPut({ base_memo_version: 0, text: '', editor: { id: 7, name: 'a' } }) as { value: { editor: { id: string } } }).value.editor.id, '7');
  const field = (b: unknown) => { const r = parseMemoPut(b); return r.ok ? null : r.field; };
  assert.equal(field(null), 'body');
  assert.equal(field({ text: 'a', editor: { name: 'a' } }), 'base_memo_version');
  assert.equal(field({ base_memo_version: -1, text: 'a', editor: { name: 'a' } }), 'base_memo_version');
  assert.equal(field({ base_memo_version: 1.5, text: 'a', editor: { name: 'a' } }), 'base_memo_version');
  assert.equal(field({ base_memo_version: 0, text: 3, editor: { name: 'a' } }), 'text');
  assert.equal(field({ base_memo_version: 0, text: 'a' }), 'editor');
  assert.equal(field({ base_memo_version: 0, text: 'a', editor: { name: '  ' } }), 'editor');
  assert.equal(field({ base_memo_version: 0, text: 'a', editor: { id: {}, name: 'a' } }), 'editor');
  // 이모지 2000개 = 2000자(UTF-16으로는 4000) — DB char_length와 같은 기준이라 통과
  const emoji = '😀'.repeat(SHARED_MEMO_MAX_TEXT);
  assert.equal(memoTextLength(emoji), SHARED_MEMO_MAX_TEXT);
  assert.equal(parseMemoPut({ base_memo_version: 0, text: emoji, editor: { name: 'a' } }).ok, true);
  assert.equal(field({ base_memo_version: 0, text: 'a'.repeat(SHARED_MEMO_MAX_TEXT + 1), editor: { name: 'a' } }), 'text');
});

test('sniffImageMime — 파일 앞부분으로 PNG·JPG·WebP를 가린다', () => {
  assert.equal(sniffImageMime(PNG_1PX), 'image/png');
  assert.equal(sniffImageMime(JPG_HEAD), 'image/jpeg');
  assert.equal(sniffImageMime(WEBP_HEAD), 'image/webp');
  assert.equal(sniffImageMime(Buffer.from('GIF89a')), null);
  assert.equal(sniffImageMime(new Uint8Array()), null);
});

test('parseImagePost — 형식·크기·실제 내용 검사, data URI 머리와 image/jpg 별칭은 받아 준다', () => {
  const editor = { name: '정산 담당' };
  const ok = parseImagePost({ filename: 'a.png', content_type: 'image/png', data_base64: PNG_1PX.toString('base64'), editor });
  assert.ok(ok.ok);
  if (ok.ok) { assert.equal(ok.value.contentType, 'image/png'); assert.equal(ok.value.bytes.length, PNG_1PX.length); }
  const withHead = parseImagePost({ content_type: 'image/png', data_base64: `data:image/png;base64,${PNG_1PX.toString('base64')}`, editor });
  assert.ok(withHead.ok);
  const jpg = parseImagePost({ content_type: 'image/jpg', data_base64: JPG_HEAD.toString('base64'), editor });
  assert.ok(jpg.ok && jpg.value.contentType === 'image/jpeg');
  const fail = (b: unknown) => { const r = parseImagePost(b); return r.ok ? null : `${r.status}:${r.code}:${r.field}`; };
  assert.equal(fail({ content_type: 'image/gif', data_base64: 'R0lG', editor }), '400:bad-request:content_type');
  assert.equal(fail({ content_type: 'image/png', data_base64: PNG_1PX.toString('base64') }), '400:bad-request:editor');
  assert.equal(fail({ content_type: 'image/png', data_base64: '', editor }), '400:bad-request:data_base64');
  assert.equal(fail({ content_type: 'image/png', data_base64: '***', editor }), '400:bad-request:data_base64');
  // 이미지라고 했는데 내용이 다르다(JPG를 PNG라고) → 형식 오류
  assert.equal(fail({ content_type: 'image/png', data_base64: JPG_HEAD.toString('base64'), editor }), '400:bad-request:content_type');
  // 2MB 초과 → 413(디코드 전에 크기로 쳐낸다)
  const big = Buffer.alloc(SHARED_MEMO_MAX_IMAGE_BYTES + 1); PNG_1PX.copy(big);
  assert.equal(fail({ content_type: 'image/png', data_base64: big.toString('base64'), editor }), '413:image-too-large:data_base64');
  // 딱 2MB는 통과
  const edge = Buffer.alloc(SHARED_MEMO_MAX_IMAGE_BYTES); PNG_1PX.copy(edge);
  assert.equal(parseImagePost({ content_type: 'image/png', data_base64: edge.toString('base64'), editor }).ok, true);
});

test('parseOptionalEditor — DELETE 본문은 선택, 없거나 잘못되면 이름 "정산"', () => {
  assert.deepEqual(parseOptionalEditor(null), { id: null, name: '정산' });
  assert.deepEqual(parseOptionalEditor({}), { id: null, name: '정산' });
  assert.deepEqual(parseOptionalEditor({ editor: { name: '' } }), { id: null, name: '정산' });
  assert.deepEqual(parseOptionalEditor({ editor: { id: 'p1', name: '김결제' } }), { id: 'p1', name: '김결제' });
  assert.equal(parseEditor({ name: 'x'.repeat(101) }), null);
});

test('toExternalSharedMemo — 계약에 적힌 키만, 작성자 id·저장소 경로는 내보내지 않는다, 이미지는 고정 주소', () => {
  const memo: SharedMemo = {
    taskId: 't1', memoVersion: 2, text: '메모', updatedAt: '2026-12-21T05:03:00.000Z',
    updatedBy: { product: 'settlement', name: '홍길동', id: 'secret-id' },
    images: [{ id: 'i1', path: 'task/t1/i1.png', contentType: 'image/png', sizeBytes: 10, uploadedAt: '2026-12-20T01:00:00.000Z', uploadedBy: { product: 'x-deck', name: '김', id: 'm1' } }],
  };
  const ext = toExternalSharedMemo(memo, 'https://deck.example', 'r1');
  assert.deepEqual(Object.keys(ext).sort(), ['images', 'memo_version', 'task_id', 'text', 'updated_at', 'updated_by']);
  assert.deepEqual(ext.updated_by, { product: 'settlement', name: '홍길동' });
  assert.deepEqual(Object.keys(ext.images[0]).sort(), ['content_type', 'id', 'size_bytes', 'uploaded_at', 'uploaded_by', 'url']);
  assert.equal(ext.images[0].url, 'https://deck.example/api/external/settlement/requests/r1/shared-memo/images/i1');
  assert.equal(ext.images[0].url, externalSharedMemoImageUrl('https://deck.example', 'r1', 'i1'));
  assert.ok(!JSON.stringify(ext).includes('task/t1/i1.png'));
  assert.ok(!JSON.stringify(ext).includes('secret-id'));
  // 아직 안 쓴 메모
  assert.deepEqual(toExternalSharedMemo(emptySharedMemo('t2'), 'o', 'r'), { task_id: 't2', memo_version: 0, text: '', updated_at: null, updated_by: null, images: [] });
});

test('화면 문구 — 마지막 수정·이미지 올림·충돌 안내(한국 시각)', () => {
  const m = { updatedAt: '2026-12-21T05:03:00.000Z', updatedBy: { product: 'settlement' as const, name: '홍길동', id: null } };
  assert.equal(lastEditedLine(m), '마지막 수정: 정산 · 홍길동 · 12/21 14:03');
  assert.equal(lastEditedLine({ updatedAt: null, updatedBy: null }), null);
  assert.equal(imageUploadedLine({ uploadedAt: '2026-12-20T01:00:00.000Z', uploadedBy: { product: 'x-deck', name: '김', id: null } }), 'x-deck · 김 · 12/20 올림');
  assert.equal(conflictMessage({ updatedAt: '2026-12-21T05:03:00.000Z', updatedBy: { product: 'x-deck', name: '김', id: null } }),
    'x-deck · 김 · 12/21 14:03에 먼저 고쳤어요. 최신 내용을 불러왔어요. 내가 쓴 글은 아래에 남겨 뒀어요(복사해서 다시 넣어 주세요).');
  assert.equal(sharedMemoFileError({ type: 'image/png', size: 10 }, 0), null);
  assert.match(sharedMemoFileError({ type: 'image/png', size: 10 }, 5)!, /5장까지/);
  assert.match(sharedMemoFileError({ type: 'image/gif', size: 10 }, 0)!, /PNG·JPG·WebP/);
  assert.match(sharedMemoFileError({ type: 'image/png', size: SHARED_MEMO_MAX_IMAGE_BYTES + 1 }, 0)!, /2MB/);
});

test('호출 기록 문구 — 공용 메모 호출은 무엇을 했는지 사람 말로', () => {
  const row = (path: string, outcome: ExternalLogRow['outcome'], detail: string | null = null): ExternalLogRow => ({
    id: '1', at: '2026-12-21T00:00:00Z', method: 'GET', path, requestId: null, statusCode: 200, outcome, detail, sentStatus: null, query: null,
    ip: null, userAgent: null, body: null, target: null,
  });
  const base = '/api/external/settlement/requests/r1/shared-memo';
  assert.equal(describeExternalCall(row(base, 'ok')).line, '공용 메모를 읽었어요');
  assert.equal(describeExternalCall(row(`${base}/images/i1`, 'ok', 'image')).line, '공용 메모 이미지를 받아 갔어요');
  assert.equal(describeExternalCall(row(base, 'applied', 'saved')).line, '공용 메모 글을 고쳤어요');
  assert.match(describeExternalCall(row(base, 'applied', 'unchanged')).line, /같은 내용이라/);
  assert.equal(describeExternalCall(row(`${base}/images`, 'applied', 'image-added')).line, '공용 메모에 이미지를 올렸어요');
  assert.equal(describeExternalCall(row(`${base}/images/i1`, 'applied', 'image-deleted')).line, '공용 메모 이미지를 지웠어요');
  assert.match(describeExternalCall(row(base, 'conflict', 'memo-version-conflict')).line, /먼저 고친|다른 곳에서 고친/);
  assert.match(describeExternalCall(row(`${base}/images`, 'conflict', 'image-limit')).line, /5장/);
  assert.match(describeExternalCall(row(`${base}/images`, 'bad-request', 'image-too-large')).line, /2MB/);
  assert.match(describeExternalCall(row(base, 'not-found', 'task-deleted')).line, /작업이 지워진/);
  assert.equal(describeExternalCall(row(`${base}/images/i1`, 'not-found', 'storage-miss')).tone, 'bad');
  // 기존 경로는 그대로
  assert.equal(describeExternalCall(row('/api/external/settlement/requests/r1', 'ok')).line, '요청 1건을 조회했어요');
});
