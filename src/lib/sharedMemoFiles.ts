// 공용 메모 이미지 파일(비공개 버킷 task-shared-memo, 094) — 서버 전용. 버킷에 저장소 정책이 없어 서비스 롤로만 만진다:
// 우리 화면(로그인 세션)도 정산(베어러 키)도 직접 열지 못하고, 이 서버를 거쳐서만 올리고 본다.
// 저장(DB) 함수가 이 인터페이스를 인자로 받는다 — 테스트는 가짜를 넘겨 실제 저장소 없이 돈다.
import { createClient as createAdminClient } from '@supabase/supabase-js';

export const SHARED_MEMO_BUCKET = 'task-shared-memo';

export interface SharedMemoFiles {
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  remove(paths: string[]): Promise<void>;
  download(path: string): Promise<{ body: Blob; contentType: string } | null>;
  // 우리 화면용 짧은 서명 주소. 정산으로 내보내지 않는다(만료되는 주소는 저장하거나 넘기지 않는다, 31 §6).
  sign(paths: string[], expiresIn: number): Promise<Map<string, string>>;
}

// 이 저장소에 서버 전용 Storage 클라이언트를 전역으로 두지 않는다(paymentQr.ts·proof 라우트와 같은 사정) — 호출마다 만든다.
function admin() {
  return createAdminClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

export const supabaseSharedMemoFiles: SharedMemoFiles = {
  async upload(path, bytes, contentType) {
    const { error } = await admin().storage.from(SHARED_MEMO_BUCKET).upload(path, bytes, { contentType, upsert: false });
    if (error) throw new Error(`공용 메모 이미지를 저장하지 못했어요: ${error.message}`);
  },
  async remove(paths) {
    if (!paths.length) return;
    const { error } = await admin().storage.from(SHARED_MEMO_BUCKET).remove(paths);
    if (error) throw new Error(`공용 메모 이미지를 지우지 못했어요: ${error.message}`);
  },
  async download(path) {
    const { data, error } = await admin().storage.from(SHARED_MEMO_BUCKET).download(path);
    if (error || !data) return null;
    return { body: data, contentType: data.type || 'application/octet-stream' };
  },
  async sign(paths, expiresIn) {
    const out = new Map<string, string>();
    if (!paths.length) return out;
    const { data, error } = await admin().storage.from(SHARED_MEMO_BUCKET).createSignedUrls(paths, expiresIn);
    if (error || !data) return out;
    for (const d of data) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
    return out;
  },
};

// 라우트가 쓰는 입구. 테스트만 가짜로 바꿔 끼운다(실제 저장소 없이 라우트를 끝까지 돌리려고) — 운영 코드는 바꾸지 않는다.
let testOverride: SharedMemoFiles | null = null;
export function sharedMemoFiles(): SharedMemoFiles { return testOverride ?? supabaseSharedMemoFiles; }
export function setSharedMemoFilesForTest(f: SharedMemoFiles | null): void { testOverride = f; }
