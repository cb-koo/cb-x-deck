// 공용 메모(정산팀과 함께, 094) — DB·저장소를 만지지 않는 순수 모듈. 화면(클라이언트 컴포넌트)도 여기서 import한다.
// 설계: cb-marketing-ex docs/api/settlement-handoff/31_공용동기화메모_설계_20261221.md. 계약: docs/api/settlement-shared-memo-api.md.
// 저장(DB)은 sharedMemoStore.ts, 파일(저장소)은 sharedMemoFiles.ts.
import { kstDateTime, kstMonthDay } from './datetime.ts';

// 상한 — 마이그레이션 094의 check 제약·버킷 file_size_limit과 반드시 같은 값.
export const SHARED_MEMO_MAX_TEXT = 2000;
export const SHARED_MEMO_MAX_IMAGES = 5;
export const SHARED_MEMO_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const SHARED_MEMO_MIME = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type SharedMemoMime = (typeof SHARED_MEMO_MIME)[number];
const EDITOR_NAME_MAX = 100;
const EDITOR_ID_MAX = 100;

export type MemoProduct = 'x-deck' | 'settlement';
export interface MemoActor { product: MemoProduct; id: string | null; name: string }

export interface SharedMemoImage {
  id: string;
  path: string;            // 저장소 경로 — 밖으로 내보내지 않는다(정산엔 고정 주소, 화면엔 서명 주소)
  contentType: SharedMemoMime;
  sizeBytes: number;
  uploadedAt: string;      // ISO
  uploadedBy: MemoActor;
}
export interface SharedMemo {
  taskId: string;
  memoVersion: number;     // 글을 저장할 때만 오른다(0 = 아직 안 씀)
  text: string;
  updatedAt: string | null;          // 글·이미지 어느 쪽이든 마지막 변경. 아직 아무것도 안 했으면 null
  updatedBy: MemoActor | null;
  images: SharedMemoImage[];         // 올린 순
}

export const emptySharedMemo = (taskId: string): SharedMemo => ({ taskId, memoVersion: 0, text: '', updatedAt: null, updatedBy: null, images: [] });

// 글자 수 — Postgres char_length와 같은 기준(코드 포인트). JS length(UTF-16)로 세면 이모지가 2자로 세져 DB와 어긋난다.
export const memoTextLength = (s: string): number => [...s].length;

// ─────────────────────────── 정산(외부 API) 응답 모양 — 계약 §2 ───────────────────────────
// 계약에 적힌 키만 싣는다(정산 파서가 모르는 키를 경고로 다룬다, 2026-12-21 합의).
export interface ExternalSharedMemo {
  task_id: string;
  memo_version: number;
  text: string;
  updated_at: string | null;
  updated_by: { product: MemoProduct; name: string } | null;
  images: ExternalSharedMemoImage[];
}
export interface ExternalSharedMemoImage {
  id: string; url: string; content_type: SharedMemoMime; size_bytes: number; uploaded_at: string;
  uploaded_by: { product: MemoProduct; name: string };
}

// 이미지 주소는 만료 없는 고정 주소 — 정산 키로만 열린다. origin은 호출한 라우트의 new URL(req.url).origin(스테이징·운영이 갈리지 않게).
export const externalSharedMemoImageUrl = (origin: string, requestId: string, imageId: string) =>
  `${origin}/api/external/settlement/requests/${requestId}/shared-memo/images/${imageId}`;

export function toExternalImage(img: SharedMemoImage, origin: string, requestId: string): ExternalSharedMemoImage {
  return {
    id: img.id, url: externalSharedMemoImageUrl(origin, requestId, img.id), content_type: img.contentType, size_bytes: img.sizeBytes,
    uploaded_at: img.uploadedAt, uploaded_by: { product: img.uploadedBy.product, name: img.uploadedBy.name },
  };
}
export function toExternalSharedMemo(m: SharedMemo, origin: string, requestId: string): ExternalSharedMemo {
  return {
    task_id: m.taskId, memo_version: m.memoVersion, text: m.text, updated_at: m.updatedAt,
    updated_by: m.updatedBy ? { product: m.updatedBy.product, name: m.updatedBy.name } : null,
    images: m.images.map((i) => toExternalImage(i, origin, requestId)),
  };
}

// ─────────────────────────── 받은 본문 해석(순수) ───────────────────────────
export type ParseFail = { ok: false; status: 400 | 413; code: 'bad-request' | 'image-too-large'; field: string };
const bad = (field: string): ParseFail => ({ ok: false, status: 400, code: 'bad-request', field });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// 정산이 보낸 작성자. 이름은 그쪽 값을 쓴다(상태 전송의 operator와 같은 방식). 어느 프로덕트인지는 본문이 아니라 키로 정한다 — 여기서 받지 않는다.
export function parseEditor(v: unknown): { id: string | null; name: string } | null {
  if (!isObj(v)) return null;
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (!name || name.length > EDITOR_NAME_MAX) return null;
  let id: string | null = null;
  if (typeof v.id === 'string' && v.id.trim()) id = v.id.trim();
  else if (typeof v.id === 'number' && Number.isFinite(v.id)) id = String(v.id);
  else if (v.id !== undefined && v.id !== null) return null;
  if (id && id.length > EDITOR_ID_MAX) return null;
  return { id, name };
}

export function parseTextField(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  return memoTextLength(v) <= SHARED_MEMO_MAX_TEXT ? v : null;
}

export type MemoPut = { baseMemoVersion: number; text: string; editor: { id: string | null; name: string } };
// PUT shared-memo 본문 { base_memo_version, text, editor: { id, name } }
export function parseMemoPut(body: unknown): { ok: true; value: MemoPut } | ParseFail {
  if (!isObj(body)) return bad('body');
  const base = body.base_memo_version;
  if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) return bad('base_memo_version');
  const text = parseTextField(body.text);
  if (text === null) return bad('text');
  const editor = parseEditor(body.editor);
  if (!editor) return bad('editor');
  return { ok: true, value: { baseMemoVersion: base, text, editor } };
}

// 파일 앞부분으로 실제 형식을 본다 — 선언한 형식과 다르면 거절한다(이미지가 아닌 파일을 이미지라고 올리는 것을 막는다).
export function sniffImageMime(b: Uint8Array): SharedMemoMime | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

export function normalizeMime(v: unknown): SharedMemoMime | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().toLowerCase();
  if (m === 'image/jpg') return 'image/jpeg';
  return (SHARED_MEMO_MIME as readonly string[]).includes(m) ? (m as SharedMemoMime) : null;
}

// 바이트 검사(형식·크기) — 정산 API와 우리 화면 업로드가 함께 쓴다
export function checkImageBytes(bytes: Uint8Array, declared: SharedMemoMime): ParseFail | null {
  if (bytes.length === 0) return bad('data_base64');
  if (bytes.length > SHARED_MEMO_MAX_IMAGE_BYTES) return { ok: false, status: 413, code: 'image-too-large', field: 'data_base64' };
  if (sniffImageMime(bytes) !== declared) return bad('content_type');
  return null;
}

export type ImagePost = { filename: string; contentType: SharedMemoMime; bytes: Uint8Array; editor: { id: string | null; name: string } };
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
// POST shared-memo/images 본문 { filename, content_type, data_base64, editor }
export function parseImagePost(body: unknown): { ok: true; value: ImagePost } | ParseFail {
  if (!isObj(body)) return bad('body');
  const contentType = normalizeMime(body.content_type);
  if (!contentType) return bad('content_type');
  const editor = parseEditor(body.editor);
  if (!editor) return bad('editor');
  const filename = typeof body.filename === 'string' ? body.filename.slice(0, 200) : '';
  if (typeof body.data_base64 !== 'string') return bad('data_base64');
  // data URI 머리(data:image/png;base64,)가 붙어 와도 받아 준다 — 순수 base64만 본다
  const b64 = body.data_base64.replace(/^data:[^,]*;base64,/i, '').replace(/\s+/g, '');
  if (!b64 || !B64_RE.test(b64)) return bad('data_base64');
  // base64 4글자 = 3바이트 — 디코드 전에 크기를 가늠해 큰 값을 일찍 쳐낸다(메모리 보호)
  if (Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0) > SHARED_MEMO_MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, code: 'image-too-large', field: 'data_base64' };
  }
  const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
  const err = checkImageBytes(bytes, contentType);
  if (err) return err;
  return { ok: true, value: { filename, contentType, bytes, editor } };
}

// DELETE 본문 { editor }는 선택 — 없거나 읽을 수 없으면 이름 '정산'으로 남긴다(계약 §5, 31 §3 원문 그대로의 클라이언트도 200).
export const SETTLEMENT_DEFAULT_EDITOR = { id: null, name: '정산' } as const;
export function parseOptionalEditor(body: unknown): { id: string | null; name: string } {
  return (isObj(body) && parseEditor(body.editor)) || { ...SETTLEMENT_DEFAULT_EDITOR };
}

export const SHARED_MEMO_EXT: Record<SharedMemoMime, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
export const sharedMemoImagePath = (taskId: string, imageId: string, mime: SharedMemoMime) => `task/${taskId}/${imageId}.${SHARED_MEMO_EXT[mime]}`;

// ─────────────────────────── 화면 문구(UX 원칙 1·3) ───────────────────────────
export const memoProductLabel = (p: MemoProduct) => (p === 'settlement' ? '정산' : 'x-deck');
const who = (a: MemoActor) => (a.name ? `${memoProductLabel(a.product)} · ${a.name}` : memoProductLabel(a.product));
const timeOf = (iso: string) => kstDateTime(iso).slice(11);

// "마지막 수정: 정산 · 홍길동 · 12/21 14:03" — 아직 아무것도 안 했으면 null(화면이 줄을 그리지 않는다)
export function lastEditedLine(m: Pick<SharedMemo, 'updatedAt' | 'updatedBy'>): string | null {
  if (!m.updatedAt || !m.updatedBy) return null;
  return `마지막 수정: ${who(m.updatedBy)} · ${kstMonthDay(m.updatedAt)} ${timeOf(m.updatedAt)}`;
}

// "x-deck · 김○○ · 12/20 올림"
export const imageUploadedLine = (img: Pick<SharedMemoImage, 'uploadedAt' | 'uploadedBy'>) => `${who(img.uploadedBy)} · ${kstMonthDay(img.uploadedAt)} 올림`;

// 판이 어긋나 저장이 거절됐을 때(31 §4). 자동으로 합치지 않는다 — 최신을 불러오고 내 글은 따로 남겨 둔다.
export function conflictMessage(latest: Pick<SharedMemo, 'updatedAt' | 'updatedBy'>): string {
  const head = latest.updatedAt && latest.updatedBy ? `${who(latest.updatedBy)} · ${kstMonthDay(latest.updatedAt)} ${timeOf(latest.updatedAt)}에 먼저 고쳤어요.` : '다른 곳에서 먼저 고쳤어요.';
  return `${head} 최신 내용을 불러왔어요. 내가 쓴 글은 아래에 남겨 뒀어요(복사해서 다시 넣어 주세요).`;
}

// 화면에서 고른 파일 검사 — 서버도 같은 상한으로 다시 본다
export function sharedMemoFileError(file: { type: string; size: number }, currentCount: number): string | null {
  if (currentCount >= SHARED_MEMO_MAX_IMAGES) return SHARED_MEMO_LIMIT_MESSAGE;
  if (!normalizeMime(file.type)) return 'PNG·JPG·WebP 이미지만 올릴 수 있어요';
  if (file.size > SHARED_MEMO_MAX_IMAGE_BYTES) return SHARED_MEMO_TOO_LARGE_MESSAGE;
  return null;
}

// ─────────────────────────── 우리 화면(내부 API) 모양 ───────────────────────────
// 저장소 경로 대신 짧은 서명 주소(url)를 싣는다 — 볼 때마다 서버가 새로 만든다. 서명에 실패하면 null(화면이 '이미지를 불러오지 못했어요').
export type ScreenSharedMemoImage = Omit<SharedMemoImage, 'path'> & { url: string | null };
export type ScreenSharedMemo = Omit<SharedMemo, 'images'> & { images: ScreenSharedMemoImage[] };
export const SCREEN_SIGN_SECONDS = 3600;
export const SHARED_MEMO_NOT_ASSIGNED_MESSAGE = '인플루언서를 배정하면 공용 메모를 쓸 수 있어요';
export const SHARED_MEMO_LIMIT_MESSAGE = `이미지는 ${SHARED_MEMO_MAX_IMAGES}장까지예요 — 하나를 지운 뒤 올려 주세요`;
export const SHARED_MEMO_TOO_LARGE_MESSAGE = '2MB를 넘어요 — 크기를 줄여서 다시 올려 주세요';
