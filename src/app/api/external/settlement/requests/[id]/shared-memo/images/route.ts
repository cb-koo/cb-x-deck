import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { addSharedMemoImage } from '@/lib/sharedMemoStore';
import { sharedMemoFiles } from '@/lib/sharedMemoFiles';
import { parseImagePost, toExternalImage } from '@/lib/sharedMemo';
import { openSharedMemoCall, codeJson, readJson, NO_STORE } from '@/lib/sharedMemoExternalRoute';

// 공용 메모 이미지 올리기(정산 → 우리, 094). 계약 §4. 파일은 우리 비공개 버킷에만 저장한다 — 정산에는 고정 주소만 돌려준다(31 §6).
// 본문 { filename, content_type, data_base64, editor }. 6장째 409 image-limit, 2MB 초과 413 image-too-large. 판 번호는 바뀌지 않는다.
type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const o = await openSharedMemoCall(req, 'POST', id);
  if (o.response) return o.response;
  const parsed = parseImagePost(await readJson(req));
  if (!parsed.ok) {
    // 413도 호출 기록의 결과 칸에는 bad-request로 남긴다(043의 결과 목록에 맞춰) — 무엇이었는지는 detail로 가른다
    o.log(parsed.status, 'bad-request', parsed.code === 'image-too-large' ? 'image-too-large' : parsed.field);
    return parsed.code === 'image-too-large' ? codeJson(413, 'image-too-large') : codeJson(400, 'bad-request', parsed.field);
  }
  try {
    const r = await addSharedMemoImage(getSql(), o.taskId, {
      contentType: parsed.value.contentType, bytes: parsed.value.bytes,
      actor: { product: 'settlement', id: parsed.value.editor.id, name: parsed.value.editor.name },
    }, sharedMemoFiles());
    if (r === 'task-not-found' || r === 'not-assigned') {
      o.log(404, 'not-found', 'task-deleted');
      return codeJson(404, 'task-deleted');
    }
    if (r === 'limit') {
      o.log(409, 'conflict', 'image-limit');
      return codeJson(409, 'image-limit');
    }
    o.log(201, 'applied', 'image-added');
    return NextResponse.json({ image: toExternalImage(r.image, new URL(req.url).origin, id) }, { status: 201, headers: NO_STORE });
  } catch (e) {
    console.error('[shared-memo] 외부 이미지 올리기 오류', { requestId: id, err: e instanceof Error ? e.message : String(e) });
    o.log(500, 'error', 'image-upload');
    return codeJson(500, 'internal-error');
  }
}
