// 캠페인 현황 슬랙의 '계획 변경 내역'(koo 12-21) — 순수 함수. 알림마다 계획 건수가 늘어 진행률이 들쭉날쭉해 보이는 이유를
// "누가, 언제, 어느 캠페인에 무엇을 했는지"로 짧게 보여준다. 재료(PlanEvent)는 planChangesStore가 DB에서 읽는다.
//
// 지금 DB에 남는 것만 쓴다(마이그레이션 없음):
//  - 추가: campaign_task.created_at·created_by(사람·시각 모두)
//  - 삭제: campaign_task_deletion.deleted_at·deleted_by_name(사람·시각 모두)
//  - 진행 안 됨(취소): campaign_task.cancelled_at — 날짜만 있고 누가 했는지는 남지 않는다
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

// '12/19 (금) 10:30'
export function slotLabel(at: Date): string {
  const kst = kstDateTime(at.toISOString());
  const [md, dow] = formatDateKo(kst.slice(0, 10)).split(' ');
  return `${md} (${dow}) ${kst.slice(11, 16)}`;
}

// ── 요약 ─────────────────────────────────────────────────────────────
export const CHANGE_LINES_MAX = 4;       // 줄 수 상한(넘치면 '외 N건')
const CAMPS_PER_LINE = 4;                // 한 줄에 캠페인 4곳까지(넘치면 '외 N곳')
const CANCEL_WHO = '진행 안 됨';          // 취소는 사람 기록이 없어 행동 이름으로 묶는다

export interface PlanChangeSummary {
  added: number; removed: number;        // removed = 삭제 + 진행 안 됨
  deleted: number; cancelled: number;
  lines: string[];                       // '12/16 moeka aramaki: 미모드림 +5, 서울SY피부과 +2'
  moreCount: number;                     // 줄에 못 담은 작업 수
}

const signed = (plus: number, minus: number) =>
  [plus > 0 ? `+${plus}` : null, minus > 0 ? `−${minus}` : null].filter(Boolean).join(' ');

// by='day'(현황): 같은 날(한국) + 같은 사람으로 한 줄 — '12/16 moeka aramaki: 미모드림 +5, 서울SY피부과 +2'
// by='person'(결산): 한 주를 사람별로 한 줄, 날짜는 범위로 — 'moeka aramaki (12/15~12/19): 더스퀘어치과 +5 −1, ...'
// 그 안에서 캠페인별 +/−. 줄은 시간순(그 줄의 첫 변경), 캠페인은 많이 바뀐 순(동점은 이름순).
export function summarizePlanChanges(
  events: PlanEvent[], titleOf: (campaignId: string) => string, opts: { by?: 'day' | 'person' } = {},
): PlanChangeSummary {
  const by = opts.by ?? 'day';
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at));
  type Group = { firstDay: string; lastDay: string; who: string; first: string; camps: Map<string, { plus: number; minus: number }> };
  const groups = new Map<string, Group>();
  for (const e of sorted) {
    const day = kstDate(e.at);
    const who = e.kind === 'cancel' ? CANCEL_WHO : (e.who?.trim() || '알 수 없음');
    const key = by === 'day' ? `${day}\u0000${who}` : who;
    let g = groups.get(key);
    if (!g) { g = { firstDay: day, lastDay: day, who, first: e.at, camps: new Map() }; groups.set(key, g); }
    g.lastDay = day;   // 시간순으로 돌므로 마지막 값이 가장 늦은 날
    const title = titleOf(e.campaignId);
    const c = g.camps.get(title) ?? { plus: 0, minus: 0 };
    if (e.kind === 'add') c.plus++; else c.minus++;
    g.camps.set(title, c);
  }

  const md = (ymd: string) => formatDateKo(ymd).split(' ')[0];
  const ordered = [...groups.values()].sort((a, b) => a.first.localeCompare(b.first));
  const render = (g: Group): { line: string; count: number } => {
    const camps = [...g.camps.entries()].sort((a, b) =>
      (b[1].plus + b[1].minus) - (a[1].plus + a[1].minus) || a[0].localeCompare(b[0], 'ko'));
    const shown = camps.slice(0, CAMPS_PER_LINE).map(([t, c]) => `${t} ${signed(c.plus, c.minus)}`);
    const rest = camps.slice(CAMPS_PER_LINE);
    if (rest.length) {
      const p = rest.reduce((s, [, c]) => s + c.plus, 0), m = rest.reduce((s, [, c]) => s + c.minus, 0);
      shown.push(`외 ${rest.length}곳 ${signed(p, m)}`);
    }
    const count = camps.reduce((s, [, c]) => s + c.plus + c.minus, 0);
    const head = by === 'day'
      ? `${md(g.firstDay)} ${g.who}`
      : `${g.who} (${g.firstDay === g.lastDay ? md(g.firstDay) : `${md(g.firstDay)}~${md(g.lastDay)}`})`;
    return { line: `${head}: ${shown.join(', ')}`, count };
  };
  const rendered = ordered.map(render);
  // 줄이 상한을 넘으면 마지막 한 줄을 '외 N건'에 내준다 — 전체가 상한+1줄을 넘지 않게
  const fits = rendered.length <= CHANGE_LINES_MAX + 1;
  const visible = fits ? rendered : rendered.slice(0, CHANGE_LINES_MAX);
  const hidden = fits ? [] : rendered.slice(CHANGE_LINES_MAX);

  const added = events.filter((e) => e.kind === 'add').length;
  const deleted = events.filter((e) => e.kind === 'delete').length;
  const cancelled = events.filter((e) => e.kind === 'cancel').length;
  return {
    added, deleted, cancelled, removed: deleted + cancelled,
    lines: visible.map((r) => r.line),
    moreCount: hidden.reduce((s, r) => s + r.count, 0),
  };
}

// 머리 한 줄의 숫자 부분 — '+7건', '+7건, −2건', '변경 없음'
export function changeCountText(s: PlanChangeSummary): string {
  if (s.added === 0 && s.removed === 0) return '변경 없음';
  return [s.added ? `+${s.added}건` : null, s.removed ? `−${s.removed}건` : null].filter(Boolean).join(', ');
}

// 슬랙 mrkdwn 본문 — 머리 줄 + 사람·날짜별 줄 + '외 N건'
export function planChangeText(head: string, s: PlanChangeSummary): string {
  const lines = [`📝 ${head}`];
  for (const l of s.lines) lines.push(`• ${l}`);
  if (s.moreCount > 0) lines.push(`• 외 ${s.moreCount}건`);
  return lines.join('\n');
}
