// 캠페인 현황 슬랙 공유의 본체(스펙 2026-11-13 §6) — 라우트가 실제 의존성(DB·그리기·슬랙)을 넣어 부른다. 테스트는 가짜를 넣는다.
import type { Overview } from './campaignOverview.ts';
import { buildStatusMessage, type SlackBlock } from './campaignStatusSlack.ts';
import { buildRecapMessage } from './campaignRecapSlack.ts';
import { holidayOn } from './koreanHolidays.ts';
import { kstDate } from './datetime.ts';
import { addDays, weekStartOf } from './campaignJudgment.ts';
import { changeCountText, firstStatusSlotOfWeek, planChangeText, previousStatusSlot, slotLabel, summarizePlanChanges, type PlanEvent } from './planChanges.ts';
import { SlackApiError } from './slackUpload.ts';

// 보낼 수 있는 채널 — 운영 채널(#f-x-채널-통합관리)과 테스트 채널(#test-channel). 그 밖은 거부해 잘못 나가는 일을 막는다
export const ALLOWED_CHANNELS = ['C0AD9E5HE1K', 'C0CGWSFBDPV'] as const;
export const STATUS_PAGE_URL = 'https://cb-x-deck.vercel.app/campaigns/overview';

export type SendDeps = {
  now: () => Date;
  loadOverview: (weekParam: string | null) => Promise<Overview>;   // null = 이번 주
  // 계획 변경 내역의 재료 — campaignIds 캠페인의 (from, to] 사이 추가·삭제·진행 안 됨
  loadChanges: (campaignIds: string[], from: Date, to: Date) => Promise<PlanEvent[]>;
  renderPng: (o: Overview, at: Date, recap?: boolean) => Promise<ArrayBuffer>;
  upload: (png: ArrayBuffer) => Promise<string>;
  post: (channel: string, msg: { text: string; blocks: SlackBlock[] }) => Promise<{ ts: string }>;
  log: (msg: string) => void;
};
export type SendResult =
  | { skipped: 'holiday'; name: string }
  | { sent: true; channel: string; ts: string; withImage: boolean; holidayListMissing?: true };

type Msg = { text: string; blocks: SlackBlock[] };

// 현황(sendCampaignStatus)과 결산(sendCampaignRecap)이 함께 쓰는 순서: 공휴일 → 숫자 → 변경 내역 → 이미지 → 보내기
async function sendWith(channel: string, deps: SendDeps, kind: 'status' | 'recap', spec: {
  weekParam: (at: Date) => string | null;
  changes: (o: Overview, at: Date) => Promise<string | null>;
  build: (o: Overview, at: Date, imageFileId: string | null, changes: string | null) => Msg;
}): Promise<SendResult> {
  const tag = kind === 'recap' ? 'campaign-recap-slack' : 'campaign-status-slack';
  const at = deps.now();
  const h = holidayOn(kstDate(at.toISOString()));
  if (h && h !== 'unknown-year') return { skipped: 'holiday', name: h.name };
  // 목록에 없는 해는 보낸다 — 못 보내는 것보다 보내는 쪽이 덜 해롭다. 대신 목록을 채우라는 흔적을 남긴다
  if (h === 'unknown-year') deps.log(`${tag}: ${at.getUTCFullYear()}년 공휴일 목록이 없어요 — src/lib/koreanHolidays.ts에 추가해 주세요`);

  const o = await deps.loadOverview(spec.weekParam(at));
  let changes: string | null = null;
  if (o.cards.length > 0) {
    // 변경 내역이 실패해도 본 알림은 보낸다 — 덧붙이는 정보다
    try {
      changes = await spec.changes(o, at);
    } catch (e) {
      deps.log(`${tag}: 변경 내역 없이 보냄 — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  let imageFileId: string | null = null;
  if (o.cards.length > 0) {
    // 이미지가 실패해도 팀이 상황은 알 수 있게 글만이라도 보낸다
    try {
      imageFileId = await deps.upload(await deps.renderPng(o, at, kind === 'recap'));
    } catch (e) {
      deps.log(`${tag}: 이미지 없이 보냄 — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const missing = h === 'unknown-year' ? { holidayListMissing: true as const } : {};
  try {
    const { ts } = await deps.post(channel, spec.build(o, at, imageFileId, changes));
    return { sent: true, channel, ts, withImage: imageFileId !== null, ...missing };
  } catch (e) {
    // 올린 이미지가 끝내 처리되지 않아(invalid_blocks) 슬랙이 메시지를 거절했을 때만, 이미지 없이 한 번 더 보낸다.
    // 거절된 것이라 중복 발송이 아니다. 그 밖의 실패는 그대로 던진다 — 자동 재전송은 중복 발송 위험
    if (!(imageFileId && e instanceof SlackApiError && e.code === 'invalid_blocks')) throw e;
    deps.log(`${tag}: 이미지 블록이 거절돼 이미지 없이 다시 보냄(invalid_blocks)`);
    const { ts } = await deps.post(channel, spec.build(o, at, null, changes));
    return { sent: true, channel, ts, withImage: false, ...missing };
  }
}

const titleMap = (o: Overview) => {
  const m = new Map(o.cards.map((c) => [c.campaignId, c.title]));
  return (id: string) => m.get(id) ?? '지워진 캠페인';
};

// 현황(월 18:00, 수목금 10:30): 이번 주 주차 캠페인. 변경 내역 = 직전 현황 알림 회차 이후
export async function sendCampaignStatus(channel: string, deps: SendDeps): Promise<SendResult> {
  return sendWith(channel, deps, 'status', {
    weekParam: () => null,
    changes: async (o, at) => {
      const from = previousStatusSlot(at);
      const s = summarizePlanChanges(await deps.loadChanges(o.cards.map((c) => c.campaignId), from, at), titleMap(o));
      return planChangeText(`직전 알림(${slotLabel(from)}) 이후 계획 ${changeCountText(s)}`, s);
    },
    build: (o, at, imageFileId, changes) => buildStatusMessage(o, at, { pageUrl: STATUS_PAGE_URL, imageFileId, changes }),
  });
}

// 결산이 보는 주 = 보내는 날(한국)이 속한 주의 바로 전 주(월~일)
export function recapWeekStart(at: Date): string {
  return addDays(weekStartOf(kstDate(at.toISOString())), -7);
}

// 전주 결산(월 09:00): 지난주 주차 캠페인의 최종 결과.
// 변경 내역 = 그 주 첫 현황 알림(보통 월 18:00) 이후 결산 시점까지 — 팀이 처음 본 계획에서 얼마나 바뀌었는지. 사람별로 묶는다
export async function sendCampaignRecap(channel: string, deps: SendDeps): Promise<SendResult> {
  return sendWith(channel, deps, 'recap', {
    weekParam: recapWeekStart,
    changes: async (o, at) => {
      const from = firstStatusSlotOfWeek(o.week.weekStart);
      const s = summarizePlanChanges(await deps.loadChanges(o.cards.map((c) => c.campaignId), from, at), titleMap(o), { by: 'person' });
      const final = o.tiles.planned;
      // 기준점 계획 = 결산 − 추가 + 빠짐. 되살린 작업은 기록이 없어 실제와 조금 다를 수 있다 — 음수만은 막는다
      const start = Math.max(0, final - s.added + s.removed);
      const head = s.added === 0 && s.removed === 0
        ? `첫 알림(${slotLabel(from)}) 뒤 계획 변경 없음 (${final}건 그대로)`
        : `첫 알림(${slotLabel(from)}) 때 계획 ${start}건 → 결산 ${final}건 (${changeCountText(s)})`;
      return planChangeText(head, s);
    },
    build: (o, at, imageFileId, changes) => buildRecapMessage(o, at, { pageUrl: `${STATUS_PAGE_URL}?week=${o.week.weekStart}`, imageFileId, changes }),
  });
}

// 예약 실행 인증 — 시크릿 미설정이면 전부 거부(fail-closed, settlement auto-send와 같은 계약)
export function authorize(req: Request, secret: string | undefined): Response | null {
  if (!secret) return Response.json({ error: 'MEASURE_CRON_SECRET not configured' }, { status: 401 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
  return null;
}

export function pickChannel(body: { channel?: unknown }, envChannel: string | undefined): string | Response {
  const ch = typeof body.channel === 'string' && body.channel ? body.channel : envChannel;
  if (!ch || !(ALLOWED_CHANNELS as readonly string[]).includes(ch)) {
    return Response.json({ error: 'channel not allowed' }, { status: 400 });
  }
  return ch;
}
