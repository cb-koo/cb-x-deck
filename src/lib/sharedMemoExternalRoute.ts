// 정산용 공용 메모 외부 API(094, 계약 docs/api/settlement-shared-memo-api.md)의 공통 입구 — 다섯 라우트가 같이 쓴다.
// 인증은 기존 정산 연동 키(SETTLEMENT_API_KEY) 그대로다. 이 키로 들어온 변경은 모두 정산(settlement)이 한 것으로 남긴다 — 본문 값을 믿지 않는다.
// 응답에는 계약에 적힌 키만 싣는다(오류는 { code }, 400만 { code, field }). 2026-12-21 정산 쪽과 합의.
import { NextResponse } from 'next/server';
import { getSql } from './db.ts';
import { bearerAuthorized } from './externalAuth.ts';
import { recordExternalCallSafe } from './externalApiLogAfter.ts';
import type { ExternalOutcome } from './externalLogCopy.ts';
import { resolveRequestTask } from './sharedMemoStore.ts';

export const NO_STORE = { 'Cache-Control': 'no-store' };

export type ExternalLog = (statusCode: number, outcome: ExternalOutcome, detail?: string | null) => void;
export type Opened =
  | { response: NextResponse; taskId: null; log: ExternalLog }
  | { response: null; taskId: string; log: ExternalLog };

// 키 확인 → 요청 → 작업. 호출 기록(recordExternalCallSafe)에는 본문을 넘기지 않는다 — 메모 글·이미지 base64가 기록에 남으면 안 된다(31 §3).
export async function openSharedMemoCall(req: Request, method: string, requestId: string): Promise<Opened> {
  const url = new URL(req.url);
  const base = { method, path: url.pathname, ip: req.headers.get('x-forwarded-for'), userAgent: req.headers.get('user-agent') };
  const log: ExternalLog = (statusCode, outcome, detail = null) =>
    recordExternalCallSafe({ ...base, requestId: outcome === 'unauthorized' ? undefined : requestId, statusCode, outcome, detail });
  if (!bearerAuthorized(req, 'SETTLEMENT_API_KEY')) {
    log(401, 'unauthorized');
    return { response: new NextResponse(null, { status: 401, headers: NO_STORE }), taskId: null, log };
  }
  let target: Awaited<ReturnType<typeof resolveRequestTask>>;
  try { target = await resolveRequestTask(getSql(), requestId); }
  catch (e) {
    console.error('[shared-memo] 요청 찾기 오류', { requestId, err: e instanceof Error ? e.message : String(e) });
    log(500, 'error', 'resolve');
    return { response: codeJson(500, 'internal-error'), taskId: null, log };
  }
  if (target.kind !== 'ok') {
    log(404, 'not-found', target.kind);
    return { response: codeJson(404, target.kind), taskId: null, log };
  }
  return { response: null, taskId: target.taskId, log };
}

export const codeJson = (status: number, code: string, field?: string) =>
  NextResponse.json(field ? { code, field } : { code }, { status, headers: NO_STORE });

export async function readJson(req: Request): Promise<unknown> {
  const raw = await req.text().catch(() => '');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
