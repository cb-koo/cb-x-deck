// 클라이언트 영문 이름 검사 — 만들기(POST)·고치기(PATCH)가 같이 쓴다.
// 영문 이름은 캠페인 코드(bausclinic-20261214)와 트래킹 링크 캠페인명의 앞부분이다. 비어 있으면 코드가 날짜만 남아
// 어느 클라이언트 것인지 알 수 없다(12-14 잇프팅치과). 그래서 필수로 받는다.

export type NameEnCheck = { ok: true; value: string } | { ok: false; error: string };

export function checkClientNameEn(raw: unknown): NameEnCheck {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { ok: false, error: '영문 이름이 필요해요 — 캠페인 코드에 쓰여요 (예: yonsei-clinic)' };
  // 캠페인 규칙과 같은 영문 문자만(공백은 저장 시 유지, 코드 제안이 하이픈으로 바꾼다)
  if (!/^[A-Za-z0-9 ._-]+$/.test(value) || !/[A-Za-z0-9]/.test(value)) {
    return { ok: false, error: '영문 이름은 영어·숫자로 입력해 주세요 (예: yonsei-clinic)' };
  }
  return { ok: true, value };
}
