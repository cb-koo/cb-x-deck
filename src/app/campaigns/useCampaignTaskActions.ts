'use client';
import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react';
import type { CampaignTaskItem } from '@/lib/campaignStore';
import type { InfluencerOption } from '@/lib/draftTypes';
import { suggestTaskCost, type TaskCost } from '@/lib/campaignCost';
import { patchTaskApi, deleteTaskApi, translateGuideMessageApi, type TaskPatchRequest } from '@/lib/campaignApi';
import type { ReservationDeleteSummary } from '@/lib/taskDeletionStore';
import type { TaskAgreementInput } from '@/lib/taskAgreementGuard';
import type { CostAtPostExtra } from '@/lib/costAtPost';

// 작업 편집은 전부 PATCH /api/campaigns/[id]/tasks/[taskId] 하나로 간다(스펙 §6). 낙관적 갱신 + "이 요청이 세팅한 값이
// 아직 표시 중일 때만" 롤백/덮어쓰기 — 응답은 보낸 순서대로 오지 않는다.
type Item = CampaignTaskItem;
type Optimistic = Partial<Item>;

export function useCampaignTaskActions({ campaignId, setTasks, influencerOptions, show, onChanged, openTask }: {
  campaignId: string;
  setTasks: Dispatch<SetStateAction<Item[]>>;
  influencerOptions: InfluencerOption[];   // pricing 포함 — 배정 시 비용 제안 소스
  show: (message: string, opts?: { actionLabel?: string; onAction?: () => void }) => void;
  // 같은 링크가 이미 다른 작업에 있을 때(POST_DUPLICATE) 알림의 [열기] — 없으면 문구만 띄운다(옛 화면)
  openTask?: (taskId: string, campaignId: string) => void;
  onChanged: () => void;                   // 목록(왼쪽)의 작업 수·합계가 바뀌는 변경 뒤
}) {
  const patch = useCallback(async (t: Item, body: TaskPatchRequest, optimistic: Optimistic): Promise<boolean> => {
    const keys = Object.keys(optimistic) as Array<keyof Item>;
    // 이 요청이 쓴 칸이 아직 내가 세팅한 값 그대로인가 — 성공·실패가 같은 기준을 쓴다
    const stillMine = (x: Item) => keys.every((k) => JSON.stringify(x[k]) === JSON.stringify(optimistic[k]));
    setTasks((cur) => cur.map((x) => (x.id === t.id ? { ...x, ...optimistic } : x)));
    const r = await patchTaskApi(campaignId, t.id, body);
    if (r.ok) {
      // 응답은 TaskRow — perf·linkClicks는 이 PATCH로 바뀌지 않으니 기존 값을 유지한 채 덮고,
      // published만 새 postedAt에서 다시 파생한다(게시 확인이 판정, §2-5).
      setTasks((cur) => cur.map((x) => (x.id === t.id && stillMine(x) ? { ...x, ...r.data, published: r.data.postedAt !== null } : x)));
      return true;
    }
    setTasks((cur) => cur.map((x) => {
      if (x.id !== t.id || !stillMine(x)) return x;   // 그 사이 사용자가 또 바꿨으면 뒤 갱신이 이긴다
      const back: Item = { ...x };
      for (const k of keys) Object.assign(back, { [k]: t[k] });   // 요청 전 값으로 — 건드린 칸만
      return back;
    }));
    const dup = r.body as { code?: string; taskId?: string; campaignId?: string } | undefined;
    if (dup?.code === 'POST_DUPLICATE' && dup.taskId && dup.campaignId && openTask) {
      const [tid, cid] = [dup.taskId, dup.campaignId];
      show(r.error, { actionLabel: '열기', onAction: () => openTask(tid, cid) });
    } else show(r.error);
    return false;
  }, [campaignId, setTasks, show, openTask]);

  return useMemo(() => ({
    patch,
    // 배정·변경 시 비용 제안 — 비어 있을 때만 자동(사람이 적은 값은 덮지 않는다). 금액 = pricing[작업 유형].
    // autoCost:false면 제안을 저장하지 않는다 — 캠페인 v2는 프로필 단가를 칸에 채워만 두고 [확인]을 눌러야
    // 확정한다(R24: 아무도 안 본 값이 예산이 되면 안 된다). 기존 화면은 기본값(true) 그대로다.
    assignInfluencer: async (t: Item, handle: string | null, opts?: { autoCost?: boolean }) => {
      const opt = handle ? influencerOptions.find((o) => o.handle.toLowerCase() === handle.toLowerCase()) : undefined;
      const suggested = opts?.autoCost === false ? null : (!t.cost && opt ? suggestTaskCost(opt.pricing, t.type) : null);
      const body: TaskPatchRequest = { influencerHandle: handle, ...(suggested ? { cost: suggested } : {}) };
      const ok = await patch(t, body, { influencerHandle: handle, ...(suggested ? { cost: suggested } : {}) });
      if (ok) onChanged();   // 인플 목록·(제안이 들어갔으면) 합계가 바뀐다
      return ok;
    },
    changeTarget: (t: Item, next: { taskId: string } | { url: string } | null) => {
      if (next === null) return patch(t, { targetTaskId: null, targetTweetUrl: null }, { targetTaskId: null, targetTweetUrl: null, target: null });
      // 작업 참조로 바꾸면 target 요약은 서버 응답이 채운다(낙관적으로는 '대상 게시 대기'로 보인다) —
      // target: null도 같이 낙관 반영해야 응답 오기 전까지 직전 대상의 요약(옛 target)이 잘못 남지 않는다.
      if ('taskId' in next) return patch(t, { targetTaskId: next.taskId }, { targetTaskId: next.taskId, targetTweetUrl: null, target: null });
      return patch(t, { targetTweetUrl: next.url }, { targetTweetUrl: next.url, targetTaskId: null, target: null });
    },
    // 날짜를 지우면 서버가 그 날짜의 시간도 비운다(063) — 낙관값에도 같이 넣어야 응답 전까지 시간만 남아 보이지 않는다
    changeScheduledOn: (t: Item, next: string | null) =>
      patch(t, { scheduledOn: next }, { scheduledOn: next, ...(next === null && t.scheduledTime ? { scheduledTime: null } : {}) }),
    changeVisitOn: (t: Item, next: string | null) =>
      patch(t, { visitOn: next }, { visitOn: next, ...(next === null && t.visitTime ? { visitTime: null } : {}) }),
    // 방문협찬의 시간(063) — 'HH:MM' | null(시간 미정)
    changeVisitTime: (t: Item, next: string | null) => patch(t, { visitTime: next }, { visitTime: next }),
    // 방문일과 시간을 한 요청으로(예약 없는 작업의 달력 창) — 나눠 보내면 시간 요청이 옛 날짜 기준으로 검사될 수 있다
    changeVisit: (t: Item, visitOn: string, visitTime: string | null) => patch(t, { visitOn, visitTime }, { visitOn, visitTime }),
    changeScheduledTime: (t: Item, next: string | null) => patch(t, { scheduledTime: next }, { scheduledTime: next }),
    // 협찬 동의서(063) — 올린 파일 정보 | null(떼기). 낙관값의 by/byName/at은 응답이 진짜 값으로 덮는다(setProof와 같은 방식)
    setAgreement: (t: Item, a: TaskAgreementInput | null) =>
      patch(t, { agreement: a }, { agreement: a ? { url: a.path, name: a.name, size: a.size, mime: a.mime, by: null, byName: '', at: new Date().toISOString() } : null }),
    // reason — 지급이 끝난 작업의 '바꾸는 이유'(스펙 2026-10-07 §6). 서버가 이력(task_change)에 남기고, 없으면 400으로 막는다.
    // 이전 캠페인 화면(TaskTable의 CostPopover)은 사유 칸이 없어 지급 완료 작업이면 서버 문구가 토스트로 뜬다(보관 화면이라 둔다).
    changeCost: async (t: Item, next: TaskCost | null, reason?: string) => {
      const ok = await patch(t, { cost: next, ...(reason ? { costReason: reason } : {}) }, { cost: next });
      if (ok) onChanged();   // 합계가 목록 보조줄에도 실린다
      return ok;
    },
    setNote: (t: Item, note: string) => patch(t, { note }, { note }),
    setGuideMessage: (t: Item, guideMessage: string) => patch(t, { guideMessage }, { guideMessage }),
    // 번역(093)은 PATCH가 아니다 — 받은 번역을 행에 반영만 한다(다시 열어도 바로 뜨게). 실패 문구는 상자가 직접 보여 준다
    translateGuideMessage: async (t: Item): Promise<{ ok: true; text: string; source: string } | { ok: false; error: string }> => {
      const r = await translateGuideMessageApi(campaignId, t.id);
      if (!r.ok) return { ok: false, error: r.error };
      const ko = r.data.guideMessageKo;
      setTasks((cur) => cur.map((x) => (x.id === t.id ? { ...x, guideMessageKo: ko } : x)));
      return { ok: true, text: ko.text, source: ko.source };
    },
    // 기타 협찬(088) — 무엇을 했는지. 서버가 공백을 정리하므로 같은 정리를 낙관값에도 한다
    setOtherKind: (t: Item, otherKind: string) => { const v = otherKind.trim().replace(/\s+/g, ' '); return patch(t, { otherKind: v }, { otherKind: v }); },
    // 기타 협찬의 완료 확인 — 완료한 날 + (링크 또는 확인 메모). 날짜는 사람이 고른 그대로(X 게시물이 아니다).
    // 무엇을 했는지가 칸에 적혔지만 아직 저장 전일 수 있어 함께 보낸다. X 조회·트래킹이 없어 상세를 다시 읽지 않는다.
    // 확인 자료 = 링크·스크린샷(둘 다 가능)·메모(둘 다 없을 때) — 서버가 하나 이상인지 본다(otherGateError).
    markDoneOther: async (t: Item, date: string, done: { url?: string; proof?: string; note?: string }, otherKind?: string, costExtra: CostAtPostExtra = {}) => {
      const common = { postedAt: date, ...(done.url ? { postUrl: done.url } : {}),
                       ...(done.note ? { doneNote: done.note } : {}), ...(otherKind !== undefined ? { otherKind } : {}), ...costExtra };
      const ok = await patch(t, { ...common, ...(done.proof ? { proof: done.proof } : {}) },
                             { ...common, postedSource: 'manual', published: true,
                               ...(done.proof ? { proof: { url: done.proof, by: null, byName: '', at: new Date().toISOString() } } : {}) });
      if (ok) onChanged();
      return ok;
    },
    // 게시 확인 — 사람이 찍은 것이라 postedSource는 'manual'(수집기가 찾은 것은 'auto', 표에 회색 태그로 구분).
    // 링크를 함께 넣으면 서버가 같은 요청 안에서 작성자 확인(= 배정 인플의 글인지) → 저장 → 트래킹 등록·연결까지 한다
    // (다른 인플의 게시물 차단 스펙 §3 ①). 작성자가 다르거나 확인이 안 되면 아무것도 저장되지 않고 서버 문구가 토스트로 뜬다
    // (patch가 r.error를 보여 준다). 투고·인용RT·방문협찬의 게시일은 서버가 링크에서 정한다(postedAtFromLinkGate).
    // RT는 증빙(proof)이 함께 와야 서버가 받는다(RT 증빙 스펙 §5).
    // costExtra — 비용이 빈 작업이면 게시 확인과 같은 요청에 금액 또는 '비용 없음'을 싣는다(costAtPost, koo 11-23). 서버가 한 트랜잭션으로 저장한다.
    markPosted: async (t: Item, date: string, postUrl?: string, proof?: string, costExtra: CostAtPostExtra = {}) => {
      const ok = await patch(t, { postedAt: date, ...(postUrl ? { postUrl } : {}), ...(proof ? { proof } : {}), ...costExtra },
                             { postedAt: date, postedSource: 'manual', published: true, ...(postUrl ? { postUrl } : {}), ...costExtra,
                               ...(proof ? { proof: { url: proof, by: null, byName: '', at: new Date().toISOString() } } : {}) });
      if (!ok) return false;
      onChanged();
      return true;
    },
    // 링크 없이 게시 확인(ISSUE-009) — 게시물이 지워져 링크가 없을 때. 게시일 + 내림(오늘 = 확인한 날) + 지워진 이유를 한 요청으로 보낸다
    // (서버가 이유 없이는 받지 않는다 — linklessGateError). 트래킹할 게시물이 없어 상세를 다시 읽지 않는다.
    markPostedLinkless: async (t: Item, date: string, removedOn: string, reason: string, costExtra: CostAtPostExtra = {}) => {
      const body = { postedAt: date, removedAt: removedOn, removedReason: reason, ...costExtra };
      const ok = await patch(t, body, { ...body, postedSource: 'manual', published: true });
      if (ok) onChanged();
      return ok;
    },
    // 증빙만 바꾸기·떼기 — 게시됨인 RT는 서버가 떼기를 거절한다(비우기가 아니라 바꾸기만).
    // 낙관값의 by/byName은 응답이 진짜 값으로 덮는다(patch가 r.data로 덮어쓴다).
    setProof: (t: Item, path: string | null) =>
      patch(t, { proof: path }, { proof: path ? { url: path, by: null, byName: '', at: new Date().toISOString() } : null }),
    markRemoved: (t: Item, date: string, reason: string) => patch(t, { removedAt: date, removedReason: reason }, { removedAt: date, removedReason: reason }),
    unmarkRemoved: (t: Item) => patch(t, { removedAt: null, removedReason: '' }, { removedAt: null, removedReason: '' }),
    // 삭제 — 행이 사라지는 변경이라 필드 롤백 대신 목록 복원으로 되돌린다(순서는 표 정렬이 다시 잡는다).
    // 예약 기록이 있는 작업이면 서버가 지우지 않고 요약을 준다 → confirmReservation(확인 창)이 true일 때만 함께 지운다.
    // 확인 창을 줄 수 없는 화면(옛 캠페인 화면)은 confirmReservation 없이 부르고, 서버 안내 문구가 토스트로 뜬다.
    // withSameVisit — 같은 방문의 연결 작업(089)도 함께 지운다(호출부가 확인 창에서 이미 알렸다). 표에서도 함께 뺀다.
    remove: async (t: Item, confirmReservation?: (s: ReservationDeleteSummary) => boolean, withSameVisit = false) => {
      let removed: Item[] = [];
      const drop = () => setTasks((cur) => {
        removed = cur.filter((x) => x.id === t.id || (withSameVisit && (x as { sameVisitOf?: string | null }).sameVisitOf === t.id));
        return cur.filter((x) => !removed.includes(x));
      });
      drop();
      const restore = () => setTasks((cur) => [...cur, ...(removed.length ? removed : [t]).filter((x) => !cur.some((c) => c.id === x.id))]);
      let r = await deleteTaskApi(campaignId, t.id, false, withSameVisit);
      if (!r.ok && r.reservation && confirmReservation) {
        restore();
        if (!confirmReservation(r.reservation)) return false;
        drop();
        r = await deleteTaskApi(campaignId, t.id, true, withSameVisit);
        if (r.ok) { show('작업과 예약 기록을 지웠어요 — 삭제 기록은 캠페인 아래에 남아요'); onChanged(); return true; }
      }
      if (r.ok) { show('작업을 지웠어요 — 원고는 남아 있어요'); onChanged(); return true; }
      restore();
      show(r.error);
      return false;
    },
  }), [patch, campaignId, influencerOptions, onChanged, setTasks, show]);
}
