import postgres from 'postgres';
import type { DraftStatus } from './draftStatus.ts';
import { parseTaskCost, sameTaskCost, type TaskCost } from './campaignCost.ts';
import { TARGETABLE_TYPES, type TaskType } from './campaignJudgment.ts';
import { tweetPermalink } from './tweetLink.ts';
import { isUuidLike } from './uuid.ts';
import { taskProofOf, type TaskProof } from './taskProofGuard.ts';
import { taskAgreementOf, type TaskAgreement } from './taskAgreementGuard.ts';
import { influencerChangeGuard, POSTED_TASK_MESSAGE, type CancelReason } from './campaignTaskInput.ts';
import { rosterHandleOf, hasLiveRequest } from './taskAssignGate.ts';   // 잎 모듈 — 순환 없음(그 파일 머리 주석)
import { judgeStoredAuthor, authorVerdictMessage, firstAssignMismatchMessage, type AuthorVerdict, type LiveAuthor } from './postAuthor.ts';   // 순수 모듈 — 순환 없음
import { reservationWriteGuard } from './reservationWriteGuard.ts';
import { reservationRecordsOf, hasReservationRecords, deleteReservationRecords, insertTaskDeletion } from './taskDeletionStore.ts';
import { recordSharedMemoDeletion } from './sharedMemoStore.ts';   // 잎 모듈 — campaignTaskStore를 import하지 않는다(순환 없음)
import { ProductError } from './productCommand.ts';
import { sameVisitCreateError, duplicateLinkMessage, duplicateTrackedMessage, canUndoLinked, SAME_VISIT_DELETE_CONFIRM_MESSAGE, SAME_VISIT_CANCEL_POSTED_MESSAGE,
         SAME_VISIT_UNDO_BLOCKED_MESSAGE, SAME_VISIT_UNDO_GONE_MESSAGE, SAME_VISIT_RESTORE_ORIGINAL_FIRST_MESSAGE } from './sameVisit.ts';   // 순수 모듈
// draftStore.ts가 attachDraft를 값으로 import해(순환 확인: grep -n campaignTaskStore src/lib/draftStore.ts) 여기서
// getDraft/updateDraft를 정적으로 값 import하면 campaignTaskStore ↔ draftStore 순환이 생긴다 — 타입만 값 없이 가져온다.
import type { PaymentFee } from './influencerPayment.ts';
import { peerRatios, bandRatio, type DiffAckKind, type MismatchSource } from './settlementDisplay.ts';   // settlementDisplay는 순수 모듈(이 파일을 import하지 않는다) — 값 순환 없음
import { kstDate } from './datetime.ts';
import type { DraftRow } from './draftStore.ts';
import { guideMessageKoOf, type GuideMessageKo } from './guideMessage.ts';
// influencerSync.ts 자체는 campaignTaskStore를 import하지 않지만, 전이 그래프까지 확인하면
// campaignTaskStore → influencerSync → influencerStore(값 import: draftVersionHash from draftStore,
// listInfluencerCampaigns from campaignStore) → draftStore → campaignTaskStore(값 import: attachDraft)로
// 순환이 생긴다(campaignStore → campaignTaskStore 간선도 있다) — 정적 import(값·타입 모두)를 두지 않고
// 지연 import로 끊는다(ReplaceDraftDeps·defaultReplaceDraftDeps, 아래). 타입은 typeof import(...)로 얻는다.

// 작업(campaign_task) 저장소 — 스펙 2026-08-28 §2-1. 판정(단계·밀림·요약)은 campaignJudgment가, 여기는 행의 읽기·쓰기만.
// 핸들은 표기 보존·비교는 lower(). 날짜는 date 컬럼 + to_char 왕복(시간대 시프트 방지, DateOnly 관례).
export interface TaskRow {
  id: string; campaignId: string; influencerHandle: string | null; type: TaskType;
  draftId: string | null; targetTaskId: string | null; targetTweetUrl: string | null;
  postUrl: string | null; postedAt: string | null; postedSource: 'auto' | 'manual' | null;
  removedAt: string | null; removedReason: string;
  scheduledOn: string | null; visitOn: string | null; cost: TaskCost | null; note: string;
  noCost?: boolean; version?: number;
  // 같은 방문의 원래 작업(089, ISSUE-016) — 있으면 이 작업은 같은 방문의 두 번째 이후 게시물(연결 작업, 비용 없음 고정)
  sameVisitOf?: string | null;
  proof: TaskProof | null;   // RT 증빙 스크린샷 1장(스펙 2026-08-31 §4-2). RT 아닌 유형은 늘 null
  // 방문협찬만(063, koo 09-29) — 방문일·게시 예정일의 시간('HH:MM', KST 벽시계)과 협찬 동의서 1장. 다른 유형은 늘 null.
  // 시간은 표시·저장용 — 밀림·정렬·달력·정산 판정은 날짜 칸만 본다. 날짜가 없으면 시간도 없다(updateTask가 지킨다).
  visitTime: string | null; scheduledTime: string | null;
  agreement: TaskAgreement | null;
  paymentMethodId: string | null;   // 이 작업에만 쓸 결제 수단(060) — 인플 payment_methods[].id 참조, null = 기본 수단(설계 §8-2)
  // 기타 협찬만(088, koo 11-06) — 무엇을 했는지 한 줄 + 링크 없이 완료한 건의 확인 메모. 다른 유형은 늘 ''
  otherKind: string; doneNote: string;
  // 인플에게 보낼 안내 메시지(092, koo 12-16) — 작업 패널에서 쓰고 복사해 DM으로 보낸다. 없으면 ''
  guideMessage: string;
  // 안내 메시지 한국어 번역(093) — source가 지금 guideMessage와 같을 때만 최신. 없으면 null
  guideMessageKo: GuideMessageKo | null;
  // 취소(055, ADR 0002) — 삭제가 아니라 상태. cancelledDraft*는 되돌리기용 스냅샷(떼어낸 원고 id·제목)
  cancelledAt: string | null; cancelReason: CancelReason | null; cancelNote: string;
  cancelledDraftId: string | null; cancelledDraftTitle: string | null;
  // 다른 곳에서 정산함(061) — 앱 밖(구글폼 등)에서 지급을 끝냈다는 표시. 붙으면 정산 후보가 아니고 단계는 '완료'
  settledElsewhereAt: string | null; settledElsewhereNote: string; settledElsewhereByName: string | null;
  costChangeCount: number;   // 작업 금액 변경 이력 행 수(065) — 작업 패널 '변경 이력 N'(0이면 숨김, 스펙 2026-10-07 §6)
  createdAt: string; updatedAt: string;
  draftStatus: DraftStatus | null; draftLabel: string | null;   // 붙은 원고 요약 — 표의 '원고' 열
  draftFirstLine: string | null;   // 붙은 원고 본문 첫 줄(v2 표의 원고 칸, R26) — 제목이 아니라 내용
  draftPreview: string | null;      // 붙은 원고 첫 포스트 전문 — 패널 원고 카드(2줄 말줄임은 화면이 한다, 설계 §7)
  draftFirstImage: string | null;   // 첫 포스트 첫 미디어 url — 원고 이미지는 비공개 버킷 경로라 화면이 서명해서 쓴다
  // 대상 작업 요약(§4-1 'RT/인용RT 대상' 열) — 다른 캠페인이면 campaignName으로 구분해 보인다
  // cancelledAt은 대상 작업 자체의 취소 여부(R19) — 이 작업(RT/인용RT)이 취소된 게 아니라 가리키는 대상이 취소됐음을 안다.
  // postedAt(I3) — 대상이 게시 확인은 됐는데 링크가 아직 없는 상태를 "게시 확인 전"이라고 잘못 말하지
  // 않으려면 postUrl 유무만으로는 부족하다(사람이 날짜만 찍고 링크는 나중에 등록하는 경로가 있다).
  target: { taskId: string; type: TaskType; influencerHandle: string | null; campaignId: string; campaignName: string; postUrl: string | null; postedAt: string | null; cancelledAt: string | null } | null;
}
export interface TaskCreateInput {
  type: TaskType; targetTaskId: string | null; targetTweetUrl: string | null; draftId: string | null;
  scheduledOn: string | null; visitOn: string | null; note: string; createdBy: string | null;
  // 비면 미배정 1행. 줄의 날짜(scheduledOn·visitOn)가 있으면 그게 이기고, 없으면 위의 입력값을 쓴다 — 인플마다 게시일이 다르다.
  items: Array<{ handle: string | null; cost: TaskCost | null; scheduledOn?: string | null; visitOn?: string | null; paymentMethodId?: string | null }>;
  // 방문협찬의 시간(063) — 모든 줄에 같이 들어간다. 그 줄의 날짜가 비면 넣지 않는다(날짜 없는 시간은 없다)
  visitTime?: string | null; scheduledTime?: string | null;
  otherKind?: string;   // 기타 협찬(088)만 — 비면 ''
}
export interface TaskPatch {
  influencerHandle?: string | null; targetTaskId?: string | null; targetTweetUrl?: string | null;
  postUrl?: string | null; postedAt?: string; postedSource?: 'auto' | 'manual';
  removedAt?: string | null; removedReason?: string;
  scheduledOn?: string | null; visitOn?: string | null; cost?: TaskCost | null; note?: string;
  noCost?: boolean;
  proof?: TaskProof | null;   // 3값: undefined 유지 · null 떼기 · 값 설정
  // 방문협찬(063) — 3값. 날짜를 null로 지우면 그 날짜의 시간도 같이 비운다(이번 요청이 시간을 보냈어도)
  visitTime?: string | null; scheduledTime?: string | null;
  agreement?: TaskAgreement | null;
  paymentMethodId?: string | null;   // 3값: undefined 유지 · null 기본 수단으로 · id 설정. 인플이 실제로 바뀌면 updateTask가 비운다
  otherKind?: string; doneNote?: string;   // 기타 협찬(088)만 — undefined 유지 · 값(빈 글자 포함) 설정
  guideMessage?: string;   // 안내 메시지(092) — undefined 유지 · 값(빈 글자 포함) 설정
}
export interface TargetCandidate {
  taskId: string; type: TaskType; influencerHandle: string | null; campaignId: string; campaignName: string;
  clientId: string | null; postUrl: string | null; postedAt: string | null; draftLabel: string | null; createdAt: string;
}
export class TaskAttachError extends Error {
  constructor(public code: 'no-task' | 'task-has-draft' | 'draft-attached' | 'task-cancelled') {
    super(code);
    this.name = 'TaskAttachError';
  }
}
// 원고 붙이기가 게시물 붙은 미배정 작업의 인플을 채우려는데 그 게시물의 작성자가 아니다(다른 인플의 게시물 차단 스펙 §9-2).
// TaskAttachError와 따로 둔다 — 그쪽 code는 라우트들이 문구로 바꾸는 닫힌 목록이다. 이건 문구를 직접 들고 400으로 간다.
export class DraftAttachAuthorError extends Error {
  readonly code: 'author-mismatch' | 'author-unverified' | 'task-unassigned';
  constructor(v: Exclude<AuthorVerdict, { kind: 'ok' }>) {
    const m = v.kind === 'mismatch'
      ? { error: firstAssignMismatchMessage(v.authorHandle), code: 'author-mismatch' as const }
      : authorVerdictMessage(v);
    super(m.error);
    this.code = m.code;
    this.name = 'DraftAttachAuthorError';
  }
}
// 트랜잭션 밖에서 미리 받아 둔 게시물 실제 작성자(tweetId → 작성자 | 'failed'), postAttach.prefetchAttachAuthors가 만든다
export type LiveAuthors = Map<string, LiveAuthor | 'failed'>;

type Row = {
  id: string; campaign_id: string; influencer_handle: string | null; type: TaskType;
  draft_id: string | null; target_task_id: string | null; target_tweet_url: string | null;
  post_url: string | null; posted_at: string | null; posted_source: 'auto' | 'manual' | null;
  removed_at: string | null; removed_reason: string;
  scheduled_on: string | null; visit_on: string | null; cost: unknown; note: string; proof: unknown; payment_method_id: string | null;
  visit_time: string | null; scheduled_time: string | null; agreement: unknown;
  no_cost: boolean; version: number; other_kind: string; done_note: string; same_visit_of: string | null; guide_message: string | null; guide_message_ko: unknown;
  cancelled_at: string | null; cancel_reason: CancelReason | null; cancel_note: string;
  cancelled_draft_id: string | null; cancelled_draft_title: string | null;
  settled_elsewhere_at: string | null; settled_elsewhere_note: string; settled_elsewhere_by_name: string | null; cost_change_count: number;
  created_at: Date; updated_at: Date;
  draft_status: DraftStatus | null; draft_title: string | null; draft_ko_title: string | null; draft_first_line: string | null;
  draft_first_image: string | null;
  tg_id: string | null; tg_type: TaskType | null; tg_handle: string | null; tg_campaign_id: string | null; tg_campaign_name: string | null; tg_post_url: string | null;
  tg_posted_at: string | null; tg_cancelled_at: string | null;
};

export function costOf(v: unknown): TaskCost | null {
  const p = parseTaskCost(v ?? null);
  return p.ok ? p.value : null;   // jsonb 모양은 보증되지 않는다 — 검증 통과분만(draftStore.costOf 태도)
}
// 원고 표시 라벨 — draftViews.draftLabel의 SQL판(title → ko_title → 첫 줄). 한 줄로 자른다.
function labelOf(r: Row): string | null {
  const first = (r.draft_first_line ?? '').split('\n')[0].trim();
  return r.draft_title?.trim() || r.draft_ko_title || (first ? (first.length > 60 ? first.slice(0, 60) + '…' : first) : null);
}
// v2 표의 원고 칸(R26) — 제목·상태가 아니라 본문 첫 줄. 화면이 truncate하므로 길이는 여기서 자르지 않는다(툴팁에 전체).
function firstLineOf(r: Row): string | null {
  const first = (r.draft_first_line ?? '').split('\n')[0].trim();
  return first || null;
}
const toRow = (r: Row): TaskRow => ({
  id: r.id, campaignId: r.campaign_id, influencerHandle: r.influencer_handle, type: r.type,
  draftId: r.draft_id, targetTaskId: r.target_task_id, targetTweetUrl: r.target_tweet_url,
  postUrl: r.post_url, postedAt: r.posted_at, postedSource: r.posted_source,
  removedAt: r.removed_at, removedReason: r.removed_reason,
  scheduledOn: r.scheduled_on, visitOn: r.visit_on, cost: costOf(r.cost), note: r.note,
  noCost: r.no_cost, version: r.version, sameVisitOf: r.same_visit_of ?? null,
  proof: taskProofOf(r.proof),
  visitTime: r.visit_time, scheduledTime: r.scheduled_time, agreement: taskAgreementOf(r.agreement),
  paymentMethodId: r.payment_method_id,
  otherKind: r.other_kind ?? '', doneNote: r.done_note ?? '',
  guideMessage: r.guide_message ?? '',
  guideMessageKo: guideMessageKoOf(r.guide_message_ko),
  cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason, cancelNote: r.cancel_note,
  cancelledDraftId: r.cancelled_draft_id, cancelledDraftTitle: r.cancelled_draft_title,
  settledElsewhereAt: r.settled_elsewhere_at, settledElsewhereNote: r.settled_elsewhere_note, settledElsewhereByName: r.settled_elsewhere_by_name, costChangeCount: r.cost_change_count,
  createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  draftStatus: r.draft_id ? r.draft_status : null, draftLabel: r.draft_id ? labelOf(r) : null,
  draftFirstLine: r.draft_id ? firstLineOf(r) : null,
  draftPreview: r.draft_id ? (r.draft_first_line?.trim() ? r.draft_first_line : null) : null,
  draftFirstImage: r.draft_id ? r.draft_first_image : null,
  target: r.tg_id ? {
    taskId: r.tg_id, type: r.tg_type as TaskType, influencerHandle: r.tg_handle,
    campaignId: r.tg_campaign_id as string, campaignName: r.tg_campaign_name as string, postUrl: r.tg_post_url,
    postedAt: r.tg_posted_at, cancelledAt: r.tg_cancelled_at,
  } : null,
});

// 목록·단건이 같은 정의(드리프트 방지). 원고 요약과 대상 요약을 left join 두 번으로 한 번에 받는다.
const SELECT = (sql: postgres.Sql) => sql`
  select t.id, t.campaign_id, t.influencer_handle, t.type, t.draft_id, t.target_task_id, t.target_tweet_url,
         t.post_url, to_char(t.posted_at, 'YYYY-MM-DD') as posted_at, t.posted_source,
         to_char(t.removed_at, 'YYYY-MM-DD') as removed_at, t.removed_reason,
         to_char(t.scheduled_on, 'YYYY-MM-DD') as scheduled_on, to_char(t.visit_on, 'YYYY-MM-DD') as visit_on,
         t.cost, t.note, t.proof, t.payment_method_id, t.created_at, t.updated_at,
         to_char(t.visit_time, 'HH24:MI') as visit_time, to_char(t.scheduled_time, 'HH24:MI') as scheduled_time, t.agreement,
         coalesce((to_jsonb(t)->>'no_cost')::boolean, false) as no_cost,
         coalesce((to_jsonb(t)->>'version')::integer, 1) as version,
         t.other_kind, t.done_note, t.same_visit_of,
         coalesce(to_jsonb(t)->>'guide_message', '') as guide_message, to_jsonb(t)->'guide_message_ko' as guide_message_ko,
         to_char(t.cancelled_at, 'YYYY-MM-DD') as cancelled_at, t.cancel_reason, t.cancel_note,
         t.cancelled_draft_id, t.cancelled_draft_title,
         to_char(t.settled_elsewhere_at, 'YYYY-MM-DD') as settled_elsewhere_at, t.settled_elsewhere_note, t.settled_elsewhere_by_name,
         (select count(*)::int from task_change c where c.task_id = t.id and c.field = 'cost') as cost_change_count,
         d.status as draft_status, d.title as draft_title, d.ko_title as draft_ko_title,
         coalesce(d.edited, d.content)->'posts'->0->>'text' as draft_first_line,
         coalesce(d.edited, d.content)->'posts'->0->'media'->0->>'url' as draft_first_image,
         tg.id as tg_id, tg.type as tg_type, tg.influencer_handle as tg_handle, tg.campaign_id as tg_campaign_id,
         tgc.name as tg_campaign_name, tg.post_url as tg_post_url, to_char(tg.posted_at, 'YYYY-MM-DD') as tg_posted_at,
         to_char(tg.cancelled_at, 'YYYY-MM-DD') as tg_cancelled_at
    from campaign_task t
    left join draft d on d.id = t.draft_id
    left join campaign_task tg on tg.id = t.target_task_id
    left join campaign tgc on tgc.id = tg.campaign_id`;

export async function getTask(sql: postgres.Sql, id: string): Promise<TaskRow | null> {
  if (!isUuidLike(id)) return null;   // 22P02 방지 — 라우트가 404로
  const rows = await sql<Row[]>`${SELECT(sql)} where t.id = ${id}`;
  return rows.length ? toRow(rows[0]) : null;
}
export async function listTasksByCampaign(sql: postgres.Sql, campaignId: string): Promise<TaskRow[]> {
  const rows = await sql<Row[]>`${SELECT(sql)} where t.campaign_id = ${campaignId} order by t.created_at asc, t.id asc`;
  return rows.map(toRow);
}
export async function findTaskByDraft(sql: postgres.Sql, draftId: string): Promise<TaskRow | null> {
  if (!isUuidLike(draftId)) return null;
  const rows = await sql<Row[]>`${SELECT(sql)} where t.draft_id = ${draftId}`;
  return rows.length ? toRow(rows[0]) : null;
}

// 여러 명 한 번에 = 한 트랜잭션에 N행(§6). 비면 미배정 1행. draftId는 items ≤ 1일 때만 온다(라우트가 검증) — 첫 행에 붙인다.
export async function createTasks(sql: postgres.Sql, campaignId: string, input: TaskCreateInput): Promise<TaskRow[]> {
  const items = input.items.length ? input.items : [{ handle: null, cost: null }];
  const ids: string[] = [];
  await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    for (const it of items) {
      // 이 줄의 실제 날짜 — 시간은 날짜가 있는 줄에만 넣는다(updateTask의 '날짜 없으면 시간 없음'과 같은 불변식)
      const scheduledOn = it.scheduledOn ?? input.scheduledOn;
      const visitOn = it.visitOn ?? input.visitOn;
      // created_at은 column default now()가 아니라 clock_timestamp()를 명시로 쓴다 — 같은 트랜잭션 안에서
      // now()는 트랜잭션 시작 시각으로 고정돼(N행이 전부 같은 타임스탬프) listTasksByCampaign의
      // created_at asc 정렬이 삽입 순서를 보장하지 못한다(§1 테스트로 발견). clock_timestamp()는 문장마다 진행한다.
      const rows = await tx<Array<{ id: string }>>`
        insert into campaign_task (campaign_id, influencer_handle, type, target_task_id, target_tweet_url,
                                   scheduled_on, visit_on, cost, note, created_by, payment_method_id,
                                   visit_time, scheduled_time, other_kind, created_at)
        values (${campaignId}, ${it.handle}, ${input.type}, ${input.targetTaskId}, ${input.targetTweetUrl},
                ${scheduledOn}::date, ${visitOn}::date,
                ${it.cost ? tx.json(it.cost as never) : null}, ${input.note}, ${input.createdBy},
                ${it.paymentMethodId ?? null}::text,
                ${visitOn ? (input.visitTime ?? null) : null}::time, ${scheduledOn ? (input.scheduledTime ?? null) : null}::time,
                ${input.type === 'other' ? (input.otherKind ?? '') : ''},
                clock_timestamp())
        returning id`;
      ids.push(rows[0].id);
    }
    if (input.draftId) await attachDraft(tx, ids[0], input.draftId);
  });
  const rows = await sql<Row[]>`${SELECT(sql)} where t.id = any(${ids}::uuid[]) order by t.created_at asc, t.id asc`;
  // insert 순서 = ids 순서 — created_at이 같은 트랜잭션 안에서 동일할 수 있어 ids 순으로 다시 맞춘다
  const byId = new Map(rows.map((r) => [r.id, toRow(r)]));
  return ids.map((id) => byId.get(id) as TaskRow);
}

// 같은 방문의 게시물 하나 더(089, ISSUE-016) — 원래 작업을 잠그고 다시 판정한 뒤 연결 작업 1행을 만든다.
// 복사: 캠페인·인플·유형(방문협찬). 비용 없음 고정·금액 없음. 방문일·시간은 복사하지 않는다 — 화면은 원래 작업의 값을
// 읽어 보여 주고(정정돼도 어긋나지 않게), 연결 작업의 판정(단계·잠금·정산 기다림)은 same_visit_of로 한다.
// 예약·동의서·게시 예정일·원고·게시 링크·메모는 게시물마다 다르거나 원래 작업에만 있으므로 비운다.
// 빈 연결 작업(링크·게시 예정일 없음)이 이미 있으면 새로 만들지 않고 그것을 돌려준다(created: false) — 원래 작업 행 잠금이
// 동시 요청을 줄 세우므로 연타·두 탭에서 눌러도 빈 작업은 하나뿐이다(koo QA 11-09).
// ordinal = 이 방문에서 몇 번째 게시물인가(원래 작업 1, 취소 제외) — 알림 문구 '게시물 N'
// 이미 트랜잭션 안(익스텐션 productOperation)이면 그 트랜잭션을, 아니면 새로 연다(deleteTask와 같은 방식).
export async function createSameVisitTask(sql: postgres.Sql, campaignId: string, originalId: string, createdBy: string | null): Promise<{ task: TaskRow; created: boolean; ordinal: number }> {
  if (!isUuidLike(originalId)) throw new ProductError('RESOURCE_NOT_FOUND', '작업을 찾을 수 없어요.', 404);
  const run = async (tx: postgres.Sql) => {
    const [o] = await tx<Array<{ campaign_id: string; type: TaskType; cancelled_at: string | null; same_visit_of: string | null; influencer_handle: string | null }>>`
      select campaign_id, type, to_char(cancelled_at, 'YYYY-MM-DD') as cancelled_at, same_visit_of, influencer_handle
        from campaign_task where id = ${originalId} for update`;
    if (!o || o.campaign_id !== campaignId) throw new ProductError('RESOURCE_NOT_FOUND', '작업을 찾을 수 없어요.', 404);
    const err = sameVisitCreateError({ type: o.type, cancelledAt: o.cancelled_at, sameVisitOf: o.same_visit_of, influencerHandle: o.influencer_handle });
    if (err) throw new ProductError('STATE_CHANGED', err, 409);
    // 다시 쓸 빈 연결 작업 — 되돌리기와 같은 판정(canUndoLinked: 링크·게시일·예정일·메모·원고 모두 없음) 하나로 고른다.
    // 원고나 메모만 붙은 작업은 사람이 손댄 것이라 '빈 것'이 아니다 → 다음 게시물을 새로 만든다(검토 반영 11-09).
    const live = await tx<Array<{ id: string; post_url: string | null; posted_at: string | null; scheduled_on: string | null; note: string; draft_id: string | null }>>`
      select id, post_url, to_char(posted_at, 'YYYY-MM-DD') as posted_at, to_char(scheduled_on, 'YYYY-MM-DD') as scheduled_on, note, draft_id
        from campaign_task where same_visit_of = ${originalId} and cancelled_at is null order by created_at, id`;
    const blank = live.find((r) => canUndoLinked({ sameVisitOf: originalId, cancelledAt: null, postUrl: r.post_url, postedAt: r.posted_at,
                                                  scheduledOn: r.scheduled_on, note: r.note, draftId: r.draft_id }));
    if (blank) return { id: blank.id, created: false };
    const [row] = await tx<Array<{ id: string }>>`
      insert into campaign_task (campaign_id, influencer_handle, type, no_cost, cost, same_visit_of, note, created_by, created_at)
      values (${campaignId}, ${o.influencer_handle}, 'visit', true, null, ${originalId}, '', ${createdBy}, clock_timestamp())
      returning id`;
    return { id: row.id, created: true };
  };
  const id = 'savepoint' in sql ? await run(sql) : await (sql.begin((tx) => run(tx as unknown as postgres.Sql)) as Promise<{ id: string; created: boolean }>);
  const ids = await sql<Array<{ id: string }>>`
    select id from campaign_task where same_visit_of = ${originalId} and cancelled_at is null order by created_at, id`;
  return { task: (await getTask(sql, id.id)) as TaskRow, created: id.created, ordinal: ids.findIndex((r) => r.id === id.id) + 2 };
}
// 같은 트윗이 이미 붙은 다른 작업(취소 제외) — 게시 확인 때 막는다(koo QA 11-09). 예전엔 조용히 게시물이 이 작업으로 옮겨 갔다.
// 링크(post_url)나 트래킹된 본 게시물(tracked_post, 댓글 제외)로 찾는다. 같은 방문이면 '게시물 N'으로 가리킨다.
// kind — 'link'(게시 확인에 링크를 넣음) | 'tracked'(트래킹된 게시물을 이 작업으로 연결) — 문구만 다르다
export async function findPostLinkOwner(sql: postgres.Sql, taskId: string, tweetId: string, kind: 'link' | 'tracked' = 'link'): Promise<{ taskId: string; campaignId: string; message: string } | null> {
  if (!isUuidLike(taskId) || !/^\d+$/.test(tweetId)) return null;
  const [o] = await sql<Array<{ id: string; campaign_id: string; campaign_name: string; influencer_handle: string | null; same_visit_of: string | null }>>`
    select t.id, t.campaign_id, c.name as campaign_name, t.influencer_handle, t.same_visit_of
      from campaign_task t join campaign c on c.id = t.campaign_id
     where t.id <> ${taskId} and t.cancelled_at is null
       and (t.post_url ~ ${'/status/' + tweetId + '([^0-9]|$)'}
            or exists (select 1 from tracked_post tp where tp.task_id = t.id and tp.tweet_id = ${tweetId} and coalesce(tp.role, 'main') = 'main'))
     order by t.created_at limit 1`;
  if (!o) return null;
  const [me] = await sql<Array<{ campaign_id: string; same_visit_of: string | null }>>`select campaign_id, same_visit_of from campaign_task where id = ${taskId}`;
  const rootOf = (x: { id: string; same_visit_of: string | null }) => x.same_visit_of ?? x.id;
  let ordinal: number | null = null;
  if (me && rootOf({ id: taskId, same_visit_of: me.same_visit_of }) === rootOf(o)) {
    const root = rootOf(o);
    const group = await sql<Array<{ id: string }>>`
      select id from campaign_task where (id = ${root} or same_visit_of = ${root}) and cancelled_at is null
       order by (id = ${root}) desc, created_at, id`;
    const i = group.findIndex((g) => g.id === o.id);
    ordinal = i >= 0 ? i + 1 : null;
  }
  return { taskId: o.id, campaignId: o.campaign_id,
           message: (kind === 'tracked' ? duplicateTrackedMessage : duplicateLinkMessage)({ campaignName: o.campaign_name, influencerHandle: o.influencer_handle, sameCampaign: me?.campaign_id === o.campaign_id, ordinal }) };
}
// 원래 작업에 연결된 작업 id(취소 포함) — 삭제 확인·함께 지우기용
export async function sameVisitLinkedIds(sql: postgres.Sql, originalId: string): Promise<string[]> {
  if (!isUuidLike(originalId)) return [];
  const rows = await sql<Array<{ id: string }>>`select id from campaign_task where same_visit_of = ${originalId} order by created_at, id`;
  return rows.map((r) => r.id);
}

// 3값 규칙: undefined = 건드리지 않음 · null = 지움 · 값 = 설정(draftStore.updateDraft와 같은 case when 패턴).
// postedAt은 null을 받지 않는다(게시 확인은 되돌리지 않는다, §3-4) — 타입이 막는다.
export async function updateTask(sql: postgres.Sql, id: string, patch: TaskPatch): Promise<boolean> {
  if (!isUuidLike(id)) return false;
  const [current] = await sql<Array<{ no_cost: boolean }>>`select coalesce((to_jsonb(t)->>'no_cost')::boolean, false) as no_cost from campaign_task t where id = ${id} for update`;
  if (patch.noCost === true) patch = { ...patch, cost: null };
  else if (current?.no_cost && patch.noCost !== false && patch.cost != null)
    throw new ProductError('INVALID_INPUT', '금액을 입력하려면 비용 없음 설정을 먼저 해제해 주세요.', 409);
  await reservationWriteGuard(sql, id, 'patch', patch as Record<string, unknown>);
  // 금액 자체는 정산 상태와 무관하게 바꿀 수 있다 — 요청 중이면 정산 화면의 '고친 값으로 다시 반영', 지급 후면 사유 필수(065, 라우트가 검사).
  // '비용 없음' 토글만 살아 있는 요청(요청 중·지급 전) 동안 막는다 — 금액을 null로 만들어 후보·스냅샷 계산이 조용히 어긋난다.
  if (patch.noCost !== undefined && await hasLiveRequest(sql, id))
    throw new ProductError('ACTIVE_SETTLEMENT', '정산 요청 중인 작업의 비용 여부는 바꿀 수 없어요. 정산 요청을 먼저 확인해 주세요.', 409);
  // 결제 수단(§8-2): 명시값이 먼저. 명시가 없고 인플이 대소문자 말고 실제로 바뀌면 비운다 — 다른 사람의 수단 id가 남으면 안 된다.
  // SET 식은 모두 옛 행 값을 본다(Postgres) — 아래 payment_method_id 식의 influencer_handle은 이번 갱신 전 값이다.
  const rows = await sql`update campaign_task set
      influencer_handle = case when ${patch.influencerHandle !== undefined} then ${patch.influencerHandle ?? null}::text else influencer_handle end,
      target_task_id    = case when ${patch.targetTaskId !== undefined} then ${patch.targetTaskId ?? null}::uuid else target_task_id end,
      target_tweet_url  = case when ${patch.targetTweetUrl !== undefined} then ${patch.targetTweetUrl ?? null}::text else target_tweet_url end,
      post_url          = case when ${patch.postUrl !== undefined} then ${patch.postUrl ?? null}::text else post_url end,
      posted_at         = coalesce(${patch.postedAt ?? null}::date, posted_at),
      posted_source     = coalesce(${patch.postedSource ?? null}::text, posted_source),
      removed_at        = case when ${patch.removedAt !== undefined} then ${patch.removedAt ?? null}::date else removed_at end,
      removed_reason    = coalesce(${patch.removedReason ?? null}::text, removed_reason),
      scheduled_on      = case when ${patch.scheduledOn !== undefined} then ${patch.scheduledOn ?? null}::date else scheduled_on end,
      visit_on          = case when ${patch.visitOn !== undefined} then ${patch.visitOn ?? null}::date else visit_on end,
      cost              = case when ${patch.cost !== undefined} then ${patch.cost ? sql.json(patch.cost as never) : null}::jsonb else cost end,
      note              = coalesce(${patch.note ?? null}::text, note),
      proof             = case when ${patch.proof !== undefined} then ${patch.proof ? sql.json(patch.proof as never) : null}::jsonb else proof end,
      -- 날짜를 지우는 요청이면 시간도 지운다 — 이 분기가 명시 시간보다 먼저라 한 요청에 둘을 같이 보내도 null이 된다
      visit_time        = case when ${patch.visitOn === null} then null
                               when ${patch.visitTime !== undefined} then ${patch.visitTime ?? null}::time else visit_time end,
      scheduled_time    = case when ${patch.scheduledOn === null} then null
                               when ${patch.scheduledTime !== undefined} then ${patch.scheduledTime ?? null}::time else scheduled_time end,
      other_kind        = coalesce(${patch.otherKind ?? null}::text, other_kind),
      done_note         = coalesce(${patch.doneNote ?? null}::text, done_note),
      guide_message     = coalesce(${patch.guideMessage ?? null}::text, guide_message),
      agreement         = case when ${patch.agreement !== undefined} then ${patch.agreement ? sql.json(patch.agreement as never) : null}::jsonb else agreement end,
      payment_method_id = case
        when ${patch.paymentMethodId !== undefined} then ${patch.paymentMethodId ?? null}::text
        when ${patch.influencerHandle !== undefined}
             and lower(coalesce(${patch.influencerHandle ?? null}::text, '')) <> lower(coalesce(influencer_handle, '')) then null
        else payment_method_id end,
      updated_at = now()
    where id = ${id} and (${patch.postedAt ?? null}::date is null or cancelled_at is null) returning id`;
  // R17 — 게시 확인(postedAt)만 취소 작업에 막는다. 메모 등 나머지 편집은 취소 중에도 허용된다(R18)라
  // 조건을 postedAt 유무로 좁힌다(전면 cancelled_at is null이면 메모 편집까지 막는다). false는 "그 사이
  // 취소됨"(경합) 신호 — 호출자(라우트)가 409로 매핑한다.
  if (patch.noCost !== undefined && rows.length) await sql`update campaign_task set no_cost = ${patch.noCost} where id = ${id}`;
  return rows.length > 0;
}

// 삭제 — 원고 set null·참조 작업 target set null·tracked_post.task_id set null은 전부 FK가 한다.
// 지울 때마다 삭제 기록(073)에 누가·언제·무엇을 남긴다. 예약 기록이 있는 작업은 withReservation(사용자 확인)일 때만
// 예약 기록을 먼저 지우고 함께 지운다 — 없으면 예전처럼 reservationWriteGuard가 거절한다(익스텐션·옛 화면).
// 이미 트랜잭션 안(익스텐션 productOperation)이면 그 트랜잭션을, 아니면 새로 연다.
// 같은 방문의 연결 작업(089)이 있는 원래 작업은 withSameVisit(사용자 확인)일 때만 연결 작업을 먼저 지우고 함께 지운다 —
// 각각 삭제 기록에 남는다. 없으면 거절한다(FK restrict가 최후 방어, 익스텐션·옛 화면).
export async function deleteTask(sql: postgres.Sql, id: string, opts: { actor?: { id: string; name: string } | null; withReservation?: boolean; withSameVisit?: boolean } = {}): Promise<boolean> {
  if (!isUuidLike(id)) return false;
  const run = async (tx: postgres.Sql): Promise<boolean> => {
    // 원래 작업 행을 먼저 잠근다 — [게시물 하나 더](같은 행을 잠그고 만든다)와 줄을 세워, 읽은 뒤 새 연결 작업이 생겨 FK에 걸리지 않게
    await tx`select id from campaign_task where id = ${id} for update`;
    const linked = await sameVisitLinkedIds(tx, id);
    if (linked.length) {
      if (!opts.withSameVisit) throw new ProductError('SAME_VISIT_DELETE_CONFIRM', SAME_VISIT_DELETE_CONFIRM_MESSAGE, 409);
      for (const childId of linked) await deleteOne(tx, childId, opts);
    }
    return deleteOne(tx, id, opts);
  };
  return 'savepoint' in sql ? run(sql) : (sql.begin((tx) => run(tx as unknown as postgres.Sql)) as Promise<boolean>);
}
async function deleteOne(tx: postgres.Sql, id: string, opts: { actor?: { id: string; name: string } | null; withReservation?: boolean }): Promise<boolean> {
  const [task] = await tx<Array<{ id: string; campaign_id: string; influencer_handle: string | null; type: string | null; row: unknown }>>`
    select id, campaign_id, influencer_handle, type, to_jsonb(t) as row from campaign_task t where id = ${id} for update`;
  if (!task) return false;
  const records = await reservationRecordsOf(tx, id);
  if (hasReservationRecords(records)) {
    if (!opts.withReservation) await reservationWriteGuard(tx, id, 'delete');
    await deleteReservationRecords(tx, id, records);
  }
  // 공용 메모(094) — 메모·이미지 행은 FK cascade가 지운다. 지워지기 직전 내용을 메모 이력과 삭제 기록에 남긴다.
  // 저장소의 이미지 파일은 트랜잭션 밖(커밋 뒤)에서 부르는 쪽이 지운다(withSharedMemoFileCleanup) — 롤백되면 파일이 남아야 해서다.
  const sharedMemo = await recordSharedMemoDeletion(tx, id, task.campaign_id, opts.actor ?? null);
  await insertTaskDeletion(tx, { task, taskRow: task.row, records, actor: opts.actor ?? null, sharedMemo });
  const rows = await tx`delete from campaign_task where id = ${id} returning id`;
  return rows.length > 0;
}

// 원고 붙이기 — 원고 1개 = 작업 1개(unique partial index가 최후 방어, 여기서는 문구 있는 오류로 먼저 끊는다).
// 인플 동기화(값은 하나, §4-3): 작업에 인플이 있으면 원고에 채우고, 작업이 비어 있고 원고에 있으면 작업에 채운다.
// 작성자 확인(§9-2): 채움이 일어나고 작업에 게시물(tracked_post)이 붙어 있으면 채울 인플이 그 작성자여야 한다 —
// 게시 후 최초 배정(⑤)과 같은 판정. 잠근 작업 행 위에서 네트워크 없이 본다: opts.liveAuthors(밖에서 미리 조회)가
// 있으면 실제 작성자로, 없으면 저장된 핸들로(명부 고유번호가 있는데 실제 작성자가 없으면 확인 불가 → 막는다).
// 거절이면 DraftAttachAuthorError — 아직 아무것도 쓰지 않았다.
export async function attachDraft(sql: postgres.Sql, taskId: string, draftId: string, opts: { liveAuthors?: LiveAuthors } = {}): Promise<void> {
  if (!isUuidLike(taskId) || !isUuidLike(draftId)) throw new TaskAttachError('no-task');
  const t = await sql<Array<{ id: string; draft_id: string | null; influencer_handle: string | null; cancelled_at: string | null }>>`
    select id, draft_id, influencer_handle, cancelled_at from campaign_task where id = ${taskId} for update`;
  if (t.length === 0) throw new TaskAttachError('no-task');
  // 취소 작업엔 원고를 붙일 수 없다(R18) — 되돌린 뒤 붙이라는 문구로 라우트가 안내한다.
  if (t[0].cancelled_at) throw new TaskAttachError('task-cancelled');
  if (t[0].draft_id && t[0].draft_id !== draftId) throw new TaskAttachError('task-has-draft');
  const taken = await sql<Array<{ id: string }>>`select id from campaign_task where draft_id = ${draftId} and id <> ${taskId}`;
  if (taken.length) throw new TaskAttachError('draft-attached');
  const d = await sql<Array<{ influencer_handle: string | null }>>`select influencer_handle from draft where id = ${draftId}`;
  if (d.length === 0) throw new TaskAttachError('no-task');
  const taskHandle = t[0].influencer_handle;
  const draftHandle = d[0].influencer_handle;
  // 명부 게이팅(설계 §9) — 원고 쪽 핸들로 미배정 작업을 채우는 것은 그 핸들이 명부에 있을 때만, 명부 표기로.
  // 명부 밖이면 작업은 미배정 그대로 두고 붙이기는 성공한다. 원고의 옛 핸들은 건드리지 않는다(기존 데이터 보존).
  const fill = !taskHandle && draftHandle ? await rosterHandleOf(sql, draftHandle) : null;
  if (fill) {
    const posts = await sql<Array<{ tweet_id: string; author_handle: string | null }>>`
      select tweet_id, author_handle from tracked_post where task_id = ${taskId} order by created_at asc`;
    if (posts.length) {
      const r = await sql<Array<{ x_user_id: string | null }>>`select x_user_id from influencer where lower(handle) = lower(${fill}) limit 1`;
      const assigned = { handle: fill, xUserId: r[0]?.x_user_id || null };
      for (const p of posts) {
        const v = judgeStoredAuthor(assigned, p.author_handle || null, opts.liveAuthors?.get(p.tweet_id));
        if (v.kind !== 'ok') throw new DraftAttachAuthorError(v);
      }
    }
  }
  try {
    await sql`update campaign_task set draft_id = ${draftId},
        influencer_handle = coalesce(influencer_handle, ${fill}::text), updated_at = now() where id = ${taskId}`;
  } catch (e) {
    // 위 taken 체크는 동시 요청 사이에서 경합을 완전히 막지 못한다(같은 원고를 두 작업이 동시에 붙이면
    // 둘 다 통과할 수 있다) — unique partial index가 최후 방어선. 진 쪽은 23505를 문구 있는 오류로 바꿔 던진다.
    if (e instanceof postgres.PostgresError && e.code === '23505') throw new TaskAttachError('draft-attached');
    throw e;
  }
  if (taskHandle && (draftHandle ?? '').toLowerCase() !== taskHandle.toLowerCase()) {
    await sql`update draft set influencer_handle = ${taskHandle} where id = ${draftId}`;
  }
}
export async function detachDraft(sql: postgres.Sql, draftId: string): Promise<boolean> {
  if (!isUuidLike(draftId)) return false;
  const rows = await sql`update campaign_task set draft_id = null, updated_at = now() where draft_id = ${draftId} returning id`;
  return rows.length > 0;
}

// 대상 고르기 목록(§4-2) — post·quoteRt·visit 작업. 기본 같은 클라이언트(clientId 주면), q는 핸들·원고 제목·캠페인명. 최근 만든 순.
export async function listTargetCandidates(
  sql: postgres.Sql, opts: { clientId?: string | null; q?: string; limit?: number },
): Promise<TargetCandidate[]> {
  const byClient = opts.clientId ? sql`and c.client_id = ${opts.clientId}` : sql``;
  const q = (opts.q ?? '').trim().replace(/^@/, '');
  const like = `%${q}%`;
  const byQ = q ? sql`and (t.influencer_handle ilike ${like} or c.name ilike ${like} or d.title ilike ${like} or d.ko_title ilike ${like})` : sql``;
  const rows = await sql<Array<{
    task_id: string; type: TaskType; influencer_handle: string | null; campaign_id: string; campaign_name: string; client_id: string | null;
    post_url: string | null; posted_at: string | null; draft_title: string | null; draft_ko_title: string | null; created_at: Date;
  }>>`
    select t.id as task_id, t.type, t.influencer_handle, t.campaign_id, c.name as campaign_name, c.client_id,
           t.post_url, to_char(t.posted_at, 'YYYY-MM-DD') as posted_at, d.title as draft_title, d.ko_title as draft_ko_title, t.created_at
      from campaign_task t
      join campaign c on c.id = t.campaign_id
      left join draft d on d.id = t.draft_id
     where t.type = any(${[...TARGETABLE_TYPES]}::text[]) and t.cancelled_at is null ${byClient} ${byQ}
     order by t.created_at desc
     limit ${opts.limit ?? 50}`;
  return rows.map((r) => ({
    taskId: r.task_id, type: r.type, influencerHandle: r.influencer_handle, campaignId: r.campaign_id, campaignName: r.campaign_name,
    clientId: r.client_id, postUrl: r.post_url, postedAt: r.posted_at, draftLabel: r.draft_title?.trim() || r.draft_ko_title || null,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
// "이 게시물을 이미 RT하기로 한 사람"(§4-2) — 같은 대상을 가리키는 작업들의 핸들(lower 중복 제거, 첫 표기 보존)
export async function listTargetingHandles(sql: postgres.Sql, target: { taskId: string } | { tweetUrl: string }): Promise<string[]> {
  const rows = 'taskId' in target
    ? await sql<Array<{ h: string }>>`select influencer_handle as h from campaign_task where target_task_id = ${target.taskId} and influencer_handle is not null and cancelled_at is null order by created_at`
    : await sql<Array<{ h: string }>>`select influencer_handle as h from campaign_task where target_tweet_url = ${target.tweetUrl} and influencer_handle is not null and cancelled_at is null order by created_at`;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) { const k = r.h.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(r.h); } }
  return out;
}

// 게시 확인 채우기 — posted_at이 비어 있는 행만(이미 확인된 건 덮지 않는다). 갱신 수를 돌려준다.
export async function markPosted(sql: postgres.Sql, taskIds: string[], postedAt: string, source: 'auto' | 'manual'): Promise<number> {
  if (taskIds.length === 0) return 0;
  // 취소된 작업은 건너뛴다(ADR 0002 상호 배제) — check 제약이 최후 방어지만 자동 조회가 한 건 때문에 통째로 실패하면 안 된다
  const rows = await sql`update campaign_task set posted_at = ${postedAt}::date, posted_source = ${source}, updated_at = now()
    where id = any(${taskIds}::uuid[]) and posted_at is null and cancelled_at is null returning id`;
  return rows.length;
}

// 정산 보호(정산 스펙 §4-4) — 활성 요청이 붙은 작업은 지우지 않는다
export async function hasActiveRequest(sql: postgres.Sql, taskId: string): Promise<boolean> {
  if (!isUuidLike(taskId)) return false;
  const r = await sql<Array<{ n: string | number }>>`select count(*) as n from payment_request where task_id = ${taskId} and status = 'requested'`;
  return Number(r[0].n) > 0;
}

// 캠페인 삭제 확인 문구(§4-4)의 숫자 — 함께 지워질 작업 수, 다른 캠페인에서 이 캠페인 작업을 대상으로 참조하는 작업 수,
// 활성 정산 요청이 붙은 작업 수(1건이라도 있으면 삭제를 막는다 — 정산 스펙 §4-4)
export async function countTasksForCampaignDelete(sql: postgres.Sql, campaignId: string): Promise<{ taskCount: number; detachedTargets: number; activeRequests: number }> {
  const [r] = await sql<Array<{ task_count: string | number; detached: string | number; active: string | number }>>`
    select (select count(*) from campaign_task where campaign_id = ${campaignId}) as task_count,
           (select count(*) from campaign_task x join campaign_task y on y.id = x.target_task_id
             where y.campaign_id = ${campaignId} and x.campaign_id <> ${campaignId}) as detached,
           (select count(*) from payment_request r join campaign_task t on t.id = r.task_id
             where t.campaign_id = ${campaignId} and r.status = 'requested') as active`;
  return { taskCount: Number(r.task_count), detachedTargets: Number(r.detached), activeRequests: Number(r.active) };
}

// 이관(§2-2 ②) — draft.campaign_id가 있는 원고 → 작업 1행(유형 = 비용 유형, 없으면 투고), 연결된 tracked_post는 작업으로.
// 재실행 안전: 이미 작업이 붙은 원고는 건너뛴다. 039(컬럼 drop) 전에만 의미가 있다 — 컬럼이 없으면 0건으로 끝난다.
export async function cutoverDraftsToTasks(sql: postgres.Sql): Promise<{ tasks: number; trackedPosts: number }> {
  const has = await sql<Array<{ n: string | number }>>`
    select count(*) as n from information_schema.columns where table_name = 'draft' and column_name = 'campaign_id'`;
  if (Number(has[0].n) === 0) return { tasks: 0, trackedPosts: 0 };
  const ins = await sql<Array<{ id: string }>>`
    insert into campaign_task (campaign_id, influencer_handle, type, draft_id, scheduled_on, cost, created_by, created_at)
    select d.campaign_id, d.influencer_handle,
           case when d.cost->>'type' in ('post','quoteRt','rt','visit') then d.cost->>'type' else 'post' end,
           d.id, d.scheduled_on,
           case when d.cost is null then null
                else jsonb_build_object('amount', d.cost->'amount', 'currency', d.cost->'currency') end,
           d.created_by, d.created_at
      from draft d
     where d.campaign_id is not null
       and not exists (select 1 from campaign_task t where t.draft_id = d.id)
    returning id`;
  // 게시물 → 작업. posted_at은 서울 날짜로, 없으면 오늘. post_url은 permalink 정규형.
  const tp = await sql<Array<{ id: string }>>`
    update tracked_post tp set task_id = t.id
      from campaign_task t
     where t.draft_id = tp.draft_id and tp.task_id is null
    returning tp.id`;
  await sql`
    update campaign_task t set
      posted_at = coalesce(t.posted_at, coalesce((tp.posted_at at time zone 'Asia/Seoul')::date, (now() at time zone 'Asia/Seoul')::date)),
      posted_source = coalesce(t.posted_source, 'manual'),
      post_url = coalesce(t.post_url, 'https://x.com/' || coalesce(nullif(tp.author_handle, ''), 'i') || '/status/' || tp.tweet_id),
      updated_at = now()
      from tracked_post tp
     where tp.task_id = t.id and t.posted_at is null`;
  return { tasks: ins.length, trackedPosts: tp.length };
}
// tweetPermalink는 위 SQL과 같은 모양을 TS 쪽에서 만들 때 쓴다(라우트·UI) — SQL과 규칙이 갈리지 않도록 여기서 재수출
export { tweetPermalink };

// 캠페인 표 정산 배지(정산 스펙 §4-4) — 활성 요청 우선, 없으면 가장 최근 취소. payment_request는 040.
// settlementStore가 아니라 여기 두는 이유: settlementStore→campaignTaskStore가 아니라 반대로 두면
// settlementStore→influencerStore→campaignStore 경로로 순환 import가 생긴다.
export type SettlementBadgeStatus = 'requested' | 'cancelled';
// 그쪽(정산 프로덕트) 상태 — payment_request.external_status(041). null = 그쪽이 아직 안 봄.
export type ExternalStatus = 'received' | 'scheduled' | 'paid' | 'on_hold' | 'cancelled';
export const EXTERNAL_STATUSES: readonly ExternalStatus[] = ['received', 'scheduled', 'paid', 'on_hold', 'cancelled'];
export interface SettlementBadge {
  id: string; taskId: string;
  status: SettlementBadgeStatus; createdAt: string; cancelledAt: string | null;
  externalStatus: ExternalStatus | null; externalNote: string | null; externalUpdatedAt: string | null;
  paidAmountKrw: number | null; grossKrw: number; diffAckAt: string | null;
  payoutCurrency: 'KRW' | 'JPY'; amountGross: number; paidAmountJpy: number | null;
  // 065 판정 입력(스펙 2026-10-07 §4) — 지금 작업 금액·요청 스냅샷(수수료·환율)·처리 기록. 화면이 taskPaidMismatch로 배지를 정한다
  taskCost: TaskCost | null; fee: PaymentFee | null; rateKrwPerJpy: number;
  diffAckKind: DiffAckKind | null; diffAckTaskCost: TaskCost | null;
  // 요청에 담긴 작업 금액(요청 시점) — 지급 전 요청이 있는 작업의 금액을 고친 뒤 안내(§6, pendingRequestCost)
  costCurrency: 'KRW' | 'JPY'; amountKrw: number;
  // 달러 지급 판정(같은 날 비교, 스펙 §4-3) 입력 — peerRatio는 같은 날 다른 지급 건에서 채운다
  paidAmountUsd: number | null; paidAt: string | null; peerRatio: number | null;
}

// ── 같은 날 지급분 비교(스펙 §4-3) — 요청 목록·캠페인 배지·서버 가드가 이 두 함수를 같이 쓴다 ──
type PeerSource = MismatchSource & { id: string };
// 서울 날짜가 days 중 하나인 지급 완료 band 대상 요청(엔화 지급·엔화 금액 없음) 전부 — 판정 입력만
async function sameDayBandRows(sql: postgres.Sql, days: string[]): Promise<PeerSource[]> {
  if (!days.length) return [];
  const rows = await sql<Array<{ id: string; task_id: string; status: SettlementBadgeStatus; external_status: ExternalStatus | null;
    payout_currency: 'KRW' | 'JPY'; fee: PaymentFee | null; rate_krw_per_jpy: string | number; paid_amount_krw: number | null;
    paid_amount_jpy: string | number | null; paid_amount_usd: string | number | null; paid_at: Date | null;
    diff_ack_kind: DiffAckKind | null; diff_ack_task_cost: unknown; task_cost: unknown }>>`
    select pr.id, pr.task_id, pr.status, pr.external_status, pr.payout_currency, pr.fee, pr.rate_krw_per_jpy,
           pr.paid_amount_krw, pr.paid_amount_jpy, pr.paid_amount_usd, pr.paid_at, pr.diff_ack_kind, pr.diff_ack_task_cost,
           (select t.cost from campaign_task t where t.id = pr.task_id) as task_cost
      from payment_request pr
     where pr.external_status = 'paid' and pr.status <> 'cancelled' and pr.task_id is not null
       and pr.payout_currency = 'JPY' and pr.paid_amount_krw is not null and pr.paid_amount_jpy is null
       and (pr.paid_at at time zone 'Asia/Seoul')::date = any(${sql.array(days)}::date[])`;
  return rows.map((r) => ({
    id: r.id, status: r.status, externalStatus: r.external_status, taskId: r.task_id, taskCost: costOf(r.task_cost),
    payoutCurrency: r.payout_currency, fee: r.fee, rateKrwPerJpy: Number(r.rate_krw_per_jpy),
    paidAmountKrw: r.paid_amount_krw, paidAmountJpy: r.paid_amount_jpy === null ? null : Number(r.paid_amount_jpy),
    paidAmountUsd: r.paid_amount_usd === null ? null : Number(r.paid_amount_usd), paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : null,
    diffAckKind: r.diff_ack_kind, diffAckTaskCost: costOf(r.diff_ack_task_cost),
  }));
}
// 행마다 peerRatio를 채운 새 배열. 받은 행들(필터로 일부만 읽었어도)의 지급일에 해당하는 같은 날 다른 건을 DB에서 더 읽어 함께 센다.
export async function attachPeerRatios<T extends MismatchSource & { id: string }>(sql: postgres.Sql, rows: readonly T[]): Promise<T[]> {
  const days = [...new Set(rows.filter((r) => r.paidAt && bandRatio(r) !== null).map((r) => kstDate(r.paidAt)))];
  if (!days.length) return rows.map((r) => ({ ...r, peerRatio: null }));
  const have = new Set(rows.map((r) => r.id));
  const extra = (await sameDayBandRows(sql, days)).filter((r) => !have.has(r.id));
  const m = peerRatios<PeerSource>([...rows, ...extra]);
  return rows.map((r) => ({ ...r, peerRatio: m.get(r.id) ?? null }));
}
export async function settlementByTaskIds(sql: postgres.Sql, taskIds: string[]): Promise<Map<string, SettlementBadge>> {
  const ids = taskIds.filter(isUuidLike);
  if (!ids.length) return new Map();
  const rows = await sql<Array<{ task_id: string; status: SettlementBadgeStatus; created_at: Date; cancelled_at: Date | null;
    external_status: ExternalStatus | null; external_note: string | null; external_updated_at: Date | null;
    paid_amount_krw: number | null; gross_krw: string | number; diff_ack_at: Date | null;
    payout_currency: 'KRW' | 'JPY'; amount_gross: string | number; paid_amount_jpy: string | number | null;
    fee: PaymentFee | null; rate_krw_per_jpy: string | number; diff_ack_kind: DiffAckKind | null; diff_ack_task_cost: unknown;
    cost_currency: 'KRW' | 'JPY'; amount_krw: string | number; task_cost: unknown;
    id: string; paid_amount_usd: string | number | null; paid_at: Date | null }>>`
    select distinct on (pr.task_id) pr.id, pr.paid_amount_usd, pr.paid_at, pr.task_id, pr.status, pr.created_at, pr.cancelled_at, pr.external_status, pr.external_note, pr.external_updated_at,
           pr.paid_amount_krw, pr.gross_krw, pr.diff_ack_at, pr.payout_currency, pr.amount_gross, pr.paid_amount_jpy,
           pr.fee, pr.rate_krw_per_jpy, pr.diff_ack_kind, pr.diff_ack_task_cost, pr.cost_currency, pr.amount_krw,
           (select t.cost from campaign_task t where t.id = pr.task_id) as task_cost
      from payment_request pr where pr.task_id in ${sql(ids)}
     order by pr.task_id, (pr.status = 'requested') desc, pr.created_at desc`;
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  const badges: SettlementBadge[] = rows.map((r) => ({
    id: r.id, taskId: r.task_id,
    status: r.status, createdAt: new Date(r.created_at).toISOString(), cancelledAt: iso(r.cancelled_at),
    externalStatus: r.external_status, externalNote: r.external_note, externalUpdatedAt: iso(r.external_updated_at),
    paidAmountKrw: r.paid_amount_krw, grossKrw: Number(r.gross_krw), diffAckAt: iso(r.diff_ack_at),
    payoutCurrency: r.payout_currency, amountGross: Number(r.amount_gross), paidAmountJpy: r.paid_amount_jpy === null ? null : Number(r.paid_amount_jpy),
    taskCost: costOf(r.task_cost), fee: r.fee, rateKrwPerJpy: Number(r.rate_krw_per_jpy),
    diffAckKind: r.diff_ack_kind, diffAckTaskCost: costOf(r.diff_ack_task_cost),
    costCurrency: r.cost_currency, amountKrw: Number(r.amount_krw),
    paidAmountUsd: r.paid_amount_usd === null ? null : Number(r.paid_amount_usd), paidAt: iso(r.paid_at), peerRatio: null,
  }));
  return new Map((await attachPeerRatios(sql, badges)).map((b) => [b.taskId, b]));
}

// ─────────────────────────── 취소·되돌리기 (055, ADR 0002) ───────────────────────────
// 취소 = 상태. 게시 전만. 원고는 떼되 무엇이었는지(id·제목) 기억한다. 컬럼·떼기·스냅샷·로그는 한 트랜잭션.
// 조건부 UPDATE(posted_at is null and cancelled_at is null)가 경합을 막고, check 제약이 최후 방어다.
export async function cancelTask(
  sql: postgres.Sql, id: string,
  input: { reason: CancelReason | null; note: string; actorId: string | null; today: string },
): Promise<'ok' | 'not-found' | 'posted' | 'already'> {
  if (!isUuidLike(id)) return 'not-found';
  return sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const cur = await tx<Array<{ posted_at: string | null; cancelled_at: string | null; draft_id: string | null; influencer_handle: string | null; type: TaskType; campaign_id: string }>>`
      select posted_at, cancelled_at, draft_id, influencer_handle, type, campaign_id from campaign_task where id = ${id} for update`;
    if (cur.length === 0) return 'not-found';
    await reservationWriteGuard(tx, id, 'cancel');
    if (cur[0].cancelled_at) return 'already';
    if (cur[0].posted_at) return 'posted';
    if (!(await markTaskCancelled(tx, id, input))) return 'posted';   // 그 사이 게시 확인이 들어왔다
    if ((input.reason === 'declined' || input.reason === 'no_response') && cur[0].influencer_handle) {
      await logTaskDeclined(tx, { handle: cur[0].influencer_handle, taskId: id, campaignId: cur[0].campaign_id, taskType: cur[0].type, reason: input.reason, action: 'cancel', actorId: input.actorId });
    }
    return 'ok';
  });
}

// 취소 컬럼 + 원고 떼기 + 제목 스냅샷 한 묶음 — cancelTask(일반 취소)와 예약 종료(reservationCommands의 /end·웹 취소 창)가 같은 효과를 낸다.
// 조건부 UPDATE(posted_at is null and cancelled_at is null)라 그 사이 게시 확인이 들어오면 false — 호출한 쪽이 처리한다. 타임라인 로그는 호출한 쪽.
// 같은 방문(089): 원래 작업을 취소하면 게시 전 연결 작업도 같은 사유로 함께 취소한다. 게시된 연결 작업이 있으면 막는다 —
// 금액이 원래 작업에 있어서, 원래 작업을 취소하면 이미 올라간 게시물의 정산이 나가지 않는다(ProductError → 409 문구).
export async function markTaskCancelled(tx: postgres.Sql, id: string, input: { reason: CancelReason | null; note: string; today: string }): Promise<boolean> {
  // 원래 작업 행을 먼저 잠근다 — 생성과 경합해 막 생긴 연결 작업을 못 보고 남기지 않게(검토 반영 11-09)
  await tx`select id from campaign_task where id = ${id} for update`;
  const linked = await tx<Array<{ id: string; posted: boolean }>>`
    select id, posted_at is not null as posted from campaign_task where same_visit_of = ${id} and cancelled_at is null for update`;
  if (linked.some((l) => l.posted)) throw new ProductError('STATE_CHANGED', SAME_VISIT_CANCEL_POSTED_MESSAGE, 409);
  if (!(await markOneCancelled(tx, id, input))) return false;
  // 함께 취소한 표식(090) — 원래 작업을 되돌릴 때 이것만 함께 되돌린다(따로 취소했던 연결 작업은 그대로)
  for (const l of linked) await markOneCancelled(tx, l.id, input, id);
  return true;
}
async function markOneCancelled(tx: postgres.Sql, id: string, input: { reason: CancelReason | null; note: string; today: string }, cancelledWith: string | null = null): Promise<boolean> {
  const [cur] = await tx<Array<{ draft_id: string | null }>>`select draft_id from campaign_task where id = ${id}`;
  const draftId = cur?.draft_id ?? null;
  const title = await cancelledDraftTitle(tx, draftId);
  const rows = await tx`update campaign_task set
      cancelled_at = ${input.today}::date, cancel_reason = ${input.reason}, cancel_note = ${input.note},
      draft_id = null, cancelled_draft_id = ${draftId}, cancelled_draft_title = ${title}, cancelled_with = ${cancelledWith}::uuid, updated_at = now()
    where id = ${id} and posted_at is null and cancelled_at is null returning id`;
  return rows.length > 0;
}

// 취소되는 작업에서 떼는 원고의 제목 스냅샷(cancelled_draft_title) — 되돌리기 안내용. cancelTask와 예약 종료(reservationCommands)가 같은 규칙을 쓴다.
export async function cancelledDraftTitle(tx: postgres.Sql, draftId: string | null): Promise<string | null> {
  if (!draftId) return null;
  const d = await tx<Array<{ title: string | null; ko_title: string | null; first: string | null }>>`
    select title, ko_title, coalesce(edited, content)->'posts'->0->>'text' as first from draft where id = ${draftId}`;
  const first = (d[0]?.first ?? '').split('\n')[0].trim();
  return d[0]?.title?.trim() || d[0]?.ko_title || (first ? (first.length > 60 ? first.slice(0, 60) + '…' : first) : null);
}

// 거절·무응답을 인플루언서 타임라인에 — 명부에 없는 핸들은 기록하지 않는다(해제·전달과 같은 태도, influencerSync).
export async function logTaskDeclined(tx: postgres.Sql, a: {
  handle: string; taskId: string; campaignId: string; taskType: TaskType; reason: 'declined' | 'no_response'; action: 'cancel' | 'replace'; actorId: string | null;
}): Promise<void> {
  const inf = await tx<Array<{ id: string }>>`select id from influencer where lower(handle) = lower(${a.handle})`;
  if (inf.length === 0) return;
  const camp = await tx<Array<{ name: string }>>`select name from campaign where id = ${a.campaignId}`;
  await tx`insert into influencer_log (influencer_id, kind, event_type, draft_id, draft_title, payload, author_id)
    values (${inf[0].id}, 'auto', 'task_declined', null, null,
            ${tx.json({ taskId: a.taskId, campaignId: a.campaignId, campaignName: camp[0]?.name ?? '', taskType: a.taskType, reason: a.reason, action: a.action } as never)}, ${a.actorId})`;
}

// 되돌리기 — 외부 트랜잭션 하나: ① 작업 복원 UPDATE(취소 컬럼·스냅샷 전부 지움) → ② 세이브포인트 안에서 재부착 → ③ 커밋.
// attachDraft의 unique 충돌(23505 → TaskAttachError)이 트랜잭션을 통째로 깨지 않게 세이브포인트로 격리한다.
// "복원은 항상 성공" = 원고 점유·삭제가 작업 복원을 실패시키지 않는다는 뜻.
type DraftRestore = 'reattached' | 'taken' | 'gone' | 'none';
// 되돌리기 — 같은 방문(089·090): 연결 작업은 원래 작업이 취소돼 있으면 막고(고아 방지), 원래 작업을 되돌리면 함께 취소됐던
// 연결 작업(cancelled_with = 원래 작업)도 함께 되돌린다. 원고 재부착은 작업마다 따로(못 붙인 건 수만 알린다).
export async function restoreTask(sql: postgres.Sql, id: string): Promise<{ result: 'ok' | 'not-found' | 'not-cancelled'; draft: DraftRestore; linked: { restored: number; draftMissed: number } }> {
  const none = { restored: 0, draftMissed: 0 };
  if (!isUuidLike(id)) return { result: 'not-found', draft: 'none', linked: none };
  return sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql & { savepoint<T>(cb: (s: postgres.Sql) => Promise<T>): Promise<T> };
    const [me] = await tx<Array<{ same_visit_of: string | null }>>`select same_visit_of from campaign_task where id = ${id}`;
    if (me?.same_visit_of) {
      const [o] = await tx<Array<{ cancelled: boolean }>>`select cancelled_at is not null as cancelled from campaign_task where id = ${me.same_visit_of} for update`;
      if (o?.cancelled) throw new ProductError('SAME_VISIT_ORIGINAL_CANCELLED', SAME_VISIT_RESTORE_ORIGINAL_FIRST_MESSAGE, 409);
    }
    const r = await restoreOne(tx, id);
    if (r.result !== 'ok') return { ...r, linked: none };
    const linkedRows = await tx<Array<{ id: string }>>`
      select id from campaign_task where same_visit_of = ${id} and cancelled_with = ${id} and cancelled_at is not null order by created_at, id`;
    const linked = { restored: 0, draftMissed: 0 };
    for (const l of linkedRows) {
      const lr = await restoreOne(tx, l.id);
      if (lr.result !== 'ok') continue;
      linked.restored += 1;
      if (lr.draft === 'taken' || lr.draft === 'gone') linked.draftMissed += 1;
    }
    return { ...r, linked };
  });
}
async function restoreOne(tx: postgres.Sql & { savepoint<T>(cb: (s: postgres.Sql) => Promise<T>): Promise<T> }, id: string): Promise<{ result: 'ok' | 'not-found' | 'not-cancelled'; draft: DraftRestore }> {
    const cur = await tx<Array<{ cancelled_at: string | null; cancelled_draft_id: string | null; cancelled_draft_title: string | null }>>`
      select cancelled_at, cancelled_draft_id, cancelled_draft_title from campaign_task where id = ${id} for update`;
    if (cur.length === 0) return { result: 'not-found', draft: 'none' };
    await reservationWriteGuard(tx, id, 'restore');
    if (!cur[0].cancelled_at) return { result: 'not-cancelled', draft: 'none' };
    const draftId = cur[0].cancelled_draft_id;
    // cancelled_draft_id는 on delete set null(055) — 원고가 지워지면 취소 스냅샷이 잡히기도 전에 이미 null이 된다.
    // "원고가 없었다"(none)와 "원고가 있었는데 지워졌다"(gone)를 가르는 건 title 스냅샷(텍스트라 FK 캐스케이드를 안 탄다) 생존 여부다.
    const hadDraft = draftId !== null || cur[0].cancelled_draft_title !== null;
    await tx`update campaign_task set cancelled_at = null, cancel_reason = null, cancel_note = '',
        cancelled_draft_id = null, cancelled_draft_title = null, cancelled_with = null, updated_at = now() where id = ${id}`;
    if (!draftId) return { result: 'ok', draft: hadDraft ? 'gone' : 'none' };
    const exists = await tx<Array<{ id: string }>>`select id from draft where id = ${draftId}`;
    if (exists.length === 0) return { result: 'ok', draft: 'gone' };
    try {
      await tx.savepoint(async (sp) => { await attachDraft(sp as unknown as postgres.Sql, id, draftId); });
      return { result: 'ok', draft: 'reattached' };
    } catch (e) {
      // 'task-cancelled'는 여기 오지 않는다 — 위에서 이미 cancelled_at을 null로 만든 뒤 재부착하므로.
      if (e instanceof TaskAttachError) return { result: 'ok', draft: 'taken' };   // 세이브포인트만 롤백됨 — 복원은 유지
      // 붙은 게시물의 작성자가 아닌 원고(§9-2, 옛 데이터) — 재부착만 포기하고 복원은 유지한다(못 붙인 건 같은 처리)
      if (e instanceof DraftAttachAuthorError) return { result: 'ok', draft: 'taken' };
      throw e;
    }
}

// [되돌리기](만든 직후 알림) — 잠근 행으로 다시 판정한다: 이미 지워졌으면 '이미 지워졌어요', 그 사이 링크·날짜·메모·원고를
// 넣었으면 지우지 않는다(검토 반영 11-09 — 판정과 삭제 사이 경합 방지). 지우면 삭제 기록에 남는다.
export async function undoSameVisitTask(sql: postgres.Sql, campaignId: string, id: string, actor: { id: string; name: string } | null): Promise<void> {
  if (!isUuidLike(id)) throw new ProductError('RESOURCE_NOT_FOUND', SAME_VISIT_UNDO_GONE_MESSAGE, 404);
  await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const [t] = await tx<Array<{ campaign_id: string; same_visit_of: string | null; cancelled_at: string | null; post_url: string | null; posted_at: string | null; scheduled_on: string | null; note: string; draft_id: string | null }>>`
      select campaign_id, same_visit_of, to_char(cancelled_at, 'YYYY-MM-DD') as cancelled_at, post_url, to_char(posted_at, 'YYYY-MM-DD') as posted_at,
             to_char(scheduled_on, 'YYYY-MM-DD') as scheduled_on, note, draft_id
        from campaign_task where id = ${id} for update`;
    if (!t || t.campaign_id !== campaignId) throw new ProductError('RESOURCE_NOT_FOUND', SAME_VISIT_UNDO_GONE_MESSAGE, 404);
    if (!canUndoLinked({ sameVisitOf: t.same_visit_of, cancelledAt: t.cancelled_at, postUrl: t.post_url, postedAt: t.posted_at, scheduledOn: t.scheduled_on, note: t.note, draftId: t.draft_id }))
      throw new ProductError('STATE_CHANGED', SAME_VISIT_UNDO_BLOCKED_MESSAGE, 409);
    // 공용 메모(094)를 쓴 연결 작업도 '내용을 넣은' 작업이다 — 되돌리기로 조용히 지우지 않는다
    const [memo] = await tx<Array<{ has: boolean }>>`select exists(select 1 from task_shared_memo where task_id = ${id} and text <> '')
      or exists(select 1 from task_shared_memo_image where task_id = ${id}) as has`;
    if (memo?.has) throw new ProductError('STATE_CHANGED', SAME_VISIT_UNDO_BLOCKED_MESSAGE, 409);
    await deleteTask(tx, id, { actor });
  });
}

// ─────────────────────────── 다른 곳에서 정산함 (061) ───────────────────────────
// 앱 밖(구글폼 등)에서 이미 지급한 작업 표시. 게시 확인된 살아있는 작업만, 살아있는 정산 요청이 없을 때만 —
// 요청이 있으면 두 정산 상태가 부딪힌다(요청을 먼저 취소해야 한다). 살아있음 = taskAssignGate.hasLiveRequest와 같은 정의
// (requested이고 그쪽이 취소하지 않음). 조건부 UPDATE + check 제약이 경합의 최후 방어다(cancelTask와 같은 태도).
export type SettleElsewhereResult = 'ok' | 'not-found' | 'not-posted' | 'cancelled' | 'already' | 'has-request';
export async function markSettledElsewhere(
  sql: postgres.Sql, id: string, input: { note: string; by: { id: string; name: string } | null; today: string },
): Promise<SettleElsewhereResult> {
  if (!isUuidLike(id)) return 'not-found';
  return sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const cur = await tx<Array<{ posted_at: string | null; cancelled_at: string | null; settled_elsewhere_at: string | null }>>`
      select posted_at, cancelled_at, settled_elsewhere_at from campaign_task where id = ${id} for update`;
    if (cur.length === 0) return 'not-found';
    if (cur[0].cancelled_at) return 'cancelled';
    if (!cur[0].posted_at) return 'not-posted';
    if (cur[0].settled_elsewhere_at) return 'already';
    const live = await tx`select 1 from payment_request
      where task_id = ${id} and status = 'requested' and coalesce(external_status, '') <> 'cancelled' limit 1`;
    if (live.length > 0) return 'has-request';
    const rows = await tx`update campaign_task set
        settled_elsewhere_at = ${input.today}::date, settled_elsewhere_note = ${input.note},
        settled_elsewhere_by = ${input.by?.id ?? null}, settled_elsewhere_by_name = ${input.by?.name ?? null}, updated_at = now()
      where id = ${id} and posted_at is not null and cancelled_at is null and settled_elsewhere_at is null returning id`;
    return rows.length === 0 ? 'already' : 'ok';
  });
}
// 되돌리기 — 표시만 지운다. 그 뒤로는 다시 정산 후보가 된다.
export async function clearSettledElsewhere(sql: postgres.Sql, id: string): Promise<'ok' | 'not-found' | 'not-settled'> {
  if (!isUuidLike(id)) return 'not-found';
  const cur = await sql<Array<{ settled_elsewhere_at: string | null }>>`select settled_elsewhere_at from campaign_task where id = ${id}`;
  if (cur.length === 0) return 'not-found';
  if (!cur[0].settled_elsewhere_at) return 'not-settled';
  await sql`update campaign_task set settled_elsewhere_at = null, settled_elsewhere_note = '',
      settled_elsewhere_by = null, settled_elsewhere_by_name = null, updated_at = now() where id = ${id}`;
  return 'ok';
}

// ─────────────────────────── 인플루언서 교체 (ADR 0005) ───────────────────────────
// 옛 인플루언서의 흔적 정리(ADR 0005 표) — 해제·교체가 같이 쓴다: RT 증빙 제거, 붙은 원고가 '전달됨'이면 '사용 확정'으로.
// 원고 status 변경은 draftStore.updateDraft를 거쳐야 하므로 여기서는 값만 돌려주고 호출자(라우트/replaceInfluencer)가 처리한다.
export async function clearOldInfluencerTraces(tx: postgres.Sql, id: string): Promise<{ draftId: string | null; draftWasDelivered: boolean }> {
  const cur = await tx<Array<{ draft_id: string | null; status: string | null }>>`
    select t.draft_id, d.status from campaign_task t left join draft d on d.id = t.draft_id where t.id = ${id}`;
  await tx`update campaign_task set proof = null, updated_at = now() where id = ${id} and type = 'rt'`;
  // 협찬 동의서는 해제·교체해도 남긴다(koo 09-29) — 받아 둔 서류가 사람 변경으로 사라지면 안 된다. 필요하면 패널에서 바꾸거나 지운다.
  return { draftId: cur[0]?.draft_id ?? null, draftWasDelivered: cur[0]?.status === 'delivered' };
}

// getDraft/updateDraft(draftStore.ts)·syncInfluencerOnDraftUpdate(influencerSync.ts)는 위 순환 사유로
// 정적 값 import를 못 한다. deps로 주입 가능하되 기본값은 동적 import로 지연 로드한다(호출부가 매번
// 넘길 필요 없음 — 첫 호출 후 모듈 캐시로 비용은 1회뿐).
type ReplaceDraftDeps = {
  getDraft: (tx: postgres.Sql, draftId: string) => Promise<DraftRow | null>;
  updateDraft: (tx: postgres.Sql, draftId: string, patch: { influencerHandle?: string | null; status?: DraftStatus }) => Promise<void>;
  syncInfluencerOnDraftUpdate: typeof import('./influencerSync.ts').syncInfluencerOnDraftUpdate;
};
async function defaultReplaceDraftDeps(): Promise<ReplaceDraftDeps> {
  const m = await import('./draftStore.ts');
  const s = await import('./influencerSync.ts');
  return { getDraft: m.getDraft, updateDraft: m.updateDraft, syncInfluencerOnDraftUpdate: s.syncInfluencerOnDraftUpdate };
}

// 교체(ADR 0005) — 같은 작업 ID. for update 재검사 → 인플·비용 → 흔적 정리 → 원고 상태·인플 동기화 → 사유 로그. 한 트랜잭션.
export async function replaceInfluencer(
  sql: postgres.Sql, id: string,
  input: { handle: string; cost: TaskCost | null | undefined; reason: CancelReason | null; note: string; actorId: string | null; actorName?: string; today: string },
  deps?: ReplaceDraftDeps,
): Promise<'ok' | 'not-found' | string> {
  if (!isUuidLike(id)) return 'not-found';
  const { getDraft, updateDraft, syncInfluencerOnDraftUpdate } = deps ?? await defaultReplaceDraftDeps();
  return sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const rows = await tx<Array<{ posted_at: string | null; cancelled_at: string | null; type: TaskType; visit_on: string | null; influencer_handle: string | null; campaign_id: string }>>`
      select to_char(posted_at,'YYYY-MM-DD') as posted_at, to_char(cancelled_at,'YYYY-MM-DD') as cancelled_at, type, to_char(visit_on,'YYYY-MM-DD') as visit_on, influencer_handle, campaign_id
        from campaign_task where id = ${id} for update`;
    if (rows.length === 0) return 'not-found';
    await reservationWriteGuard(tx, id, 'replace');
    const cur = rows[0];
    // 게시된 작업은 교체하지 않는다(ADR 0005 "게시 전만"). 공용 가드는 게시된 **미배정** 작업의 최초 배정을
    // 허용하도록 열려 있으므로(C1-b), 교체 라우트는 자기 규칙을 여기서 직접 든다 — 안 그러면 API로 게시된
    // RT의 증빙이 흔적 정리에 쓸려 나간다(PATCH 쪽은 proofGateError가 막는 불변식).
    if (cur.posted_at) return POSTED_TASK_MESSAGE;
    const guard = influencerChangeGuard(
      { postedAt: cur.posted_at, cancelledAt: cur.cancelled_at, type: cur.type, visitOn: cur.visit_on, influencerHandle: cur.influencer_handle },
      input.handle, input.today, { allowReplace: true },
    );
    if (guard) return guard;
    // 같은 인플루언서 재선택은 no-op이다(ADR 0005 표 "같은 인플 재선택" — 변경 없음). 표기(대소문자)만
    // 다른 재입력도 여기 해당한다 — 흔적 정리·비용 변경·원고 강등·로그를 전부 건너뛴다.
    if ((cur.influencer_handle ?? '').toLowerCase() === input.handle.toLowerCase()) return 'ok';
    // 사람이 실제로 바뀌는 자리(같은 사람 재선택은 위에서 이미 no-op으로 끝났다) — 앞사람이 고른 결제 수단은 비운다(§8-2)
    // 금액도 바꾸면 이력 1행(출처 replace, 스펙 2026-10-07 §6). 게시 전 작업만 교체되므로 지급 완료 요청이 붙어 있을 수 없다 — 사유 관문 없음.
    if (input.cost !== undefined) {
      await logCostChangeInTx(tx, id, input.cost, { source: 'replace', reason: '', requestId: null, by: { id: input.actorId, name: input.actorName ?? '' } });
    }
    await tx`update campaign_task set influencer_handle = ${input.handle}, payment_method_id = null,
        cost = case when ${input.cost !== undefined} then ${input.cost ? tx.json(input.cost as never) : null}::jsonb else cost end,
        updated_at = now() where id = ${id}`;
    const traces = await clearOldInfluencerTraces(tx, id);
    if (traces.draftId) {
      const before = await getDraft(tx, traces.draftId);
      if (before) {
        await updateDraft(tx, traces.draftId, { influencerHandle: input.handle, ...(traces.draftWasDelivered ? { status: 'approved' as const } : {}) });
        await syncInfluencerOnDraftUpdate(tx, { before, influencerHandle: input.handle, status: traces.draftWasDelivered ? 'approved' : undefined, actorId: input.actorId });
      }
    }
    if ((input.reason === 'declined' || input.reason === 'no_response') && cur.influencer_handle) {
      await logTaskDeclined(tx, { handle: cur.influencer_handle, taskId: id, campaignId: cur.campaign_id, taskType: cur.type, reason: input.reason, action: 'replace', actorId: input.actorId });
    }
    return 'ok';
  });
}

// ─────────────────────────── 작업 칸 변경 이력(065, 스펙 2026-10-07 §6) ───────────────────────────
// 작업 금액을 바꾸는 모든 쓰기(캠페인 화면·인플 교체·정산 화면 맞추기)가 같은 트랜잭션에서 1행을 남긴다. 지우거나 고치는 함수는 없다.
export type TaskChangeSource = 'campaign' | 'replace' | 'settlement';
export interface TaskChangeMeta { source: TaskChangeSource; reason: string; requestId: string | null; by: { id: string | null; name: string } }
export interface TaskChangeRow {
  id: string; taskId: string; before: TaskCost | null; after: TaskCost | null;
  source: TaskChangeSource; reason: string; requestId: string | null; byName: string; createdAt: string;
}
export async function insertTaskChange(tx: postgres.Sql, c: { taskId: string; before: TaskCost | null; after: TaskCost | null } & TaskChangeMeta): Promise<void> {
  await tx`
    insert into task_change (task_id, field, before, after, source, reason, request_id, by_member, by_name)
    values (${c.taskId}, 'cost', ${c.before ? tx.json(c.before as never) : null}, ${c.after ? tx.json(c.after as never) : null},
            ${c.source}, ${c.reason}, ${c.requestId}, ${c.by.id}, ${c.by.name})`;
}
export async function listTaskChanges(sql: postgres.Sql, taskId: string): Promise<TaskChangeRow[]> {
  if (!isUuidLike(taskId)) return [];
  const rows = await sql<Array<{ id: string; task_id: string; before: unknown; after: unknown; source: TaskChangeSource; reason: string; request_id: string | null; by_name: string; created_at: Date }>>`
    select id, task_id, before, after, source, reason, request_id, by_name, created_at
      from task_change where task_id = ${taskId} and field = 'cost'
     order by created_at desc, id desc`;
  return rows.map((r) => ({
    id: r.id, taskId: r.task_id, before: costOf(r.before), after: costOf(r.after), source: r.source, reason: r.reason,
    requestId: r.request_id, byName: r.by_name, createdAt: new Date(r.created_at).toISOString(),
  }));
}

// 작업 금액을 바꾸는 쓰기 직전에, 같은 트랜잭션 안에서 부른다 — 작업 행을 잠그고 지금 값을 읽어 실제로 바뀔 때만 1행.
// 쓰기가 뒤에서 실패하면 트랜잭션째 롤백되므로 이력만 남는 일은 없다.
export async function logCostChangeInTx(tx: postgres.Sql, taskId: string, next: TaskCost | null, meta: TaskChangeMeta): Promise<void> {
  const rows = await tx<Array<{ cost: unknown }>>`select cost from campaign_task where id = ${taskId} for update`;
  if (!rows.length) return;
  const before = costOf(rows[0].cost);
  if (sameTaskCost(before, next)) return;
  await insertTaskChange(tx, { taskId, before, after: next, ...meta });
}

// 지급이 끝난(정산팀 paid) 살아 있는 요청이 붙은 작업인가 — 금액 수정 사유 관문(costReasonGateError)의 입력
export async function hasPaidRequest(sql: postgres.Sql, taskId: string): Promise<boolean> {
  if (!isUuidLike(taskId)) return false;
  const rows = await sql`select 1 from payment_request where task_id = ${taskId} and status <> 'cancelled' and external_status = 'paid' limit 1`;
  return rows.length > 0;
}

// 기타 협찬(088)의 '무엇을 했는지' 추천 목록 — 전에 쓴 말을 많이 쓴 순으로(같으면 최근 순). 취소된 작업도 센다(이름은 이름이다).
// 별도 표를 두지 않는다 — 작업이 곧 원본이라 이름을 고치면 추천도 따라 바뀐다. 나중에 별도 유형으로 옮길 때 이 이름이 기준이 된다.
export async function listOtherKinds(sql: postgres.Sql, limit = 30): Promise<Array<{ kind: string; count: number }>> {
  const rows = await sql<Array<{ kind: string; count: number }>>`
    select other_kind as kind, count(*)::int as count
      from campaign_task
     where type = 'other' and other_kind <> ''
     group by other_kind
     order by count(*) desc, max(created_at) desc
     limit ${limit}`;
  return rows;
}

// 안내 메시지 번역 저장(093) — 번역하는 사이 글이 바뀌었으면(다른 사람이 고침) 저장하지 않는다(false).
// updated_at·version은 건드리지 않는다 — 번역은 작업 내용이 바뀐 것이 아니다.
export async function saveGuideMessageKo(sql: postgres.Sql, id: string, source: string, text: string): Promise<boolean> {
  if (!isUuidLike(id)) return false;
  const rows = await sql`update campaign_task set guide_message_ko = ${sql.json({ source, text } as never)}
    where id = ${id} and guide_message = ${source} returning id`;
  return rows.length > 0;
}
