import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guideMessageKoOf, guideMessageKoState, resolveGuideMessageKo } from './guideMessage.ts';
import { translateGuideMessage, guideMessagePrompt } from './translateGuideMessage.ts';

test('guideMessageKoOf — 모양이 맞을 때만, 빈 번역·깨진 값은 null', () => {
  assert.deepEqual(guideMessageKoOf({ source: 'あ', text: '아' }), { source: 'あ', text: '아' });
  assert.equal(guideMessageKoOf(null), null);
  assert.equal(guideMessageKoOf({ source: 'あ', text: '  ' }), null);
  assert.equal(guideMessageKoOf({ text: '아' }), null);
  assert.equal(guideMessageKoOf('아'), null);
});

test('guideMessageKoState — 원문이 지금 글과 같아야 최신', () => {
  assert.equal(guideMessageKoState('あ', null), 'none');
  assert.equal(guideMessageKoState('あ', { source: 'あ', text: '아' }), 'fresh');
  assert.equal(guideMessageKoState('あい', { source: 'あ', text: '아' }), 'stale');
});

test('resolveGuideMessageKo — 빈 글·최신 번역이면 번역기를 부르지 않는다, 아니면 한 번', async () => {
  let calls = 0;
  const tr = async (t: string) => { calls++; return t === 'fail' ? null : `KO:${t}`; };
  assert.deepEqual(await resolveGuideMessageKo('  ', null, tr), { kind: 'empty' });
  assert.deepEqual(await resolveGuideMessageKo('あ', { source: 'あ', text: '아' }, tr), { kind: 'cached', text: '아' });
  assert.equal(calls, 0);
  assert.deepEqual(await resolveGuideMessageKo('あい', { source: 'あ', text: '아' }, tr), { kind: 'translated', text: 'KO:あい' });
  assert.deepEqual(await resolveGuideMessageKo('fail', null, tr), { kind: 'failed' });
  assert.equal(calls, 2);
});

function fakeClient(text: string) {
  const calls: Array<{ operation?: string; params: Record<string, unknown> }> = [];
  const client = { messages: { create: async (params: Record<string, unknown>) => { calls.push({ params }); return { content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } }; } } };
  return { client, calls };
}

test('translateGuideMessage — JSON의 text를 꺼내고, 줄바꿈 유지, 못 읽으면 null, 빈 글은 부르지 않는다', async () => {
  const ok = fakeClient('{"text":"[협찬]\\n@a님\\n\\n・인용할 게시물: URL"}');
  assert.equal(await translateGuideMessage('[協賛]\n@a様\n\n・引用元：URL', ok.client as never), '[협찬]\n@a님\n\n・인용할 게시물: URL');
  assert.equal(ok.calls.length, 1);
  assert.equal(await translateGuideMessage('x', fakeClient('번역 못했어요').client as never), null);
  const none = fakeClient('{"text":"x"}');
  assert.equal(await translateGuideMessage('   ', none.client as never), null);
  assert.equal(none.calls.length, 0);
});

test('guideMessagePrompt — 원문 그대로 싣고 줄바꿈·기호 보존 규칙을 말한다', () => {
  const p = guideMessagePrompt('【ポイント】\n・院長');
  assert.ok(p.includes('【ポイント】\n・院長'));
  assert.ok(p.includes('줄바꿈') && p.includes('"text"'));
});
