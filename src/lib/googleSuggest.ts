// 구글 자동완성(무료, 키 없음) — 미국판의 '함께 검색되는 말'과 새 한국행 검색어 찾기에 쓴다.
// 서버에서 막히거나 모양이 바뀌면 빈 배열을 돌려주고, 수집은 그 단계만 건너뛴다(스펙 2026-12-12).
export function parseSuggest(body: string): string[] {
  try {
    const j = JSON.parse(body);
    return Array.isArray(j) && Array.isArray(j[1]) ? j[1].filter((x: unknown): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

export async function googleSuggest(q: string, opts: { hl?: string; gl?: string; fetchImpl?: typeof fetch } = {}): Promise<string[]> {
  const f = opts.fetchImpl ?? fetch;
  const url = `https://suggestqueries.google.com/complete/search?client=chrome&hl=${opts.hl ?? 'en'}&gl=${opts.gl ?? 'us'}&q=${encodeURIComponent(q)}`;
  try {
    const r = await f(url, { signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) return [];
    return parseSuggest(await r.text());
  } catch { return []; }
}
