import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSuggest, googleSuggest } from './googleSuggest.ts';

test('parseSuggest reads the second element and tolerates garbage', () => {
  assert.deepEqual(parseSuggest('["botox in korea",["botox in korea price","botox in korea reddit"],[],{}]'), ['botox in korea price', 'botox in korea reddit']);
  assert.deepEqual(parseSuggest('<html>blocked</html>'), []);
});

test('googleSuggest returns [] when the request fails', async () => {
  assert.deepEqual(await googleSuggest('x', { fetchImpl: async () => { throw new Error('blocked'); } }), []);
});

test('googleSuggest asks US English and returns the list', async () => {
  let url = '';
  const r = await googleSuggest('botox in korea', { fetchImpl: (async (u: string) => { url = u; return new Response('["q",["a","b"]]'); }) as unknown as typeof fetch });
  assert.deepEqual(r, ['a', 'b']);
  assert.match(url, /hl=en&gl=us&q=botox%20in%20korea/);
});
