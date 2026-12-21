// 정산 저장소(스펙 2026-08-28 §2·§5) — 후보는 계산, 요청은 스냅샷, 설정은 버전 행. 계산은 전부 settlementCalc에 위임.
import postgres from 'postgres';
import { kstToday } from './datetime.ts';
import { isUuidLike } from './uuid.ts';
import { parseTaskCost, sameTaskCost, type TaskCost } from './campaignCost.ts';
import type { Currency } from './influencerPricing.ts';
import type { PaymentFee } from './influencerPayment.ts';
import type { TaskType, CampaignKind } from './campaignJudgment.ts';
import { isDateOnlyString, SETTLED_ELSEWHERE_TEXT } from './campaignJudgment.ts';
import { JPY_TO_KRW } from './clientBudget.ts';   // 다른 곳에서 정산한 작업의 원화 환산(예산과 같은 1엔=10원)   // 'YYYY-MM-DD' + 실제 달력일 검증(캠페인 라우트 가드)
import { taskPaymentMethod, type PaymentMethod } from './influencerPayment.ts';
import { insertAutoLog, overwriteRosterFromCorrectionInTx, type PaymentLogPayload } from './influencerStore.ts';
import { SETTLEMENT_DEFAULTS, sanitizeSettlementSettings, categoryBySendAs, type SettlementSettings } from './settlementSettings.ts';
import { computeCandidate, effectiveIssues, toMethodSnapshot, NO_CLIENT_TEXT, NO_INFLUENCER_TEXT, type SettlementCandidate, type PaymentMethodSnapshot } from './settlementCalc.ts';
import { mergePaymentMethodCorrection, type PaymentInfoCorrection, type RosterSkipReason } from './settlementPaymentCorrection.ts';
import { taskProofOf, type TaskProof } from './taskProofGuard.ts';
import { needsPartnerConfirm, taskPaidMismatch, type DiffAckKind } from './settlementDisplay.ts';
import { isRevisionV2 } from './settlementRevisionFlag.ts';
import { exportIncludesTestFixtures, TEST_FIXTURE_HANDLE_PG } from './settlementTestFixture.ts';
import { effectiveIssues as gateIssues, type ReadinessIssue } from './settlementCalc.ts';   // 순수 모듈(campaignTaskStore는 type import만) — 화면 배지와 같은 차액 판정
import type { SettlementBadgeStatus, ExternalStatus } from './campaignTaskStore.ts';
import { insertTaskChange, costOf, attachPeerRatios } from './campaignTaskStore.ts';   // 이 파일은 이미 campaignTaskStore 값을 재수출한다(순환 없음)
import type { Cursor, ExportRow, StatusUpdate } from './settlementExternal.ts';   // 타입만이라 순환 무해
import { MAPPED_CLIENT_IDS, resolveClinicId, type MarketingCostSource } from './marketingCostExport.ts';   // 순수 모듈 — 순환 없음
import { settlementRequestNote } from './sameVisit.ts';   // 순수 모듈

const asJson = (v: object): postgres.JSONValue => v as unknown as postgres.JSONValue;

// ── 설정(§2-2) ──
export async function getSettlementSettings(sql: postgres.Sql): Promise<SettlementSettings> {
  const rows = await sql<Array<{ settings: unknown }>>`
    select settings from settlement_setting_version order by created_at desc, id desc limit 1`;
  if (!rows.length) return SETTLEMENT_DEFAULTS;
  const s = sanitizeSettlementSettings(rows[0].settings);
  return typeof s === 'string' ? SETTLEMENT_DEFAULTS : s;   // 깨진 행이면 기본값으로 — 화면이 멈추지 않게
}
export async function saveSettlementSettings(sql: postgres.Sql, s: SettlementSettings, memberId: string | null): Promise<void> {
  await sql`insert into settlement_setting_version (settings, member_id) values (${sql.json(asJson(s))}, ${memberId})`;
}
export interface SettlementVersionRow { id: string; memberName: string | null; createdAt: string }
export async function listSettlementVersions(sql: postgres.Sql, limit = 5): Promise<SettlementVersionRow[]> {
  const rows = await sql<Array<{ id: string; created_at: Date; member_name: string | null }>>`
    select v.id, v.created_at, m.name as member_name
      from settlement_setting_version v left join member m on m.id = v.member_id
     order by v.created_at desc, v.id desc limit ${limit}`;
  return rows.map((r) => ({ id: r.id, memberName: r.member_name, createdAt: new Date(r.created_at).toISOString() }));
}

// ── 후보(§2-4) ──
// 요청자가 마지막에 고른 인용RT 분류 — 취소된 것도 "고른 값"이므로 status 무관
export async function lastQuoteRtCategory(sql: postgres.Sql, requesterMemberId: string | null): Promise<string | null> {
  if (!requesterMemberId || !isUuidLike(requesterMemberId)) return null;
  const rows = await sql<Array<{ category: string }>>`
    select category from payment_request
     where requester_member_id = ${requesterMemberId} and task_type = 'quoteRt'
     order by created_at desc, id desc limit 1`;
  return rows.length ? rows[0].category : null;
}

export type CandRow = {
  id: string; type: TaskType; influencer_handle: string; cost: unknown; post_url: string | null; target_tweet_url: string | null;
  target_post_url: string | null; posted_at: string; removed_at: string | null; removed_reason: string; draft_label: string | null;
  campaign_id: string; campaign_name: string; kind: CampaignKind | null; client_id: string | null; client_name: string | null;
  influencer_id: string | null; payment_methods: unknown; proof: unknown; payment_method_id: string | null;
  other_kind: string; done_note: string;   // 기타 협찬(088)만 — 품목·목적 문구와 링크 없는 완료의 요청 메모
  task_note: string | null;   // 작업 메모 — 정산 화면 표시에만(koo 12-21). 요청 스냅샷·정산팀 내보내기에는 넣지 않는다
  has_agreement: boolean;   // 협찬 동의서 유무만(063) — 파일 정보는 읽지 않는다(정산 쪽으로 가지 않는다, koo 결정 5)
  campaign_starts_on: string; campaign_ends_on: string;   // 요청 스냅샷용 캠페인 기간(054)
  unseen_on: string | null;   // 본 게시물이 X에서 안 보이기 시작한 날(서울) — 경고 판정에만(2026-10-12)
  // 자동 전송(071, 스펙 2026-10-12) — 판정·표시에만. 요청 스냅샷에는 들어가지 않는다
  posted_confirmed_at: Date | null; settle_hold_at: Date | null; settle_hold_by_name: string | null; settle_hold_reason: string | null;
  auto_requester_id: string | null; auto_requester_name: string | null;   // 작업 만든 사람 → 없으면 캠페인 만든 사람
  last_cancel_at: Date | null; last_cancel_by_name: string | null; last_cancel_reason: string | null;   // 가장 최근 취소된 요청(활성 요청이 없을 때만 의미)
};
// 후보 조건은 campaignJudgment.isSettlementCandidate와 같은 정의 — 스토어 테스트가 대조한다
const CANDIDATE_BASE = (sql: postgres.Sql) => sql`
  select t.id, t.type, t.influencer_handle, t.cost, t.post_url, t.target_tweet_url, tg.post_url as target_post_url,
         to_char(t.posted_at, 'YYYY-MM-DD') as posted_at, to_char(t.removed_at, 'YYYY-MM-DD') as removed_at, t.removed_reason,
         coalesce(d.title, d.ko_title) as draft_label, t.proof, t.payment_method_id, (t.agreement is not null) as has_agreement,
         t.other_kind, t.done_note, t.note as task_note,
         c.id as campaign_id, c.name as campaign_name, c.kind, c.client_id, c.client_name,
         to_char(c.starts_on, 'YYYY-MM-DD') as campaign_starts_on, to_char(c.ends_on, 'YYYY-MM-DD') as campaign_ends_on,
         i.id as influencer_id, i.payment_methods,
         (select to_char(min(tp.unavailable_at) at time zone 'Asia/Seoul', 'YYYY-MM-DD') from tracked_post tp
           where tp.task_id = t.id and t.post_url ~ ('/status/' || tp.tweet_id || '([/?#]|$)')
             and tp.missing_since is not null) as unseen_on,   -- 새 규칙(두 번 확인)으로 확정된 것만 — 옛 한 번짜리 기록은 뺀다(캠페인 화면과 같다)
         t.posted_confirmed_at, t.settle_hold_at, t.settle_hold_by_name, t.settle_hold_reason,
         coalesce(tm.id, cm.id) as auto_requester_id, coalesce(tm.name, cm.name) as auto_requester_name,
         lc.cancelled_at as last_cancel_at, lc.cancelled_by_name as last_cancel_by_name, lc.cancel_reason as last_cancel_reason
    from campaign_task t
    join campaign c on c.id = t.campaign_id
    left join campaign_task tg on tg.id = t.target_task_id
    left join draft d on d.id = t.draft_id
    left join influencer i on lower(i.handle) = lower(t.influencer_handle)
    left join member tm on tm.id = t.created_by
    left join member cm on cm.id = c.created_by
    left join lateral (select r.cancelled_at, r.cancelled_by_name, r.cancel_reason from payment_request r
                        where r.task_id = t.id and r.status = 'cancelled' order by r.cancelled_at desc nulls last limit 1) lc on true
   where t.cancelled_at is null and t.settled_elsewhere_at is null
     and t.posted_at is not null and t.cost is not null and t.influencer_handle is not null
     and not coalesce((to_jsonb(t)->>'no_cost')::boolean, false)`;
// 검토 대기 목록용 — 활성 요청이 있는 작업은 뺀다. 제자리 수정(reviseRequest)은 활성 요청의 작업을 다시 계산해야 하므로 CANDIDATE_BASE를 쓴다.
export const CANDIDATE_SQL = (sql: postgres.Sql) => sql`${CANDIDATE_BASE(sql)}
     and not exists (select 1 from payment_request r where r.task_id = t.id and r.status = 'requested')`;

export async function listCandidates(
  sql: postgres.Sql, settings: SettlementSettings, requesterMemberId: string | null, today: string = kstToday(),
): Promise<SettlementCandidate[]> {
  const [rows, lastQ] = await Promise.all([
    sql<CandRow[]>`${CANDIDATE_SQL(sql)} order by t.posted_at asc, t.created_at asc, t.id asc`,
    lastQuoteRtCategory(sql, requesterMemberId),
  ]);
  const out: SettlementCandidate[] = [];
  for (const r of rows) {
    const cost = parseTaskCost(r.cost ?? null);
    if (!cost.ok || cost.value === null) continue;   // jsonb 모양 보증 없음 — 검증 통과분만(campaignTaskStore.costOf 태도). null은 CANDIDATE_SQL이 이미 걸러내지만 타입상 좁혀 둔다
    out.push(rowToCandidate(r, cost.value, settings, lastQ, today));
  }
  return out;
}
export function rowToCandidate(r: CandRow, cost: TaskCost, settings: SettlementSettings, lastQ: string | null, today: string): SettlementCandidate {
  const methods = Array.isArray(r.payment_methods) ? (r.payment_methods as PaymentMethod[]) : [];
  return computeCandidate({
    task: { id: r.id, type: r.type, influencerHandle: r.influencer_handle, cost, postUrl: r.post_url, targetTweetUrl: r.target_tweet_url, targetPostUrl: r.target_post_url, postedAt: r.posted_at, removedAt: r.removed_at, removedReason: r.removed_reason, draftLabel: r.draft_label, proof: taskProofOf(r.proof), hasAgreement: r.has_agreement, unseenOn: r.unseen_on, otherKind: r.other_kind ?? '', doneNote: r.done_note ?? '' },
    campaign: { id: r.campaign_id, name: r.campaign_name, kind: r.kind, clientId: r.client_id, clientName: r.client_name ?? '기타' },
    // 작업이 고른 수단(060, 설계 §8-2) — 없거나 지워졌으면 기본. 생성·제자리 수정(reviseRequest)·expected 대조가 전부 이 한 줄을 지난다.
    influencer: { inRoster: r.influencer_id !== null, method: r.influencer_id ? taskPaymentMethod(methods, r.payment_method_id) : null },
    settings, lastQuoteRtCategory: lastQ, today,
  });
}

// ── 요청(§2-1·§5) ──
export type RequestStatus = SettlementBadgeStatus;
export interface PaymentRequestRow {
  id: string; taskId: string | null; campaignId: string | null; campaignName: string; clientId: string; clientName: string;
  influencerHandle: string; taskType: TaskType; category: string; categoryDefault: string | null; itemText: string; purposeText: string;
  amountKrw: number; costCurrency: Currency; payoutCurrency: Currency; rateKrwPerJpy: number; amountNet: number;
  fee: PaymentFee | null; feeAmount: number; amountGross: number; grossKrw: number; deadlineOn: string; referenceUrl: string | null; proof: TaskProof | null;
  paymentMethod: PaymentMethodSnapshot; requesterMemberId: string | null; requesterName: string;
  status: RequestStatus; cancelledAt: string | null; cancelledByName: string | null; cancelReason: string | null;
  sentAt: string | null; externalId: string | null; note: string; createdAt: string; updatedAt: string;
  externalStatus: ExternalStatus | null; paidAmountKrw: number | null; paidAt: string | null; externalNote: string | null;
  externalUpdatedAt: string | null; influencerId: string; categoryOptionId: string;
  diffAckAt: string | null; diffAckByName: string | null;
  externalOperatorId: string | null; externalOperatorName: string | null;   // 그쪽이 마지막 상태와 함께 보낸 처리 담당자(047). 자동 전이면 null
  revision: number; revisedAt: string | null;   // 제자리 수정 횟수·마지막 수정 시각(048). 0·null = 한 번도 안 고침
  paidAmountUsd: number | null;   // PayPal 지급의 달러 실지급액(050, 그쪽 09-09). 표시·되비침용, 차액 판정은 원화
  paidAmountJpy: number | null;   // 계좌(일본)·PayPay 지급의 엔화 실지급액(051). 한 요청에 외화는 하나
  // 정산팀이 paid에 보낸 적용 환율(066, 10-07): 외화 1단위당 원화·공시 기준일(YYYY-MM-DD)·출처. 기록·표시용, 판정에 쓰지 않는다
  paidRateKrwPerUnit: number | null; paidRateDate: string | null; paidRateSource: string | null;
  // 캠페인 기간·게시일 스냅샷(054, koo 09-14) — 그쪽 API의 campaign.starts_on/ends_on·posted_on/confirmed_on. 단가·수단과 같은 '요청 시점 값 고정'.
  // null은 백필 전 옛 요청(캠페인·작업이 지워진 경우)뿐 — 새 요청은 항상 채워진다(게시일 없는 작업은 후보가 못 된다).
  campaignStartsOn: string | null; campaignEndsOn: string | null; postedOn: string | null;
  // 정산 쪽이 마지막으로 보낸 수취 정보 정정(056, 그쪽 09-21 요청). null = 없음. 제자리 수정이 결제 수단을 명부에서 다시 스냅샷하면 null로 돌아간다.
  paymentMethodCorrection: PaymentMethodCorrectionMark | null;
  // 065(스펙 2026-10-07) — 판정 입력은 '지금 작업 금액'. 스냅샷이 아니라 매번 작업 행에서 읽는다(작업이 지워졌거나 비면 null).
  // 정산팀 내보내기(toExternalItem)는 칸을 하나씩 골라 만들므로 이 칸들은 밖으로 나가지 않는다.
  taskCost: TaskCost | null;
  diffAckKind: DiffAckKind | null; diffAckReason: string | null; diffAckTaskCost: TaskCost | null;
  peerRatio?: number | null;   // 달러 지급 판정용 — 같은 날 다른 건 비율 중앙값(listRequests·reconcile 반환이 채움). 없으면 고정 범위
  diffAckBeforeCost: TaskCost | null;   // '맞춤' 처리 때 바꾸기 전 작업 금액(task_change.before) — 처리 기록 문장용
  // 자동 전송(071, 스펙 2026-10-12) — 우리 화면에만. 정산팀 내보내기(toExternalItem)는 칸을 골라 만들어 밖으로 안 나간다
  createdVia: 'manual' | 'auto';
  removalAckAt: string | null; removalAckByName: string | null;   // 보낸 뒤 내려감 [그대로 두기]
  // 지금 작업 상태(스냅샷 아님) — 보낸 뒤 글이 내려가거나 안 보이면 요청 내역이 알린다
  taskRemovedAt: string | null; taskRemovedReason: string; taskUnseenOn: string | null;
  sentRemovedOn: string | null; sentUnseenOn: string | null;   // 보낼 때 이미 있던 내림·안 보임(사람이 보고 보낸 것) — 이것과 다를 때만 알린다
  // 지금 작업 메모(스냅샷 아님, koo 12-21) — 우리 정산 화면에만. toExternalItem은 칸을 골라 만들어 정산팀에 안 나간다
  taskNote: string;
}
export interface PaymentMethodCorrectionMark { correctionId: string; at: string; byId: string; byName: string; reason: string }
export interface CreateItemInput {
  taskId: string; category: string; deadlineOn: string; referenceUrl: string | null;
  expected: { amountGross: number; payoutCurrency: Currency; paymentMethodId: string };
}
export class SettlementCreateError extends Error {
  constructor(public failures: Array<{ taskId: string; reason: string }>) { super('settlement-create-failed'); this.name = 'SettlementCreateError'; }
}

type RRow = {
  id: string; task_id: string | null; campaign_id: string | null; campaign_name: string; client_id: string; client_name: string;
  influencer_handle: string; task_type: TaskType; category: string; category_default: string | null; item_text: string; purpose_text: string;
  amount_krw: number; cost_currency: Currency; payout_currency: Currency; rate_krw_per_jpy: number; amount_net: number;
  fee: PaymentFee | null; fee_amount: number; amount_gross: number; gross_krw: string | number; deadline_on: string; reference_url: string | null; proof: unknown;
  payment_method: PaymentMethodSnapshot; requester_member_id: string | null; requester_name: string;
  status: RequestStatus; cancelled_at: Date | null; cancelled_by_name: string | null; cancel_reason: string | null;
  sent_at: Date | null; external_id: string | null; note: string; created_at: Date; updated_at: Date;
  external_status: ExternalStatus | null; paid_amount_krw: number | null; paid_at: Date | null; external_note: string | null;
  external_updated_at: Date | null; influencer_id: string; category_option_id: string;
  diff_ack_at: Date | null; diff_ack_by_name: string | null;
  external_operator_id: string | null; external_operator_name: string | null;
  revision: number; revised_at: Date | null; paid_amount_usd: string | number | null; paid_amount_jpy: string | number | null;
  paid_rate_krw_per_unit: string | number | null; paid_rate_date: string | null; paid_rate_source: string | null;
  campaign_starts_on: string | null; campaign_ends_on: string | null; task_posted_on: string | null;
  payment_method_correction: unknown;
  diff_ack_kind: DiffAckKind | null; diff_ack_reason: string | null; diff_ack_task_cost: unknown;
  task_cost: unknown; diff_ack_before_cost: unknown;
  created_via: 'manual' | 'auto'; removal_ack_at: Date | null; removal_ack_by_name: string | null;
  task_removed_at: string | null; task_removed_reason: string | null; task_unseen_on: string | null;
  sent_removed_on: string | null; sent_unseen_on: string | null;
  task_note: string | null;
};
const R_SELECT = (sql: postgres.Sql) => sql`
  select id, task_id, campaign_id, campaign_name, client_id, client_name, influencer_handle, task_type, category, category_default,
         item_text, purpose_text, amount_krw, cost_currency, payout_currency, rate_krw_per_jpy, amount_net, fee, fee_amount, amount_gross, gross_krw,
         to_char(deadline_on, 'YYYY-MM-DD') as deadline_on, reference_url, proof, payment_method, requester_member_id, requester_name,
         status, cancelled_at, cancelled_by_name, cancel_reason, sent_at, external_id, note, created_at, updated_at,
         external_status, paid_amount_krw, paid_at, external_note, external_updated_at, influencer_id, category_option_id,
         diff_ack_at, diff_ack_by_name, external_operator_id, external_operator_name, revision, revised_at, paid_amount_usd, paid_amount_jpy,
         paid_rate_krw_per_unit, to_char(paid_rate_date, 'YYYY-MM-DD') as paid_rate_date, paid_rate_source,
         to_char(campaign_starts_on, 'YYYY-MM-DD') as campaign_starts_on, to_char(campaign_ends_on, 'YYYY-MM-DD') as campaign_ends_on, to_char(task_posted_on, 'YYYY-MM-DD') as task_posted_on,
         payment_method_correction, diff_ack_kind, diff_ack_reason, diff_ack_task_cost,
         (select t.cost from campaign_task t where t.id = payment_request.task_id) as task_cost,
         case when diff_ack_kind = 'matched' then
           (select c.before from task_change c where c.request_id = payment_request.id and c.source = 'settlement'
             order by c.created_at desc limit 1) end as diff_ack_before_cost,
         created_via, removal_ack_at, removal_ack_by_name,
         to_char(sent_removed_on, 'YYYY-MM-DD') as sent_removed_on, to_char(sent_unseen_on, 'YYYY-MM-DD') as sent_unseen_on,
         (select to_char(t.removed_at, 'YYYY-MM-DD') from campaign_task t where t.id = payment_request.task_id) as task_removed_at,
         (select t.removed_reason from campaign_task t where t.id = payment_request.task_id) as task_removed_reason,
         (select to_char(min(tp.unavailable_at) at time zone 'Asia/Seoul', 'YYYY-MM-DD') from campaign_task t join tracked_post tp on tp.task_id = t.id
           where t.id = payment_request.task_id and t.post_url ~ ('/status/' || tp.tweet_id || '([/?#]|$)') and tp.missing_since is not null) as task_unseen_on,
         (select t.note from campaign_task t where t.id = payment_request.task_id) as task_note
    from payment_request`;
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
// jsonb { correction_id, at, by_id, by_name, reason } → 화면 모양. 모양이 어긋난 값은 "없음"으로 읽는다(표식일 뿐, 이력 원본은 payment_request_payment_correction).
function correctionMarkOf(v: unknown): PaymentMethodCorrectionMark | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.correction_id !== 'string' || typeof o.at !== 'string' || typeof o.by_name !== 'string') return null;
  return { correctionId: o.correction_id, at: o.at, byId: typeof o.by_id === 'string' ? o.by_id : '', byName: o.by_name, reason: typeof o.reason === 'string' ? o.reason : '' };
}
const toRequest = (r: RRow): PaymentRequestRow => ({
  id: r.id, taskId: r.task_id, campaignId: r.campaign_id, campaignName: r.campaign_name, clientId: r.client_id, clientName: r.client_name,
  influencerHandle: r.influencer_handle, taskType: r.task_type, category: r.category, categoryDefault: r.category_default, itemText: r.item_text, purposeText: r.purpose_text,
  amountKrw: r.amount_krw, costCurrency: r.cost_currency, payoutCurrency: r.payout_currency, rateKrwPerJpy: r.rate_krw_per_jpy, amountNet: r.amount_net,
  fee: r.fee, feeAmount: r.fee_amount, amountGross: r.amount_gross, grossKrw: Number(r.gross_krw), deadlineOn: r.deadline_on, referenceUrl: r.reference_url, proof: taskProofOf(r.proof),
  paymentMethod: r.payment_method, requesterMemberId: r.requester_member_id, requesterName: r.requester_name,
  status: r.status, cancelledAt: iso(r.cancelled_at), cancelledByName: r.cancelled_by_name, cancelReason: r.cancel_reason,
  sentAt: iso(r.sent_at), externalId: r.external_id, note: r.note, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  externalStatus: r.external_status, paidAmountKrw: r.paid_amount_krw, paidAt: iso(r.paid_at), externalNote: r.external_note,
  externalUpdatedAt: iso(r.external_updated_at), influencerId: r.influencer_id, categoryOptionId: r.category_option_id,
  diffAckAt: iso(r.diff_ack_at), diffAckByName: r.diff_ack_by_name,
  externalOperatorId: r.external_operator_id, externalOperatorName: r.external_operator_name,
  revision: r.revision, revisedAt: iso(r.revised_at),
  paidAmountUsd: r.paid_amount_usd === null ? null : Number(r.paid_amount_usd),
  paidAmountJpy: r.paid_amount_jpy === null ? null : Number(r.paid_amount_jpy),
  paidRateKrwPerUnit: r.paid_rate_krw_per_unit === null ? null : Number(r.paid_rate_krw_per_unit),
  paidRateDate: r.paid_rate_date, paidRateSource: r.paid_rate_source,
  campaignStartsOn: r.campaign_starts_on, campaignEndsOn: r.campaign_ends_on, postedOn: r.task_posted_on,
  paymentMethodCorrection: correctionMarkOf(r.payment_method_correction),
  taskCost: costOf(r.task_cost),
  diffAckKind: r.diff_ack_kind, diffAckReason: r.diff_ack_reason, diffAckTaskCost: costOf(r.diff_ack_task_cost),
  diffAckBeforeCost: costOf(r.diff_ack_before_cost),
  createdVia: r.created_via, removalAckAt: iso(r.removal_ack_at), removalAckByName: r.removal_ack_by_name,
  taskRemovedAt: r.task_removed_at, taskRemovedReason: r.task_removed_reason ?? '', taskUnseenOn: r.task_unseen_on,
  sentRemovedOn: r.sent_removed_on, sentUnseenOn: r.sent_unseen_on,
  taskNote: (r.task_note ?? '').trim(),
});

// 요청 한 건 insert + 인플 활동 기록 — 사람이 고른 일괄 생성(createRequests)과 자동 전송(sendTask)이 같은 길을 지난다.
// 호출자가 검증(후보·막힘·분류)을 끝낸 뒤 트랜잭션 안에서 부른다. 요청자 멤버가 없으면(자동 전송·만든 사람 탈퇴) id는 null, 이름만.
export async function insertRequestInTx(tx: postgres.Sql, i: {
  cand: SettlementCandidate; r: CandRow; catId: string; category: string; deadlineOn: string; referenceUrl: string | null;
  requester: { id: string | null; name: string }; via: 'manual' | 'auto';
}): Promise<PaymentRequestRow> {
  const { cand, r } = i;
  const m = cand.money!; const pm = cand.method!;
  // 같은 방문 묶음 가격(089, koo 결정 A 11-10) — 게시물 2 이후의 링크를 note에 적는다(새 키 없이). 취소 제외, 화면 꼬리표 순서.
  // 요청 시점 값이다 — 나중에 게시물이 올라와도 이 요청의 note는 바뀌지 않는다(제자리 수정도 note를 다시 계산하지 않는다).
  const linked = await tx<Array<{ post_url: string | null; posted_at: string | null }>>`
    select post_url, to_char(posted_at, 'YYYY-MM-DD') as posted_at from campaign_task
     where same_visit_of = ${cand.taskId} and cancelled_at is null order by created_at, id`;
  const note = settlementRequestNote(cand.linklessNote, linked.map((l) => ({ postUrl: l.post_url, postedAt: l.posted_at })));
  const ins = await tx<Array<{ id: string }>>`
    insert into payment_request (task_id, campaign_id, campaign_name, client_id, client_name, influencer_handle, task_type,
      category, category_default, item_text, purpose_text, amount_krw, cost_currency, payout_currency, rate_krw_per_jpy,
      amount_net, fee, fee_amount, amount_gross, deadline_on, reference_url, proof, payment_method, requester_member_id, requester_name,
      influencer_id, category_option_id, campaign_starts_on, campaign_ends_on, task_posted_on, created_via, sent_removed_on, sent_unseen_on, note)
    values (${cand.taskId}, ${cand.campaignId}, ${cand.campaignName}, ${cand.clientId}, ${cand.clientName}, ${cand.influencerHandle}, ${cand.taskType},
      ${i.category}, ${cand.categoryDefault}, ${cand.itemText}, ${cand.purposeText}, ${m.amountKrw}, ${m.costCurrency}, ${m.payoutCurrency}, ${m.rateKrwPerJpy},
      ${m.amountNet}, ${m.fee ? tx.json(asJson(m.fee)) : null}, ${m.feeAmount}, ${m.amountGross}, ${i.deadlineOn}, ${i.referenceUrl}, ${cand.proof ? tx.json(asJson(cand.proof)) : null},
      ${tx.json(asJson(toMethodSnapshot(pm)))}, ${i.requester.id}, ${i.requester.name},
      ${r.influencer_id}, ${i.catId}, ${r.campaign_starts_on}, ${r.campaign_ends_on}, ${r.posted_at}, ${i.via}, ${r.removed_at}, ${r.unseen_on},
      ${note})   -- 링크 없이 게시 확인된 작업이면 지워진 이유(ISSUE-009), 같은 방문 묶음이면 나머지 게시물 링크(ISSUE-016)가 정산팀에 가는 메모가 된다
    returning id`;
  const [saved] = await tx<RRow[]>`${R_SELECT(tx)} where id = ${ins[0].id}`;
  const row = toRequest(saved);
  const payload: PaymentLogPayload = { requestId: row.id, amountGross: row.amountGross, currency: row.payoutCurrency, taskType: row.taskType };
  if (r.influencer_id) await insertAutoLog(tx, { influencerId: r.influencer_id, eventType: 'payment_requested', draftId: null, draftTitle: null, payload, authorId: i.requester.id });
  return row;
}

const isHttpUrl = (u: string) => /^https?:\/\/\S+$/.test(u);

// §5-2 전부 검증 → 전부 저장. 하나라도 실패면 0건(koo 08-28 "튕겨서 다시 보게").
export async function createRequests(
  sql: postgres.Sql, items: CreateItemInput[], member: { id: string; name: string }, today: string = kstToday(),
): Promise<PaymentRequestRow[]> {
  if (items.length === 0) throw new SettlementCreateError([{ taskId: '', reason: '요청할 작업을 골라 주세요' }]);
  const settings = await getSettlementSettings(sql);
  const lastQ = await lastQuoteRtCategory(sql, member.id);
  const ids = items.map((i) => i.taskId).filter(isUuidLike);
  const rows = await sql<CandRow[]>`${CANDIDATE_SQL(sql)} and t.id in ${sql(ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])}`;
  const byTask = new Map(rows.map((r) => [r.id, r]));
  const failures: Array<{ taskId: string; reason: string }> = [];
  const prepared: Array<{ item: CreateItemInput; cand: SettlementCandidate; r: CandRow; cat: { id: string } }> = [];
  const seenTaskIds = new Set<string>();
  for (const item of items) {
    if (seenTaskIds.has(item.taskId)) {   // 같은 작업이 두 번 들어오면 부분 유니크 인덱스가 트랜잭션 전체를 굴린다 — 검증 단계에서 미리 거절
      failures.push({ taskId: item.taskId, reason: '같은 작업이 두 번 골라졌어요 — 한 번만 선택해 주세요' });
      continue;
    }
    seenTaskIds.add(item.taskId);
    const r = byTask.get(item.taskId);
    if (!r) {   // 후보가 아니거나(게시 취소·비용 삭제) 이미 활성 요청이 있다
      const active = isUuidLike(item.taskId) ? await sql<Array<{ requester_name: string }>>`select requester_name from payment_request where task_id = ${item.taskId} and status = 'requested'` : [];
      const elsewhere = !active.length && isUuidLike(item.taskId)
        ? await sql<Array<{ note: string }>>`select settled_elsewhere_note as note from campaign_task where id = ${item.taskId} and settled_elsewhere_at is not null` : [];
      failures.push({ taskId: item.taskId, reason: active.length ? `이미 요청됐어요 (${active[0].requester_name})`
        : elsewhere.length ? `${SETTLED_ELSEWHERE_TEXT}${elsewhere[0].note ? ` (${elsewhere[0].note})` : ''} — 요청을 보내면 두 번 지급돼요`
        : '지금은 정산 후보가 아니에요 — 목록을 다시 확인해 주세요' });
      continue;
    }
    // 계약 보증(042 §4-8): 저장되는 순간 클라이언트·인플 ID는 non-null이어야 한다 — 화면 신호등(no-client)이 먼저 막지만, 여기서 다시 막는다
    if (r.client_id === null) { failures.push({ taskId: item.taskId, reason: NO_CLIENT_TEXT }); continue; }
    if (r.influencer_id === null) { failures.push({ taskId: item.taskId, reason: NO_INFLUENCER_TEXT }); continue; }
    const cost = parseTaskCost(r.cost ?? null);
    if (!cost.ok || cost.value === null) { failures.push({ taskId: item.taskId, reason: '비용 형식이 올바르지 않아요' }); continue; }
    const cand = rowToCandidate(r, cost.value, settings, lastQ, today);
    if (!cand.method || !cand.money) { failures.push({ taskId: item.taskId, reason: cand.issues.find((x) => x.level === 'blocked')?.text ?? '결제 수단이 없어요' }); continue; }
    const cat = categoryBySendAs(settings, item.category);
    if (!cat || cat.hidden) { failures.push({ taskId: item.taskId, reason: '분류를 다시 골라 주세요 — 목록에 없는 분류예요' }); continue; }
    if (!isDateOnlyString(item.deadlineOn)) { failures.push({ taskId: item.taskId, reason: '마감일 형식을 확인해 주세요' }); continue; }
    if (item.referenceUrl !== null && item.referenceUrl !== '' && !isHttpUrl(item.referenceUrl)) { failures.push({ taskId: item.taskId, reason: '참고 링크는 http(s) 주소여야 해요' }); continue; }
    // 화면 신호등과 같은 판정(09-02): 아이템이 들고 온 분류·링크를 얹은 상태에서 🔴가 하나라도 남으면 거절 — RT 증빙 없음,
    // 투고·인용RT·방문의 참고 링크 없음이 여기서 걸린다. 화면을 우회한 호출도 같은 문구로 튕긴다.
    const blocked = effectiveIssues(cand, { category: item.category, referenceUrl: item.referenceUrl }).filter((x) => x.level === 'blocked');
    if (blocked.length) { failures.push({ taskId: item.taskId, reason: blocked.map((x) => x.text).join(' · ') }); continue; }
    if (cand.money.amountGross !== item.expected.amountGross || cand.money.payoutCurrency !== item.expected.payoutCurrency) {
      failures.push({ taskId: item.taskId, reason: '금액이 바뀌었어요 — 다시 확인해 주세요' }); continue;
    }
    if (cand.method.id !== item.expected.paymentMethodId) { failures.push({ taskId: item.taskId, reason: '결제 수단이 바뀌었어요 — 다시 확인해 주세요' }); continue; }
    prepared.push({ item, cand, r, cat });
  }
  if (failures.length) throw new SettlementCreateError(failures);

  try {
    return await sql.begin(async (tx0) => {
      const tx = tx0 as unknown as postgres.Sql;
      const out: PaymentRequestRow[] = [];
      for (const { item, cand, r, cat } of prepared) {
        out.push(await insertRequestInTx(tx, { cand, r, catId: cat.id, category: item.category, deadlineOn: item.deadlineOn, referenceUrl: item.referenceUrl || null,
          requester: { id: member.id, name: member.name }, via: 'manual' }));
      }
      return out;
    });
  } catch (e) {
    // 동시 클릭으로 unique(활성 요청 1건) 위반 — 어느 작업인지 다시 조회해 건별 이유로
    if (e instanceof postgres.PostgresError && e.code === '23505') {
      const dup = await sql<Array<{ task_id: string; requester_name: string }>>`
        select task_id, requester_name from payment_request where status = 'requested' and task_id in ${sql(prepared.map((p) => p.cand.taskId))}`;
      if (!dup.length) {   // 활성 행을 못 찾음(경합이 이미 지나감 등) — 이유 없는 빈 배열 대신 건별 오류로
        throw new SettlementCreateError(prepared.map((p) => ({ taskId: p.cand.taskId, reason: '저장 중 충돌이 났어요 — 다시 확인해 주세요' })));
      }
      throw new SettlementCreateError(dup.map((d) => ({ taskId: d.task_id, reason: `이미 요청됐어요 (${d.requester_name})` })));
    }
    throw e;
  }
}

// 취소 한 경로 — 사람(요청 내역)과 그쪽(정산 프로덕트 '취소' 수신)이 같은 함수를 쓴다. 호출자가 for update 잠금·상태 판정을 끝낸 뒤 부른다.
async function cancelInTx(tx: postgres.Sql, id: string, by: { id: string | null; name: string }, reason: string): Promise<PaymentRequestRow> {
  await tx`
    update payment_request set status = 'cancelled', cancelled_at = now(), cancelled_by = ${by.id}, cancelled_by_name = ${by.name},
           cancel_reason = ${reason}, updated_at = now()
     where id = ${id}`;
  const [saved] = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id}`;
  const row = toRequest(saved);
  const infId = row.influencerId ?? (await tx<Array<{ id: string }>>`select id from influencer where lower(handle) = lower(${row.influencerHandle})`)[0]?.id ?? null;
  if (infId) {
    const payload: PaymentLogPayload = { requestId: row.id, amountGross: row.amountGross, currency: row.payoutCurrency, taskType: row.taskType, reason };
    await insertAutoLog(tx, { influencerId: infId, eventType: 'payment_cancelled', draftId: null, draftTitle: null, payload, authorId: by.id });
  }
  return row;
}

export async function cancelRequest(
  sql: postgres.Sql, id: string, reason: string, member: { id: string; name: string },
): Promise<PaymentRequestRow | 'not-found' | 'already-cancelled' | 'paid-locked'> {
  if (!isUuidLike(id)) return 'not-found';
  return await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const cur = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id} for update`;
    if (!cur.length) return 'not-found';
    if (cur[0].status === 'cancelled') return 'already-cancelled';
    if (cur[0].external_status === 'paid') return 'paid-locked';   // §4-2 — 트리거가 마지막 벽, 여기서는 화면 문구용 판정
    return cancelInTx(tx, id, member, reason);
  });
}

export interface RequestFilter { clientId?: string; campaignId?: string; status?: RequestStatus; from?: string; to?: string; taskId?: string }
export async function listRequests(sql: postgres.Sql, f: RequestFilter): Promise<PaymentRequestRow[]> {
  const rows = await sql<RRow[]>`${R_SELECT(sql)}
    where true
      ${f.clientId && isUuidLike(f.clientId) ? sql`and client_id = ${f.clientId}` : sql``}
      ${f.campaignId && isUuidLike(f.campaignId) ? sql`and campaign_id = ${f.campaignId}` : sql``}
      ${f.taskId && isUuidLike(f.taskId) ? sql`and task_id = ${f.taskId}` : sql``}
      ${f.status ? sql`and status = ${f.status}` : sql``}
      -- 서울 자정 기준(다른 날짜 필터와 동일) — 세션 TimeZone에 따라 9시간 밀리지 않게
      ${f.from && isDateOnlyString(f.from) ? sql`and created_at >= (${f.from}::date)::timestamp at time zone 'Asia/Seoul'` : sql``}
      ${f.to && isDateOnlyString(f.to) ? sql`and created_at < ((${f.to}::date) + 1)::timestamp at time zone 'Asia/Seoul'` : sql``}
    order by created_at desc, id desc`;
  // 증빙은 작업의 현재값으로 — 그쪽 API와 같은 판정을 쓴다(liveProofResolver 주석 참고)
  const liveProof = await liveProofResolver(sql, rows);
  const reqs = rows.map((r) => { const req = toRequest(r); return { ...req, proof: liveProof(req) }; });
  return await attachPeerRatios(sql, reqs);   // 달러 지급 판정 — 같은 날 다른 건과 비교(필터로 일부만 읽어도 같은 날 전체를 본다)
}

// 증빙만 라이브(작업의 현재값), 금액·계좌·기한 등 나머지는 스냅샷 그대로(R_SELECT/toRequest) — 의도된 비대칭이다
// (증빙 스펙 §5). 돈 값은 "요청 시점에 담당자가 승인한 값"이 진실이어야 하지만, 증빙의 목적은 "지금 실제로 했는지"라
// 최신이 맞다. task_id가 null(작업이 지워진 오래된 요청)이면 payment_request.proof 스냅샷으로 폴백한다.
//
// **우리 화면(listRequests)과 그쪽 API(exportRows)가 이 함수 하나를 같이 쓴다.** 한쪽만 라이브로 두면,
// 보류를 받고 담당자가 올린 증빙이 그쪽에는 나가는데 우리 화면엔 '증빙 —'으로 남아 "올리면 전달돼요"가
// 거짓이 된다(koo가 2026-09-02 스테이징에서 발견). 판정을 두 곳에 두지 않는 것이 유일한 방어다.
async function liveProofResolver(sql: postgres.Sql, rows: RRow[]): Promise<(r: PaymentRequestRow) => TaskProof | null> {
  const taskIds = [...new Set(rows.map((r) => r.task_id).filter((x): x is string => !!x))];
  const live = taskIds.length
    ? await sql<Array<{ id: string; proof: unknown }>>`select id, proof from campaign_task where id in ${sql(taskIds)}`
    : [];
  const byTask = new Map(live.map((t) => [t.id, taskProofOf(t.proof)]));
  return (r) => (r.taskId ? (byTask.get(r.taskId) ?? null) : r.proof);
}

// ── 그쪽(정산 프로덕트) 연동(스펙 payment-api §5·§6, 증빙 2026-09-01-proof-to-partner-design.md §5) ──
// 커서 조회: (updated_at, id) 오름차순. 커서의 µs 정수를 정수 연산으로 timestamptz로 되돌려 인덱스를 그대로 탄다.
async function exportRows(sql: postgres.Sql, ids: string[], usById: Map<string, string>): Promise<ExportRow[]> {
  if (!ids.length) return [];
  const rows = await sql<RRow[]>`${R_SELECT(sql)} where id in ${sql(ids)}`;
  const memberIds = [...new Set(rows.map((r) => r.requester_member_id).filter((x): x is string => !!x))];
  const members = memberIds.length
    ? await sql<Array<{ id: string; email: string | null; slack_id: string | null }>>`select id, email, slack_id from member where id in ${sql(memberIds)}`
    : [];
  const mem = new Map(members.map((m) => [m.id, m]));
  // 인플루언서 표시명(그쪽 09-21 요청 §3-7, 미러 표시용) — 핸들처럼 스냅샷이 아니라 명부의 지금 값이다(표시용이라 최신이 맞다, proof와 같은 판단). 삭제됐으면 null.
  const infIds = [...new Set(rows.map((r) => r.influencer_id).filter((x): x is string => !!x))];
  const infs = infIds.length
    ? await sql<Array<{ id: string; display_name: string | null }>>`select id, display_name from influencer where id in ${sql(infIds)}`
    : [];
  const infName = new Map(infs.map((i) => [i.id, i.display_name]));
  const liveProof = await liveProofResolver(sql, rows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is RRow => !!r).map((r) => {
    const m = r.requester_member_id ? mem.get(r.requester_member_id) : undefined;
    const request = toRequest(r);
    // row.proof는 스냅샷 그대로 둔다 — 직렬화(toExternalItem)가 쓰는 값은 아래 proof다. 이 구분이 있어야
    // "작업이 지워지면 라이브였던 값이 새지 않는다"를 테스트가 검증할 수 있다(settlementStore.test.ts).
    return { row: request, updatedAtUs: usById.get(r.id) ?? '0', requester: { email: m?.email ?? null, slackId: m?.slack_id ?? null }, proof: liveProof(request),
      influencerDisplayName: infName.get(r.influencer_id) ?? null };
  });
}
export async function listForExport(sql: postgres.Sql, cursor: Cursor | null, limit: number): Promise<ExportRow[]> {
  // 안전 지연 30초 — payment_request 쓰기 트랜잭션(createRequests 일괄 포함)이 이보다 오래 열려 있지 않는 한,
  // 커서가 아직 커밋되지 않은 행을 지나칠 수 없다(at-least-once 보장)
  const page = await sql<Array<{ id: string; us: string }>>`
    select id, (extract(epoch from updated_at) * 1000000)::bigint::text as us
      from payment_request
     where ${cursor
       ? sql`(updated_at, id) > (to_timestamp(${cursor.updatedAtUs}::bigint / 1000000) + (${cursor.updatedAtUs}::bigint % 1000000) * interval '1 microsecond', ${cursor.id}::uuid)`
       : sql`true`}
       and updated_at < now() - interval '30 seconds'
       ${fixtureFilter(sql)}
     order by updated_at, id
     limit ${limit}`;
  return exportRows(sql, page.map((p) => p.id), new Map(page.map((p) => [p.id, p.us])));
}
// 자동 테스트 픽스처(운영 DB에 잠깐 생기는 요청)는 그쪽에 내보내지 않는다 — 2026-09-09 사고(settlementTestFixture.ts 참고).
// 테스트 프로세스 안에서는 필터를 끈다(내보내기 테스트가 픽스처를 봐야 한다).
const fixtureFilter = (sql: postgres.Sql) => (exportIncludesTestFixtures() ? sql`` : sql`and influencer_handle !~ ${TEST_FIXTURE_HANDLE_PG}`);
// ── LINE 메시지 대시보드(마케팅 비용 표) 전달(계약: docs/api/marketing-costs-external-api.md) ──
// 정산 요청(payment_request)을, 클리닉 슬러그(client.clinic_code)가 매핑된 것만, 귀속일(게시일 기준, KST) 기간으로 넘긴다.
// 정산 API(listForExport)와 달리 커서가 아니라 page/limit이다 — 그쪽 계약이 그렇다. count와 목록은 반드시 같은 WHERE를 쓴다.
export interface MarketingCostQuery { from: string; to: string; page: number; limit: number }
export interface MarketingCostPage { items: MarketingCostSource[]; total: number }
// 귀속일(attribution date, date 반환) — timestamp·from/to 필터·정렬의 기준. 지급요청일(created_at)이 아니라 게시일이다
// (LINE 대시보드 변경요청 2026-09-18: 지급요청은 게시 며칠 뒤 배치로 생겨 주 경계에서 캠페인이 쪼개졌다 → 게시일로 통일).
//  · rt(RT)는 실제 리트윗 시각(posted_at)이 없고 확인일뿐이라 캠페인 시작일(campaign_starts_on)에 앵커링한다.
//  · 그 외(post·quoteRt·visit)는 작업 게시일(task_posted_on)이 기준.
//  · 054 백필 전 옛 요청은 스냅샷이 null일 수 있어 created_at(서울 자정 기준 date)으로 폴백 — 날짜가 비어 누락되지 않게.
// 아래 원천 두 갈래(요청·다른 곳에서 정산함)가 각자 이 규칙으로 attr_date를 만들고, WHERE·ORDER·SELECT는 그 한 칸만 쓴다(변경요청 §3).
//
// 원천(MARKETING_COST_SOURCE) = 정산 요청 ∪ 다른 곳에서 정산한 작업(061, koo 2026-09-27 "포함한다").
//  · 요청: 취소만 제외(status <> 'cancelled') — 확정본 §7-3. status는 DB CHECK로 {requested, cancelled} 두 값뿐이라 지금은 status='requested'와 동일하지만,
//    미래에 상태값이 추가돼도 "취소 아닌 것 전부"라는 뜻이 안 흔들리게 <> 'cancelled'로 둔다. 지급 완료는 별도 컬럼(external_status)이라 여기 안 걸린다.
//  · 다른 곳에서 정산한 작업: 요청이 없어 송금액(수수료 포함)을 모른다 — 작업 비용을 원화로(1엔=10원, 예산과 같은 환산) 보낸다.
//    id는 작업 id다(요청 id와 같은 uuid 공간이라 겹치지 않는다). 표시는 살아있는 요청이 없을 때만 붙으므로 한 작업이 두 번 나가지 않는다.
const MARKETING_COST_SOURCE = (sql: postgres.Sql) => sql`(
      select r.id, r.task_type,
             case when r.task_type = 'rt'
                  then coalesce(r.campaign_starts_on, (r.created_at at time zone 'Asia/Seoul')::date)
                  else coalesce(r.task_posted_on, r.campaign_starts_on, (r.created_at at time zone 'Asia/Seoul')::date)
             end as attr_date,
             r.client_id, c.clinic_code, r.client_name, r.gross_krw::bigint as gross_krw, r.amount_gross, r.payout_currency, r.influencer_handle
        from payment_request r join client c on c.id = r.client_id
       where r.status <> 'cancelled'
      union all
      select t.id, t.type,
             case when t.type = 'rt' then cp.starts_on else t.posted_at end,
             cp.client_id, c.clinic_code, coalesce(cp.client_name, c.name),
             (t.cost->>'amount')::bigint * (case when t.cost->>'currency' = 'JPY' then ${JPY_TO_KRW} else 1 end),
             (t.cost->>'amount')::int, t.cost->>'currency', t.influencer_handle
        from campaign_task t join campaign cp on cp.id = t.campaign_id join client c on c.id = cp.client_id
       where t.settled_elsewhere_at is not null and t.cancelled_at is null and t.posted_at is not null and t.cost is not null
    ) u`;
export async function listMarketingCosts(sql: postgres.Sql, q: MarketingCostQuery): Promise<MarketingCostPage> {
  const offset = (q.page - 1) * q.limit;
  //  · clinicId가 붙는 클라이언트만 — 고정 UUID 매핑(MAPPED_CLIENT_IDS)이거나 clinic_code가 있는 것. 둘 다 없으면 그쪽이 집계에서 제외하므로 애초에 안 보낸다(스펙 §5).
  //  · 기간은 귀속일(attr_date, date) BETWEEN from..to(양끝 포함). from/to도 date라 그대로 비교한다.
  //  · 자동 테스트 픽스처는 제외(fixtureFilter — influencer_handle은 u에만 있어 별칭 없이 해석된다).
  const where = sql`
      (u.clinic_code is not null or u.client_id in ${sql(MAPPED_CLIENT_IDS)})
      and u.attr_date >= ${q.from}::date
      and u.attr_date <= ${q.to}::date
      ${fixtureFilter(sql)}`;
  const [countRow] = await sql<Array<{ n: string }>>`
    select count(*)::text as n from ${MARKETING_COST_SOURCE(sql)} where ${where}`;
  const total = Number(countRow?.n ?? 0);
  //  · timestamp는 귀속일(date)을 계약 형식 'YYYY-MM-DD 00:00:00'으로 — 게시일엔 시각이 없다(변경요청 §3).
  //  · 정렬도 귀속일 + id 보조정렬(페이지 간 누락/중복 방지). WHERE와 같은 칸을 써 필터·표시·정렬이 함께 움직인다.
  const rows = await sql<Array<{ id: string; task_type: TaskType; timestamp_kst: string; client_id: string; clinic_code: string | null; client_name: string; gross_krw: string | number; amount_gross: number; payout_currency: Currency }>>`
    select u.id, u.task_type,
           to_char(u.attr_date, 'YYYY-MM-DD') || ' 00:00:00' as timestamp_kst,
           u.client_id, u.clinic_code, u.client_name, u.gross_krw, u.amount_gross, u.payout_currency
      from ${MARKETING_COST_SOURCE(sql)}
     where ${where}
     order by u.attr_date, u.id
     limit ${q.limit} offset ${offset}`;
  return {
    total,
    // clinicCode는 고정 UUID 매핑 우선, 없으면 clinic_code. WHERE가 "둘 중 하나는 있음"을 보증하므로 여기선 항상 non-null.
    items: rows.map((r) => ({
      id: r.id, taskType: r.task_type, timestampKst: r.timestamp_kst,
      clinicCode: resolveClinicId(r.client_id, r.clinic_code)!, clientName: r.client_name,
      grossKrw: Number(r.gross_krw), amountGross: r.amount_gross, payoutCurrency: r.payout_currency,
    })),
  };
}

export async function getForExport(sql: postgres.Sql, id: string): Promise<ExportRow | null> {
  if (!isUuidLike(id)) return null;
  const page = await sql<Array<{ id: string; us: string }>>`
    select id, (extract(epoch from updated_at) * 1000000)::bigint::text as us from payment_request where id = ${id} ${fixtureFilter(sql)}`;
  const [row] = await exportRows(sql, page.map((p) => p.id), new Map(page.map((p) => [p.id, p.us])));
  return row ?? null;
}

export type ApplyResult =
  | { kind: 'applied' | 'stale'; row: PaymentRequestRow }
  | { kind: 'conflict'; code: 'request-cancelled' | 'paid-locked' | 'revision-mismatch'; row: PaymentRequestRow }
  | 'not-found';
// §6-2 규칙표. 한 트랜잭션, for update 잠금. 순서: stale → 우리 취소 충돌 → paid 종점 → 적용.
export async function applyExternalStatus(sql: postgres.Sql, id: string, u: StatusUpdate): Promise<ApplyResult> {
  if (!isUuidLike(id)) return 'not-found';
  return await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const cur = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id} for update`;
    if (!cur.length) return 'not-found';
    const c = cur[0];
    // 제자리 수정(스펙 2026-09-07 §5): 그쪽이 본 판과 다르면 거절 — 옛 판에 대한 늦은 상태가 리셋된 새 판에 붙는 것을 막는다.
    // 스위치 꺼짐이면 revision을 보지 않는다(그쪽 옛 클라이언트는 이 값을 안 보낸다). stale보다 먼저 본다: 리셋 뒤엔 external_updated_at이 null이라 stale이 못 잡는다.
    if (isRevisionV2() && u.revision !== null && u.revision !== c.revision) return { kind: 'conflict', code: 'revision-mismatch', row: toRequest(c) };
    if (c.external_updated_at && new Date(u.updatedAt).getTime() <= new Date(c.external_updated_at).getTime()) return { kind: 'stale', row: toRequest(c) };
    if (c.status === 'cancelled' && u.status !== 'cancelled') return { kind: 'conflict', code: 'request-cancelled', row: toRequest(c) };
    if (c.external_status === 'paid' && u.status !== 'paid') return { kind: 'conflict', code: 'paid-locked', row: toRequest(c) };
    if (u.status === 'cancelled' && c.status === 'requested') {
      await cancelInTx(tx, id, { id: null, name: '정산 프로덕트' }, u.note ?? '정산에서 취소');
    }
    // 실지급액이 바뀌면 이전 차액 확인은 무효다(다른 금액에 대한 확인이었다). 사람이 잊지 않게 여기서 강제한다.

    // 외화 실지급액(050·051)은 "보낸 것만 갱신"한다 — 외화 없이 온 정정(구버전 전송)이 저장된 외화를 지우지 않게(그쪽 요청 22 §3·§4).
    // 한 요청에 외화는 하나: USD가 오면 JPY를 지우고, JPY가 오면 USD를 지운다. paid_currency가 명시되면 그 통화로 확정(KRW면 둘 다 지움).
    const clearUsd = u.paidCurrency === 'KRW' || u.paidCurrency === 'JPY' || u.paidAmountJpy !== null;
    const clearJpy = u.paidCurrency === 'KRW' || u.paidCurrency === 'USD' || u.paidAmountUsd !== null;
    const keepUsd = c.paid_amount_usd === null ? null : Number(c.paid_amount_usd);
    const keepJpy = c.paid_amount_jpy === null ? null : Number(c.paid_amount_jpy);
    const nextUsd = u.paidAmountUsd !== null ? u.paidAmountUsd : clearUsd ? null : keepUsd;
    const nextJpy = u.paidAmountJpy !== null ? u.paidAmountJpy : clearJpy ? null : keepJpy;
    // 엔화 실지급도 차액 판정 입력이다(taskPaidMismatch, koo 09-28) — 원화든 엔화든 바뀌면 이전 확인은 다른 금액에 대한 확인이다.
    const paidAmountChanged = u.paidAmountKrw !== c.paid_amount_krw || nextJpy !== keepJpy;
    // 적용 환율(066): 보내면 덮어쓴다. 안 보냈는데 외화 금액이 왔거나 원화 지급(KRW)이면 비운다 — 그 지급에 맞지 않는 옛 환율이 남지 않게.
    // 외화도 통화도 없는 본문(구버전·원화만 정정)은 그대로 둔다(외화 필드의 '보낸 것만 갱신'과 같은 정신). 판정 입력이 아니라 처리 기록은 건드리지 않는다.
    const clearRate = u.paidAmountUsd !== null || u.paidAmountJpy !== null || u.paidCurrency === 'KRW';
    const rate = u.paidRate
      ? { krw: String(u.paidRate.krwPerUnit), date: u.paidRate.date, source: u.paidRate.source }
      : clearRate ? { krw: null, date: null, source: null }
      : { krw: c.paid_rate_krw_per_unit === null ? null : String(c.paid_rate_krw_per_unit), date: c.paid_rate_date, source: c.paid_rate_source };
    await tx`
      update payment_request
         set external_status = ${u.status}, paid_amount_krw = ${u.paidAmountKrw}, paid_amount_usd = ${nextUsd}, paid_amount_jpy = ${nextJpy}, paid_at = ${u.paidAt}, external_note = ${u.note},
             paid_rate_krw_per_unit = ${rate.krw}::numeric, paid_rate_date = ${rate.date}::date, paid_rate_source = ${rate.source},
             external_updated_at = ${u.updatedAt}, external_id = coalesce(${u.externalId}, external_id),
             external_operator_id = ${u.operator?.id ?? null}, external_operator_name = ${u.operator?.name ?? null},
             sent_at = coalesce(sent_at, now()), updated_at = now(),
             diff_ack_at = case when ${paidAmountChanged} then null else diff_ack_at end,
             diff_ack_by_name = case when ${paidAmountChanged} then null else diff_ack_by_name end,
             diff_ack_kind = case when ${paidAmountChanged} then null else diff_ack_kind end,
             diff_ack_reason = case when ${paidAmountChanged} then null else diff_ack_reason end,
             diff_ack_task_cost = case when ${paidAmountChanged} then null else diff_ack_task_cost end
       where id = ${id}`;
    const [saved] = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id}`;
    const row = toRequest(saved);
    if (u.status === 'paid' && c.external_status !== 'paid') {
      const infId = row.influencerId ?? (await tx<Array<{ id: string }>>`select id from influencer where lower(handle) = lower(${row.influencerHandle})`)[0]?.id ?? null;
      if (infId) {
        const payload: PaymentLogPayload = { requestId: row.id, amountGross: row.amountGross, currency: row.payoutCurrency, taskType: row.taskType, paidAmountKrw: u.paidAmountKrw ?? undefined };
        await insertAutoLog(tx, { influencerId: infId, eventType: 'payment_paid', draftId: null, draftTitle: null, payload, authorId: null });
      }
    }
    return { kind: 'applied', row };
  });
}

// ── 정산팀 지급 금액 ≠ 작업 금액 처리(스펙 2026-10-07 §5) ──
// 우리 내부 기록이다 — payment_request.updated_at을 건드리지 않는다(정산팀 폴링이 updated_at 커서로 집어가므로, 바꾸면 의미 없는 변경이 흘러간다).
// 화면을 연 때의 값(expect: 작업 금액·지급 원화·지급 엔화)과 지금 값·판정이 그대로일 때만 쓴다 — 아니면 stale(§9 경합 오류).
export interface ReconcileExpect { taskCost: TaskCost; paidAmountKrw: number; paidAmountJpy: number | null }
export type ReconcileFailure = 'not-found' | 'stale';

// 요청 → 작업 순으로 잠근다. R_SELECT의 task_cost는 잠그기 전에 읽은 값이라, 잠근 작업 행의 금액으로 다시 맞춘 뒤 판정한다.
async function lockForReconcile(tx: postgres.Sql, id: string, expect: ReconcileExpect): Promise<PaymentRequestRow | ReconcileFailure> {
  const cur = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id} for update`;
  if (!cur.length) return 'not-found';
  const row = toRequest(cur[0]);
  if (!row.taskId) return 'not-found';
  const t = await tx<Array<{ cost: unknown }>>`select cost from campaign_task where id = ${row.taskId} for update`;
  if (!t.length) return 'not-found';
  const [locked] = await attachPeerRatios(tx, [{ ...row, taskCost: costOf(t[0].cost) }]);   // 같은 날 다른 건 기준 — 표 버튼과 같은 판정
  if (!sameTaskCost(locked.taskCost, expect.taskCost)) return 'stale';
  if (locked.paidAmountKrw !== expect.paidAmountKrw || locked.paidAmountJpy !== expect.paidAmountJpy) return 'stale';
  if (!taskPaidMismatch(locked)) return 'stale';   // 판정은 settlementDisplay 한 곳 — 표 버튼과 같은 함수
  return locked;
}

// 지급 금액에 맞추기 — 작업 금액 변경 + 이력 1행(출처 settlement, 요청 id) + 처리 기록(matched)을 한 트랜잭션으로
export async function matchTaskCostToPaid(
  sql: postgres.Sql, id: string, input: { expect: ReconcileExpect; newCost: TaskCost; reason: string }, by: { id: string; name: string },
): Promise<PaymentRequestRow | ReconcileFailure> {
  if (!isUuidLike(id)) return 'not-found';
  return await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const g = await lockForReconcile(tx, id, input.expect);
    if (typeof g === 'string') return g;
    const taskId = g.taskId as string;
    await tx`update campaign_task set cost = ${tx.json(input.newCost as never)}, updated_at = now() where id = ${taskId}`;
    await insertTaskChange(tx, { taskId, before: input.expect.taskCost, after: input.newCost, source: 'settlement', reason: input.reason, requestId: id, by });
    await tx`
      update payment_request
         set diff_ack_at = now(), diff_ack_by_name = ${by.name}, diff_ack_kind = 'matched',
             diff_ack_reason = ${input.reason}, diff_ack_task_cost = ${tx.json(input.newCost as never)}
       where id = ${id}`;
    const [saved] = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id}`;
    return (await attachPeerRatios(tx, [toRequest(saved)]))[0];
  });
}

// 그대로 두기 — 작업은 안 바뀐다. 처리 때의 작업 금액을 남겨, 누가 나중에 작업 금액을 바꾸면 다시 뜨게 한다(§4-4)
export async function keepTaskCost(
  sql: postgres.Sql, id: string, input: { expect: ReconcileExpect; reason: string }, by: { name: string },
): Promise<PaymentRequestRow | ReconcileFailure> {
  if (!isUuidLike(id)) return 'not-found';
  return await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const g = await lockForReconcile(tx, id, input.expect);
    if (typeof g === 'string') return g;
    await tx`
      update payment_request
         set diff_ack_at = now(), diff_ack_by_name = ${by.name}, diff_ack_kind = 'kept',
             diff_ack_reason = ${input.reason}, diff_ack_task_cost = ${tx.json(input.expect.taskCost as never)}
       where id = ${id}`;
    const [saved] = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id}`;
    return (await attachPeerRatios(tx, [toRequest(saved)]))[0];
  });
}

// 처리 취소 — 그대로 두기만(§5-3). 맞춤은 이미 작업 금액이 바뀌었으므로 되돌리려면 캠페인 화면에서 금액을 고친다(그것도 이력에 남는다).
export async function undoKeepTaskCost(sql: postgres.Sql, id: string): Promise<PaymentRequestRow | 'not-found' | 'not-kept'> {
  if (!isUuidLike(id)) return 'not-found';
  const res = await sql`
    update payment_request
       set diff_ack_at = null, diff_ack_by_name = null, diff_ack_kind = null, diff_ack_reason = null, diff_ack_task_cost = null
     where id = ${id} and diff_ack_kind = 'kept'`;
  const [saved] = await sql<RRow[]>`${R_SELECT(sql)} where id = ${id}`;
  if (!saved) return 'not-found';
  if (res.count === 0) return 'not-kept';
  return (await attachPeerRatios(sql, [toRequest(saved)]))[0];
}

// 배지 조회(settlementByTaskIds)는 campaignTaskStore에 있다(순환 방지: settlementStore→influencerStore→campaignStore) — 여기서는 re-export만
export { settlementByTaskIds, EXTERNAL_STATUSES, type SettlementBadgeStatus, type SettlementBadge, type ExternalStatus } from './campaignTaskStore.ts';


// ── 제자리 수정(2026-09-07 스펙 §4) — 같은 요청을 고쳐 revision을 올린다. 고치기 전 행은 payment_request_revision에 그대로 남긴다. ──
export type RevisionFailure =
  | 'not-enabled' | 'not-found' | 'cancelled' | 'paid-locked' | 'revision-mismatch' | 'task-gone' | 'influencer-changed' | 'not-candidate' | 'confirm-required'
  | { kind: 'blocked'; issues: ReadinessIssue[] };
export interface RevisionEdits { category: string; deadlineOn: string; referenceUrl: string | null }
export interface RevisionTarget {
  // 고쳤을 때의 값 — 화면 미리보기(before/after)와 실제 반영이 같은 계산을 쓴다
  candidate: SettlementCandidate; category: { id: string; sendAs: string }; deadlineOn: string; referenceUrl: string | null; issues: ReadinessIssue[];
  dates: { campaignStartsOn: string; campaignEndsOn: string; postedOn: string };   // 고쳤을 때 새로 스냅샷될 캠페인 기간·게시일(054)
}
export type RevisionPreview = { ok: true; before: PaymentRequestRow; after: RevisionTarget } | { ok: false; reason: RevisionFailure; before: PaymentRequestRow | null };

// 현재 작업·인플루언서·설정으로 "고쳤을 때 값"을 계산하고, 스펙 §4의 판정 1~9를 순서대로 본다. 트랜잭션 안에서(for update 뒤) 부른다.
async function resolveRevision(
  tx: postgres.Sql, cur: RRow, edits: RevisionEdits | null, today: string,
): Promise<{ ok: true; target: RevisionTarget } | { ok: false; reason: RevisionFailure }> {
  if (!isRevisionV2()) return { ok: false, reason: 'not-enabled' };
  if (cur.status === 'cancelled') return { ok: false, reason: 'cancelled' };
  if (cur.external_status === 'paid') return { ok: false, reason: 'paid-locked' };
  if (!cur.task_id) return { ok: false, reason: 'task-gone' };
  const settings = await getSettlementSettings(tx);
  const [r] = await tx<CandRow[]>`${CANDIDATE_BASE(tx)} and t.id = ${cur.task_id}`;
  if (!r) return { ok: false, reason: 'not-candidate' };                                  // 게시 취소·비용 삭제 등으로 후보 조건을 잃음
  if (r.influencer_id !== cur.influencer_id) return { ok: false, reason: 'influencer-changed' };   // 재배정은 다른 의무 — 취소 + 새 요청
  const cost = parseTaskCost(r.cost ?? null);
  if (!cost.ok || cost.value === null) return { ok: false, reason: 'not-candidate' };
  const cand = rowToCandidate(r, cost.value, settings, null, today);
  const e: RevisionEdits = edits ?? { category: cur.category, deadlineOn: cur.deadline_on, referenceUrl: cur.reference_url };
  const cat = categoryBySendAs(settings, e.category);
  const issues = gateIssues(cand, { category: cat && !cat.hidden ? e.category : null, referenceUrl: e.referenceUrl ?? '' });
  const blocked = issues.filter((x) => x.level === 'blocked');
  if (blocked.length || !cat || cat.hidden) return { ok: false, reason: { kind: 'blocked', issues: blocked.length ? blocked : [{ level: 'blocked', code: 'no-category', text: '분류를 다시 골라 주세요 — 목록에 없는 분류예요' }] } };
  if (!isDateOnlyString(e.deadlineOn)) return { ok: false, reason: { kind: 'blocked', issues: [{ level: 'blocked', code: 'no-category', text: '마감일 형식을 확인해 주세요' }] } };
  if (e.referenceUrl && !isHttpUrl(e.referenceUrl)) return { ok: false, reason: { kind: 'blocked', issues: [{ level: 'blocked', code: 'no-reference', text: '참고 링크는 http(s) 주소여야 해요' }] } };
  return { ok: true, target: { candidate: cand, category: { id: cat.id, sendAs: e.category }, deadlineOn: e.deadlineOn, referenceUrl: e.referenceUrl || null, issues,
    dates: { campaignStartsOn: r.campaign_starts_on, campaignEndsOn: r.campaign_ends_on, postedOn: r.posted_at } } };
}

// 미리보기 — 화면이 [고친 값으로 다시 반영]을 열 때. edits가 없으면 현재 요청의 분류·마감·링크를 그대로 두고 돈 값만 다시 계산한다.
export async function previewRevision(sql: postgres.Sql, id: string, edits: RevisionEdits | null = null, today: string = kstToday()): Promise<RevisionPreview> {
  if (!isUuidLike(id)) return { ok: false, reason: 'not-found', before: null };
  const [cur] = await sql<RRow[]>`${R_SELECT(sql)} where id = ${id}`;
  if (!cur) return { ok: false, reason: 'not-found', before: null };
  const r = await resolveRevision(sql, cur, edits, today);
  return r.ok ? { ok: true, before: toRequest(cur), after: r.target } : { ok: false, reason: r.reason, before: toRequest(cur) };
}

export async function reviseRequest(
  sql: postgres.Sql, id: string, input: { expectedRevision: number; reason: string; edits: RevisionEdits; partnerConfirmed: boolean }, member: { id: string; name: string }, today: string = kstToday(),
): Promise<PaymentRequestRow | RevisionFailure> {
  if (!isUuidLike(id)) return 'not-found';
  return await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const cur = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id} for update`;
    if (!cur.length) return 'not-found';
    const c = cur[0];
    const r = await resolveRevision(tx, c, input.edits, today);
    if (!r.ok) return r.reason;
    if (c.revision !== input.expectedRevision) return 'revision-mismatch';   // 우리 화면 둘이 동시에 고치는 것 방지 — 판정 뒤에 봐서 문구 우선순위는 상태 쪽
    const before = toRequest(c);
    if (needsPartnerConfirm(before) && !input.partnerConfirmed) return 'confirm-required';   // 화면 체크를 우회한 호출도 막는다
    const t = r.target; const m = t.candidate.money!; const pm = t.candidate.method!;
    // (a) 고치기 전 행을 그대로 보관 — "1판 값이 얼마였나"의 유일한 출처
    await tx`
      insert into payment_request_revision (request_id, revision, snapshot, reason, revised_by, revised_by_name, partner_confirmed)
      values (${id}, ${c.revision}, ${tx.json(asJson(before))}, ${input.reason}, ${member.id}, ${member.name}, ${input.partnerConfirmed})`;
    // (b) 행 갱신: 돈·수단·분류·마감·링크 + revision·revised_at·updated_at. 그쪽 결과는 리셋(received부터 다시), external_id·sent_at·created_at·요청자는 유지.
    //     gross_krw는 045 생성 컬럼이라 amount_gross·rate·currency가 바뀌면 따라 바뀐다.
    await tx`
      update payment_request
         set amount_krw = ${m.amountKrw}, cost_currency = ${m.costCurrency}, payout_currency = ${m.payoutCurrency}, rate_krw_per_jpy = ${m.rateKrwPerJpy},
             amount_net = ${m.amountNet}, fee = ${m.fee ? tx.json(asJson(m.fee)) : null}, fee_amount = ${m.feeAmount}, amount_gross = ${m.amountGross},
             payment_method = ${tx.json(asJson(toMethodSnapshot(pm)))},
             category = ${t.category.sendAs}, category_option_id = ${t.category.id}, deadline_on = ${t.deadlineOn}, reference_url = ${t.referenceUrl},
             item_text = ${t.candidate.itemText}, purpose_text = ${t.candidate.purposeText},
             campaign_starts_on = ${t.dates.campaignStartsOn}, campaign_ends_on = ${t.dates.campaignEndsOn}, task_posted_on = ${t.dates.postedOn},
             revision = revision + 1, revised_at = now(), updated_at = now(),
             external_status = null, paid_amount_krw = null, paid_amount_usd = null, paid_amount_jpy = null, paid_at = null, external_note = null, external_updated_at = null,
             paid_rate_krw_per_unit = null, paid_rate_date = null, paid_rate_source = null,
             external_operator_id = null, external_operator_name = null, diff_ack_at = null, diff_ack_by_name = null, diff_ack_kind = null, diff_ack_reason = null, diff_ack_task_cost = null,
             payment_method_correction = null
       where id = ${id}`;
    const [saved] = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id}`;
    const row = toRequest(saved);
    const payload: PaymentLogPayload = { requestId: row.id, amountGross: row.amountGross, currency: row.payoutCurrency, taskType: row.taskType, reason: input.reason,
      revision: row.revision, before: { amountGross: before.amountGross, currency: before.payoutCurrency } };
    await insertAutoLog(tx, { influencerId: row.influencerId, eventType: 'payment_revised', draftId: null, draftTitle: null, payload, authorId: member.id });
    return row;
  });
}

export interface RevisionHistoryRow { revision: number; snapshot: PaymentRequestRow; reason: string; revisedByName: string; createdAt: string; partnerConfirmed: boolean }
export async function listRevisions(sql: postgres.Sql, id: string): Promise<RevisionHistoryRow[]> {
  if (!isUuidLike(id)) return [];
  const rows = await sql<Array<{ revision: number; snapshot: unknown; reason: string; revised_by_name: string; created_at: Date; partner_confirmed: boolean }>>`
    select revision, snapshot, reason, revised_by_name, created_at, partner_confirmed from payment_request_revision where request_id = ${id} order by revision`;
  return rows.map((r) => ({ revision: r.revision, snapshot: r.snapshot as PaymentRequestRow, reason: r.reason, revisedByName: r.revised_by_name, createdAt: new Date(r.created_at).toISOString(), partnerConfirmed: r.partner_confirmed }));
}

// ── 정산 쪽 수취 정보 정정 회신(스펙 2026-09-21 §4) — 같은 요청의 payment_method만 바꾼다. revision·금액·그쪽 처리 상태·정산코드는 그대로. ──
// revision을 올리지 않는 이유: 올리면 그쪽 outbox에 이미 쌓인 상태 POST(옛 revision)가 전부 409가 되고, 그쪽은 "revision이 커졌다 = 우리가 고쳐서
// 정산이 리셋됐다"로 읽는다(계약 §3-1 규칙 3). 정정은 리셋을 동반하지 않으므로 다른 표식(payment_method_correction)으로 구분한다.
export type CorrectionResult =
  | { kind: 'applied'; correctionId: string; row: PaymentRequestRow; rosterApplied: boolean; rosterSkipReason: RosterSkipReason | null }
  | { kind: 'replayed'; correctionId: string; row: PaymentRequestRow }
  | { kind: 'conflict'; code: 'request-cancelled' | 'paid-locked' | 'revision-mismatch'; row: PaymentRequestRow }
  | { kind: 'invalid'; field: string; error: string }
  | 'not-found';
// QR 업로드는 저장소 비용이 드니, 어차피 거절되거나(취소·지급완료·판 불일치·다른 요청에 쓴 correction_id) 이미 적용된 재전송이면
// 올리지 않는다(리뷰 2026-09-23 Important 1·2). 잠금 없이 가볍게 미리 본 결과일 뿐 — **최종 판정은 여전히
// applyPaymentMethodCorrection의 `for update` 트랜잭션**이 한다(경합 방어, §4-1은 여기서 다시 옮기지 않는다).
// 이 함수가 'proceed'라고 했는데 그 사이 상태가 바뀌어도(레이스) 안전하다 — 업로드는 됐지만 트랜잭션이 거절하면
// 고아 파일로 남을 뿐이다(비공개 버킷, route.ts 상단 주석과 같은 논리). 반대로 'skip'인데 실제로는 통과할 값을
// 놓치는 경우는 없다 — 여기 조건은 applyPaymentMethodCorrection이 보는 조건의 부분집합이다.
export interface CorrectionUploadPrecheck { influencerId: string | null; proceed: boolean }
export async function precheckCorrectionForQrUpload(sql: postgres.Sql, id: string, c: PaymentInfoCorrection): Promise<CorrectionUploadPrecheck> {
  if (!isUuidLike(id)) return { influencerId: null, proceed: false };
  const rows = await sql<Array<{ influencer_id: string; status: string; external_status: string | null; revision: number }>>`
    select influencer_id, status, external_status, revision from payment_request where id = ${id}`;
  if (!rows.length) return { influencerId: null, proceed: false };
  const cur = rows[0];
  const seen = await sql<Array<{ request_id: string }>>`
    select request_id from payment_request_payment_correction
     where id = ${c.correctionId}
        or (${c.idempotencyKey !== null} and request_id = ${id} and idempotency_key = ${c.idempotencyKey})
     limit 1`;
  if (seen.length) return { influencerId: cur.influencer_id, proceed: false };   // 재전송(또는 남이 이미 쓴 correction_id) — 어차피 안 쓴다
  if (cur.status === 'cancelled' || cur.external_status === 'paid') return { influencerId: cur.influencer_id, proceed: false };
  const exposedRevision = isRevisionV2() ? cur.revision : 0;
  if (c.baseRevision !== exposedRevision) return { influencerId: cur.influencer_id, proceed: false };
  return { influencerId: cur.influencer_id, proceed: true };
}

export async function applyPaymentMethodCorrection(sql: postgres.Sql, id: string, c: PaymentInfoCorrection): Promise<CorrectionResult> {
  if (!isUuidLike(id)) return 'not-found';
  return await sql.begin(async (tx0) => {
    const tx = tx0 as unknown as postgres.Sql;
    const cur = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id} for update`;
    if (!cur.length) return 'not-found';
    const cx = cur[0];
    // 멱등(§4-2): 같은 correction_id, 또는 같은 요청 안의 같은 idempotency_key가 이미 적용됐으면 다시 적용하지 않고 최초 결과(지금 행)를 돌려준다 — 쓰기 없음.
    const seen = await tx<Array<{ id: string; request_id: string }>>`
      select id, request_id from payment_request_payment_correction
       where id = ${c.correctionId}
          or (${c.idempotencyKey !== null} and request_id = ${id} and idempotency_key = ${c.idempotencyKey})
       order by (id = ${c.correctionId}) desc limit 1`;
    if (seen.length) {
      // 다른 요청에 이미 쓴 correction_id — 재전송이 아니라 그쪽 버그다. PK 충돌 500 대신 400으로 알려준다.
      if (seen[0].request_id !== id) return { kind: 'invalid', field: 'correction_id', error: '다른 요청에 이미 쓴 정정 식별자예요 — 새 correction_id로 보내 주세요' };
      return { kind: 'replayed', correctionId: seen[0].id, row: toRequest(cx) };
    }
    // 판정 순서(§4-1): 취소 → 지급 완료 → 판 불일치. 취소·지급 완료는 판과 무관한 종점이라 먼저 본다(그쪽 목 서버와 같은 순서).
    if (cx.status === 'cancelled') return { kind: 'conflict', code: 'request-cancelled', row: toRequest(cx) };
    if (cx.external_status === 'paid') return { kind: 'conflict', code: 'paid-locked', row: toRequest(cx) };
    // 그쪽이 본 revision은 toExternalItem이 내보낸 값과 같은 의미여야 한다(스위치 꺼짐이면 요청됨 = 0).
    const exposedRevision = isRevisionV2() ? cx.revision : 0;
    if (c.baseRevision !== exposedRevision) return { kind: 'conflict', code: 'revision-mismatch', row: toRequest(cx) };
    const before = cx.payment_method;
    const merged = mergePaymentMethodCorrection(before, c.patch);
    if (!merged.ok) return { kind: 'invalid', field: merged.field, error: merged.error };
    const at = new Date().toISOString();
    const mark = { correction_id: c.correctionId, at, by_id: c.operator.id, by_name: c.operator.name, reason: c.reason };
    // 명부(원본)에도 반영(057) — 정정이 "고친 항목만" 인플루언서 명부 수단에 병합한다(before로 어느 수단인지 가리고 patch만 얹는다, fee·기본 여부·안 고친 항목 보존).
    // 요청 스냅샷과 같은 트랜잭션이라 "요청은 고쳤는데 명부는 안 고쳐진" 중간 상태가 없다. 결과(반영/사유)는 정정 이력·호출 기록 문구에 실린다.
    const roster = await overwriteRosterFromCorrectionInTx(tx, cx.influencer_id, before, c.patch);
    await tx`
      insert into payment_request_payment_correction (id, request_id, idempotency_key, base_revision, patch, before, after, reason, operator_id, operator_name, roster_applied, roster_skip_reason)
      values (${c.correctionId}, ${id}, ${c.idempotencyKey}, ${c.baseRevision}, ${tx.json(asJson(c.patch))}, ${tx.json(asJson(before))}, ${tx.json(asJson(merged.after))},
              ${c.reason}, ${c.operator.id}, ${c.operator.name}, ${roster.applied}, ${roster.skipReason})`;
    // updated_at만 갱신 — 다음 폴링에 이 건이 다시 내려가고, 그쪽은 Item의 payment_method_correction.correction_id로 자기 정정의 회신임을 안다(§3-5).
    await tx`
      update payment_request
         set payment_method = ${tx.json(asJson(merged.after))}, payment_method_correction = ${tx.json(asJson(mark))}, updated_at = now()
       where id = ${id}`;
    const [saved] = await tx<RRow[]>`${R_SELECT(tx)} where id = ${id}`;
    const row = toRequest(saved);
    // 명부 타임라인에 남긴다 — 명부에도 자동 반영했음을 함께 적는다(rosterApplied). 반영 못 했으면(명부에 수단 없음) 담당자가 명부를 채우도록 유도한다.
    const payload: PaymentLogPayload = { requestId: row.id, amountGross: row.amountGross, currency: row.payoutCurrency, taskType: row.taskType, reason: c.reason,
      byName: c.operator.name, fields: merged.fields, rosterApplied: roster.applied };
    await insertAutoLog(tx, { influencerId: row.influencerId, eventType: 'payment_corrected', draftId: null, draftTitle: null, payload, authorId: null });
    return { kind: 'applied', correctionId: c.correctionId, row, rosterApplied: roster.applied, rosterSkipReason: roster.skipReason };
  });
}
