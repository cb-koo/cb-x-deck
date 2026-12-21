import { productWebBoundary } from '@/lib/productWebBoundary';
import { NextResponse } from 'next/server';
import postgres from 'postgres';
import { getSql } from '@/lib/db';
import { requireMember } from '@/lib/authGuard';
import { isUuidLike } from '@/lib/uuid';
import { reservationDeleteSummary } from '@/lib/taskDeletionStore';
import { getTask, updateTask, deleteTask, hasActiveRequest, clearOldInfluencerTraces, hasPaidRequest, logCostChangeInTx, sameVisitLinkedIds, findPostLinkOwner, undoSameVisitTask } from '@/lib/campaignTaskStore';
import { sameVisitPatchError, ORIGINAL_INFLUENCER_LOCKED_MESSAGE } from '@/lib/sameVisit';
import { parseTweetLink } from '@/lib/tweetLink';
import type { TaskPatch } from '@/lib/campaignTaskStore';
import { TARGETABLE_TYPES, hasXPost } from '@/lib/campaignJudgment';
import { otherGateError } from '@/lib/otherTask';
import { linklessGateError } from '@/lib/linklessPost';
import { costAtPostGateError, noCostPaidGateError } from '@/lib/costAtPost';
import { parseTaskPatch, proofGateError, visitOnlyGateError, influencerChangeGuard, TASK_NOT_FOUND_MESSAGE, TARGET_TYPE_MESSAGE, TARGET_SELF_MESSAGE, VISIT_ON_MESSAGE, REMOVED_WITHOUT_POSTED_MESSAGE, CANCELLED_TASK_MESSAGE, POST_CANCELLED_MESSAGE, postedAtFromLinkGate, costReasonGateError, postUrlTypeGateError, OTHER_NO_DRAFT_TARGET_MESSAGE } from '@/lib/campaignTaskInput';
import { getDraft, updateDraft } from '@/lib/draftStore';
import { syncInfluencerOnDraftUpdate } from '@/lib/influencerSync';
import { kstToday } from '@/lib/datetime';
import { rosterHandleOf, checkTaskPaymentMethod, hasLiveRequest, ROSTER_REQUIRED_MESSAGE, PAYMENT_METHOD_LOCKED_MESSAGE } from '@/lib/taskAssignGate';
import { attachPostToTask, guardFirstAssign } from '@/lib/postAttach';
import { authorVerdictMessage, firstAssignMismatchMessage } from '@/lib/postAuthor';
import { fetchPost } from '@/lib/postMetrics';
import { makeClient } from '@/lib/getxapi';
import { discoverSelfReplies } from '@/lib/selfReplyDiscovery';
import { TrackingLinkError, trackingLinkMessage } from '@/lib/trackingStore';
import { withSharedMemoFileCleanup, sharedMemoPathsOfTasks } from '@/lib/sharedMemoStore';
import { sharedMemoFiles } from '@/lib/sharedMemoFiles';

const notFound = () => NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 404 });

// updateTask가 false를 돌려줄 때(읽기~쓰기 사이 취소됨, R17) sql.begin의 트랜잭션을 통째로 끊는 신호.
// 문자열 return이 아니라 throw인 이유 — postgres.js는 콜백이 정상 return하면 커밋한다.
class TaskUpdateRaceError extends Error {}

// 작업 패치(스펙 §6) — 3값 규칙. 인플 변경은 붙은 원고에도 전파(값은 하나) + 배정 자동 로그.
async function PATCHInternal(req: Request, ctx: { params: Promise<{ id: string; taskId: string }> }) {
  const gate = await requireMember();
  if (gate.response) return gate.response;
  const { id, taskId } = await ctx.params;
  if (!isUuidLike(id) || !isUuidLike(taskId)) return notFound();
  const parsed = parseTaskPatch(await req.json().catch(() => ({})));
  if (!parsed.ok) return NextResponse.json({ error: parsed.message }, { status: 400 });
  const patch = parsed.value;
  if (Object.keys(patch).filter((k) => k !== 'costReason').length === 0) return NextResponse.json({ error: '바꿀 내용이 없어요' }, { status: 400 });
  const sql = getSql();
  const cur = await getTask(sql, taskId);
  if (!cur || cur.campaignId !== id) return notFound();
  // 취소 중 허용되는 편집은 메모만(ADR 0002 "취소 중 허용되는 것"). 게시 확인은 전용 문구(상호 배제, ADR 0002),
  // 나머지는 되돌린 뒤 고치라는 문구.
  if (cur.cancelledAt) {
    if (patch.postedAt !== undefined) return NextResponse.json({ error: POST_CANCELLED_MESSAGE }, { status: 400 });
    if (Object.keys(patch).some((k) => k !== 'note')) return NextResponse.json({ error: CANCELLED_TASK_MESSAGE }, { status: 400 });
  }
  // 같은 방문의 연결 작업(089) — 비용 없음·금액·방문일·인플·동의서는 고정(원래 작업 쪽에서 바꾼다)
  const sameVisitError = sameVisitPatchError(cur, patch);
  if (sameVisitError) return NextResponse.json({ error: sameVisitError }, { status: 400 });
  // 게시 확인 때 비용 받기(koo 11-23) — 금액도 '비용 없음'도 없이는 게시 확인되지 않는다. 패치 후 상태로 본다(같은 요청에 함께 온다).
  // 수집기의 자동 게시 확인(checkPostedRun → markPosted)은 이 라우트를 거치지 않아 막지 않는다 — 사람이 누르는 확인만 받는다.
  const costAtPostError = costAtPostGateError(cur, patch);
  if (costAtPostError) return NextResponse.json({ error: costAtPostError, code: 'COST_REQUIRED' }, { status: 400 });
  // '비용 없음'으로 바꾸면 금액이 지워진다(updateTask) — 지급이 끝난 작업은 막고, 그 밖엔 금액 변경과 같은 이력을 남기게 cost:null로 맞춘다
  if (patch.noCost === true) {
    const paidError = noCostPaidGateError(patch, await hasPaidRequest(sql, taskId));
    if (paidError) return NextResponse.json({ error: paidError }, { status: 400 });
    patch.cost = null;
  }
  // 원래 작업의 인플을 바꾸면 연결 작업과 사람이 갈린다 — 연결 작업이 있으면 막는다(대소문자만 다른 같은 사람은 통과)
  if (patch.influencerHandle !== undefined && (patch.influencerHandle ?? '').toLowerCase() !== (cur.influencerHandle ?? '').toLowerCase()
      && (await sameVisitLinkedIds(sql, taskId)).length) {
    return NextResponse.json({ error: ORIGINAL_INFLUENCER_LOCKED_MESSAGE }, { status: 400 });
  }
  // 인플루언서 칸 변경 — 배정·해제·같은 인플만. 다른 인플로는 교체 라우트(ADR 0005). 상태 제한은 셋에 같다.
  if (patch.influencerHandle !== undefined) {
    const g = influencerChangeGuard(cur, patch.influencerHandle, kstToday());
    if (g) return NextResponse.json({ error: g }, { status: 400 });
  }
  // 명부 게이팅(설계 §9 ②) — 사람을 새로 넣거나 바꿀 때만 판정한다. 해제(null)·같은 사람(대소문자만 다름)은 통과,
  // 이미 명부 밖으로 저장된 행의 메모·비용 편집은 influencerHandle을 안 보내므로 여기 오지 않는다. 명부에 있으면 명부 표기로.
  if (patch.influencerHandle) {
    const canon = await rosterHandleOf(sql, patch.influencerHandle);
    const changes = patch.influencerHandle.toLowerCase() !== (cur.influencerHandle ?? '').toLowerCase();
    if (!canon && changes) return NextResponse.json({ error: ROSTER_REQUIRED_MESSAGE }, { status: 400 });
    if (canon) patch.influencerHandle = canon;
  }
  // 게시된 미배정 작업의 최초 배정(가드가 허용하는 유일한 게시 후 배정) — 붙은 게시물이 있으면 그 작성자여야 한다
  // (다른 인플의 게시물 차단 스펙 §3 ⑤, 옛 데이터 방어). 명부 표기로 맞춘 뒤에 본다.
  if (patch.influencerHandle && cur.postedAt && cur.influencerHandle === null) {
    const v = await guardFirstAssign(sql, taskId, patch.influencerHandle, { fetchPost });
    if (v.kind === 'mismatch') return NextResponse.json({ error: firstAssignMismatchMessage(v.authorHandle), code: 'author-mismatch' }, { status: 400 });
    if (v.kind !== 'ok') return NextResponse.json(authorVerdictMessage(v), { status: 400 });
  }
  // 결제 수단(설계 §8-2) — 살아 있는 요청이 있으면 바꾸지 못한다(제자리 수정이 스냅샷을 조용히 바꾼다).
  // 값이 있으면 이 요청 뒤의 인플(같이 바꾸면 새 사람, 안 보냈으면 저장된 사람 — 없으면 '먼저 정해 주세요')의 지금 목록에 있어야 한다.
  if (patch.paymentMethodId !== undefined) {
    if (await hasLiveRequest(sql, taskId)) return NextResponse.json({ error: PAYMENT_METHOD_LOCKED_MESSAGE }, { status: 409 });
    if (patch.paymentMethodId !== null) {
      const owner = patch.influencerHandle !== undefined ? patch.influencerHandle : cur.influencerHandle;
      const err = await checkTaskPaymentMethod(sql, owner, patch.paymentMethodId);
      if (err) return NextResponse.json({ error: err }, { status: 400 });
    }
  }
  if (patch.visitOn && cur.type !== 'visit') return NextResponse.json({ error: VISIT_ON_MESSAGE }, { status: 400 });
  // ── RT 증빙 3규칙 (스펙 §5) — 판정은 순수 함수 campaignTaskInput.proofGateError로 뺐다(리뷰 Critical:
  //    패치 전 증빙만 보면 한 요청에 postedAt+proof:null을 합쳐 보내는 우회가 뚫린다. 반드시 패치 후 상태로 본다.
  const gateError = proofGateError(cur, patch);
  if (gateError) return NextResponse.json({ error: gateError }, { status: 400 });
  // ── 방문협찬 전용 칸(063) — 시간·협찬 동의서는 방문협찬에만, 시간은 패치 후 날짜가 있어야. 판정은 순수 함수(같은 이유)
  const visitError = visitOnlyGateError(cur, patch);
  if (visitError) return NextResponse.json({ error: visitError }, { status: 400 });
  // ── 게시일은 링크에서(koo 09-26 결정 1) — 투고·인용RT·방문협찬은 링크가 있어야 게시 확인되고, 날짜는 클라가
  //    보낸 값 대신 트윗 id에서 정한다(서버가 기준). RT는 보낸 날짜 그대로. 판정은 순수 함수(proofGateError와 같은 이유).
  // 링크 없이 게시 확인(ISSUE-009) — 지워진 이유 없이는 받지 않고, 한 번 받은 뒤엔 내림을 풀 수 없다
  // 기타 협찬(088) — X 유형에 X가 아닌 링크는 거절, 기타 협찬의 완료 확인은 무엇을 했는지 + (링크 또는 확인 메모) 필수
  const urlTypeError = postUrlTypeGateError(cur, patch);
  if (urlTypeError) return NextResponse.json({ error: urlTypeError }, { status: 400 });
  const otherError = otherGateError(cur, patch, kstToday());
  if (otherError) return NextResponse.json({ error: otherError }, { status: 400 });
  if (cur.type === 'other' && (patch.targetTaskId || patch.targetTweetUrl)) return NextResponse.json({ error: OTHER_NO_DRAFT_TARGET_MESSAGE }, { status: 400 });
  const linklessError = linklessGateError(cur, patch);
  if (linklessError) return NextResponse.json({ error: linklessError }, { status: 400 });
  const postedOn = postedAtFromLinkGate(cur, patch);
  if (!postedOn.ok) return NextResponse.json({ error: postedOn.message }, { status: 400 });
  if (postedOn.value !== undefined) patch.postedAt = postedOn.value;
  // 작업 금액 변경 이력(스펙 2026-10-07 §6) — 지급이 끝난 작업은 사유가 있어야 바꾼다(화면도 같은 문장으로 막는다)
  if (patch.cost !== undefined) {
    const reasonError = costReasonGateError({ before: cur.cost, next: patch.cost, hasPaidRequest: await hasPaidRequest(sql, taskId), reason: patch.costReason });
    if (reasonError) return NextResponse.json({ error: reasonError }, { status: 400 });
  }
  const { proofUrl, agreementInput, costReason, ...rest } = patch;
  const taskPatch: TaskPatch = { ...rest };
  if (agreementInput !== undefined) {
    // 경로 검증은 visitOnlyGateError가 했다 — 올린 사람·시각은 서버만 안다(증빙과 같은 나눔)
    taskPatch.agreement = agreementInput === null
      ? null
      : { url: agreementInput.path, name: agreementInput.name, size: agreementInput.size, mime: agreementInput.mime,
          by: gate.member.id, byName: gate.member.name, at: new Date().toISOString() };
  }
  if (proofUrl !== undefined) {
    // 경로 검증(모양·이 작업 것인지)은 proofGateError가 이미 했다 — 여기는 서버만 아는 값을 채우는 자리다
    taskPatch.proof = proofUrl === null
      ? null
      : { url: proofUrl, by: gate.member.id, byName: gate.member.name, at: new Date().toISOString() };
  }
  if (patch.removedAt && !cur.postedAt && !patch.postedAt) return NextResponse.json({ error: REMOVED_WITHOUT_POSTED_MESSAGE }, { status: 400 });
  if (patch.targetTaskId) {
    if (patch.targetTaskId === taskId) return NextResponse.json({ error: TARGET_SELF_MESSAGE }, { status: 400 });
    const target = await getTask(sql, patch.targetTaskId);
    if (!target) return NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 400 });
    if (!TARGETABLE_TYPES.includes(target.type)) return NextResponse.json({ error: TARGET_TYPE_MESSAGE }, { status: 400 });
    taskPatch.targetTweetUrl = null;   // 작업 참조와 링크는 둘 중 하나
  } else if (patch.targetTweetUrl) {
    taskPatch.targetTaskId = null;
  }
  // 트랜잭션 몸통 — 게시물 링크가 오면 attachPostToTask가 같은 트랜잭션 안에서 이걸 먼저 돌린 뒤 작성자를 판정하고
  // 트래킹 등록·연결까지 한다(다른 인플의 게시물 차단 스펙 §3 ①). 링크가 없으면 그냥 이 몸통만 한 트랜잭션으로.
  const apply = async (tx: postgres.Sql) => {
    // 이력은 쓰기 직전·같은 트랜잭션 — 잠근 지금 값과 다를 때만 1행(출처 campaign)
    if (taskPatch.cost !== undefined) {
      await logCostChangeInTx(tx, taskId, taskPatch.cost, { source: 'campaign', reason: costReason ?? '', requestId: null, by: { id: gate.member.id, name: gate.member.name } });
    }
    // updateTask의 where절이 R17 가드를 건다(게시 확인만) — 읽기~쓰기 사이 취소가 끼어들면 false가
    // 온다. 트랜잭션을 throw로 끊어 흔적 정리·원고 동기화까지 반쪽으로 남지 않게 한다(라우트가 409로).
    const ok = await updateTask(tx, taskId, taskPatch);
    // false의 다른 원인은 "행이 없음"(동시 삭제) — 그건 아래 getTask → 404 문구가 맞다. 게시 확인 패치일 때만 취소 경합.
    if (!ok && taskPatch.postedAt !== undefined) throw new TaskUpdateRaceError();
    // 해제(인플 → 없음)도 옛 사람 흔적을 정리한다 — "해제 → 재배정"으로 교체 규칙을 우회할 수 없게(ADR 0005 표)
    if (patch.influencerHandle === null && cur.influencerHandle) {
      const traces = await clearOldInfluencerTraces(tx, taskId);
      if (traces.draftId && traces.draftWasDelivered) await updateDraft(tx, traces.draftId, { status: 'approved' });
    }
    if (patch.influencerHandle !== undefined && cur.draftId) {
      const before = await getDraft(tx, cur.draftId);
      if (before && (before.influencerHandle ?? '').toLowerCase() !== (patch.influencerHandle ?? '').toLowerCase()) {
        await updateDraft(tx, cur.draftId, { influencerHandle: patch.influencerHandle });
        await syncInfluencerOnDraftUpdate(tx, { before, influencerHandle: patch.influencerHandle, status: undefined, actorId: gate.member.id });
      }
    }
  };
  // RT는 자기 게시물이 없고, 기타 협찬(088)의 링크는 X 밖 주소다 — 링크 판정·트래킹 연결·본인 댓글 찾기 대상이 아니다.
  // 링크 지우기(null)도 판정 없음.
  const attachUrl = patch.postUrl && hasXPost(cur.type) ? patch.postUrl : null;
  // 같은 게시물을 두 작업에 등록하지 않는다(koo QA 11-09) — 예전엔 트래킹된 게시물이 조용히 이 작업으로 옮겨 가 다른 작업의 성과가
  // 비었다. 같은 방문이면 '게시물 N', 아니면 캠페인·인플로 가리키고, 화면이 [열기]로 그 작업을 연다(taskId·campaignId).
  if (attachUrl) {
    const t = parseTweetLink(attachUrl);
    const owner = t.ok ? await findPostLinkOwner(sql, taskId, t.tweetId) : null;
    if (owner) return NextResponse.json({ error: owner.message, code: 'POST_DUPLICATE', taskId: owner.taskId, campaignId: owner.campaignId }, { status: 409 });
  }
  try {
    if (attachUrl) {
      const r = await attachPostToTask(sql, taskId, attachUrl, { fetchPost }, { createdBy: gate.member.id, apply });
      if (!r.ok) return NextResponse.json({ error: r.error, code: r.code }, { status: 400 });
      await findSelfReplies(taskId, gate.member.id);
    } else {
      await sql.begin(async (tx0) => apply(tx0 as unknown as postgres.Sql));
    }
  } catch (e) {
    if (e instanceof TaskUpdateRaceError) return NextResponse.json({ error: POST_CANCELLED_MESSAGE }, { status: 409 });
    // 게시물 연결 규칙(RT·취소 작업) — 위 가드가 먼저 걸러 거의 나지 않지만 500 대신 문구로
    if (e instanceof TrackingLinkError) return NextResponse.json({ error: trackingLinkMessage(e) }, { status: 400 });
    // 최후 방어 — DB check(경합의 다른 경로)를 밟아도 500 대신 문구로.
    if (e instanceof postgres.PostgresError && e.code === '23514') {
      return NextResponse.json({ error: POST_CANCELLED_MESSAGE }, { status: 409 });
    }
    throw e;
  }
  const updated = await getTask(sql, taskId);
  if (!updated) return notFound();
  return NextResponse.json(updated);
}

// 게시 확인 직후 인플 본인 댓글(추가 콘텐츠)을 찾아 붙인다(self-replies 스펙 §3) — best-effort: 게시 확인은 이미
// 커밋됐고, 여기 실패(키 없음·조회 오류)는 응답을 바꾸지 않는다. 다음 성과 [업데이트](↻)가 다시 찾는다.
// 응답을 오래 붙잡지 않게: 재시도는 1회로 줄이고(429 대기 누적 방지), 전체 대기도 FIND_SELF_REPLIES_TIMEOUT_MS에서 끊는다
// (끊긴 뒤 남은 일은 그대로 끝나거나 버려진다 — 어느 쪽이든 다음 ↻가 다시 찾는다).
const FIND_SELF_REPLIES_TIMEOUT_MS = 8000;
async function findSelfReplies(taskId: string, memberId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = makeClient({ maxRetries: 1 });
    const work = discoverSelfReplies(getSql(), taskId, {
      fetchPost: (tweetId) => fetchPost(tweetId, client),
      getTweetThread: (tweetId) => client.getTweetThread(tweetId),
    }, memberId);
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => { console.error(`findSelfReplies(${taskId}) timed out`); resolve(); }, FIND_SELF_REPLIES_TIMEOUT_MS);
    });
    await Promise.race([work, timeout]);
  } catch (e) {
    console.error(`findSelfReplies(${taskId}) failed:`, e);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 삭제 — 원고 set null·참조 set null·tracked_post.task_id set null은 FK. 멱등(이미 없으면 deleted:false).
// 예약 기록이 있는 방문 작업은 ?withReservation=1(사용자가 확인 창에서 함께 지우기를 고름)일 때만 지운다 — 없으면
// 409 RESERVATION_DELETE_CONFIRM + 무엇이 함께 지워지는지(reservation)를 돌려줘 화면이 확인 창을 띄운다.
async function DELETEInternal(req: Request, ctx: { params: Promise<{ id: string; taskId: string }> }) {
  const gate = await requireMember();
  if (gate.response) return gate.response;
  const { id, taskId } = await ctx.params;
  if (!isUuidLike(id) || !isUuidLike(taskId)) return notFound();
  const sql = getSql();
  // [되돌리기](만든 직후 알림) — 판정·삭제는 저장소가 잠근 행으로 한 트랜잭션에서(이미 지워짐·그 사이 입력함은 문구로)
  if (new URL(req.url).searchParams.get('undoSameVisit') === '1') {
    await undoSameVisitTask(sql, id, taskId, gate.member);   // 공용 메모를 쓴 작업은 되돌리지 않는다(저장소가 막는다) — 지울 파일이 없다
    return NextResponse.json({ ok: true, deleted: true });
  }
  const cur = await getTask(sql, taskId);
  if (cur && cur.campaignId !== id) return notFound();
  // 정산 보호(정산 스펙 §4-4) — 활성 요청이 붙은 작업은 지우지 않는다
  if (await hasActiveRequest(sql, taskId)) {
    return NextResponse.json({ error: '정산 요청된 작업이에요 — 먼저 정산에서 요청을 취소해 주세요' }, { status: 409 });
  }
  const withReservation = new URL(req.url).searchParams.get('withReservation') === '1';
  // 같은 방문의 연결 작업(089)이 있으면 화면이 확인 창에서 알리고 ?withSameVisit=1로 보낸다 — 없으면 deleteTask가 409로 거절한다
  const withSameVisit = new URL(req.url).searchParams.get('withSameVisit') === '1';

  if (!withReservation) {
    const reservation = await reservationDeleteSummary(sql, taskId);
    if (reservation) {
      return NextResponse.json({ error: '예약 기록이 있는 작업이에요 — 예약 기록까지 함께 지울지 확인해 주세요', code: 'RESERVATION_DELETE_CONFIRM', reservation }, { status: 409 });
    }
  }
  // 공용 메모 이미지 파일(094)은 삭제가 커밋된 뒤에 지운다 — 경로는 지우기 전에 모은다(이 작업 + 함께 지워질 같은 방문 연결 작업)
  const deleted = await withSharedMemoFileCleanup(sql, () => sharedMemoPathsOfTasks(sql, [taskId]),
    () => deleteTask(sql, taskId, { actor: gate.member, withReservation, withSameVisit }), sharedMemoFiles());
  return NextResponse.json({ ok: true, deleted });
}

export const PATCH = productWebBoundary(PATCHInternal);

export const DELETE = productWebBoundary(DELETEInternal);
