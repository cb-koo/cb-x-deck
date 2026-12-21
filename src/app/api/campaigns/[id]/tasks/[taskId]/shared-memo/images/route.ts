import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { addSharedMemoImage, toScreenImage, toScreenMemo } from '@/lib/sharedMemoStore';
import { sharedMemoFiles } from '@/lib/sharedMemoFiles';
import { checkImageBytes, normalizeMime, SCREEN_SIGN_SECONDS, SHARED_MEMO_LIMIT_MESSAGE, SHARED_MEMO_MAX_IMAGE_BYTES, SHARED_MEMO_NOT_ASSIGNED_MESSAGE, SHARED_MEMO_TOO_LARGE_MESSAGE } from '@/lib/sharedMemo';
import { TASK_NOT_FOUND_MESSAGE } from '@/lib/campaignTaskInput';
import { openScreenMemoCall } from '@/lib/sharedMemoScreenRoute';
import { productWebBoundary } from '@/lib/productWebBoundary';

// 공용 메모 이미지 올리기(우리 화면) — 브라우저가 저장소에 직접 올리지 않고 이 서버를 거친다(버킷에 정책이 없다).
// 그래야 5장·2MB·형식 규칙과 이력이 정산 경로와 똑같이 지켜진다. 본문은 multipart의 file 하나.
type Ctx = { params: Promise<{ id: string; taskId: string }> };

async function POSTInternal(req: Request, ctx: Ctx) {
  const { id, taskId } = await ctx.params;
  const o = await openScreenMemoCall(id, taskId);
  if (o.response) return o.response;
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: '올릴 이미지를 골라 주세요' }, { status: 400 });
  const contentType = normalizeMime(file.type);
  if (!contentType) return NextResponse.json({ error: 'PNG·JPG·WebP 이미지만 올릴 수 있어요' }, { status: 400 });
  if (file.size > SHARED_MEMO_MAX_IMAGE_BYTES) return NextResponse.json({ error: SHARED_MEMO_TOO_LARGE_MESSAGE }, { status: 413 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const bad = checkImageBytes(bytes, contentType);
  if (bad) return NextResponse.json({ error: bad.status === 413 ? SHARED_MEMO_TOO_LARGE_MESSAGE : '이미지 파일을 읽지 못했어요 — PNG·JPG·WebP 파일인지 확인해 주세요' }, { status: bad.status });
  const files = sharedMemoFiles();
  const r = await addSharedMemoImage(getSql(), o.taskId, { contentType, bytes, actor: o.actor, requireAssigned: true }, files);
  if (r === 'task-not-found') return NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 404 });
  if (r === 'not-assigned') return NextResponse.json({ error: SHARED_MEMO_NOT_ASSIGNED_MESSAGE, code: 'not-assigned' }, { status: 409 });
  if (r === 'limit') return NextResponse.json({ error: SHARED_MEMO_LIMIT_MESSAGE, code: 'image-limit' }, { status: 409 });
  const memo = await toScreenMemo(r.memo, files);
  const signed = await files.sign([r.image.path], SCREEN_SIGN_SECONDS).catch(() => new Map<string, string>());
  return NextResponse.json({ image: toScreenImage(r.image, signed.get(r.image.path) ?? null), memo }, { status: 201 });
}

export const POST = productWebBoundary(POSTInternal);
