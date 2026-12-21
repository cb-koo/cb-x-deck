import type postgres from 'postgres';
import { isUuidLike } from './uuid.ts';
import {
  emptySharedMemo, sharedMemoImagePath, SHARED_MEMO_MAX_IMAGES, SCREEN_SIGN_SECONDS,
  type MemoActor, type MemoProduct, type SharedMemo, type SharedMemoImage, type SharedMemoMime, type ScreenSharedMemo, type ScreenSharedMemoImage,
} from './sharedMemo.ts';
import type { SharedMemoFiles } from './sharedMemoFiles.ts';

// 공용 메모(정산팀과 함께, 094) 저장소. 원본은 여기 한 곳 — 정산은 외부 API로, 우리 화면은 내부 API로 같은 함수를 부른다.
// 규칙(설계 31 §2·§4·§5):
//  - 판 번호(memo_version)는 글만 지킨다. 글을 저장할 때만 1 오르고, 화면을 열 때 받은 판과 다르면 거절(conflict)한다.
//  - 이미지 추가·삭제는 판 번호를 보지도 올리지도 않는다. 마지막 수정(updated_*)과 이력은 남긴다.
//  - payment_request는 읽기만 한다 — updated_at을 건드리면 정산 폴링에 의미 없는 변경이 흘러간다(31 §10).
//  - 같은 작업의 메모 작업은 메모 행을 잠가 줄을 세운다. 작업 행은 key share로 잡아 그 사이 지워지지 않게만 한다(다른 칸 수정은 막지 않는다).
// 이 모듈은 campaignTaskStore를 import하지 않는다(그쪽이 삭제 때 이쪽을 부른다 — 순환 없음).

type MemoRow = {
  task_id: string; text: string; memo_version: number; updated_at: Date | null;
  updated_by_product: MemoProduct | null; updated_by_name: string; updated_by_id: string | null;
};
type ImageRow = {
  id: string; task_id: string; path: string; content_type: SharedMemoMime; size_bytes: number;
  uploaded_by_product: MemoProduct; uploaded_by_name: string; uploaded_by_id: string | null; created_at: Date;
};

const toImage = (r: ImageRow): SharedMemoImage => ({
  id: r.id, path: r.path, contentType: r.content_type, sizeBytes: r.size_bytes, uploadedAt: new Date(r.created_at).toISOString(),
  uploadedBy: { product: r.uploaded_by_product, name: r.uploaded_by_name, id: r.uploaded_by_id },
});
function toMemo(taskId: string, m: MemoRow | undefined, images: ImageRow[]): SharedMemo {
  if (!m) return { ...emptySharedMemo(taskId), images: images.map(toImage) };
  return {
    taskId, memoVersion: m.memo_version, text: m.text,
    updatedAt: m.updated_at ? new Date(m.updated_at).toISOString() : null,
    updatedBy: m.updated_at && m.updated_by_product ? { product: m.updated_by_product, name: m.updated_by_name, id: m.updated_by_id } : null,
    images: images.map(toImage),
  };
}

// 아직 안 쓴 메모는 판 0·빈 글(행이 없어도 같은 모양). 작업이 있는지는 부르는 쪽이 본다.
export async function getSharedMemo(sql: postgres.Sql, taskId: string): Promise<SharedMemo> {
  const [m] = await sql<MemoRow[]>`select task_id, text, memo_version, updated_at, updated_by_product, updated_by_name, updated_by_id
    from task_shared_memo where task_id = ${taskId}`;
  const images = await sql<ImageRow[]>`select * from task_shared_memo_image where task_id = ${taskId} order by created_at, id`;
  return toMemo(taskId, m, images);
}

// 정산 요청 → 작업. 요청이 없으면 request-not-found, 요청은 있는데 작업이 지워졌으면(task_id가 set null) task-deleted(31 §3·§5).
export type RequestTask = { kind: 'ok'; taskId: string } | { kind: 'request-not-found' } | { kind: 'task-deleted' };
export async function resolveRequestTask(sql: postgres.Sql, requestId: string): Promise<RequestTask> {
  if (!isUuidLike(requestId)) return { kind: 'request-not-found' };
  const [r] = await sql<Array<{ task_id: string | null }>>`select task_id from payment_request where id = ${requestId}`;
  if (!r) return { kind: 'request-not-found' };
  return r.task_id ? { kind: 'ok', taskId: r.task_id } : { kind: 'task-deleted' };
}

type LockFail = 'task-not-found' | 'not-assigned';
// 작업이 있는지(그 사이 지워지지 않게 key share) 보고, 메모 행을 만들어(없으면) 잠근다. requireAssigned — 우리 화면은 인플 배정 뒤에만 쓴다(31 §7).
async function lockMemo(tx: postgres.Sql, taskId: string, requireAssigned: boolean): Promise<{ memo: MemoRow; campaignId: string } | LockFail> {
  const [t] = await tx<Array<{ campaign_id: string; influencer_handle: string | null }>>`
    select campaign_id, influencer_handle from campaign_task where id = ${taskId} for key share`;
  if (!t) return 'task-not-found';
  if (requireAssigned && !t.influencer_handle) return 'not-assigned';
  await tx`insert into task_shared_memo (task_id) values (${taskId}) on conflict (task_id) do nothing`;
  const [memo] = await tx<MemoRow[]>`select task_id, text, memo_version, updated_at, updated_by_product, updated_by_name, updated_by_id
    from task_shared_memo where task_id = ${taskId} for update`;
  return { memo, campaignId: t.campaign_id };
}

const begin = <T>(sql: postgres.Sql, run: (tx: postgres.Sql) => Promise<T>): Promise<T> =>
  ('savepoint' in sql ? run(sql) : sql.begin((tx) => run(tx as unknown as postgres.Sql))) as Promise<T>;

async function insertHistory(tx: postgres.Sql, h: {
  taskId: string; campaignId: string | null; kind: 'text' | 'image-added' | 'image-deleted' | 'deleted';
  memoVersion: number; text: string; image: unknown; actor: MemoActor;
}): Promise<void> {
  await tx`insert into task_shared_memo_history (task_id, campaign_id, kind, memo_version, text, image, by_product, by_name, by_id)
    values (${h.taskId}, ${h.campaignId}, ${h.kind}, ${h.memoVersion}, ${h.text}, ${h.image === null ? null : tx.json(h.image as postgres.JSONValue)},
            ${h.actor.product}, ${h.actor.name}, ${h.actor.id})`;
}

// ─────────────────────────── 글 저장 ───────────────────────────
// saved — 판 +1. unchanged — 지금 글과 같아 아무것도 바꾸지 않았다(판 번호와 상관없이 성공: 정산 쪽 재시도가 충돌로 보이지 않게).
// conflict — 받은 판(base)이 지금 판과 다르다. 최신 메모를 함께 돌려준다(화면은 내 글을 지우지 않고 남긴다).
export type SaveTextResult = { kind: 'saved' | 'unchanged' | 'conflict'; memo: SharedMemo } | LockFail;
export async function saveSharedMemoText(
  sql: postgres.Sql, taskId: string,
  input: { baseMemoVersion: number; text: string; actor: MemoActor; requireAssigned?: boolean },
): Promise<SaveTextResult> {
  if (!isUuidLike(taskId)) return 'task-not-found';
  return begin(sql, async (tx) => {
    const locked = await lockMemo(tx, taskId, !!input.requireAssigned);
    if (typeof locked === 'string') return locked;
    const { memo: cur, campaignId } = locked;
    if (input.text === cur.text) return { kind: 'unchanged' as const, memo: await getSharedMemo(tx, taskId) };
    if (input.baseMemoVersion !== cur.memo_version) return { kind: 'conflict' as const, memo: await getSharedMemo(tx, taskId) };
    const next = cur.memo_version + 1;
    await tx`update task_shared_memo
                set text = ${input.text}, memo_version = ${next}, updated_at = now(),
                    updated_by_product = ${input.actor.product}, updated_by_name = ${input.actor.name}, updated_by_id = ${input.actor.id}
              where task_id = ${taskId}`;
    await insertHistory(tx, { taskId, campaignId, kind: 'text', memoVersion: next, text: input.text, image: null, actor: input.actor });
    return { kind: 'saved' as const, memo: await getSharedMemo(tx, taskId) };
  });
}

// ─────────────────────────── 이미지 ───────────────────────────
export type AddImageResult = { kind: 'added'; image: SharedMemoImage; memo: SharedMemo } | 'limit' | LockFail;
// 파일을 먼저 올리고(트랜잭션 밖), 작업 행·메모 행을 잠근 뒤 장수를 다시 세어 행을 넣는다. 거절되거나 실패하면 올린 파일을 지운다 —
// 트랜잭션 안에서 저장소를 만지면 롤백과 어긋난다(payment-info 라우트와 같은 판단). 고아 파일은 비공개 버킷이라 새지 않는다.
export async function addSharedMemoImage(
  sql: postgres.Sql, taskId: string,
  input: { contentType: SharedMemoMime; bytes: Uint8Array; actor: MemoActor; requireAssigned?: boolean },
  files: SharedMemoFiles,
): Promise<AddImageResult> {
  if (!isUuidLike(taskId)) return 'task-not-found';
  // 가벼운 사전 확인 — 어차피 거절될 업로드를 하지 않는다. 최종 판정은 아래 잠근 트랜잭션이 한다.
  const [pre] = await sql<Array<{ influencer_handle: string | null; n: number }>>`
    select t.influencer_handle, (select count(*)::int from task_shared_memo_image i where i.task_id = t.id) as n
      from campaign_task t where t.id = ${taskId}`;
  if (!pre) return 'task-not-found';
  if (input.requireAssigned && !pre.influencer_handle) return 'not-assigned';
  if (pre.n >= SHARED_MEMO_MAX_IMAGES) return 'limit';

  const imageId = crypto.randomUUID();
  const path = sharedMemoImagePath(taskId, imageId, input.contentType);
  await files.upload(path, input.bytes, input.contentType);
  let result: AddImageResult;
  try {
    result = await begin(sql, async (tx) => {
      const locked = await lockMemo(tx, taskId, !!input.requireAssigned);
      if (typeof locked === 'string') return locked;
      const [{ n }] = await tx<Array<{ n: number }>>`select count(*)::int as n from task_shared_memo_image where task_id = ${taskId}`;
      if (n >= SHARED_MEMO_MAX_IMAGES) return 'limit' as const;
      const [img] = await tx<ImageRow[]>`
        insert into task_shared_memo_image (id, task_id, path, content_type, size_bytes, uploaded_by_product, uploaded_by_name, uploaded_by_id)
        values (${imageId}, ${taskId}, ${path}, ${input.contentType}, ${input.bytes.length}, ${input.actor.product}, ${input.actor.name}, ${input.actor.id})
        returning *`;
      await tx`update task_shared_memo set updated_at = now(), updated_by_product = ${input.actor.product},
                  updated_by_name = ${input.actor.name}, updated_by_id = ${input.actor.id} where task_id = ${taskId}`;
      await insertHistory(tx, { taskId, campaignId: locked.campaignId, kind: 'image-added', memoVersion: locked.memo.memo_version, text: locked.memo.text,
        image: { id: img.id, path, content_type: img.content_type, size_bytes: img.size_bytes }, actor: input.actor });
      return { kind: 'added' as const, image: toImage(img), memo: await getSharedMemo(tx, taskId) };
    });
  } catch (e) {
    await removeQuietly(files, [path], 'add-failed');
    throw e;
  }
  if (typeof result === 'string') await removeQuietly(files, [path], 'add-rejected');
  return result;
}

export type DeleteImageResult = { kind: 'deleted'; memo: SharedMemo } | 'image-not-found' | LockFail;
// 행을 지운 뒤(커밋 후) 파일을 지운다 — 반대 순서면 롤백됐을 때 행은 있는데 파일이 없는 깨진 이미지가 남는다.
export async function deleteSharedMemoImage(
  sql: postgres.Sql, taskId: string, imageId: string,
  input: { actor: MemoActor; requireAssigned?: boolean }, files: SharedMemoFiles,
): Promise<DeleteImageResult> {
  if (!isUuidLike(taskId)) return 'task-not-found';
  if (!isUuidLike(imageId)) return 'image-not-found';
  const r = await begin(sql, async (tx) => {
    const locked = await lockMemo(tx, taskId, !!input.requireAssigned);
    if (typeof locked === 'string') return locked;
    const [img] = await tx<ImageRow[]>`delete from task_shared_memo_image where id = ${imageId} and task_id = ${taskId} returning *`;
    if (!img) return 'image-not-found' as const;
    await tx`update task_shared_memo set updated_at = now(), updated_by_product = ${input.actor.product},
                updated_by_name = ${input.actor.name}, updated_by_id = ${input.actor.id} where task_id = ${taskId}`;
    await insertHistory(tx, { taskId, campaignId: locked.campaignId, kind: 'image-deleted', memoVersion: locked.memo.memo_version, text: locked.memo.text,
      image: { id: img.id, path: img.path, content_type: img.content_type, size_bytes: img.size_bytes }, actor: input.actor });
    return { kind: 'deleted' as const, memo: await getSharedMemo(tx, taskId), path: img.path };
  });
  if (typeof r === 'string') return r;
  await removeQuietly(files, [r.path], 'image-deleted');
  return { kind: 'deleted', memo: r.memo };
}

// 이미지 한 장(정산 바이트 내려받기). 그 작업의 이미지가 아니면 null — 남의 작업 이미지 id로 받아갈 수 없다.
export async function getSharedMemoImage(sql: postgres.Sql, taskId: string, imageId: string): Promise<SharedMemoImage | null> {
  if (!isUuidLike(taskId) || !isUuidLike(imageId)) return null;
  const [r] = await sql<ImageRow[]>`select * from task_shared_memo_image where id = ${imageId} and task_id = ${taskId}`;
  return r ? toImage(r) : null;
}

export async function listSharedMemoHistory(sql: postgres.Sql, taskId: string): Promise<Array<{
  id: string; kind: string; memoVersion: number; text: string; image: unknown; by: MemoActor; at: string;
}>> {
  const rows = await sql<Array<{ id: string; kind: string; memo_version: number; text: string; image: unknown; by_product: MemoProduct; by_name: string; by_id: string | null; at: Date }>>`
    select h.id::text as id, h.kind, h.memo_version, h.text, h.image, h.by_product, h.by_name, h.by_id, h.at
      from task_shared_memo_history h where h.task_id = ${taskId} order by h.id`;   // 숫자 순서 — 별칭(text)으로 정렬하면 10이 2보다 앞선다
  return rows.map((r) => ({ id: r.id, kind: r.kind, memoVersion: r.memo_version, text: r.text, image: r.image, by: { product: r.by_product, name: r.by_name, id: r.by_id }, at: new Date(r.at).toISOString() }));
}

// 우리 화면용 — 경로를 빼고 짧은 서명 주소를 붙인다(만료되는 주소는 우리 화면 안에서만 쓴다, 31 §6)
export async function toScreenMemo(memo: SharedMemo, files: SharedMemoFiles): Promise<ScreenSharedMemo> {
  let signed = new Map<string, string>();
  try { signed = await files.sign(memo.images.map((i) => i.path), SCREEN_SIGN_SECONDS); }
  catch (e) { console.error('[shared-memo] 서명 주소 만들기 실패', { err: e instanceof Error ? e.message : String(e) }); }
  return { ...memo, images: memo.images.map((i) => toScreenImage(i, signed.get(i.path) ?? null)) };
}
export function toScreenImage(i: SharedMemoImage, url: string | null): ScreenSharedMemoImage {
  const { path: _path, ...rest } = i;
  void _path;
  return { ...rest, url };
}

// ─────────────────────────── 작업·캠페인 삭제 (31 §5) ───────────────────────────
// 삭제 경로는 이 표들이 아직 없는 DB(094 이전 — 마이그레이션 전 스테이징 등)에서도 돌아야 한다. 운영은 빌드가 마이그레이션을 먼저 하지만,
// 표가 없다고 작업·캠페인 삭제가 통째로 실패하면 안 된다(reservationRecordsOf의 to_regclass 확인과 같은 태도). 없으면 남길 것도 지울 것도 없다.
async function sharedMemoReady(sql: postgres.Sql): Promise<boolean> {
  const [r] = await sql<Array<{ ready: boolean }>>`select to_regclass('task_shared_memo') is not null
    and to_regclass('task_shared_memo_image') is not null and to_regclass('task_shared_memo_history') is not null as ready`;
  return !!r?.ready;
}

// 익스텐션 작업 카드의 공용 메모 미리보기 — 목록 한 페이지(최대 20건)를 한 번에 읽는다. 글도 이미지도 없는 작업은 맵에 없다.
// 표가 없는 DB(094 이전)면 null — '메모 없음'과 '모름'을 구별해 응답에서 칸을 빼게 한다(확장은 칸이 없으면 옛 서버로 본다).
// 이미지가 있으면 메모 행도 있다(이미지를 올릴 때 lockMemo가 행을 만든다) — 메모 행에서 출발해도 빠지는 작업이 없다.
export type SharedMemoPreview = {
  excerpt: string; truncated: boolean; imageCount: number; memoVersion: number;
  updatedAt: string | null; updatedBy: { product: MemoProduct; name: string } | null;
};
const PREVIEW_CHARS = 100;
export async function sharedMemoPreviews(sql: postgres.Sql, taskIds: string[]): Promise<Map<string, SharedMemoPreview> | null> {
  if (!(await sharedMemoReady(sql))) return null;
  const ids = taskIds.filter(isUuidLike);
  const out = new Map<string, SharedMemoPreview>();
  if (!ids.length) return out;
  const rows = await sql<Array<MemoRow & { image_count: number }>>`
    select m.task_id, m.text, m.memo_version, m.updated_at, m.updated_by_product, m.updated_by_name, m.updated_by_id,
           (select count(*)::int from task_shared_memo_image i where i.task_id = m.task_id) as image_count
      from task_shared_memo m where m.task_id in ${sql(ids)}`;
  for (const r of rows) {
    if (!r.text && !r.image_count) continue;
    const chars = [...r.text.replace(/\s+/g, ' ').trim()];
    out.set(r.task_id, {
      excerpt: chars.slice(0, PREVIEW_CHARS).join(''), truncated: chars.length > PREVIEW_CHARS, imageCount: r.image_count, memoVersion: r.memo_version,
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
      updatedBy: r.updated_at && r.updated_by_product ? { product: r.updated_by_product, name: r.updated_by_name } : null,
    });
  }
  return out;
}

// 공용 메모에 글이나 이미지가 있는가 — 같은 방문 연결 작업 [되돌리기]가 '내용을 넣은 작업'으로 보고 막는다
export async function hasSharedMemoContent(sql: postgres.Sql, taskId: string): Promise<boolean> {
  if (!(await sharedMemoReady(sql))) return false;
  const [r] = await sql<Array<{ has: boolean }>>`select exists(select 1 from task_shared_memo where task_id = ${taskId} and text <> '')
    or exists(select 1 from task_shared_memo_image where task_id = ${taskId}) as has`;
  return !!r?.has;
}

// 메모 행·이미지 행은 FK(on delete cascade)가 함께 지운다. 여기서는 지워지기 직전의 글·이미지 목록을 이력(kind='deleted')에 남기고,
// 작업 삭제 기록(073)에 실을 요약을 돌려준다. 메모가 비어 있으면(행 없음·빈 글·이미지 없음) 아무것도 남기지 않는다.
export type SharedMemoDeletionSnapshot = {
  memoVersion: number; text: string; updatedAt: string | null; updatedBy: MemoActor | null;
  images: Array<{ id: string; path: string; contentType: string; sizeBytes: number; uploadedAt: string; uploadedBy: MemoActor }>;
};
export async function recordSharedMemoDeletion(
  tx: postgres.Sql, taskId: string, campaignId: string | null, actor: { id: string; name: string } | null,
): Promise<SharedMemoDeletionSnapshot | null> {
  if (!(await sharedMemoReady(tx))) return null;
  const memo = await getSharedMemo(tx, taskId);
  if (!memo.text && !memo.images.length) return null;
  const images = memo.images.map((i) => ({ id: i.id, path: i.path, contentType: i.contentType, sizeBytes: i.sizeBytes, uploadedAt: i.uploadedAt, uploadedBy: i.uploadedBy }));
  await insertHistory(tx, { taskId, campaignId, kind: 'deleted', memoVersion: memo.memoVersion, text: memo.text, image: images,
    actor: { product: 'x-deck', name: actor?.name ?? '', id: actor?.id ?? null } });
  return { memoVersion: memo.memoVersion, text: memo.text, updatedAt: memo.updatedAt, updatedBy: memo.updatedBy, images };
}

// 캠페인을 지우면 DB가 작업을 줄줄이 지운다(038 cascade) — 작업별 삭제 함수를 거치지 않으므로 여기서 작업마다 이력을 남긴다.
// 작업 삭제 기록(073)은 캠페인과 함께 사라지므로 이 이력이 유일한 흔적이다.
export async function recordSharedMemoDeletionForCampaign(tx: postgres.Sql, campaignId: string, actor: { id: string; name: string } | null): Promise<number> {
  if (!(await sharedMemoReady(tx))) return 0;
  const tasks = await tx<Array<{ task_id: string }>>`
    select distinct t.id as task_id from campaign_task t
      left join task_shared_memo m on m.task_id = t.id
      left join task_shared_memo_image i on i.task_id = t.id
     where t.campaign_id = ${campaignId} and (m.text <> '' or i.id is not null)`;
  let n = 0;
  for (const t of tasks) if (await recordSharedMemoDeletion(tx, t.task_id, campaignId, actor)) n += 1;
  return n;
}

// 파일 정리 — 지우기 전에 경로를 모아 두고(cascade 뒤엔 행이 없다), 커밋 뒤에 아직 행이 남아 있지 않은 것만 지운다.
// 삭제가 롤백됐으면 행이 그대로 있으므로 파일을 건드리지 않는다. 실패는 기록만 하고 넘긴다(고아 파일은 비공개 버킷이라 새지 않는다).
export async function sharedMemoPathsOfTasks(sql: postgres.Sql, taskIds: string[]): Promise<string[]> {
  const ids = taskIds.filter(isUuidLike);
  if (!ids.length || !(await sharedMemoReady(sql))) return [];
  const rows = await sql<Array<{ path: string }>>`
    select i.path from task_shared_memo_image i join campaign_task t on t.id = i.task_id
     where t.id in ${sql(ids)} or t.same_visit_of in ${sql(ids)}`;
  return rows.map((r) => r.path);
}
export async function sharedMemoPathsOfCampaign(sql: postgres.Sql, campaignId: string): Promise<string[]> {
  if (!isUuidLike(campaignId) || !(await sharedMemoReady(sql))) return [];
  const rows = await sql<Array<{ path: string }>>`
    select i.path from task_shared_memo_image i join campaign_task t on t.id = i.task_id where t.campaign_id = ${campaignId}`;
  return rows.map((r) => r.path);
}
export async function removeOrphanedSharedMemoFiles(sql: postgres.Sql, paths: string[], files: SharedMemoFiles): Promise<string[]> {
  if (!paths.length) return [];
  const alive = new Set((await sql<Array<{ path: string }>>`select path from task_shared_memo_image where path in ${sql(paths)}`).map((r) => r.path));
  const gone = paths.filter((p) => !alive.has(p));
  await removeQuietly(files, gone, 'owner-deleted');
  return gone;
}
// 지울 경로를 모은 뒤 run(삭제)을 하고, 끝나면 고아가 된 파일만 지운다. run이 던지면 파일은 건드리지 않는다.
export async function withSharedMemoFileCleanup<T>(
  sql: postgres.Sql, collect: () => Promise<string[]>, run: () => Promise<T>, files: SharedMemoFiles,
): Promise<T> {
  const paths = await collect();
  const result = await run();
  try { await removeOrphanedSharedMemoFiles(sql, paths, files); }
  catch (e) { console.error('[shared-memo] 삭제 뒤 파일 정리 실패', { count: paths.length, err: e instanceof Error ? e.message : String(e) }); }
  return result;
}

async function removeQuietly(files: SharedMemoFiles, paths: string[], why: string): Promise<void> {
  if (!paths.length) return;
  try { await files.remove(paths); }
  catch (e) { console.error('[shared-memo] 파일 지우기 실패', { why, count: paths.length, err: e instanceof Error ? e.message : String(e) }); }
}
