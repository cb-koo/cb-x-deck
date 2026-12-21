// 우리 화면(작업 패널)용 공용 메모 내부 API의 공통 입구 — 로그인한 팀원만, 그 캠페인의 작업만.
// 쓰는 사람은 x-deck(우리) — 정산 키 라우트와 같은 저장 함수를 부르고 판 번호 규칙도 같다(31 §4).
import { NextResponse } from 'next/server';
import { getSql } from './db.ts';
import { requireMember } from './authGuard.ts';
import { isUuidLike } from './uuid.ts';
import { TASK_NOT_FOUND_MESSAGE } from './campaignTaskInput.ts';
import type { MemoActor } from './sharedMemo.ts';

export type ScreenOpened = { response: NextResponse; actor: null; taskId: null } | { response: null; actor: MemoActor; taskId: string };

export async function openScreenMemoCall(campaignId: string, taskId: string): Promise<ScreenOpened> {
  const gate = await requireMember();
  if (gate.response) return { response: gate.response, actor: null, taskId: null };
  const notFound = { response: NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 404 }), actor: null, taskId: null } as const;
  if (!isUuidLike(campaignId) || !isUuidLike(taskId)) return notFound;
  const [t] = await getSql()<Array<{ campaign_id: string }>>`select campaign_id from campaign_task where id = ${taskId}`;
  if (!t || t.campaign_id !== campaignId) return notFound;
  return { response: null, actor: { product: 'x-deck', id: gate.member.id, name: gate.member.name }, taskId };
}
