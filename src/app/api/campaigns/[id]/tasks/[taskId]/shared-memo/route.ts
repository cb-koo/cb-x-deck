import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { getSharedMemo, saveSharedMemoText, toScreenMemo } from '@/lib/sharedMemoStore';
import { sharedMemoFiles } from '@/lib/sharedMemoFiles';
import { parseTextField, conflictMessage, SHARED_MEMO_MAX_TEXT, SHARED_MEMO_NOT_ASSIGNED_MESSAGE } from '@/lib/sharedMemo';
import { TASK_NOT_FOUND_MESSAGE } from '@/lib/campaignTaskInput';
import { openScreenMemoCall } from '@/lib/sharedMemoScreenRoute';
import { productWebBoundary } from '@/lib/productWebBoundary';

// 작업 패널의 공용 메모(정산팀과 함께, 094) — 읽기·글 저장. 정산 외부 API와 같은 저장 함수·같은 판 번호 규칙(31 §4).
// 저장은 버튼으로만(칸을 벗어날 때 자동 저장하지 않는다, 31 §9). 인플루언서 배정 전에는 쓰지 못한다(31 §7, 서버도 막는다).
type Ctx = { params: Promise<{ id: string; taskId: string }> };

async function GETInternal(_req: Request, ctx: Ctx) {
  const { id, taskId } = await ctx.params;
  const o = await openScreenMemoCall(id, taskId);
  if (o.response) return o.response;
  const memo = await toScreenMemo(await getSharedMemo(getSql(), o.taskId), sharedMemoFiles());
  return NextResponse.json({ memo });
}

async function PUTInternal(req: Request, ctx: Ctx) {
  const { id, taskId } = await ctx.params;
  const o = await openScreenMemoCall(id, taskId);
  if (o.response) return o.response;
  const body = await req.json().catch(() => null) as { baseMemoVersion?: unknown; text?: unknown } | null;
  const base = body?.baseMemoVersion;
  const text = parseTextField(body?.text);
  if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) return NextResponse.json({ error: '화면을 새로 고친 뒤 다시 저장해 주세요' }, { status: 400 });
  if (text === null) return NextResponse.json({ error: `공용 메모는 ${SHARED_MEMO_MAX_TEXT.toLocaleString('ko-KR')}자까지예요` }, { status: 400 });
  const sql = getSql();
  const r = await saveSharedMemoText(sql, o.taskId, { baseMemoVersion: base, text, actor: o.actor, requireAssigned: true });
  if (r === 'task-not-found') return NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 404 });
  if (r === 'not-assigned') return NextResponse.json({ error: SHARED_MEMO_NOT_ASSIGNED_MESSAGE, code: 'not-assigned' }, { status: 409 });
  const memo = await toScreenMemo(r.memo, sharedMemoFiles());
  if (r.kind === 'conflict') return NextResponse.json({ error: conflictMessage(r.memo), code: 'memo-version-conflict', memo }, { status: 409 });
  return NextResponse.json({ memo, result: r.kind });
}

export const GET = productWebBoundary(GETInternal);
export const PUT = productWebBoundary(PUTInternal);
