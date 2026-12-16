// 작업 API 입력 검증 — 순수(DB 없음). 라우트 4곳(작업 생성·패치, 원고 PATCH·POST의 taskId)이 같은 규칙을 쓴다.
import type { Parsed, TaskCost } from './campaignCost.ts';
import { parseTaskCost, sameTaskCost } from './campaignCost.ts';
import { isTaskType, isDateOnlyString, isTimeString, SETTLED_ELSEWHERE_NOTE_MAX, OTHER_KIND_MAX, DONE_NOTE_MAX, type TaskType } from './campaignJudgment.ts';
import { isHttpUrl, normalizeOtherKind, OTHER_KIND_TOO_LONG_MESSAGE, DONE_NOTE_TOO_LONG_MESSAGE, OTHER_ONLY_MESSAGE } from './otherTask.ts';
import type { TaskPatch } from './campaignTaskStore.ts';
import { parseTweetLink, tweetPermalink } from './tweetLink.ts';
import { parseXHandle, handleParseMessage } from './xHandle.ts';
import { isUuidLike } from './uuid.ts';
import { postedOnFromTweetLink } from './tweetPostedOn.ts';
import { isTaskProofPath, isTaskProofPathFor, PROOF_VALUE_MESSAGE, PROOF_ONLY_RT_MESSAGE, PROOF_KEEP_MESSAGE, PROOF_REQUIRED_MESSAGE, type TaskProof } from './taskProofGuard.ts';
import { parseTaskAgreementInput, isTaskAgreementPathFor, AGREEMENT_VALUE_MESSAGE, AGREEMENT_ONLY_VISIT_MESSAGE, type TaskAgreementInput } from './taskAgreementGuard.ts';

export const TASK_ID_MESSAGE = '작업 값이 올바르지 않아요';
export const TASK_NOT_FOUND_MESSAGE = '작업을 찾을 수 없어요 — 삭제됐을 수 있어요. 화면을 새로고침해 주세요';
export const DRAFT_ATTACHED_MESSAGE = '이 원고는 이미 다른 작업에 붙어 있어요 — 먼저 그 작업에서 떼어 주세요';
export const TASK_HAS_DRAFT_MESSAGE = '이 작업엔 이미 원고가 있어요 — 작업 하나에 원고는 하나만 붙어요';

// undefined = 키 없음(건드리지 않음) · null = 떼기 · uuid = 붙이기
export function parseTaskIdPatch(v: unknown): Parsed<string | null | undefined> {
  if (v === undefined) return { ok: true, value: undefined };
  if (v === null) return { ok: true, value: null };
  if (typeof v === 'string' && isUuidLike(v)) return { ok: true, value: v };
  return { ok: false, message: TASK_ID_MESSAGE };
}

export const TASK_TYPE_MESSAGE = '작업 유형 값이 올바르지 않아요';
export const OTHER_NO_DRAFT_TARGET_MESSAGE = '기타 협찬 작업엔 원고나 RT 대상을 붙이지 않아요';
export const TARGET_MESSAGE = 'RT 대상 링크가 X 게시물 주소가 아니에요';
// 같은 파서를 쓰지만 사용자가 채운 칸이 다르다 — 게시물 링크 오류에 'RT 대상'이라고 말하면 어느 칸을 고칠지 알 수 없다
export const POST_URL_MESSAGE = '게시물 링크가 X 게시물 주소가 아니에요';
export const POST_URL_REQUIRED_MESSAGE = '게시물 링크를 넣어 주세요 — 게시일은 링크에서 정해져요';
export const TARGET_TYPE_MESSAGE = 'RT 작업은 대상이 될 수 없어요 — 투고·인용RT·방문협찬 작업을 골라 주세요';
export const TARGET_SELF_MESSAGE = '작업이 자기 자신을 대상으로 가질 수 없어요';
export const VISIT_ON_MESSAGE = '방문일은 방문협찬 작업에만 있어요';
export const DRAFT_MULTI_MESSAGE = '원고는 한 사람에게만 붙일 수 있어요 — 인플루언서를 한 명만 고르거나 원고를 빼 주세요';
export const POSTED_AT_NULL_MESSAGE = '게시 확인은 지울 수 없어요 — 잘못 찍었으면 작업을 삭제하고 다시 만들어 주세요';
export const REMOVED_WITHOUT_POSTED_MESSAGE = '게시 확인이 없는 작업이에요 — 게시 내림은 게시된 작업에만 표시할 수 있어요';
export const DATE_MESSAGE = '날짜는 YYYY-MM-DD 형식이어야 해요';
// 방문협찬의 시간(063, koo 09-29 결정 1·2)
export const TIME_MESSAGE = '시간은 00:00~23:59 사이로 적어 주세요';
export const TIME_ONLY_VISIT_MESSAGE = '시간은 방문협찬 작업에만 정할 수 있어요';
export const VISIT_TIME_NO_DATE_MESSAGE = '방문일을 먼저 정해 주세요 — 시간은 날짜에 붙어요';
export const SCHEDULED_TIME_NO_DATE_MESSAGE = '게시 예정일을 먼저 정해 주세요 — 시간은 날짜에 붙어요';
function fail<T>(message: string): Parsed<T> { return { ok: false, message }; }

export const PAYMENT_METHOD_ID_MESSAGE = '결제 수단 값이 올바르지 않아요';
// 인플루언서 없이 결제 수단만 오면(§8-2 리뷰 추가) — 인플이 없는 작업엔 걸 곳이 없다. null(기본 수단으로 되돌리기)은
// '고른 수단'이 아니라서 걸리지 않는다.
export const PAYMENT_METHOD_NO_INFLUENCER_MESSAGE = '인플루언서가 없으면 결제 수단을 정할 수 없어요 — 먼저 인플루언서를 배정해 주세요';
// 결제 수단 id(§8-2) — 인플 payment_methods[].id(jsonb 안의 uuid 문자열)라 uuid 컬럼 캐스팅이 없다. 모양만 본다:
// 공백 없는 64자 이하 문자열. 목록에 실제로 있는지는 라우트가 인플 명부를 보고 판정한다(taskAssignGate.checkTaskPaymentMethod).
// null·'' = 기본 수단으로 되돌리기.
function parsePaymentMethodId(v: unknown): Parsed<string | null> {
  if (v === null || v === '') return { ok: true, value: null };
  if (typeof v === 'string' && v.length <= 64 && !/\s/.test(v)) return { ok: true, value: v };
  return fail(PAYMENT_METHOD_ID_MESSAGE);
}

export const CANCELLED_TASK_MESSAGE = '취소된 작업이에요 — 되돌린 뒤 고쳐 주세요';
export const CANCEL_POSTED_MESSAGE = '이미 게시된 작업은 취소할 수 없어요 — 내림으로 처리해 주세요';
export const POST_CANCELLED_MESSAGE = '취소된 작업이에요 — 되돌린 뒤 게시 확인해 주세요';
export const REPLACE_REQUIRED_MESSAGE = '다른 인플루언서로 바꾸려면 교체를 써 주세요';
export const REPLACE_AFTER_VISIT_MESSAGE = '방문한 인플루언서가 게시해야 해요 — 진행이 안 되면 취소해 주세요';
export const CANCEL_REASON_MESSAGE = '취소 사유 값이 올바르지 않아요';
export const RESTORE_NOT_CANCELLED_MESSAGE = '취소된 작업이 아니에요';
export const POSTED_TASK_MESSAGE = '이미 게시된 작업이에요 — 인플루언서를 바꿀 수 없어요';
// 지급이 끝난 작업의 금액은 사유가 있어야 바꾼다(스펙 2026-10-07 §6·§9) — 캠페인 PATCH와 정산 화면 처리의 빈 사유가 같은 문장을 쓴다
export const PAID_COST_REASON_MESSAGE = '지급이 끝난 작업이라 사유를 적어야 저장돼요';

// 인플루언서 칸을 바꾸는 모든 요청(배정·해제·교체)에 같은 상태 제한(ADR 0005). PATCH는 "다른 인플로"를 막고 교체 라우트로 보낸다.
export function influencerChangeGuard(
  cur: { postedAt: string | null; cancelledAt: string | null; type: TaskType; visitOn: string | null; influencerHandle: string | null },
  next: string | null, today: string, opts: { allowReplace?: boolean } = {},
): string | null {
  if (cur.cancelledAt) return CANCELLED_TASK_MESSAGE;
  // 게시 뒤에는 사람을 바꾸거나 뗄 수 없다. 다만 **미배정 작업의 최초 배정**은 허용한다 — 일을 한 사람이
  // 누구인지 뒤늦게 적는 것이고, 막아 두면 그 작업은 배정·교체·취소·정산이 전부 막혀 삭제 말고는 길이 없다.
  // ADR 0005가 막으려던 것은 "해제 → 재배정"으로 교체 규칙을 우회하는 것인데, 해제(next === null)는 여기서 계속 막힌다.
  if (cur.postedAt && cur.influencerHandle !== null) return POSTED_TASK_MESSAGE;
  if (cur.postedAt && next === null) return POSTED_TASK_MESSAGE;
  const same = (cur.influencerHandle ?? '').toLowerCase() === (next ?? '').toLowerCase();
  if (same) return null;
  // 방문 완료 판정과 같은 기준(< 오늘). 배정된 사람이 있을 때만 막는다 — 이 규칙은 "방문한 사람이 게시해야
  // 한다"는 뜻이라, 방문한 사람이 애초에 없는 미배정 작업의 최초 배정에는 해당되지 않는다(문구도 거짓말이 된다).
  if (cur.type === 'visit' && cur.influencerHandle && cur.visitOn !== null && cur.visitOn < today) return REPLACE_AFTER_VISIT_MESSAGE;
  if (cur.influencerHandle && next && !opts.allowReplace) return REPLACE_REQUIRED_MESSAGE;
  return null;
}

export function parseReplaceBody(body: unknown): Parsed<{ handle: string; cost: TaskCost | null | undefined; reason: CancelReason | null; note: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const h = parseXHandle(String(b.handle ?? ''));
  if (!h.ok) return fail(handleParseMessage(h.reason));
  let cost: TaskCost | null | undefined = undefined;
  if ('cost' in b) { const c = parseTaskCost(b.cost); if (!c.ok) return c; cost = c.value; }
  const r = parseCancelBody(b);
  if (!r.ok) return r;
  return { ok: true, value: { handle: h.handle, cost, reason: r.value.reason, note: r.value.note } };
}

export const CANCEL_REASONS = ['declined', 'no_response', 'other'] as const;
export type CancelReason = typeof CANCEL_REASONS[number];
export const isCancelReason = (v: unknown): v is CancelReason => typeof v === 'string' && (CANCEL_REASONS as readonly string[]).includes(v);

// 취소 요청 본문 — reason은 없어도(단순 취소) 되고, 셋 중 하나여야 한다.
// 다른 곳에서 정산함(061) — 어디서 정산했는지 한 줄. 비워도 된다.
export const SETTLE_ELSEWHERE_NOTE_MESSAGE = `어디서 정산했는지는 ${SETTLED_ELSEWHERE_NOTE_MAX}자 안으로 적어 주세요`;
export const SETTLE_ELSEWHERE_NOT_POSTED_MESSAGE = '게시 확인이 된 작업만 다른 곳에서 정산함으로 표시할 수 있어요';
export const SETTLE_ELSEWHERE_HAS_REQUEST_MESSAGE = '이 작업엔 이미 정산 요청이 있어요 — 요청을 먼저 취소해야 다른 곳에서 정산함으로 표시할 수 있어요';
export const SETTLE_ELSEWHERE_ALREADY_MESSAGE = '이미 다른 곳에서 정산함으로 표시된 작업이에요 — 화면을 새로고침해 주세요';
export const SETTLE_ELSEWHERE_NOT_SET_MESSAGE = '다른 곳에서 정산함 표시가 없는 작업이에요 — 화면을 새로고침해 주세요';
export function parseSettleElsewhereBody(body: unknown): Parsed<{ note: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  if (note.length > SETTLED_ELSEWHERE_NOTE_MAX) return fail(SETTLE_ELSEWHERE_NOTE_MESSAGE);
  return { ok: true, value: { note } };
}

export function parseCancelBody(body: unknown): Parsed<{ reason: CancelReason | null; note: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  let reason: CancelReason | null = null;
  if (b.reason != null && b.reason !== '') {
    if (!isCancelReason(b.reason)) return fail(CANCEL_REASON_MESSAGE);
    reason = b.reason;
  }
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  return { ok: true, value: { reason, note } };
}

// 사용자가 붙인 X 링크 → 정규형 permalink(x.com/twitter.com·꼬리 무관). 핸들이 있으면 보존, 없으면 /i/status/.
export function normalizeTargetTweetUrl(v: string): string | null {
  const p = parseTweetLink(v);
  if (!p.ok) return null;
  const m = /(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,15})\/status\//i.exec(v);
  const handle = m && m[1].toLowerCase() !== 'i' ? m[1] : null;
  return tweetPermalink(handle, p.tweetId);
}
const dateOrNull = (v: unknown): Parsed<string | null> => {
  if (v === undefined || v === null || v === '') return { ok: true, value: null };
  return isDateOnlyString(v) ? { ok: true, value: v } : fail(DATE_MESSAGE);
};
// 시간 — 없음·null·''는 시간 미정(null). 'HH:MM'만 받는다(초가 붙은 값은 화면이 만들지 않는다)
const timeOrNull = (v: unknown): Parsed<string | null> => {
  if (v === undefined || v === null || v === '') return { ok: true, value: null };
  return isTimeString(v) ? { ok: true, value: v } : fail(TIME_MESSAGE);
};
const uuidOrNull = (v: unknown, message: string): Parsed<string | null> => {
  if (v === undefined || v === null || v === '') return { ok: true, value: null };
  return typeof v === 'string' && isUuidLike(v) ? { ok: true, value: v } : fail(message);
};

// 날짜는 사람마다 다르다(같은 캠페인이어도 인플마다 올리는 날이 다르다) — influencers[]의 날짜가 먼저고,
// 최상위 scheduledOn/visitOn은 그 줄에 날짜가 없을 때의 기본값(미배정 1행도 이걸 쓴다).
export const COUNT_MESSAGE = '만들 개수는 1~20 사이여야 해요';
export const COUNT_WITH_ITEMS_MESSAGE = '개수로 만들 때는 인플루언서·원고 없이 빈 작업만 만들어요';

export interface TaskCreateBody {
  type: TaskType; targetTaskId: string | null; targetTweetUrl: string | null; draftId: string | null;
  scheduledOn: string | null; visitOn: string | null; note: string; cost: TaskCost | null;
  // 방문협찬의 시간(063) — 모든 줄에 같이 들어가고, 날짜가 없는 줄에는 스토어가 넣지 않는다
  visitTime: string | null; scheduledTime: string | null;
  influencers: Array<{ handle: string; cost: TaskCost | null; scheduledOn: string | null; visitOn: string | null; paymentMethodId?: string }>;
  count: number | null;   // 뼈대 N개 한 번에 만들기(§4-1) — influencers 비고 draftId 없을 때만
  otherKind: string;      // 기타 협찬(088)의 무엇을 했는지 — 만들 때는 비워도 된다(완료 확인 때 필수). 다른 유형은 늘 ''
}
// 기타 협찬의 한 줄 칸 — 공백 정리 후 길이 검사(길면 거절, 몰래 자르지 않는다)
function parseOtherKind(v: unknown): Parsed<string> {
  const s = typeof v === 'string' ? normalizeOtherKind(v) : '';
  return s.length > OTHER_KIND_MAX ? fail(OTHER_KIND_TOO_LONG_MESSAGE) : { ok: true, value: s };
}
function parseDoneNote(v: unknown): Parsed<string> {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length > DONE_NOTE_MAX ? fail(DONE_NOTE_TOO_LONG_MESSAGE) : { ok: true, value: s };
}
export function parseTaskCreate(body: unknown): Parsed<TaskCreateBody> {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!isTaskType(b.type)) return fail(TASK_TYPE_MESSAGE);
  const targetTaskId = uuidOrNull(b.targetTaskId, TASK_ID_MESSAGE); if (!targetTaskId.ok) return targetTaskId;
  let targetTweetUrl: string | null = null;
  if (typeof b.targetTweetUrl === 'string' && b.targetTweetUrl.trim()) {
    targetTweetUrl = normalizeTargetTweetUrl(b.targetTweetUrl);
    if (!targetTweetUrl) return fail(TARGET_MESSAGE);
  }
  const draftId = uuidOrNull(b.draftId, TASK_ID_MESSAGE); if (!draftId.ok) return draftId;
  const scheduledOn = dateOrNull(b.scheduledOn); if (!scheduledOn.ok) return scheduledOn;
  const visitOn = dateOrNull(b.visitOn); if (!visitOn.ok) return visitOn;
  if (visitOn.value && b.type !== 'visit') return fail(VISIT_ON_MESSAGE);
  const visitTime = timeOrNull(b.visitTime); if (!visitTime.ok) return visitTime;
  const scheduledTime = timeOrNull(b.scheduledTime); if (!scheduledTime.ok) return scheduledTime;
  if ((visitTime.value || scheduledTime.value) && b.type !== 'visit') return fail(TIME_ONLY_VISIT_MESSAGE);
  const cost = b.cost === undefined ? { ok: true as const, value: null } : parseTaskCost(b.cost); if (!cost.ok) return cost;
  const otherKind = parseOtherKind(b.otherKind); if (!otherKind.ok) return otherKind;
  if (otherKind.value && b.type !== 'other') return fail(OTHER_ONLY_MESSAGE);
  // 기타 협찬엔 원고·RT 대상이 없다(X 게시물이 아니다) — 화면은 이 칸을 그리지 않는다
  if (b.type === 'other' && (draftId.value || targetTaskId.value || targetTweetUrl)) return fail(OTHER_NO_DRAFT_TARGET_MESSAGE);
  const raw = Array.isArray(b.influencers) ? b.influencers : [];
  const influencers: TaskCreateBody['influencers'] = [];
  for (const it of raw) {
    const o = (it ?? {}) as { handle?: unknown; cost?: unknown; scheduledOn?: unknown; visitOn?: unknown; paymentMethodId?: unknown };
    const h = parseXHandle(String(o.handle ?? ''));
    if (!h.ok) return fail(handleParseMessage(h.reason));
    const c = o.cost === undefined ? { ok: true as const, value: null } : parseTaskCost(o.cost); if (!c.ok) return c;
    const s = dateOrNull(o.scheduledOn); if (!s.ok) return s;
    const v = dateOrNull(o.visitOn); if (!v.ok) return v;
    if (v.value && b.type !== 'visit') return fail(VISIT_ON_MESSAGE);
    const pm = o.paymentMethodId === undefined ? { ok: true as const, value: null } : parsePaymentMethodId(o.paymentMethodId); if (!pm.ok) return pm;
    // 수단을 고른 줄만 키를 싣는다 — 안 고른 줄의 모양은 지금과 같게(기존 deepEqual 테스트·로그 모양 유지)
    influencers.push({ handle: h.handle, cost: c.value, scheduledOn: s.value, visitOn: v.value, ...(pm.value ? { paymentMethodId: pm.value } : {}) });
  }
  if (draftId.value && influencers.length > 1) return fail(DRAFT_MULTI_MESSAGE);
  let count: number | null = null;
  if (b.count !== undefined) {
    if (typeof b.count !== 'number' || !Number.isInteger(b.count) || b.count < 1 || b.count > 20) return fail(COUNT_MESSAGE);
    if (influencers.length > 0 || draftId.value) return fail(COUNT_WITH_ITEMS_MESSAGE);
    count = b.count;
  }
  return { ok: true, value: {
    type: b.type, targetTaskId: targetTaskId.value, targetTweetUrl, draftId: draftId.value,
    scheduledOn: scheduledOn.value, visitOn: visitOn.value, note: typeof b.note === 'string' ? b.note.trim() : '', cost: cost.value,
    visitTime: visitTime.value, scheduledTime: scheduledTime.value, influencers, count, otherKind: otherKind.value,
  } };
}

// 안내 메시지(092) — 인플에게 보낼 DM 문안. 줄바꿈은 그대로 두고 앞뒤 공백만 정리한다. 길면 거절(몰래 자르지 않는다)
export const GUIDE_MESSAGE_MAX = 4000;
export const GUIDE_MESSAGE_TOO_LONG_MESSAGE = `안내 메시지는 ${GUIDE_MESSAGE_MAX.toLocaleString('en-US')}자 안으로 적어 주세요`;
export function parseGuideMessage(v: unknown): Parsed<string> {
  if (typeof v !== 'string') return fail('안내 메시지를 확인해 주세요');
  const s = v.trim();
  return s.length > GUIDE_MESSAGE_MAX ? fail(GUIDE_MESSAGE_TOO_LONG_MESSAGE) : { ok: true, value: s };
}

// 파서는 멤버를 모르므로 증빙은 경로만 넘긴다 — 라우트가 by/byName/at을 붙여 TaskPatch.proof를 만든다(§5-1).
// 협찬 동의서(063)도 같다 — {경로·이름·크기·형식}만 받고, 올린 사람·시각은 라우트가 붙여 TaskPatch.agreement로.
// costReason(스펙 2026-10-07 §6) — 작업 금액을 바꾸는 이유. 스토어 패치(TaskPatch)가 아니라 이력(task_change.reason)으로 간다.
export type TaskPatchParsed = Omit<TaskPatch, 'proof' | 'agreement'> & { proofUrl?: string | null; agreementInput?: TaskAgreementInput | null; costReason?: string };
export const COST_REASON_MAX = 200;

// 온 키만 결과에 실린다(undefined=건드리지 않음) — 스토어 updateTask의 3값 규칙과 맞물린다
export function parseTaskPatch(body: unknown): Parsed<TaskPatchParsed> {
  const b = (body ?? {}) as Record<string, unknown>;
  const out: TaskPatchParsed = {};
  if ('influencerHandle' in b) {
    if (b.influencerHandle === null) out.influencerHandle = null;
    else { const h = parseXHandle(String(b.influencerHandle ?? '')); if (!h.ok) return fail(handleParseMessage(h.reason)); out.influencerHandle = h.handle; }
  }
  if ('targetTaskId' in b) { const r = uuidOrNull(b.targetTaskId, TASK_ID_MESSAGE); if (!r.ok) return r; out.targetTaskId = r.value; }
  if ('targetTweetUrl' in b) {
    if (b.targetTweetUrl === null || b.targetTweetUrl === '') out.targetTweetUrl = null;
    else { const u = normalizeTargetTweetUrl(String(b.targetTweetUrl)); if (!u) return fail(TARGET_MESSAGE); out.targetTweetUrl = u; }
  }
  if ('postUrl' in b) {
    if (b.postUrl === null || b.postUrl === '') out.postUrl = null;
    else {
      // X 링크는 정규형으로. 아니면 http(s) 주소 그대로 — 기타 협찬(088)의 확인 링크(구글맵·인스타 등)다.
      // 파서는 유형을 모르므로, X 유형에 X가 아닌 링크가 왔는지는 라우트가 postUrlTypeGateError로 거절한다.
      const raw = String(b.postUrl).trim();
      const u = normalizeTargetTweetUrl(raw) ?? (isHttpUrl(raw) ? raw : null);
      if (!u) return fail(POST_URL_MESSAGE);
      out.postUrl = u;
    }
  }
  if ('otherKind' in b) { const r = parseOtherKind(b.otherKind); if (!r.ok) return r; out.otherKind = r.value; }
  if ('doneNote' in b) { const r = parseDoneNote(b.doneNote); if (!r.ok) return r; out.doneNote = r.value; }
  if ('postedAt' in b) {
    if (b.postedAt === null) return fail(POSTED_AT_NULL_MESSAGE);
    if (!isDateOnlyString(b.postedAt)) return fail(DATE_MESSAGE);
    out.postedAt = b.postedAt; out.postedSource = 'manual';   // 사람이 찍는 경로는 항상 manual — 클라가 source를 정하지 못한다
  }
  if ('removedAt' in b) { const r = dateOrNull(b.removedAt); if (!r.ok) return r; out.removedAt = r.value; }
  if ('removedReason' in b) out.removedReason = typeof b.removedReason === 'string' ? b.removedReason.trim() : '';
  if ('scheduledOn' in b) { const r = dateOrNull(b.scheduledOn); if (!r.ok) return r; out.scheduledOn = r.value; }
  if ('visitOn' in b) { const r = dateOrNull(b.visitOn); if (!r.ok) return r; out.visitOn = r.value; }
  if ('visitTime' in b) { const r = timeOrNull(b.visitTime); if (!r.ok) return r; out.visitTime = r.value; }
  if ('scheduledTime' in b) { const r = timeOrNull(b.scheduledTime); if (!r.ok) return r; out.scheduledTime = r.value; }
  if ('agreement' in b) {
    if (b.agreement === null) out.agreementInput = null;
    else { const a = parseTaskAgreementInput(b.agreement); if (!a) return fail(AGREEMENT_VALUE_MESSAGE); out.agreementInput = a; }
  }
  if ('cost' in b) { const c = parseTaskCost(b.cost); if (!c.ok) return c; out.cost = c.value; }
  if ('noCost' in b) { if (typeof b.noCost !== 'boolean') return fail('비용 없음 여부를 확인해 주세요'); out.noCost = b.noCost; }
  if ('costReason' in b) out.costReason = typeof b.costReason === 'string' ? b.costReason.trim().slice(0, COST_REASON_MAX) : '';
  if ('note' in b) out.note = typeof b.note === 'string' ? b.note.trim() : '';
  if ('guideMessage' in b) { const r = parseGuideMessage(b.guideMessage); if (!r.ok) return r; out.guideMessage = r.value; }
  if ('proof' in b) {
    if (b.proof === null) out.proofUrl = null;
    else if (isTaskProofPath(b.proof)) out.proofUrl = b.proof;
    else return fail(PROOF_VALUE_MESSAGE);
  }
  if ('paymentMethodId' in b) { const r = parsePaymentMethodId(b.paymentMethodId); if (!r.ok) return r; out.paymentMethodId = r.value; }
  // 리뷰 추가 요구: 이번 요청이 인플루언서를 떼면서(null) 동시에 결제 수단을 고르면(실제 id) 거절 —
  // 걸 사람이 없는 결제 수단이다. null(기본 수단으로)은 '고른 수단'이 아니라 걸리지 않는다.
  if (out.paymentMethodId != null && out.influencerHandle === null) return fail(PAYMENT_METHOD_NO_INFLUENCER_MESSAGE);
  return { ok: true, value: out };
}

// 지급이 끝난 작업의 금액은 사유가 있어야 바꾼다(스펙 2026-10-07 §6). 실제로 바뀔 때만(같은 값 재전송·금액 없는 PATCH는 통과).
// 라우트 하네스가 없어 순수 함수로 둔다 — 라우트는 hasPaidRequest를 읽어 넣기만 한다.
export function costReasonGateError(i: { before: TaskCost | null; next: TaskCost | null | undefined; hasPaidRequest: boolean; reason: string | undefined }): string | null {
  if (i.next === undefined || sameTaskCost(i.before, i.next)) return null;
  if (i.hasPaidRequest && !(i.reason ?? '').trim()) return PAID_COST_REASON_MESSAGE;
  return null;
}

// RT 증빙 3규칙의 판정 — 라우트에 테스트 하네스가 없어 순수 함수로 뺀다(리뷰에서 우회 구멍이 잡힌 자리).
// 핵심: "패치 후 상태"로 판단해야 한다. 패치 전 증빙(cur.proof)만 보면 한 요청에 postedAt과
// proof:null을 합쳐 보내는 것을 통과시켜, 되돌릴 수 없는 '증빙 없는 게시됨 RT'가 남는다.
export function proofGateError(
  cur: { id: string; type: TaskType; postedAt: string | null; proof: TaskProof | null },
  patch: { postedAt?: string; proofUrl?: string | null },
): string | null {
  // ① 범위 — RT와 기타 협찬(088, 스크린샷으로 완료 확인 — koo 11-06)에만 붙는다
  if (patch.proofUrl !== undefined && cur.type !== 'rt' && cur.type !== 'other') return PROOF_ONLY_RT_MESSAGE;
  // ② 이 작업의 증빙인가 — 모양만 맞는 남의 경로를 막는다(판정을 라우트에 두지 않는다, 리뷰 Important)
  if (patch.proofUrl != null && !isTaskProofPathFor(cur.id, patch.proofUrl)) return PROOF_VALUE_MESSAGE;
  // 패치 후 증빙 — 이번 요청이 증빙 키를 안 보냈으면 원래 값이 남는다
  const proofAfter = patch.proofUrl !== undefined ? patch.proofUrl : (cur.proof?.url ?? null);
  // ③ 떼기 금지 — 이미 게시됨인 RT에서 비우는 것만 막는다. 아직 게시 전이면 자유롭게 뗄 수 있고,
  //    이번 요청이 게시까지 함께 하는 경우는 ④가 '증빙이 필요하다'는 정확한 문구로 잡는다(문구-값 일치).
  //    기타 협찬은 스크린샷이 확인 자료 셋 중 하나일 뿐이라 여기서 막지 않는다 — 떼서 0개가 되는지는 otherGateError가 본다.
  if (patch.proofUrl === null && cur.postedAt && cur.type === 'rt') return PROOF_KEEP_MESSAGE;
  // ④ 필수 — 새로 게시됨이 되는 RT는 패치 후 증빙이 있어야 한다
  if (patch.postedAt && !cur.postedAt && cur.type === 'rt' && !proofAfter) return PROOF_REQUIRED_MESSAGE;
  return null;
}

// 방문협찬 전용 칸(063)의 판정 — 유형을 아는 건 라우트뿐이라(파서는 행을 모른다) proofGateError처럼 순수 함수로 뺀다.
// 시간·동의서는 방문협찬에만. 시간은 "패치 후" 날짜가 있어야 붙는다(날짜를 같은 요청에 지우면 스토어가 시간도 지운다).
// 키가 오기만 해도(null 포함) 방문협찬이 아니면 거절한다 — 화면은 다른 유형에 이 칸을 그리지 않는다.
export function visitOnlyGateError(
  cur: { id: string; type: TaskType; visitOn: string | null; scheduledOn: string | null },
  patch: { visitOn?: string | null; scheduledOn?: string | null; visitTime?: string | null; scheduledTime?: string | null; agreementInput?: TaskAgreementInput | null },
): string | null {
  if (cur.type !== 'visit') {
    if (patch.visitTime !== undefined || patch.scheduledTime !== undefined) return TIME_ONLY_VISIT_MESSAGE;
    if (patch.agreementInput !== undefined) return AGREEMENT_ONLY_VISIT_MESSAGE;
    return null;
  }
  // 이 작업의 동의서인가 — 모양만 맞는 남의 경로를 막는다(proofGateError ②와 같은 이유)
  if (patch.agreementInput && !isTaskAgreementPathFor(cur.id, patch.agreementInput.path)) return AGREEMENT_VALUE_MESSAGE;
  const visitOnAfter = patch.visitOn !== undefined ? patch.visitOn : cur.visitOn;
  const scheduledOnAfter = patch.scheduledOn !== undefined ? patch.scheduledOn : cur.scheduledOn;
  if (patch.visitTime && !visitOnAfter) return VISIT_TIME_NO_DATE_MESSAGE;
  if (patch.scheduledTime && !scheduledOnAfter) return SCHEDULED_TIME_NO_DATE_MESSAGE;
  return null;
}

// 게시 확인(사람이 찍는 PATCH 경로)의 게시일 — 투고·인용RT·방문협찬은 링크(트윗 id)에서 정하고, 보낸 날짜는
// 무시한다(koo 09-26 결정 1, 서버가 기준). RT는 자기 게시물이 없어 지금처럼 사람이 적은 날짜 그대로다.
// 링크는 proofGateError와 같은 이유로 "패치 후 상태"로 본다 — 이번 요청이 안 보냈으면 저장된 링크, null이면 지운 것.
// 반환 value: 저장할 postedAt(게시 확인 패치가 아니면 undefined). 라우트가 patch.postedAt을 이 값으로 바꾼다.
// 링크 없이 게시 확인(ISSUE-009) — 같은 요청에 내림 날짜와 지워진 이유가 함께 오면 링크 없이 보낸 날짜 그대로 받는다.
// 이유가 빠진 경우의 거절 문구는 linklessGateError가 맡는다(라우트가 이 함수보다 먼저 부른다).
export function postedAtFromLinkGate(
  cur: { type: TaskType; postUrl: string | null },
  patch: { postedAt?: string; postUrl?: string | null; removedAt?: string | null; removedReason?: string },
): Parsed<string | undefined> {
  if (patch.postedAt === undefined) return { ok: true, value: undefined };
  // RT·기타 협찬은 X 게시물이 없다 — 사람이 적은 날짜 그대로(기타 협찬의 링크·메모 필수 판정은 otherGateError)
  if (cur.type === 'rt' || cur.type === 'other') return { ok: true, value: patch.postedAt };
  const url = patch.postUrl !== undefined ? patch.postUrl : cur.postUrl;
  if (!url && patch.removedAt && patch.removedReason?.trim()) return { ok: true, value: patch.postedAt };
  if (!url) return fail(POST_URL_REQUIRED_MESSAGE);
  // parseTaskPatch가 이미 모양을 봤다 — 여기서 null이면 날짜를 알 수 없는 id(스노플레이크 이전)다
  const postedOn = postedOnFromTweetLink(url);
  return postedOn ? { ok: true, value: postedOn } : fail(POST_URL_MESSAGE);
}

// 게시물 링크의 유형 판정 — 파서는 X 링크가 아니어도 http(s) 주소면 받는다(기타 협찬의 확인 링크). 기타 협찬 말고는
// 지금처럼 X 게시물 링크만 받는다(링크에서 게시일·작성자를 정하므로). 라우트가 parseTaskPatch 직후 부른다.
export function postUrlTypeGateError(cur: { type: TaskType }, patch: { postUrl?: string | null }): string | null {
  if (cur.type === 'other' || !patch.postUrl) return null;
  return parseTweetLink(patch.postUrl).ok ? null : POST_URL_MESSAGE;
}
