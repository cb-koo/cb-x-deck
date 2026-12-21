import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { deleteSharedMemoImage, toScreenMemo } from '@/lib/sharedMemoStore';
import { sharedMemoFiles } from '@/lib/sharedMemoFiles';
import { SHARED_MEMO_NOT_ASSIGNED_MESSAGE } from '@/lib/sharedMemo';
import { TASK_NOT_FOUND_MESSAGE } from '@/lib/campaignTaskInput';
import { openScreenMemoCall } from '@/lib/sharedMemoScreenRoute';
import { productWebBoundary } from '@/lib/productWebBoundary';

// 공용 메모 이미지 지우기(우리 화면). 남이 올린 이미지도 지울 수 있다(공용, 31 §12-3) — 이력에 누가 지웠는지 남는다.
type Ctx = { params: Promise<{ id: string; taskId: string; imageId: string }> };

async function DELETEInternal(_req: Request, ctx: Ctx) {
  const { id, taskId, imageId } = await ctx.params;
  const o = await openScreenMemoCall(id, taskId);
  if (o.response) return o.response;
  const files = sharedMemoFiles();
  const r = await deleteSharedMemoImage(getSql(), o.taskId, imageId, { actor: o.actor, requireAssigned: true }, files);
  if (r === 'task-not-found') return NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 404 });
  if (r === 'not-assigned') return NextResponse.json({ error: SHARED_MEMO_NOT_ASSIGNED_MESSAGE, code: 'not-assigned' }, { status: 409 });
  if (r === 'image-not-found') return NextResponse.json({ error: '이미 지워진 이미지예요 — 새로 고쳐 확인해 주세요', code: 'image-not-found' }, { status: 404 });
  return NextResponse.json({ memo: await toScreenMemo(r.memo, files) });
}

export const DELETE = productWebBoundary(DELETEInternal);
