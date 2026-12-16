// 안내 메시지 한국어 번역(093)의 모양과 판정 — 순수 모듈(서버·화면 공용, LLM·DB 없음).
// source = 번역한 원문. 지금 안내 메시지와 같아야 최신 번역이다(글을 고치면 '글이 바뀌었어요').
export interface GuideMessageKo { source: string; text: string }

export function guideMessageKoOf(v: unknown): GuideMessageKo | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return typeof o.source === 'string' && typeof o.text === 'string' && o.text.trim() ? { source: o.source, text: o.text } : null;
}

export type GuideMessageKoState = 'none' | 'fresh' | 'stale';
export function guideMessageKoState(message: string, ko: GuideMessageKo | null): GuideMessageKoState {
  if (!ko) return 'none';
  return ko.source === message ? 'fresh' : 'stale';
}

// 번역 요청 한 번의 판정(라우트 하네스가 없어 순수 함수로 뺀다) — 번역기는 주입받는다.
// 빈 글이면 부르지 않는다, 최신 번역이 있으면 부르지 않는다(cached), 아니면 한 번 부른다.
export type GuideMessageKoResult =
  | { kind: 'empty' } | { kind: 'failed' }
  | { kind: 'cached'; text: string } | { kind: 'translated'; text: string };
export async function resolveGuideMessageKo(
  message: string, ko: GuideMessageKo | null, translate: (text: string) => Promise<string | null>,
): Promise<GuideMessageKoResult> {
  if (!message.trim()) return { kind: 'empty' };
  if (ko && guideMessageKoState(message, ko) === 'fresh') return { kind: 'cached', text: ko.text };
  const text = await translate(message);
  return text ? { kind: 'translated', text } : { kind: 'failed' };
}
