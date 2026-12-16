import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { requireMember } from '@/lib/authGuard';
import { isUuidLike } from '@/lib/uuid';
import { getTask, saveGuideMessageKo } from '@/lib/campaignTaskStore';
import { TASK_NOT_FOUND_MESSAGE } from '@/lib/campaignTaskInput';
import { resolveGuideMessageKo } from '@/lib/guideMessage';
import { translateGuideMessage } from '@/lib/translateGuideMessage';

// 안내 메시지 한국어 번역(093) — [한국어로 보기]. 저장된 안내 메시지를 서버가 읽어 번역한다(화면이 보낸 글을 번역기로 쓰지 못하게,
// 원고 번역 라우트와 같은 태도). 최신 번역이 저장돼 있으면 부르지 않고 돌려준다. 번역은 작업에 저장해 다음부터 바로 뜬다.
type Ctx = { params: Promise<{ id: string; taskId: string }> };

export async function POST(_req: Request, ctx: Ctx) {
  const gate = await requireMember();
  if (gate.response) return gate.response;
  const { id, taskId } = await ctx.params;
  if (!isUuidLike(id) || !isUuidLike(taskId)) return NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 404 });
  try {
    const sql = getSql();
    const task = await getTask(sql, taskId);
    if (!task || task.campaignId !== id) return NextResponse.json({ error: TASK_NOT_FOUND_MESSAGE }, { status: 404 });
    const r = await resolveGuideMessageKo(task.guideMessage, task.guideMessageKo, (t) => translateGuideMessage(t));
    if (r.kind === 'empty') return NextResponse.json({ error: '번역할 안내 메시지가 없어요' }, { status: 400 });
    if (r.kind === 'failed') return NextResponse.json({ error: '번역하지 못했어요. 잠시 뒤 다시 눌러 주세요.' }, { status: 502 });
    // 번역하는 사이 글이 바뀌었으면 저장하지 않고 이번 번역만 보여 준다(화면은 원문과 함께 '글이 바뀌었어요'로 판정)
    if (r.kind === 'translated') await saveGuideMessageKo(sql, taskId, task.guideMessage, r.text);
    return NextResponse.json({ guideMessageKo: { source: task.guideMessage, text: r.text } });
  } catch (e) {
    console.error('[task] 안내 메시지 번역 오류', { taskId, err: e instanceof Error ? e.message : String(e) });
    return NextResponse.json({ error: '번역하지 못했어요. 잠시 뒤 다시 눌러 주세요.' }, { status: 502 });
  }
}
