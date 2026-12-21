// 캠페인 현황 슬랙의 '계획 변경 내역'(koo 12-21) — 순수 함수. 알림마다 계획 건수가 늘어 진행률이 들쭉날쭉해 보이는 이유를
// "직전 알림 때 N건 → 지금 M건"과 추가(사람별, 캠페인별)·삭제(사람별)·취소(캠페인별)로 짧게 보여준다(koo 12-21 2차 문구).
// 재료(PlanEvent)는 planChangesStore가 DB에서 읽는다.
//
// 지금 DB에 남는 것만 쓴다(마이그레이션 없음):
//  - 추가: campaign_task.created_at·created_by(사람·시각 모두)
//  - 삭제: campaign_task_deletion.deleted_at·deleted_by_name(사람·시각 모두)
//  - 취소(화면의 [진행 안 됨]): campaign_task.cancelled_at — 날짜만 있고 누가 했는지는 남지 않아 캠페인별로만 보여준다
//  - 예정일 변경: 기록이 없어 아직 못 보여준다
import { holidayOn } from './koreanHolidays.ts';
import { kstDate, kstDateTime } from './datetime.ts';
import { formatDateKo } from './campaignJudgment.ts';

export type PlanEventKind = 'add' | 'delete' | 'cancel';
export interface PlanEvent {
  kind: PlanEventKind;
  at: string;              // ISO. 취소는 시각이 없어 그날(한국)의 대표 시각 — planChangesStore 참고
  who: string | null;      // 취소는 늘 null(기록 없음)
  campaignId: string;
}

// ── 직전 현황 알림 시각 ─────────────────────────────────────────────
// 현황 알림 예약: 월 18:00, 수·목·금 10:30(한국). 공휴일엔 보내지 않았으니 건너뛴다.
// 보낸 기록을 DB에 따로 두지 않고 예약표에서 거꾸로 찾는다 — 손으로 보낸 테스트 발송은 '직전 알림'으로 치지 않는다.
const STATUS_SLOTS: Record<number, string> = { 1: '18:00', 3: '10:30', 4: '10:30', 5: '10:30' };   // 요일(0=일) → 한국 시각

const kstSlot = (ymd: string, hm: string) => new Date(`${ymd}T${hm}:00+09:00`);
const prevDay = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const nextDay = (ymd: string) => new Date(Date.parse(`${ymd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const dowOf = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay();

// now보다 앞선 가장 가까운 예약 회차. 예약 실행이 몇 초 늦게 도착해도 '지금 회차'를 직전으로 잡지 않게 5분 여유를 둔다
export function previousStatusSlot(now: Date): Date {
  const cutoff = now.getTime() - 5 * 60_000;
  let ymd = kstDate(now.toISOString());
  for (let i = 0; i < 21; i++, ymd = prevDay(ymd)) {
    const hm = STATUS_SLOTS[dowOf(ymd)];
    if (!hm) continue;
    const at = kstSlot(ymd, hm);
    if (at.getTime() >= cutoff) continue;
    const h = holidayOn(ymd);
    if (h && h !== 'unknown-year') continue;   // 공휴일 회차는 보내지 않았다
    return at;
  }
  return new Date(cutoff - 7 * 86_400_000);    // 도달하지 않는다(3주 안에 회차가 없을 수 없다) — 안전한 기본값
}

// 그 주(월~일) 첫 현황 알림 회차 — 결산의 변경 내역 기준점. 팀이 그 주 계획을 처음 본 순간이다.
// 그 주에 보낸 회차가 하나도 없으면(전부 공휴일) 월요일 00:00
export function firstStatusSlotOfWeek(weekStart: string): Date {
  for (let i = 0, ymd = weekStart; i < 7; i++, ymd = nextDay(ymd)) {
    const hm = STATUS_SLOTS[dowOf(ymd)];
    if (!hm) continue;
    const h = holidayOn(ymd);
    if (h && h !== 'unknown-year') continue;
    return kstSlot(ymd, hm);
  }
  return new Date(`${weekStart}T00:00:00+09:00`);
}

// '목 10:30' — 직전 알림은 늘 일주일 안이라 요일과 시각이면 충분하다(koo 12-21)
export function slotLabel(at: Date): string {
  const kst = kstDateTime(at.toISOString());
  const dow = formatDateKo(kst.slice(0, 10)).split(' ')[1];
  return `${dow} ${kst.slice(11, 16)}`;
}

// ── 표시 이름 ───────────────────────────────────────────────────────
// member.name이 한글이면 그대로, 아니면 아래 표의 한국어 표시 이름, 표에도 없으면 첫 단어.
// 새 팀원이 영문 이름으로 들어오면 여기에 한 줄 더한다.
const DISPLAY_NAME: Record<string, string> = { 'moeka aramaki': '모에카' };
export function displayName(name: string | null): string {
  const n = (name ?? '').trim();
  if (!n) return '알 수 없음';
  if (/[가-힣]/.test(n)) return n;
  return DISPLAY_NAME[n.toLowerCase()] ?? n.split(/\s+/)[0];
}

// ── 요약 ─────────────────────────────────────────────────────────────
const CAMPS_PER_PERSON = 3;   // 사람 한 명 괄호 안 캠페인 상한(넘치면 '외 N곳')
const CAMPS_CANCEL = 5;       // 취소 줄 캠페인 상한
const PEOPLE_MAX = 3;         // 한 줄 사람 상한(넘치면 '외 N명')

export interface PlanChangeSummary {
  added: number; deleted: number; cancelled: number;
  removed: number;           // 삭제 + 취소
  lines: string[];           // '추가 11건: 박구건 6 (백수약국 5, 서울SY피부과 1) · 모에카 5 (더스퀘어치과 5)' — 0건인 줄은 없다
}

type Count = [string, number];
const tally = (keys: string[]): Count[] => {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  // 많은 순, 같으면 이름순
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko'));
};
const capList = (xs: Count[], max: number): string => {
  const shown = xs.slice(0, max).map(([k, n]) => `${k} ${n}`);
  if (xs.length > max) shown.push(`외 ${xs.length - max}곳`);
  return shown.join(', ');
};

// 사람별 묶음: '박구건 6 (백수약국 5, 서울SY피부과 1) · 모에카 5 (더스퀘어치과 5)'. 한 사람뿐이면 사람 뒤 숫자는 줄 머리와 같아 뺀다
function byPerson(events: PlanEvent[], titleOf: (id: string) => string): string {
  const people = tally(events.map((e) => displayName(e.who)));
  const parts = people.slice(0, PEOPLE_MAX).map(([who, n]) => {
    const camps = tally(events.filter((e) => displayName(e.who) === who).map((e) => titleOf(e.campaignId)));
    return `${who}${people.length > 1 ? ` ${n}` : ''} (${capList(camps, CAMPS_PER_PERSON)})`;
  });
  if (people.length > PEOPLE_MAX) {
    const rest = people.slice(PEOPLE_MAX);
    parts.push(`외 ${rest.length}명 ${rest.reduce((s, [, n]) => s + n, 0)}`);
  }
  return parts.join(' · ');
}

export function summarizePlanChanges(events: PlanEvent[], titleOf: (campaignId: string) => string): PlanChangeSummary {
  const adds = events.filter((e) => e.kind === 'add');
  const dels = events.filter((e) => e.kind === 'delete');
  const cancels = events.filter((e) => e.kind === 'cancel');
  const lines: string[] = [];
  if (adds.length) lines.push(`추가 ${adds.length}건: ${byPerson(adds, titleOf)}`);
  if (dels.length) lines.push(`삭제 ${dels.length}건: ${byPerson(dels, titleOf)}`);
  // 취소는 누가 했는지 기록이 없어 캠페인별로만
  if (cancels.length) lines.push(`취소 ${cancels.length}건: ${capList(tally(cancels.map((e) => titleOf(e.campaignId))), CAMPS_CANCEL)}`);
  return { added: adds.length, deleted: dels.length, cancelled: cancels.length, removed: dels.length + cancels.length, lines };
}

// 기준점 계획 = 지금 − 추가 + 빠짐. 되살린 작업은 기록이 없어 실제와 조금 다를 수 있다 — 음수만은 막는다
export const plannedBefore = (now: number, s: PlanChangeSummary) => Math.max(0, now - s.added + s.removed);

// 슬랙 mrkdwn 본문.
// 바뀜: '📝 계획 변경: 직전 알림(목 10:30) 때 55건 → 지금 66건' + 줄들
// 그대로: '📝 계획 변경 없음: 직전 알림(목 10:30) 때와 같은 66건'
// since = '직전 알림(목 10:30)', nowLabel = '지금' | '결산'
export function planChangeText(since: string, nowLabel: string, planned: number, s: PlanChangeSummary): string {
  if (!s.lines.length) return `📝 계획 변경 없음: ${since} 때와 같은 ${planned}건`;
  return [`📝 계획 변경: ${since} 때 ${plannedBefore(planned, s)}건 → ${nowLabel} ${planned}건`, ...s.lines.map((l) => `• ${l}`)].join('\n');
}
