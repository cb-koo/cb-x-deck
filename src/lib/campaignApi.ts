import type { QuoteTargetInput } from './quoteTargetInput';
// 브라우저 전용 fetch 헬퍼 — /campaigns·DraftCard·/generate가 같은 요청 함수를 쓴다(오류 문구 추출을 한 곳에).
// 성공/실패를 한 모양(ApiResult)으로 돌려 호출부가 try/catch 없이 ok만 본다 — 낙관적 갱신·롤백 코드가 짧아진다.
import { apiFetch } from './apiFetch.ts';
import type { DraftRow } from './draftStore.ts';
import type { DraftStatus } from './draftStatus.ts';
import type { DraftContent, DraftFormat, DraftPost, ReferenceMode } from './draftTypes.ts';
import type { CampaignRow, CampaignDetail, InfluencerCostRow } from './campaignStore.ts';
import type { CampaignCreateInput, CampaignPatchInput } from './campaignInput.ts';
import type { ExtraCost, TaskCost } from './campaignCost.ts';
import type { Pricing } from './influencerPricing.ts';
import type { TrackedPostRow } from './trackingStore.ts';
import type { TaskRow, TargetCandidate, TaskChangeRow } from './campaignTaskStore.ts';
import type { ReservationDeleteSummary, TaskDeletionRow } from './taskDeletionStore.ts';
import type { TaskType } from './campaignJudgment.ts';
import type { CheckPostedResult } from './checkPosted.ts';
import type { CancelReason } from './campaignTaskInput.ts';
import type { TaskAgreementInput } from './taskAgreementGuard.ts';
import type { GuideMessageKo } from './guideMessage.ts';
import type { ScreenSharedMemo, ScreenSharedMemoImage } from './sharedMemo.ts';

// body — 실패 응답 본문(문구 외의 값, 예: 같은 링크 중복의 taskId·campaignId). 화면이 [열기] 같은 다음 행동을 붙일 때만 쓴다
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: string; status: number; body?: unknown };

// 서버가 준 오류 문구를 그대로 쓴다 — 원인을 넘겨짚지 않는다(profileShared.errOf 관례). 본문이 깨져도 상태코드는 남긴다.
export async function toApiResult<T>(r: Response): Promise<ApiResult<T>> {
  const body: unknown = await r.json().catch(() => null);
  if (r.ok) return { ok: true, data: body as T };
  const error = (body as { error?: string } | null)?.error ?? `오류 ${r.status}`;
  return { ok: false, error, status: r.status, body };
}

const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// 네트워크 예외도 같은 모양으로 — status 0. 401은 apiFetch가 /login으로 리다이렉트하며 Error('unauthorized')를 던진다 —
// 그걸 여기서 네트워크 오류로 뭉개면 리다이렉트는 이미 걸렸는데 화면엔 "연결을 확인하세요"가 뜨는 모순이 생긴다.
// 그래서 그 경우만 다시 던져 호출부(또는 전역 경계)가 리다이렉트 진행 중임을 알 수 있게 한다.
async function call<T>(input: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    return await toApiResult<T>(await apiFetch(input, init));
  } catch (e) {
    if (e instanceof Error && e.message === 'unauthorized') throw e;
    return { ok: false, error: '네트워크 오류가 났어요 — 연결을 확인하고 다시 시도해 주세요', status: 0 };
  }
}

// ── 캠페인 ──
export const fetchCampaigns = () => call<CampaignRow[]>('/api/campaigns');
export const fetchCampaignDetail = (id: string) => call<CampaignDetail>(`/api/campaigns/${id}`);
export const createCampaignApi = (input: CampaignCreateInput) => call<CampaignRow>('/api/campaigns', json('POST', input));
export const createCampaignsBulkApi = (input: { clientIds: string[]; startsOn: string; endsOn: string }) => call<CampaignRow[]>('/api/campaigns/bulk', json('POST', input));
export const patchCampaignApi = (id: string, patch: CampaignPatchInput) => call<CampaignRow>(`/api/campaigns/${id}`, json('PATCH', patch));
export const closeCampaignApi = (id: string, closed: boolean) => call<CampaignRow>(`/api/campaigns/${id}/close`, json('POST', { closed }));
export const deleteCampaignApi = (id: string) =>
  call<{ ok: true; deleted: boolean; taskCount: number; detachedTargets: number; activeRequests: number }>(`/api/campaigns/${id}`, { method: 'DELETE' });
export const putInfluencerCostApi = (campaignId: string, handle: string, patch: { extraCosts?: ExtraCost[]; note?: string }) =>
  call<InfluencerCostRow>(`/api/campaigns/${campaignId}/influencers/${encodeURIComponent(handle)}`, json('PUT', patch));

// ── 작업(캠페인 단위 원고→작업 전환, 스펙 2026-08-27 §6) ──
export const fetchTasksTargets = (q: { clientId?: string | null; q?: string; all?: boolean }) => {
  const p = new URLSearchParams();
  if (q.clientId) p.set('clientId', q.clientId);
  if (q.q) p.set('q', q.q);
  if (q.all) p.set('all', '1');
  const qs = p.toString();
  return call<TargetCandidate[]>(`/api/campaigns/tasks/targets${qs ? `?${qs}` : ''}`);
};
export const fetchTargeting = (t: { taskId: string } | { url: string }) =>
  call<{ handles: string[] }>(`/api/campaigns/tasks/targeting?${'taskId' in t ? `taskId=${encodeURIComponent(t.taskId)}` : `url=${encodeURIComponent(t.url)}`}`);

export interface TaskCreateRequest {
  type: TaskType; targetTaskId?: string | null; targetTweetUrl?: string | null; draftId?: string | null;
  scheduledOn?: string | null; visitOn?: string | null; note?: string; cost?: TaskCost | null;
  // 날짜는 사람별(줄) 값이 먼저 — 위의 scheduledOn/visitOn은 줄에 값이 없을 때·미배정일 때의 기본값
  influencers: Array<{ handle: string; cost?: TaskCost | null; scheduledOn?: string | null; visitOn?: string | null; paymentMethodId?: string | null }>;
  visitTime?: string | null; scheduledTime?: string | null;   // 방문협찬만(063) — 'HH:MM'. 모든 줄에 같이 들어간다
  count?: number;   // 뼈대 N개(§4-1 한 번에 만들기) — influencers 비고 draftId 없을 때만
  otherKind?: string;   // 기타 협찬(088)만 — 무엇을 했는지(비워도 된다)
}
export type TaskPatchRequest = {
  influencerHandle?: string | null; targetTaskId?: string | null; targetTweetUrl?: string | null;
  postUrl?: string | null; postedAt?: string; removedAt?: string | null; removedReason?: string;
  scheduledOn?: string | null; visitOn?: string | null; cost?: TaskCost | null; note?: string;
  costReason?: string;   // 작업 금액을 바꾸는 이유 — 지급 완료된 작업은 필수(서버 400, 스펙 2026-10-07 §6)
  proof?: string | null;   // 스토리지 경로 또는 null(떼기). 올린 사람·시각은 서버가 채운다
  // 방문협찬만(063) — 시간 'HH:MM' | null(미정), 동의서는 올린 파일 정보 | null(떼기). 올린 사람·시각은 서버가 채운다
  visitTime?: string | null; scheduledTime?: string | null;
  agreement?: TaskAgreementInput | null;
  paymentMethodId?: string | null;   // 이 작업에만 쓸 결제 수단(§8-2) — null = 기본 수단으로. 인플이 바뀌면 서버가 비운다
  otherKind?: string; doneNote?: string;   // 기타 협찬(088)만 — 무엇을 했는지·링크 없이 완료한 건의 확인 메모
  guideMessage?: string;   // 안내 메시지(092) — 인플에게 보낼 DM 문안. 빈 글자면 지운다
  noCost?: boolean;   // 비용 없음(064) — 전 유형(koo 11-23). true면 서버가 금액을 비운다. 게시 확인과 함께 보낼 수 있다
};
// 기타 협찬의 '무엇을 했는지' 추천(전에 쓴 말, 많이 쓴 순)
export const fetchOtherKinds = () => call<Array<{ kind: string; count: number }>>('/api/campaigns/tasks/other-kinds');
export const createTasksApi = (campaignId: string, body: TaskCreateRequest) =>
  call<{ tasks: TaskRow[] }>(`/api/campaigns/${campaignId}/tasks`, json('POST', body));
// 안내 메시지 한국어 번역(093) — 저장된 안내 메시지를 서버가 번역한다(최신 번역이 있으면 그대로)
export const translateGuideMessageApi = (campaignId: string, taskId: string) =>
  call<{ guideMessageKo: GuideMessageKo }>(`/api/campaigns/${campaignId}/tasks/${taskId}/guide-message-ko`, { method: 'POST' });
export const patchTaskApi = (campaignId: string, taskId: string, body: TaskPatchRequest) =>
  call<TaskRow>(`/api/campaigns/${campaignId}/tasks/${taskId}`, json('PATCH', body));
// 예약 기록이 있는 방문 작업은 서버가 409 RESERVATION_DELETE_CONFIRM과 함께 지워질 예약 기록 요약을 준다 —
// 그때 reservation을 돌려줘 화면이 확인 창을 띄우고, 확인하면 withReservation으로 다시 보낸다.
export type DeleteTaskResult = ApiResult<{ ok: true; deleted: boolean }> & { reservation?: ReservationDeleteSummary };
// 같은 방문의 게시물 하나 더(089) — 원래 작업에 연결 작업(비용 없음 고정)을 만든다. 성공이면 새 작업 행
// created: false = 아직 링크·예정일 없는 연결 작업이 이미 있어 그것을 돌려줬다. ordinal = 이 방문의 몇 번째 게시물
export const createSameVisitTaskApi = (campaignId: string, taskId: string) =>
  call<{ id: string; created: boolean; ordinal: number }>(`/api/campaigns/${campaignId}/tasks/${taskId}/same-visit`, { method: 'POST' });
// 만든 직후 [되돌리기] — 서버가 아직 아무것도 넣지 않은 연결 작업인지 다시 보고 지운다(삭제 기록은 남는다)
export const undoSameVisitTaskApi = (campaignId: string, taskId: string) =>
  call<{ ok: true; deleted: boolean }>(`/api/campaigns/${campaignId}/tasks/${taskId}?undoSameVisit=1`, { method: 'DELETE' });
// withSameVisit — 같은 방문의 연결 작업(089)도 함께 지운다(화면이 확인 창에서 알린 뒤에만 보낸다)
export async function deleteTaskApi(campaignId: string, taskId: string, withReservation = false, withSameVisit = false): Promise<DeleteTaskResult> {
  try {
    const q = [withReservation ? 'withReservation=1' : '', withSameVisit ? 'withSameVisit=1' : ''].filter(Boolean).join('&');
    const r = await apiFetch(`/api/campaigns/${campaignId}/tasks/${taskId}${q ? `?${q}` : ''}`, { method: 'DELETE' });
    if (r.status === 409) {
      const body = await r.clone().json().catch(() => null) as { code?: string; error?: string; reservation?: ReservationDeleteSummary } | null;
      if (body?.code === 'RESERVATION_DELETE_CONFIRM' && body.reservation) return { ok: false, error: body.error ?? '', status: 409, reservation: body.reservation };
    }
    return await toApiResult<{ ok: true; deleted: boolean }>(r);
  } catch (e) {
    if (e instanceof Error && e.message === 'unauthorized') throw e;
    return { ok: false, error: '네트워크 오류가 났어요 — 연결을 확인하고 다시 시도해 주세요', status: 0 };
  }
}
// 공용 메모(정산팀과 함께, 094) — 작업 패널이 따로 불러온다(작업 목록 데이터에 싣지 않는다). 저장은 버튼으로만.
// 409 memo-version-conflict면 실패 본문(body)의 memo가 최신 메모다 — 화면은 그것을 보여 주고 내 글은 따로 남긴다.
const sharedMemoBase = (campaignId: string, taskId: string) => `/api/campaigns/${campaignId}/tasks/${taskId}/shared-memo`;
export const fetchSharedMemoApi = (campaignId: string, taskId: string) =>
  call<{ memo: ScreenSharedMemo }>(sharedMemoBase(campaignId, taskId));
export const saveSharedMemoApi = (campaignId: string, taskId: string, body: { baseMemoVersion: number; text: string }) =>
  call<{ memo: ScreenSharedMemo; result: 'saved' | 'unchanged' }>(sharedMemoBase(campaignId, taskId), json('PUT', body));
export function uploadSharedMemoImageApi(campaignId: string, taskId: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  return call<{ image: ScreenSharedMemoImage; memo: ScreenSharedMemo }>(`${sharedMemoBase(campaignId, taskId)}/images`, { method: 'POST', body: form });
}
export const deleteSharedMemoImageApi = (campaignId: string, taskId: string, imageId: string) =>
  call<{ memo: ScreenSharedMemo }>(`${sharedMemoBase(campaignId, taskId)}/images/${imageId}`, { method: 'DELETE' });
export const fetchTaskDeletionsApi = (campaignId: string) =>
  call<{ items: TaskDeletionRow[] }>(`/api/campaigns/${campaignId}/task-deletions`);
export const fetchTaskChangesApi = (campaignId: string, taskId: string) =>
  call<{ changes: TaskChangeRow[] }>(`/api/campaigns/${campaignId}/tasks/${taskId}/changes`);
// 취소·되돌리기(ADR 0002) — PATCH가 아니라 액션 라우트(스토어와 계약이 같다)
export const cancelTaskApi = (campaignId: string, taskId: string, body: { reason: CancelReason | null; note: string }) =>
  call<TaskRow>(`/api/campaigns/${campaignId}/tasks/${taskId}/cancel`, json('POST', body));
export const restoreTaskApi = (campaignId: string, taskId: string) =>
  call<{ task: TaskRow; draft: 'reattached' | 'taken' | 'gone' | 'none'; linked?: { restored: number; draftMissed: number } }>(`/api/campaigns/${campaignId}/tasks/${taskId}/restore`, { method: 'POST' });
// 다른 곳에서 정산함(061) — 표시(POST)·되돌리기(DELETE). 게시·취소·살아있는 요청을 서버가 다시 검사한다
export const settleElsewhereApi = (campaignId: string, taskId: string, body: { note: string }) =>
  call<TaskRow>(`/api/campaigns/${campaignId}/tasks/${taskId}/settled-elsewhere`, json('POST', body));
export const unsettleElsewhereApi = (campaignId: string, taskId: string) =>
  call<TaskRow>(`/api/campaigns/${campaignId}/tasks/${taskId}/settled-elsewhere`, { method: 'DELETE' });
// 인플루언서 교체(ADR 0005) — PATCH가 아니라 액션 라우트(다른 인플로 바꾸는 유일한 경로)
export const replaceInfluencerApi = (campaignId: string, taskId: string, body: { handle: string; cost?: TaskCost | null; reason?: CancelReason | null; note?: string }) =>
  call<TaskRow>(`/api/campaigns/${campaignId}/tasks/${taskId}/replace`, json('POST', body));
// 비용 유발(트윗당 $0.001) — 버튼 opt-in(UX 원칙 6). 서버가 확인·미확인·건너뜀·유실을 한 번에 판정해 돌려준다.
export const checkPostedApi = (campaignId: string) => call<CheckPostedResult>(`/api/campaigns/${campaignId}/check-posted`, { method: 'POST' });
// 성과 [업데이트](v2 §3-3) — 비용 유발(게시물당 API 1회 + 작업당 본인 댓글 찾기용 스레드 조회 1회·새 댓글당 상세 1회), 버튼 opt-in
export const refreshCampaignPerfApi = (campaignId: string) =>
  call<{ total: number; refreshed: number; unavailable: number; failed: number; newReplies: number }>(`/api/campaigns/${campaignId}/perf-refresh`, { method: 'POST' });

// ── 원고(기존 라우트 — 값은 하나, 캠페인 전용 경로 없음 §2-5) ──
export interface DraftPatchBody {
  status?: DraftStatus; influencerHandle?: string | null; title?: string; edited?: DraftContent; dismissedFlags?: string[];
  taskId?: string | null;   // null = 작업에서 떼기 · uuid = 그 작업에 붙이기(스펙 2026-08-28 §5)
}
export const patchDraftApi = (id: string, body: DraftPatchBody) => call<DraftRow>(`/api/drafts/${id}`, json('PATCH', body));
export const deleteDraftApi = (id: string) => call<{ ok: true }>(`/api/drafts/${id}`, { method: 'DELETE' });
export const rewriteDraftApi = (id: string, baseIndex: number, feedback: string) =>
  call<DraftRow>(`/api/drafts/${id}/rewrite`, json('POST', { baseIndex, ...(feedback ? { feedback } : {}) }));
export const regenPostApi = (id: string, index: number) => call<DraftRow>(`/api/drafts/${id}/regen-post`, json('POST', { index }));
// '있는 원고에서 고르기'(스펙 §4-2) 후보 — 아직 어느 작업에도 안 붙은 원고. clientId 없으면 전체.
export const fetchUnattachedDrafts = (clientId: string | null) =>
  call<DraftRow[]>(`/api/drafts?unattached=1${clientId ? `&clientId=${clientId}` : ''}&limit=200`);

// 원고 모드(§5) — 생성은 taskId 없이 부르고(미부착), 붙이기는 기존 patchDraftApi({ taskId })가 한다.
export const fetchDraftCandidatesApi = (campaignId: string) =>
  call<{ siblings: DraftRow[]; others: DraftRow[] }>(`/api/campaigns/${campaignId}/draft-candidates`);
export const createDraftsApi = (body: {
  clientId: string | null; procedureIds: string[]; refTweetIds: string[];
  quoteTargetTaskId?: string | null;
  quoteTargetInput?: QuoteTargetInput | null;
  mode: ReferenceMode; direction: string; format: DraftFormat; constraintsOn: boolean; count: number;
}) => call<DraftRow[]>('/api/drafts', json('POST', body));
// posts를 { text, media }[]로 넓힌다(캠페인 v2 컴포저 직접 쓰기, §5-2) — 이 래퍼의 유일한 호출부인
// DraftWrite가 이미지를 함께 보낸다. 기존 입구(DraftWriteModal)는 이 래퍼를 거치지 않고 posts: string[]로
// 직접 fetch하므로(자체 apiFetch 호출) 여기를 넓혀도 그쪽 동작에는 영향이 없다 — 라우트(parseManualPosts)가
// 두 모양을 둘 다 받는다.
export const createManualDraftApi = (body: { posts: DraftPost[]; title?: string | null; clientId: string | null; procedureIds: string[] }) =>
  call<DraftRow[]>('/api/drafts/manual', json('POST', body));

// ── 인플루언서(명부) ── 비용 [확인] 뒤 "프로필도 바꿀까요" 답이 예일 때만 부른다(b-task-8-brief.md §3).
// 서버가 부분 병합 + pricing_changed 로그를 알아서 남긴다 — 여기서는 바뀐 키만 보낸다.
export const patchInfluencerPricingApi = (influencerId: string, pricing: Pricing) =>
  call<unknown>(`/api/influencers/${influencerId}`, json('PATCH', { pricing }));

// ── 게시물 연결(스펙 §3-2 단계 셀 옆) — 등록 POST 뒤 PATCH로 작업(taskId)이나 원고(draftId)를 붙인다. 두 라우트 다 기존.
export const registerTrackedPostApi = (url: string, taskId?: string) =>
  call<{ created: boolean; row: TrackedPostRow }>('/api/tracking', json('POST', { url, ...(taskId ? { taskId } : {}) }));
// 라우트가 재조회 결과를 { row }로 감싸 돌려준다 — 무검사 캐스팅이라 타입이 어긋나면 tsc가 못 잡는다.
// row는 findTrackedPostById 재조회이므로 대상이 그 사이 지워졌으면 null일 수 있다(호출부가 null도 다뤄야 한다).
export const linkTrackedPostApi = (trackedPostId: string, link: { taskId: string | null } | { draftId: string | null }) =>
  call<{ row: TrackedPostRow | null }>(`/api/tracking/${trackedPostId}`, json('PATCH', link));
