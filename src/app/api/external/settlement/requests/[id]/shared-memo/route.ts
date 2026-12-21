import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { getSharedMemo, saveSharedMemoText } from '@/lib/sharedMemoStore';
import { parseMemoPut, toExternalSharedMemo } from '@/lib/sharedMemo';
import { openSharedMemoCall, codeJson, readJson, NO_STORE } from '@/lib/sharedMemoExternalRoute';

// 공용 메모 읽기·글 저장(정산 → 우리, 094). 계약: docs/api/settlement-shared-memo-api.md §2·§3. 설계 31 §3·§4.
// 판 번호(memo_version)는 글만 지킨다 — 받은 base_memo_version이 지금 판과 다르면 409와 최신 메모. 같은 글을 다시 보내면 판과 상관없이 200.
// 메모를 저장해도 payment_request.updated_at은 바뀌지 않는다(정산 폴링에 다시 흘러가지 않는다, 31 §10).
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const o = await openSharedMemoCall(req, 'GET', id);
  if (o.response) return o.response;
  try {
    const memo = await getSharedMemo(getSql(), o.taskId);
    o.log(200, 'ok');
    return NextResponse.json(toExternalSharedMemo(memo, new URL(req.url).origin, id), { headers: NO_STORE });
  } catch (e) {
    console.error('[shared-memo] 외부 읽기 오류', { requestId: id, err: e instanceof Error ? e.message : String(e) });
    o.log(500, 'error');
    return codeJson(500, 'internal-error');
  }
}

export async function PUT(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const o = await openSharedMemoCall(req, 'PUT', id);
  if (o.response) return o.response;
  const parsed = parseMemoPut(await readJson(req));
  if (!parsed.ok) {
    o.log(400, 'bad-request', parsed.field);
    return codeJson(400, 'bad-request', parsed.field);
  }
  const origin = new URL(req.url).origin;
  try {
    const r = await saveSharedMemoText(getSql(), o.taskId, {
      baseMemoVersion: parsed.value.baseMemoVersion, text: parsed.value.text,
      actor: { product: 'settlement', id: parsed.value.editor.id, name: parsed.value.editor.name },
    });
    if (r === 'task-not-found' || r === 'not-assigned') {   // 요청을 찾은 뒤 그 사이 작업이 지워졌다(not-assigned는 정산 경로에선 나지 않는다)
      o.log(404, 'not-found', 'task-deleted');
      return codeJson(404, 'task-deleted');
    }
    if (r.kind === 'conflict') {
      o.log(409, 'conflict', 'memo-version-conflict');
      return NextResponse.json({ code: 'memo-version-conflict', memo: toExternalSharedMemo(r.memo, origin, id) }, { status: 409, headers: NO_STORE });
    }
    o.log(200, 'applied', r.kind);   // saved | unchanged
    return NextResponse.json(toExternalSharedMemo(r.memo, origin, id), { headers: NO_STORE });
  } catch (e) {
    console.error('[shared-memo] 외부 저장 오류', { requestId: id, err: e instanceof Error ? e.message : String(e) });
    o.log(500, 'error');
    return codeJson(500, 'internal-error');
  }
}
