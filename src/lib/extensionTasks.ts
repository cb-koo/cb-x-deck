// 확장 API 작업 요약의 순수 판정 — DB 접근 없음. 목록 items·total·배지 activeCount가 모두 이 한 함수(classifyTask)의
// bucket을 쓴다(계획 §11 '건수' 검증: 같은 조건). 방문 단계·허용 행동은 reservationPolicy, 공통 6단계는 flowStage를 그대로 쓴다.
import { daysBetweenDates, flowStage, isDateOnlyString, TASK_TYPE_LABEL, type FlowSettlementInput, type FlowStage, type TaskType } from './campaignJudgment.ts';
import type { DraftStatus } from './draftStatus.ts';
import type { TaskCost } from './campaignCost.ts';
import {
  allowedVisitActions, ENDED_PHASES, visitPhase,
  type DeadlineMode, type StoredEndKind, type VisitAction, type VisitPhase,
} from './reservationPolicy.ts';
import { sameVisitCreateError } from './sameVisit.ts';
import type { SharedMemoPreview } from './sharedMemoStore.ts';

export type TaskBucket = 'active' | 'completed' | 'ended';
export const TASK_BUCKETS: readonly TaskBucket[] = ['active', 'completed', 'ended'];
export const TASK_PAGE_LIMIT = 20;
export const BADGE_BATCH_LIMIT = 50;

// 서버 TaskType('quoteRt')과 wire 표기('quote_rt')의 대응은 여기 한 곳.
// 'other' = 기타 협찬(088, koo 11-06) — X 게시물이 아닌 협찬. 확장은 콘텐츠 작업과 같은 분기(classifyTask)로 받는다.
export type WireTaskKind = 'visit' | 'post' | 'rt' | 'quote_rt' | 'other';
export const WIRE_KIND: Record<TaskType, WireTaskKind> = { visit: 'visit', post: 'post', rt: 'rt', quoteRt: 'quote_rt', other: 'other' };

// 같은 방문의 게시물(089, ISSUE-016) — 원래 작업 응답에 싣는 연결 작업 요약. 연결 작업 자체도 목록·배지에 따로 나온다(koo 계약).
export interface VisitPost { taskId: string; version: number; postedAt: string | null; postUrl: string | null; scheduledOn: string | null }
// 확장 전용 행동 — 방문 예약 행동(VisitAction)에 '게시물 하나 더'를 더한다. 옛 확장은 includes로만 보므로 모르는 값이 와도 무해하다.
export type TaskAction = VisitAction | 'add_post';

export interface TaskFacts {
  id: string; campaignId: string; campaignName: string; type: TaskType;
  influencerHandle: string | null; draftStatus: DraftStatus | null;
  postedAt: string | null; postUrl: string | null; removedAt: string | null; cancelledAt: string | null;
  scheduledOn: string | null; visitOn: string | null;
  cost: TaskCost | null; noCost: boolean; version: number;
  hasConsent: boolean;
  visitCompletedAt: string | null;
  settlement: FlowSettlementInput | null;
  // 다른 곳에서 정산함(061) — 없으면 flowStage가 지급 완료를 모르고 '게시'에 머문다.
  settledElsewhereAt?: string | null;
  endKind: StoredEndKind | null;
  // visitAt = 시트의 희망 일시(서울 'YYYY-MM-DDTHH:mm', 없으면 '')
  reservation: { confirmed: boolean; visitAt: string; deadlineMode: DeadlineMode } | null;
  requestCount: number;
  sameVisitOf?: string | null;   // 같은 방문의 원래 작업(089) — 연결 작업이면 방문 수에서 빼고 예약 행동을 막는다
  posts?: VisitPost[];            // 원래 작업일 때 연결 작업들(attachSameVisitPosts가 채운다)
  createdAt?: string | null;
  target?: { label: string; url: string | null } | null;
  // 기타 협찬(088): otherKind = 무엇을 했는지, doneNote = 링크 없이 완료한 건의 확인 메모. 칸 기본값 ''은 null로 받는다.
  otherKind?: string | null;
  doneNote?: string | null;
}

export type NextSchedule = { kind: 'visit' | 'upload'; on: string; dDay: number };

export interface TaskDto {
  id: string; campaignId: string; personId: string; title: string; kind: WireTaskKind;
  flowStage: FlowStage; visitPhase: VisitPhase | null;
  noCost: boolean; amount: number | null; currency: TaskCost['currency'] | null;
  visitAt: string | null; uploadDeadline: string | null; deadlineMode: DeadlineMode;
  hasConsent: boolean;
  version: number; allowedActions: TaskAction[];
  postedAt: string | null; postUrl: string | null;
  dDay: number | null;   // ClassifiedTask.dDay — 배지와 같은 값. 확장이 날짜를 따로 계산하지 않게 서버가 준다
  nextSchedule: NextSchedule | null;
  webUrl: string;
  createdAt: string | null;
  scheduledOn: string | null;
  target: { label: string; url: string | null } | null;
  visitDday: number | null;
  uploadDday: number | null;
  sameVisitOf: string | null;   // 같은 방문의 원래 작업 id(089) — 연결 작업은 비용 없음·예약 없음, allowedActions는 빈 배열
  posts: VisitPost[];           // 원래 작업의 연결 작업(만든 순서, 취소 제외). 없으면 []
  otherKind: string | null;   // type이 other가 아니면 null
  doneNote: string | null;
  // 공용 메모(정산팀과 함께, 094) 미리보기 — 작업 목록·상세 라우트가 붙인다(toTaskDto는 모른다). 글·이미지가 없으면 null,
  // 표가 없는 DB면 칸 자체를 뺀다(확장은 칸이 없으면 옛 서버로 보고 미리보기를 그리지 않는다).
  sharedMemo?: SharedMemoPreview | null;
}

export interface ClassifiedTask {
  bucket: TaskBucket;
  visitPhase: VisitPhase | null;
  flowStage: FlowStage;
  dDay: number | null;
  nextDate: string | null;   // 정렬 기준: 다음 미완료 일정
}

// 서울 'YYYY-MM-DDTHH:mm' → offset 있는 ISO(계획 §5: 조회는 offset 포함 ISO).
export function seoulIso(visitAt: string): string | null {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(visitAt) ? `${visitAt}:00+09:00` : null;
}

// 업무 단계는 visitPhase가 결정한다. 이미 마친 일정이나 예약 없는 레거시 날짜를 다시 할 일로 만들지 않는다.
export function nextVisitSchedule(t: TaskFacts, phase: VisitPhase | null, today: string): NextSchedule | null {
  const kind = phase === 'waiting' || phase === 'confirmed' ? 'visit' : phase === 'visited' ? 'upload' : null;
  const on = kind === 'visit' ? t.reservation?.visitAt.slice(0, 10) : kind === 'upload' ? t.scheduledOn : null;
  return kind && isDateOnlyString(on) ? { kind, on, dDay: daysBetweenDates(today, on) } : null;
}

export function classifyTask(t: TaskFacts, today: string): ClassifiedTask {
  const stage = flowStage(t, t.settlement);
  if (t.type === 'visit') {
    const phase = visitPhase({
      endKind: t.endKind, cancelledAt: t.cancelledAt, postedAt: t.postedAt, noCost: t.noCost,
      settlement: t.settlement, visitCompletedAt: t.visitCompletedAt, visitOn: t.visitOn,
      reservation: t.reservation ? { confirmed: t.reservation.confirmed, visitAt: t.reservation.visitAt } : null,
      sameVisitOf: t.sameVisitOf ?? null,
    }, today);
    const bucket: TaskBucket = phase === 'completed' ? 'completed' : ENDED_PHASES.includes(phase) ? 'ended' : 'active';
    const schedule = nextVisitSchedule(t, phase, today);
    return { bucket, visitPhase: phase, flowStage: stage, nextDate: schedule?.on ?? null, dDay: schedule?.dDay ?? null };
  }
  // 콘텐츠 작업: 취소 = 종료, 지급 완료 또는 비용 없음의 게시 확인 = 완료(계획 §2 완료·정산).
  const bucket: TaskBucket = stage === 'canc' ? 'ended'
    : stage === 'done' || (t.postedAt !== null && t.noCost) ? 'completed'
    : 'active';
  const nextDate = bucket === 'active' && t.postedAt === null ? t.scheduledOn : null;
  return { bucket, visitPhase: null, flowStage: stage, nextDate, dDay: nextDate ? daysBetweenDates(today, nextDate) : null };
}

// 같은 사람의 작업 묶음에서 연결 작업을 원래 작업의 posts로 요약한다. 목록에서 빼지는 않는다(koo 계약 — 확장이 sameVisitOf로 거른다).
// 취소된 연결 작업(따로 취소·함께 취소 cancelled_with 모두 cancelled_at이 있다)은 뺀다. 원래 작업이 목록에 없으면 붙일 곳이 없다.
export function attachSameVisitPosts<T extends TaskFacts>(facts: T[]): T[] {
  const byOriginal = new Map<string, T[]>();
  for (const t of facts) {
    if (!t.sameVisitOf || t.cancelledAt) continue;
    const list = byOriginal.get(t.sameVisitOf);
    if (list) list.push(t); else byOriginal.set(t.sameVisitOf, [t]);
  }
  return facts.map((t) => {
    const linked = byOriginal.get(t.id);
    if (!linked) return t;
    const posts = [...linked]
      .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id))
      .map((p): VisitPost => ({ taskId: p.id, version: p.version, postedAt: p.postedAt, postUrl: p.postUrl, scheduledOn: p.scheduledOn }));
    return { ...t, posts };
  });
}

// 가까운 일정 순, 날짜 없으면 뒤, 같은 날은 task id 순(계획 §10).
export function compareClassified(a: { c: ClassifiedTask; id: string }, b: { c: ClassifiedTask; id: string }): number {
  if (a.c.nextDate !== b.c.nextDate) {
    if (a.c.nextDate === null) return 1;
    if (b.c.nextDate === null) return -1;
    return a.c.nextDate.localeCompare(b.c.nextDate);
  }
  return a.id.localeCompare(b.id);
}

export function toTaskDto(t: TaskFacts, c: ClassifiedTask, personId: string, today: string, origin: string): TaskDto {
  const isVisit = t.type === 'visit';
  const facts = {
    endKind: t.endKind, cancelledAt: t.cancelledAt, postedAt: t.postedAt, noCost: t.noCost,
    settlement: t.settlement, visitCompletedAt: t.visitCompletedAt, visitOn: t.visitOn,
    reservation: t.reservation ? { confirmed: t.reservation.confirmed, visitAt: t.reservation.visitAt } : null,
    sameVisitOf: t.sameVisitOf ?? null,
  };
  return {
    id: t.id,
    createdAt: t.createdAt ?? null,
    campaignId: t.campaignId,
    personId,
    title: `${t.campaignName} · ${TASK_TYPE_LABEL[t.type]}`,
    kind: WIRE_KIND[t.type],
    flowStage: c.flowStage,
    visitPhase: c.visitPhase,
    noCost: t.noCost,
    amount: t.cost?.amount ?? null,
    currency: t.cost?.currency ?? null,
    visitAt: isVisit && t.reservation ? seoulIso(t.reservation.visitAt) : null,
    uploadDeadline: t.scheduledOn,
    scheduledOn: t.scheduledOn,
    target: t.target ?? null,
    visitDday: isVisit && t.reservation?.visitAt ? daysBetweenDates(today, t.reservation.visitAt.slice(0, 10)) : null,
    uploadDday: isVisit && t.scheduledOn ? daysBetweenDates(today, t.scheduledOn) : null,
    otherKind: t.type === 'other' ? t.otherKind || null : null,
    doneNote: t.doneNote || null,
    deadlineMode: t.reservation?.deadlineMode ?? 'default',
    hasConsent: t.hasConsent,
    postedAt: t.postedAt,
    postUrl: t.postUrl,
    version: t.version,
    allowedActions: isVisit ? [
      ...allowedVisitActions(facts, t.requestCount, today),
      // 게시물 하나 더 — 웹 [게시물 하나 더]와 같은 판정(게시·정산 요청 여부와 상관없이, koo 11-09 결정 3)
      ...(sameVisitCreateError({ type: t.type, cancelledAt: t.cancelledAt, sameVisitOf: t.sameVisitOf, influencerHandle: t.influencerHandle }) ? [] : ['add_post' as const]),
    ] : [],
    dDay: c.dDay,
    nextSchedule: isVisit ? nextVisitSchedule(t, c.visitPhase, today) : null,
    sameVisitOf: t.sameVisitOf ?? null,
    posts: t.posts ?? [],
    webUrl: `${origin}/campaigns/flow?id=${encodeURIComponent(t.campaignId)}&task=${encodeURIComponent(t.id)}`,
  };
}

// 불투명 cursor = 다음 offset. 같은 bucket·정렬로만 의미가 있다.
export function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
}
export function decodeCursor(cursor: string | null): number | null {
  if (cursor === null || cursor === '') return 0;
  const m = /^o:(\d{1,6})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  return m ? Number(m[1]) : null;
}

export function pageOf<T>(items: T[], offset: number, limit: number): { items: T[]; total: number; nextCursor: string | null } {
  const slice = items.slice(offset, offset + limit);
  const next = offset + limit;
  return { items: slice, total: items.length, nextCursor: next < items.length ? encodeCursor(next) : null };
}
