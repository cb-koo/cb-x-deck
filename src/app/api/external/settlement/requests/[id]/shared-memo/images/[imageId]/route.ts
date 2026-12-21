import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { deleteSharedMemoImage, getSharedMemoImage } from '@/lib/sharedMemoStore';
import { sharedMemoFiles } from '@/lib/sharedMemoFiles';
import { parseOptionalEditor } from '@/lib/sharedMemo';
import { openSharedMemoCall, codeJson, readJson, NO_STORE } from '@/lib/sharedMemoExternalRoute';

// 공용 메모 이미지 한 장 — 받기(GET, 바이트)·지우기(DELETE). 계약 §5·§6. 이 주소가 정산에 주는 고정 주소다(만료 없음, 정산 키로만 열림).
// 302가 아니라 바이트를 직접 준다(증빙 /proof와 같은 이유 — 리다이렉트를 안 따라가는 클라이언트가 조용히 실패하지 않게).
// 이미지 id는 요청 → 작업으로 찾은 그 작업의 이미지여야 한다 — 다른 작업의 이미지 id로는 받거나 지울 수 없다.
type Ctx = { params: Promise<{ id: string; imageId: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { id, imageId } = await ctx.params;
  const o = await openSharedMemoCall(req, 'GET', id);
  if (o.response) return o.response;
  try {
    const img = await getSharedMemoImage(getSql(), o.taskId, imageId);
    if (!img) {
      o.log(404, 'not-found', 'image-not-found');
      return codeJson(404, 'image-not-found');
    }
    const file = await sharedMemoFiles().download(img.path);
    if (!file) {
      o.log(404, 'not-found', 'storage-miss');
      return codeJson(404, 'image-not-found');
    }
    o.log(200, 'ok', 'image');
    return new NextResponse(file.body, { status: 200, headers: { ...NO_STORE, 'Content-Type': img.contentType } });
  } catch (e) {
    console.error('[shared-memo] 외부 이미지 받기 오류', { requestId: id, err: e instanceof Error ? e.message : String(e) });
    o.log(500, 'error', 'image');
    return codeJson(500, 'internal-error');
  }
}

export async function DELETE(req: Request, ctx: Ctx) {
  const { id, imageId } = await ctx.params;
  const o = await openSharedMemoCall(req, 'DELETE', id);
  if (o.response) return o.response;
  // 본문 { editor }는 선택 — 없으면 이름 '정산'으로 남긴다(31 §3 원문대로 본문 없이 보내도 된다)
  const editor = parseOptionalEditor(await readJson(req));
  try {
    const r = await deleteSharedMemoImage(getSql(), o.taskId, imageId, { actor: { product: 'settlement', id: editor.id, name: editor.name } }, sharedMemoFiles());
    if (r === 'task-not-found' || r === 'not-assigned') {
      o.log(404, 'not-found', 'task-deleted');
      return codeJson(404, 'task-deleted');
    }
    if (r === 'image-not-found') {
      o.log(404, 'not-found', 'image-not-found');
      return codeJson(404, 'image-not-found');
    }
    o.log(200, 'applied', 'image-deleted');
    return NextResponse.json({ deleted: true }, { headers: NO_STORE });
  } catch (e) {
    console.error('[shared-memo] 외부 이미지 지우기 오류', { requestId: id, err: e instanceof Error ? e.message : String(e) });
    o.log(500, 'error', 'image-delete');
    return codeJson(500, 'internal-error');
  }
}
