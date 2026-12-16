import { callLLM, type AnthropicLike } from './llm.ts';
import { extractJson, MODEL } from './suggest.ts';
import { GLOSSARY } from './translate.ts';

// 안내 메시지(092)를 검토용 한국어로(093, koo 12-16) — 원고 번역(translateDraft)과 같은 용어집·줄바꿈 규칙.
// 인플에게 보내는 정중한 일본어 DM 요청문이라 존댓말 업무 문체로 옮긴다. 한 통 4,000자 이내라 한 호출로 끝난다.
export function guideMessagePrompt(text: string): string {
  return `당신은 한국 마케팅 대행사가 일본 X(트위터) 인플루언서에게 보내는 일본어 DM을 한국 팀원이 검토할 수 있게 옮기는 번역가입니다.
아래 일본어 DM을 자연스러운 한국어로 번역하세요.

규칙:
- 원문의 줄바꿈과 빈 줄, 줄 앞의 기호(・ 【】 [] 등) 구조를 그대로 유지하세요.
- @멘션, #해시태그, URL, 숫자, 금액, 날짜, 시각, 이모지는 원문 그대로 보존하세요(번역·삭제 금지).
- 정중한 업무 문체(합니다·드립니다체)로 옮기세요. 직역투는 피하세요.
- 원문에서 「」로 감싼 클리닉명 표기(예: 「ソウルSY皮膚科」)만 원문 그대로 두세요. 「」가 없는 곳에 「」나 원문 표기를 새로 넣지 말고 한국어로 옮기세요.
- 지명 ソウル은 서울, 江南은 강남, 狎鴎亭은 압구정입니다. 클리닉명의 ソウル도 서울입니다(소울 아님). 韓国은 '국내'가 아니라 '한국'으로 옮기세요(받는 사람이 일본인이라 '국내'는 뜻이 바뀝니다).
- 시술·장비·제품 이름은 한국 미용 업계에서 쓰는 한글 표기로 옮기세요(예: ウルセラ→울쎄라, ウルセラピー→울쎄라피, サーマジ→써마지, デンシティ→덴서티, アルファチップ→알파팁, ショット→샷). 일본어로 남기지 마세요.
- 한국인 인명(가타카나)은 표기가 확실하지 않으면 한글 추정 뒤에 원문을 괄호로 붙이세요(예: 김수영(キム・スヨン)).
- 원문에 없는 말을 덧붙이거나 원문을 해설하지 마세요.
- 아래 용어집을 우선 적용:
${GLOSSARY.map((g) => `  ${g}`).join('\n')}

[DM 원문]
${text}

{"text":"번역문"} 모양의 JSON만 출력하세요. 문자열 안의 줄바꿈은 \\n으로 이스케이프하세요.`;
}

export async function translateGuideMessage(text: string, client?: AnthropicLike): Promise<string | null> {
  if (!text.trim()) return null;
  const res = await callLLM('anthropic.guideMessageTranslate', {
    model: MODEL(),
    max_tokens: 8000,
    messages: [{ role: 'user', content: guideMessagePrompt(text) }],
  }, client);
  const j = extractJson(res) as Record<string, unknown> | null;
  const t = j?.text;
  return typeof t === 'string' && t.trim() ? t.trim() : null;
}
