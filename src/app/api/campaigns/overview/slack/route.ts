import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { getCampaignOverview } from '@/lib/campaignOverviewStore';
import { sendCampaignStatus, sendCampaignRecap, authorize, pickChannel } from '@/lib/campaignStatusSend';
import { loadPlanEvents } from '@/lib/planChangesStore';
import { renderStatusPng } from '@/lib/statusImage/render';
import { uploadPrivateImage, postBlocks } from '@/lib/slackUpload';

// 캠페인 현황 슬랙 공유(스펙 2026-11-13 §6) — DB 예약 실행(scripts/campaign-status-slack-cron.sql)이 월 18:00, 수목금 10:30에, 결산은 월 09:00에 부른다.
// 로그인 대신 예약 실행 시크릿으로 막는다(settlement auto-send와 같은 MEASURE_CRON_SECRET). 본문 { channel }로 테스트 채널에 보낼 수 있다(허용 목록만).
// 본문 { kind: 'recap' }이면 전주 결산(월 09:00 예약)을 보낸다. 없으면 현황.
export const maxDuration = 60;

export async function POST(req: Request) {
  const denied = authorize(req, process.env.MEASURE_CRON_SECRET);
  if (denied) return denied;
  const body = (await req.json().catch(() => ({}))) as { channel?: unknown; kind?: unknown };
  const channel = pickChannel(body, process.env.SLACK_STATUS_CHANNEL);
  if (typeof channel !== 'string') return channel;
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) return NextResponse.json({ error: 'SLACK_BOT_TOKEN not configured' }, { status: 500 });

  const sql = getSql();
  const recap = body.kind === 'recap';
  try {
    const send = recap ? sendCampaignRecap : sendCampaignStatus;
    const r = await send(channel, {
      now: () => new Date(),
      loadOverview: (week) => getCampaignOverview(sql, week),
      loadChanges: (ids, from, to) => loadPlanEvents(sql, ids, from, to),
      renderPng: renderStatusPng,
      upload: (png) => uploadPrivateImage(token, png, recap ? 'campaign-recap.png' : 'campaign-status.png', recap ? '캠페인 결산' : '캠페인 현황'),
      post: (ch, msg) => postBlocks(token, ch, msg),
      log: (m) => console.warn(m),
    });
    return NextResponse.json(r);
  } catch (e) {
    // 토큰은 오류 메시지에 들어가지 않는다(slackUpload가 보장) — 원인만 남긴다
    const message = e instanceof Error ? e.message : String(e);
    console.error(`${recap ? 'campaign-recap-slack' : 'campaign-status-slack'} failed: ${message}`);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
