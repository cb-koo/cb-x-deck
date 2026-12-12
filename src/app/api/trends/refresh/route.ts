import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { requireMember } from '@/lib/authGuard';
import { runUsRefresh, usRefreshStatus, UsListMissing } from '@/lib/trendUsCollect';
import { usDepsFromEnv } from '@/lib/trendUsDeps';

// 미국 검색 트렌드 [지금 갱신](스펙 2026-12-12 '수집') — 팀원이 누르거나, 매달 1~2일 DB 예약(scripts/trends-us-cron.sql)이 부른다.
// 한 번에 다 못 끝내면 { status: 'running' }을 돌려주고, 다음 호출이 이어 한다. 이번 달을 이미 받았으면 { status: 'fresh' }.
export const maxDuration = 300;

const marketOk = (req: Request) => new URL(req.url).searchParams.get('market') === 'us';

// 예약 실행은 일본 수집과 같은 시크릿(Vault 'measure_cron_secret')으로 들어온다
function cronAuthorized(req: Request): boolean {
  const secret = process.env.MEASURE_CRON_SECRET;
  return !!secret && req.headers.get('authorization') === `Bearer ${secret}`;
}

export async function GET(req: Request) {
  const gate = await requireMember();
  if (gate.response) return gate.response;
  if (!marketOk(req)) return NextResponse.json({ error: 'market=us만 돼요' }, { status: 400 });
  return NextResponse.json(await usRefreshStatus(getSql()));
}

export async function POST(req: Request) {
  if (!cronAuthorized(req)) {
    const gate = await requireMember();
    if (gate.response) return gate.response;
  }
  if (!marketOk(req)) return NextResponse.json({ error: 'market=us만 돼요' }, { status: 400 });
  try {
    return NextResponse.json(await runUsRefresh(getSql(), await usDepsFromEnv(), { deadlineMs: 270_000 }));
  } catch (e) {
    if (e instanceof UsListMissing) return NextResponse.json({ error: e.message }, { status: 409 });
    throw e;
  }
}
