import type { CampaignTaskItem } from './campaignStore.ts';
import {
  flowStage, FLOW_STAGES, FLOW_STAGE_LABEL, isTaskExcluded, isSettlementCandidate, isTaskOverdue,
  TASK_TYPES, TASK_TYPE_LABEL, formatDateKo, formatDateTimeKo, daysBetweenDates, type FlowStage, type TaskType,
} from './campaignJudgment.ts';
import { formatAmount, sumMoney, suggestTaskCost, normalizeCurrency, type MoneyByCurrency, type TaskCost } from './campaignCost.ts';
import type { InfluencerOption } from './draftTypes.ts';
import type { CancelReason } from './campaignTaskInput.ts';
import { toKrw, formatMoneyIn, type ViewCurrency } from './clientBudget.ts';
import { rate } from './performanceJudgment.ts';
import type { VisitPhase } from './reservationPolicy.ts';
import { kstDateTime, kstMonthDay } from './datetime.ts';

// 캠페인 v2 화면(결정 문서 §3·§4)의 판정·문구 — 컴포넌트는 그리기만 한다. 단계는 flowStage 하나(R21), 모집단은 취소 제외(R17).
export type FlowRow = CampaignTaskItem;

// 단계 칩의 글자 — 방문협찬의 '준비'는 예약 단계로 말한다(목업 x-extension: 예약이 없거나 확정 전이면 '대기', 확정이면 '확정').
// 단계 자체(flowStage — 정렬·필터·통계)는 그대로 두고 표시 글자만 바꾼다. 예약 상태를 모르는 DB(reservation 칸 없음)는 기존 글자.
// 같은 방문의 연결 작업(089)은 예약이 없고 방문은 이미 했다 — 게시 전 '준비'를 '방문'으로(패널 7단계 줄의 '방문'과 같은 말).
export function flowStageLabel(t: FlowRow, stage: FlowStage = flowStage(t, t.settlement)): string {
  if (t.type === 'visit' && t.sameVisitOf && stage === 'prep') return '방문';
  if (t.type === 'visit' && t.reservation !== undefined && stage === 'prep') return t.reservation === 'confirmed' ? '확정' : '대기';
  return FLOW_STAGE_LABEL[stage];
}
// 방문협찬 패널의 단계 줄 — 공통 5단계 대신 예약 단계를 넣은 7단계(대기 → 확정 → 방문 → 전달 → 게시 → 정산 → 완료).
// 방문 전까지는 예약 단계(대기·확정)가 지금 칩을 정하고, 방문 뒤부터 공통 단계(전달·게시·정산·완료)가 정한다 —
// 방문보다 먼저 원고를 전달했어도 방문 전엔 '확정'이다(줄의 순서가 방문 → 전달이라 거꾸로 보이지 않게).
// 표의 칩(flowStageLabel)은 그대로 공통 단계라, 전달된 원고가 있는 확정 예약은 표에선 '전달', 패널 줄에선 '확정'으로 보인다.
// 취소·노쇼는 흐름 밖(null) — 상자는 칩 하나만 그린다.
export type VisitStep = 'waiting' | 'confirmed' | 'visited' | 'handed' | 'posted' | 'settle' | 'done';
export const VISIT_STEPS: readonly VisitStep[] = ['waiting', 'confirmed', 'visited', 'handed', 'posted', 'settle', 'done'];
export const VISIT_STEP_LABEL: Record<VisitStep, string> = { waiting: '대기', confirmed: '확정', visited: '방문', handed: '전달', posted: '게시', settle: '정산', done: '완료' };
export function visitStep(t: FlowRow, phase: VisitPhase): VisitStep | null {
  const common = flowStage(t, t.settlement);
  if (common === 'canc' || phase === 'cancelled' || phase === 'visit_no_show' || phase === 'upload_no_show') return null;
  if (common === 'done' || phase === 'completed') return 'done';
  if (common === 'settle' || phase === 'settling') return 'settle';
  if (common === 'posted' || phase === 'uploaded') return 'posted';
  if (phase === 'visited') return common === 'handed' ? 'handed' : 'visited';
  return phase === 'confirmed' ? 'confirmed' : 'waiting';
}
// 카드를 눌렀을 때 예약 창을 '예약 파싱' 단계로 바로 열 작업 — 예약이 아직 없는 살아 있는 방문 작업(사람이 정해져 있어야 연결할 수 있다)
// 같은 방문의 연결 작업(089)은 예약을 붙이지 않는다(예약은 원래 작업에 있다).
export const awaitsReservation = (t: FlowRow) =>
  t.type === 'visit' && t.reservation === null && !t.cancelledAt && !t.postedAt && !!t.influencerHandle && !t.sameVisitOf;
const stageOf = (t: FlowRow): FlowStage => flowStage(t, t.settlement);

// ── 필터(R26): 드롭다운 하나, 세 묶음 — 묶음 안 OR, 묶음 사이 AND ──
export type ExtraFilter = 'late' | 'today' | 'none';
export const EXTRA_FILTERS: readonly ExtraFilter[] = ['late', 'today', 'none'];
export const EXTRA_FILTER_LABEL: Record<ExtraFilter, string> = { late: '지연', today: '오늘 게시 예정', none: '예정일 미정' };
export interface FlowFilter { stages: Set<FlowStage>; types: Set<TaskType>; extras: Set<ExtraFilter>; q: string }
export const EMPTY_FLOW_FILTER = (): FlowFilter => ({ stages: new Set(), types: new Set(), extras: new Set(), q: '' });
export const filterCount = (f: FlowFilter) => f.stages.size + f.types.size + f.extras.size;
export const isFilterActive = (f: FlowFilter) => filterCount(f) > 0 || f.q.trim() !== '';

// '지금 볼 것'은 진행 중(게시 전·취소 아님) 작업만 센다 — 게시된 건은 이미 할 일이 아니다.
export function matchesExtra(t: FlowRow, key: ExtraFilter, today: string): boolean {
  if (isTaskExcluded(t) || t.postedAt) return false;
  if (key === 'late') return isTaskOverdue(t, today);
  if (key === 'today') return t.scheduledOn === today;
  return t.scheduledOn === null;
}
export function matchesSearch(t: FlowRow, q: string): boolean {
  const s = q.trim().toLowerCase().replace(/^@/, '');
  if (!s) return true;
  const hay = [t.influencerHandle, t.draftLabel, t.draftFirstLine, t.cancelledDraftTitle].filter((x): x is string => !!x).map((x) => x.toLowerCase());
  return hay.some((h) => h.includes(s));
}
export function matchesFlowFilter(t: FlowRow, f: FlowFilter, today: string): boolean {
  if (!matchesSearch(t, f.q)) return false;
  if (f.stages.size && !f.stages.has(stageOf(t))) return false;
  if (f.types.size && !f.types.has(t.type)) return false;
  if (f.extras.size && ![...f.extras].some((k) => matchesExtra(t, k, today))) return false;
  return true;
}
export function filterSummary(f: FlowFilter, shown: number, total: number): string {
  if (!isFilterActive(f)) return `전체 ${total}건`;
  const labels = [...f.stages].map((k) => FLOW_STAGE_LABEL[k])
    .concat([...f.types].map((k) => TASK_TYPE_LABEL[k]), [...f.extras].map((k) => EXTRA_FILTER_LABEL[k]));
  if (f.q.trim()) labels.push(`"${f.q.trim()}"`);
  return `${labels.join(' · ')} ${shown}건`;
}

// ── 정렬(R26): 기본 만든 순, 헤더 클릭 오름 → 내림 → 기본. 미정은 오름차순에서 맨 뒤. 취소는 단계 순에서 맨 뒤 ──
export type FlowSortKey = 'stage' | 'type' | 'influencer' | 'draft' | 'date' | 'cost';
export interface FlowSort { key: FlowSortKey | null; dir: 1 | -1 }
export const FLOW_SORT_LABEL: Record<FlowSortKey, string> = { stage: '단계', type: '유형', influencer: '인플루언서', draft: '원고', date: '게시 예정일', cost: '작업 비용' };
export function nextSort(cur: FlowSort, key: FlowSortKey): FlowSort {
  if (cur.key !== key) return { key, dir: 1 };
  if (cur.dir === 1) return { key, dir: -1 };
  return { key: null, dir: 1 };
}
const LAST = '￿';
const sortValue = (t: FlowRow, key: FlowSortKey): string | number => {
  switch (key) {
    case 'stage': return FLOW_STAGES.indexOf(stageOf(t));
    case 'type': return TASK_TYPES.indexOf(t.type);
    case 'influencer': return t.influencerHandle ? t.influencerHandle.toLowerCase() : LAST;
    case 'draft': { const d = draftCell(t).text; return d === '미정' || d === '—' ? LAST : d.toLowerCase(); }
    // dateCell이 보여주는 날짜와 같은 우선순위(취소일 > 게시일 > 예정일) — 표시된 날짜와 정렬 순서가 어긋나면 안 된다
    case 'date': return t.cancelledAt ?? t.postedAt ?? t.scheduledOn ?? LAST;
    case 'cost': return t.cost ? t.cost.amount : LAST;   // 미정은 0원이 아니라 '값 없음' — 다른 키와 같이 맨 뒤로
  }
};
export function sortFlowRows<T extends FlowRow>(rows: T[], sort: FlowSort): T[] {
  const byCreated = (a: T, b: T) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  if (!sort.key) return [...rows].sort(byCreated);
  const key = sort.key;
  return [...rows].sort((a, b) => {
    const x = sortValue(a, key), y = sortValue(b, key);
    // 미정(LAST)은 방향과 무관하게 맨 뒤 — 내림차순에서 미정이 맨 위로 올라오면 "가장 큰 값"처럼 읽힌다
    const ax = x === LAST, bx = y === LAST;
    if (ax !== bx) return ax ? 1 : -1;
    const c = x < y ? -1 : x > y ? 1 : 0;
    return c * sort.dir || byCreated(a, b);
  });
}

// 안 보임 딱지 문구 — '10/12 14:00부터 안 보임'(한국 시각). 패널의 본 게시물·링크 댓글이 같은 말을 쓴다(2026-10-12)
export function unseenLabel(iso: string): string {
  return `${kstMonthDay(iso)} ${kstDateTime(iso).slice(11)}부터 안 보임`;
}

// ── 칸 문구(R26·R27) ──
export function dateCell(t: FlowRow, today: string): { text: string; tone: 'late' | 'posted' | 'plain' | 'muted' | 'unseen' } {
  // 상태 꼬리표는 괄호로 — '10/9 목 (안 보임)'(koo 10-12). 취소·내림·안 보임이 같은 모양이다.
  if (t.cancelledAt) return { text: `${formatDateKo(t.cancelledAt)} (취소)`, tone: 'muted' };
  // 내림은 게시일 파랑과 구분되는 톤(muted)이되, 글자로도 적는다(koo 09-19 결정 3) — 정산 판단에 쓰이는
  // 정보라 색만으로 표시하면 처음 보는 사람은 놓친다(화면 규칙: 정보는 글자로).
  if (t.postedAt && t.removedAt) return { text: `${formatDateKo(t.postedAt)} (내림)`, tone: 'muted' };
  // 안 보임 = 본 게시물이 X에서 사라진 것이 확정됨(2026-10-12). 사람이 내림으로 정하기 전까지는 '확인할 일'이라 주황.
  if (t.postedAt && t.unseenSince) return { text: `${formatDateKo(t.postedAt)} (안 보임)`, tone: 'unseen' };
  if (t.postedAt) return { text: formatDateKo(t.postedAt), tone: 'posted' };
  if (!t.scheduledOn) return { text: '미정', tone: 'muted' };
  // 방문협찬은 게시 예정 시간이 있으면 붙인다(063) — 밀림(D+n) 판정은 날짜만 본다
  const when = formatDateTimeKo(t.scheduledOn, t.type === 'visit' ? t.scheduledTime : null);
  if (t.scheduledOn < today) return { text: `${when} · D+${daysBetweenDates(t.scheduledOn, today)}`, tone: 'late' };
  return { text: when, tone: 'plain' };
}
export const CANCEL_REASON_CHIPS: ReadonlyArray<{ value: CancelReason; label: string }> = [
  { value: 'declined', label: '🙅 거절' }, { value: 'no_response', label: '🔇 무응답' }, { value: 'other', label: '📝 기타' },
];   // 가안(§8) — 이모지는 koo 확정 뒤 여기 한 곳만 바꾼다
// 게시 내림 사유 빠른 고르기(koo 10-12) — 고르면 사유 칸에 그 글자가 들어간다(저장은 지금처럼 글자 그대로, 고쳐 써도 된다).
// 내림은 협의로도 이슈로도 일어난다(유지 의무 기간 없음) — 정산 화면이 이 사유를 보고 판단한다.
export const REMOVED_REASON_CHIPS: readonly string[] = ['협의 후 내림', '이슈로 내림', '인플 임의 삭제', '계정 잠금'];
export const cancelReasonLabel = (r: CancelReason | null) => CANCEL_REASON_CHIPS.find((c) => c.value === r)?.label ?? null;
export function draftCell(t: FlowRow): { text: string; muted: boolean; title: string } {
  if (t.cancelledAt) {
    const parts = [cancelReasonLabel(t.cancelReason), t.cancelNote.trim() || null, t.cancelledDraftTitle ? `원고 있었음: ${t.cancelledDraftTitle}` : null].filter((x): x is string => !!x);
    const text = parts.length ? parts.join(' · ') : '취소';
    return { text, muted: true, title: text };
  }
  if (t.type === 'rt') return { text: '—', muted: true, title: '' };
  // 기타 협찬(088)은 원고가 없다 — 이 칸에 '무엇을 했는지'를 보인다(시안 3-4)
  if (t.type === 'other') return t.otherKind ? { text: t.otherKind, muted: false, title: t.otherKind } : { text: '미정', muted: true, title: '' };
  if (t.draftId) { const text = t.draftFirstLine ?? t.draftLabel ?? '(내용 없음)'; return { text, muted: false, title: text }; }
  return { text: '미정', muted: true, title: '' };
}
// tone unconfirmed·missing(koo 11-23 시안 A ③) — 저장 안 된 값이 저장된 것처럼 보이지 않게 주황 딱지(chip)로 말한다.
//  · unconfirmed '확인 전': 인플은 정해졌고 프로필 단가가 보일 뿐, 이 작업 비용으로 저장되지 않았다
//  · missing '비용 미입력': 인플은 정해졌는데 프로필 단가도 없다
// 인플 미정·취소된 작업은 지금처럼 회색 '미정'.
export type CostCellTone = 'plain' | 'muted' | 'struck' | 'unconfirmed' | 'missing';
export function costCell(t: FlowRow, suggestion: TaskCost | null): { text: string; tone: CostCellTone; chip?: string; title?: string } {
  if (t.noCost) return { text: '비용 없음', tone: t.cancelledAt ? 'struck' : 'plain' };
  if (t.cost) return { text: formatAmount(t.cost.amount, t.cost.currency), tone: t.cancelledAt ? 'struck' : 'plain' };
  if (t.cancelledAt || !t.influencerHandle) return { text: '미정', tone: 'muted' };
  if (suggestion) return { text: formatAmount(suggestion.amount, suggestion.currency), tone: 'unconfirmed', chip: '확인 전', title: '프로필 단가예요. 아직 이 작업 비용으로 저장되지 않았어요' };
  return { text: '', tone: 'missing', chip: '비용 미입력', title: '금액이 아직 없어요. 눌러서 넣어 주세요' };
}

// 비용 [확인](R24·§4-3) — 확정은 '저장'이다(확정 전 값은 저장하지 않는다). 프로필 반영 질문은 differs·no-profile 때만.
export type CostConfirmScenario = 'empty' | 'same' | 'differs' | 'no-profile' | 'currency-mismatch';
export function costConfirmScenario({ profile, entered }: { profile: TaskCost | null; entered: TaskCost | null }): CostConfirmScenario {
  if (!entered) return 'empty';
  if (!profile) return 'no-profile';
  if (profile.currency !== entered.currency) return 'currency-mismatch';
  return profile.amount === entered.amount ? 'same' : 'differs';
}

// 비용을 확정한 뒤 "프로필에도 반영할까요?"를 물을지(설계 §8) — CostConfirmField.confirm()과 새 작업의 [만들기] 뒤가
// 같은 판정을 쓴다. 명부 밖(id 없음)·통화 불일치·같은 값이면 묻지 않는다.
export function profilePromptFor({ option, type, cost }: { option: InfluencerOption | undefined; type: TaskType; cost: TaskCost | null }):
  { scenario: 'differs' | 'no-profile'; profile: TaskCost | null } | null {
  // 기타 협찬은 프로필 단가가 없다(koo 11-06 결정 1) — 프로필에 반영할 칸 자체가 없어 묻지 않는다
  if (!cost || !option?.id || type === 'other') return null;
  const profile = suggestTaskCost(option.pricing, type);
  const scenario = costConfirmScenario({ profile, entered: cost });
  if (scenario === 'differs') return { scenario, profile };
  if (scenario === 'no-profile') {
    // 프로필에 이미 다른 유형 단가(=다른 통화)가 있으면 덮어쓰지 않는다 — 프로필 통화는 하나뿐이다(normalizeCurrency)
    if (option.pricing && normalizeCurrency(option.pricing) !== cost.currency) return null;
    return { scenario, profile: null };
  }
  return null;
}

// ── 하단 줄·카드(§3-2 하단 한 줄, §3-3) — 모집단은 취소 제외(R17) ──
// 화면에 유형을 나열하는 순서 — 주력인 발행 유형(투고·인용RT)이 먼저, 부수적인 RT·방문협찬이 뒤.
// TASK_TYPES(rt·quoteRt·post·visit)는 도메인 순서(단가 키 등)라 그대로 두고, 보이는 순서만 여기서 한 번 정한다:
// 하단 한 줄과 필터 드롭다운이 같은 순서를 써야 화면 안에서 유형 나열이 두 가지로 갈리지 않는다(시안 F도 이 순서).
export const DISPLAY_TYPE_ORDER: readonly TaskType[] = ['post', 'quoteRt', 'rt', 'visit', 'other'];
// X 작업 유형만 — '한 번에 만들기'(기타 협찬은 무엇을 했는지를 하나씩 적어야 해서 뺀다)와 인플 성과 페이지(X 성과가 없다)가 쓴다
export const X_TYPE_ORDER: readonly TaskType[] = DISPLAY_TYPE_ORDER.filter((t) => t !== 'other');
export function flowFooter(rows: FlowRow[], today: string, currency: ViewCurrency = 'KRW'): string {
  const live = rows.filter((t) => !isTaskExcluded(t));
  // 방문협찬은 방문 수로 센다 — 같은 방문의 연결 작업(089)은 게시물일 뿐이라 빼고, 게시물 수가 다르면 괄호로('방문협찬 1 (게시물 2)')
  const types = DISPLAY_TYPE_ORDER.filter((k) => live.some((t) => t.type === k)).map((k) => {
    const all = live.filter((t) => t.type === k).length;
    if (k !== 'visit') return `${TASK_TYPE_LABEL[k]} ${all}`;
    const visits = live.filter((t) => t.type === k && !t.sameVisitOf).length;
    return visits === all ? `${TASK_TYPE_LABEL[k]} ${all}` : `${TASK_TYPE_LABEL[k]} ${visits} (게시물 ${all})`;
  });
  const cost = sumMoney(live.flatMap((t) => (t.cost ? [t.cost] : [])));
  const posted = live.filter((t) => t.postedAt).length;
  const late = live.filter((t) => isTaskOverdue(t, today)).length;
  const removed = live.filter((t) => t.removedAt).length;   // koo 09-19 결정 3 — 밀림과 같은 방식, 0이면 생략
  const unseen = live.filter((t) => !t.removedAt && t.unseenSince).length;   // 안 보임(내림으로 정하기 전) — 같은 방식(2026-10-12)
  // M3 — 카드의 '계획'은 작업 비용 + 인플별 추가 비용인데 이 줄은 작업 비용만이다. 라벨이 같으면 두 숫자가
  // 다른 걸 두고 왜 다르냐는 질문이 나온다(FlowCards.tsx 상단 주석 참조).
  const kc = formatMoneyIn(cost, currency);   // 원화 환산 총액이 앞, 통화 내역은 괄호(koo 10-07)
  const costText = `${kc.approx ? '≈' : ''}${kc.total}${kc.breakdown ? ` (${kc.breakdown})` : ''}`;
  return [...types, `작업 비용 ${costText}`, `게시 ${posted} / ${live.length}`,
          ...(late ? [`밀림 ${late}`] : []), ...(unseen ? [`안 보임 ${unseen}`] : []), ...(removed ? [`내림 ${removed}`] : [])].join(', ');   // 나열은 쉼표(koo 11-09)
}
export interface FlowStats {
  planned: number; posted: number;
  // 스냅샷이 하나도 없으면 null(0으로 위장하지 않는다 — summarizeTaskPerf·SummaryCards와 같은 규칙,
  // campaignJudgment.ts:93 주석). 값이 하나라도 있으면 그것만 더한다(개별 항목의 null은 빼고).
  perf: { views: number | null; likes: number | null; bookmarks: number | null; withPerf: number; noLink: number };
  spent: MoneyByCurrency; plannedCost: MoneyByCurrency;
  // koo 09-22 — 조회가 없거나(null·0) 못 구하면 null(0으로 위장하지 않는다, 위 perf와 같은 규칙).
  cpvKrw: number | null;        // 소진 비용(원화 환산, JPY_TO_KRW) ÷ 조회수 — "1조회 얻는 데 든 돈"
  likeRate: number | null;      // 좋아요 ÷ 조회수(비율, formatPct가 %로 그린다)
  bookmarkRate: number | null;  // 북마크 ÷ 조회수(비율, formatPct가 %로 그린다)
}
export function flowStats(rows: FlowRow[]): FlowStats {
  const live = rows.filter((t) => !isTaskExcluded(t));
  const posted = live.filter((t) => t.postedAt);
  const withPerf = posted.filter((t) => t.perf);
  const perf: { views: number | null; likes: number | null; bookmarks: number | null } = { views: null, likes: null, bookmarks: null };
  const add = (k: 'views' | 'likes' | 'bookmarks', v: number | null | undefined) => { if (v != null) perf[k] = (perf[k] ?? 0) + v; };
  for (const t of withPerf) {
    add('views', t.perf?.views); add('likes', t.perf?.likes); add('bookmarks', t.perf?.bookmarks);
  }
  const spent = sumMoney(posted.flatMap((t) => (t.cost ? [t.cost] : [])));
  return {
    planned: live.length, posted: posted.length,
    perf: { ...perf, withPerf: withPerf.length, noLink: posted.length - withPerf.length },
    spent, plannedCost: sumMoney(live.flatMap((t) => (t.cost ? [t.cost] : []))),
    cpvKrw: perf.views ? toKrw(spent).krw / perf.views : null,
    likeRate: rate(perf.likes, perf.views),
    bookmarkRate: rate(perf.bookmarks, perf.views),
  };
}

// 작업 표 성과 3열의 괄호 값(koo 09-22) — 그 작업 하나만의 CPV·좋아요율·북마크율. flowStats의 캠페인 합산과
// 같은 정의(비용은 원화 환산 ÷ 조회, 비율은 조회 대비)지만 분모·분자가 그 작업 것만이라 별도 함수로 둔다.
// 같은 방문의 게시물(089, koo 11-09 결정 1): share가 있으면 원래 작업 비용 ÷ 게시물 수 N을 이 게시물의 비용으로 본다 —
// 원래 작업·연결 작업 모두 같은 몫이라 첫 게시물이 비용을 다 떠안지 않는다(sameVisit.sameVisitGroups가 share를 만든다).
export function taskPerfExtra(t: FlowRow, share: { cost: TaskCost; n: number } | null = null): { cpvKrw: number | null; likeRate: number | null; bookmarkRate: number | null } {
  const views = t.perf?.views ?? null;
  const costKrw = share ? toKrw(sumMoney([share.cost])).krw / share.n : t.cost ? toKrw(sumMoney([t.cost])).krw : null;
  return {
    cpvKrw: views && costKrw !== null ? costKrw / views : null,
    likeRate: rate(t.perf?.likes ?? null, views),
    bookmarkRate: rate(t.perf?.bookmarks ?? null, views),
  };
}
// 정산 대기 = 정산 후보인데 활성 요청이 없는 것. 우리가 취소했거나 그쪽이 취소한 요청은 후보로 돌아온다(§3-1 정산 정의).
// 다른 곳에서 정산함(061)은 isSettlementCandidate가 이미 뺀다. 패널의 [다른 곳에서 정산함] 입구도 이 판정을 쓴다 —
// 대기 수에 잡히는 작업에만 입구가 보여야 라벨과 값이 맞는다(UX 원칙 4).
export const isSettleWaiting = (t: FlowRow): boolean =>
  isSettlementCandidate(t) && (!t.settlement || t.settlement.status === 'cancelled' || t.settlement.externalStatus === 'cancelled');
export const settleWaitCount = (rows: FlowRow[]) => rows.filter(isSettleWaiting).length;

// 인플루언서 교체 버튼 활성 조건(Task 10, ··· 메뉴·패널 [바꾸기] 공용) — 서버 가드(influencerChangeGuard의
// REPLACE_AFTER_VISIT_MESSAGE와 같은 조건)를 화면에서 먼저 판정해 비활성 문구로 보여준다(거짓 어포던스 금지).
// null = 바꿀 수 있음. 두 자리(행 메뉴·패널)가 각자 판정하면 한쪽만 조건을 놓쳐 라벨-값이 어긋날 수 있어 하나로 묶는다.
export function replaceDisabledReason(t: FlowRow, today: string): string | null {
  if (!t.influencerHandle) return '배정부터 해요';
  if (t.sameVisitOf) return '추가 게시물이라 바꿀 수 없어요';   // 089 — 서버 sameVisitPatchError·교체 라우트와 같은 조건
  if (t.type === 'visit' && t.visitOn !== null && t.visitOn < today) return '방문한 인플루언서가 게시해야 해요';
  return null;
}

// 해제 확인 문구(koo 09-19 결정 2) — 실제로 일어날 일만 말한다. 서버(clearOldInfluencerTraces·
// PATCH 라우트)가 하는 일과 정확히 맞춘다: RT는 옛 증빙을 조건 없이 지우고, 전달된 원고는 사용
// 확정으로 되돌린다. 비용은 작업의 값이라 그대로 남는다 — 문구에 넣지 않는다(브리프 결정 3).
// 방문협찬의 협찬 동의서(063)는 해제해도 남는다(koo 09-29) — 있으면 남는다고 말한다(지워질까 걱정하지 않게).
export function detachConfirmMessage(t: Pick<FlowRow, 'type' | 'proof' | 'draftStatus'> & { agreement?: FlowRow['agreement'] }): string {
  const lines = ['인플루언서를 미정으로 되돌려요.'];
  if (t.type === 'rt' && t.proof) lines.push('올려둔 RT 증빙도 지워져요.');
  if (t.type === 'visit' && t.agreement) lines.push('올려둔 협찬 동의서는 그대로 남아요.');
  if (t.draftStatus === 'delivered') lines.push("원고 상태는 '전달됨'에서 '사용 확정'으로 돌아가요.");
  return lines.join('\n');
}

export function restoreMessage(r: 'reattached' | 'taken' | 'gone' | 'none'): string {
  return r === 'reattached' ? '되돌렸어요 — 원고도 다시 붙었어요'
    : r === 'taken' ? '되돌렸어요 — 원고는 그 사이 다른 작업에 붙어 있어요'
    : r === 'gone' ? '되돌렸어요 — 원고는 삭제돼 붙이지 못했어요'
    : '되돌렸어요';
}

// 패널 칸 순서(§4-2, koo 09-18). 안내 메시지(092, koo 12-16)는 전 유형, 메모 바로 위 — 만든 작업에만 있다(새 작업 폼은 뺀다)
export type PanelField = 'influencer' | 'otherKind' | 'cost' | 'draft' | 'target' | 'scheduled' | 'dates' | 'message' | 'note';
export const PANEL_FIELD_ORDER: Record<TaskType, PanelField[]> = {
  post: ['influencer', 'cost', 'draft', 'scheduled', 'message', 'note'],
  quoteRt: ['influencer', 'cost', 'draft', 'target', 'scheduled', 'message', 'note'],
  rt: ['influencer', 'cost', 'target', 'scheduled', 'message', 'note'],
  visit: ['influencer', 'dates', 'cost', 'draft', 'message', 'note'],
  // 기타 협찬 — 원고·대상 없음. '무엇을 했는지'(other_kind)가 원고 자리를 대신한다
  other: ['influencer', 'otherKind', 'cost', 'scheduled', 'message', 'note'],
};
