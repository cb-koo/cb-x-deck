import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scTweetToRaw, scProfileToUserInfo, ScrapeCreatorsClient } from './scrapeCreators.ts';
import { GetxapiClient, GetxapiCreditsError, resetCreditsOutForTest } from './getxapi.ts';
import { postFromRaw } from './postMetrics.ts';
import { mapRawTweet } from './mappers.ts';

// ScrapeCreators 응답 모양(X GraphQL) — 실제 응답(12-19 확인)에서 키 구조만 남긴 가짜 데이터
function scUser(id: string, handle: string) {
  return {
    __typename: 'User', rest_id: id, is_blue_verified: true,
    core: { screen_name: handle, name: `${handle} 이름`, created_at: 'Tue Apr 13 11:06:04 +0000 2021' },
    avatar: { image_url: `https://pbs.twimg.com/profile_images/${id}/a_normal.jpg` },
    legacy: { followers_count: 1200, friends_count: 30, description: '소개', statuses_count: 50, pinned_tweet_ids_str: ['99'] },
  };
}
function scTweet(id: string, handle: string, userId: string, extra: Record<string, unknown> = {}, legacyExtra: Record<string, unknown> = {}) {
  return {
    __typename: 'Tweet', rest_id: id,
    core: { user_results: { result: scUser(userId, handle) } },
    views: { count: '2280', state: 'EnabledWithCount' },
    legacy: {
      id_str: id, full_text: '본문', created_at: 'Fri Dec 18 09:11:25 +0000 2026', lang: 'ja',
      favorite_count: 6, retweet_count: 1, reply_count: 2, quote_count: 3, bookmark_count: 4,
      conversation_id_str: id, entities: { urls: [{ expanded_url: 'https://s.gy/abc' }] },
      ...legacyExtra,
    },
    ...extra,
  };
}

test('게시물 — 작성자·고유번호·게시 시각·지표 6종이 getxapi 모양으로', () => {
  const raw = scTweetToRaw(scTweet('100', 'ColorA', '555'))!;
  const p = postFromRaw(raw)!;
  assert.equal(p.tweetId, '100');
  assert.equal(p.authorHandle, 'ColorA');
  assert.equal(p.authorUserId, '555');
  assert.equal(p.postedAt, '2026-12-18T09:11:25.000Z');
  assert.deepEqual(p.metrics, { views: 2280, likes: 6, retweets: 1, replies: 2, bookmarks: 4, quotes: 3 });
  assert.deepEqual((raw.entities as { urls: unknown[] }).urls, [{ expanded_url: 'https://s.gy/abc' }]); // 링크 댓글 판정이 읽는 칸
  assert.equal(raw.isReply, false);
});

test('게시물 — 덱 카드 변환(mapRawTweet)도 그대로 통과, 인용 원글은 user.screen_name까지', () => {
  const quoted = scTweet('200', 'clinic_jp', '777');
  const raw = scTweetToRaw(scTweet('100', 'ColorA', '555', { quoted_status_result: { result: quoted } }))!;
  const deck = mapRawTweet(raw)!;
  assert.equal(deck.authorHandle, 'ColorA');
  assert.equal(deck.authorFollowers, 1200);
  assert.deepEqual(deck.quoted, { id: '200', text: '본문', userName: 'clinic_jp 이름', screenName: 'clinic_jp' });
  assert.equal(deck.tweetUrl, 'https://x.com/ColorA/status/100');
});

test('게시물 — 긴 글은 note_tweet 본문과 링크를 쓴다', () => {
  const raw = scTweetToRaw(scTweet('100', 'a', '1', {
    note_tweet: { note_tweet_results: { result: { text: '아주 긴 본문', entity_set: { urls: [{ expanded_url: 'https://s.gy/long' }] } } } },
  }))!;
  assert.equal(raw.text, '아주 긴 본문');
  assert.deepEqual((raw.entities as { urls: unknown[] }).urls, [{ expanded_url: 'https://s.gy/long' }]);
});

test('게시물 — 사진·영상(최고 화질 mp4), 답글, 가려진 게시물 포장 풀기, 리포스트 원글', () => {
  const media = { extended_entities: { media: [
    { id_str: 'm1', type: 'photo', media_url_https: 'https://pbs.twimg.com/media/p.jpg' },
    { id_str: 'm2', type: 'video', media_url_https: 'https://pbs.twimg.com/v.jpg', video_info: { variants: [
      { content_type: 'application/x-mpegURL', url: 'https://v/x.m3u8' },
      { content_type: 'video/mp4', bitrate: 832000, url: 'https://v/low.mp4' },
      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://v/high.mp4' },
    ] } },
  ] }, in_reply_to_status_id_str: '50', in_reply_to_screen_name: 'b' };
  const wrapped = { __typename: 'TweetWithVisibilityResults', tweet: scTweet('100', 'a', '1', {}, media) };
  const raw = scTweetToRaw(wrapped)!;
  const m = raw.media as Array<{ url: string; type: string; video_url: string | null }>;
  assert.equal(m[0].url, 'https://pbs.twimg.com/media/p.jpg');
  assert.equal(m[1].video_url, 'https://v/high.mp4');
  assert.equal(raw.isReply, true);
  assert.equal(raw.inReplyToId, '50');

  const rt = scTweetToRaw(scTweet('300', 'a', '1', {}, { retweeted_status_result: { result: scTweet('301', 'orig', '9') } }))!;
  assert.equal((rt.retweeted_tweet as { id: string }).id, '301');
  assert.equal(scTweetToRaw({ __typename: 'Tweet' }), null); // id 없음 = 판단 불가
});

test('계정 — 고유번호·팔로워·블루마크·고정 글', () => {
  const u = scProfileToUserInfo(scUser('555', 'ColorA'), 'colora');
  assert.equal(u.id, '555');
  assert.equal(u.userName, 'ColorA');
  assert.equal(u.followers, 1200);
  assert.equal(u.isBlueVerified, true);
  assert.deepEqual(u.pinnedTweetIds, ['99']);
});

function fakeFetch(routes: Array<{ match: RegExp; status: number; body: unknown }>) {
  const calls: string[] = [];
  const fn = (async (url: RequestInfo | URL) => {
    calls.push(String(url));
    const r = routes.find((x) => x.match.test(String(url)));
    return new Response(JSON.stringify(r?.body ?? {}), { status: r?.status ?? 500 });
  }) as typeof fetch;
  return { fn, calls };
}

test('getxapi 402 → ScrapeCreators로 대신 조회, 10분간은 getxapi를 건너뛴다', async () => {
  resetCreditsOutForTest();
  const { fn, calls } = fakeFetch([
    { match: /getxapi/, status: 402, body: { error: 'Insufficient credits' } },
    { match: /scrapecreators.*tweet\?/, status: 200, body: scTweet('100', 'ColorA', '555') },
  ]);
  let t = 1_000_000;
  const usage: string[] = [];
  const c = new GetxapiClient({
    apiKey: 'k', fetchImpl: fn, sleep: async () => {}, now: () => t,
    onUsage: (ev) => usage.push(`${ev.operation}:${ev.status}`),
    fallback: new ScrapeCreatorsClient({ apiKey: 's', fetchImpl: fn }),
  });
  const a = await c.getTweetDetail('100');
  assert.equal(postFromRaw(a!)!.authorUserId, '555');
  assert.deepEqual(usage, ['getxapi.tweetDetail:402']); // 실패도 사용량에 남는다
  assert.equal(calls.filter((u) => u.includes('getxapi')).length, 1);

  await c.getTweetDetail('100'); // 10분 안 — getxapi를 다시 두드리지 않는다
  assert.equal(calls.filter((u) => u.includes('getxapi')).length, 1);

  t += 11 * 60 * 1000; // 10분 지나면 다시 getxapi부터(충전됐을 수 있다)
  await c.getTweetDetail('100');
  assert.equal(calls.filter((u) => u.includes('getxapi')).length, 2);
  resetCreditsOutForTest();
});

test('대체 출처의 404는 삭제(null), 대체 출처가 없으면 402를 그대로 던진다', async () => {
  resetCreditsOutForTest();
  const { fn } = fakeFetch([
    { match: /getxapi/, status: 402, body: {} },
    { match: /scrapecreators/, status: 404, body: { error: 'not_found' } },
  ]);
  const withFb = new GetxapiClient({ apiKey: 'k', fetchImpl: fn, sleep: async () => {}, fallback: new ScrapeCreatorsClient({ apiKey: 's', fetchImpl: fn }) });
  assert.equal(await withFb.getTweetDetail('1'), null);
  resetCreditsOutForTest();

  const noFb = new GetxapiClient({ apiKey: 'k', fetchImpl: fn, sleep: async () => {} });
  await assert.rejects(() => noFb.getTweetDetail('1'), GetxapiCreditsError);
});

test('getxapi 정상이면 ScrapeCreators를 부르지 않는다', async () => {
  resetCreditsOutForTest();
  const { fn, calls } = fakeFetch([{ match: /getxapi/, status: 200, body: { data: { id: '1', author: { userName: 'a', id: '2' } } } }]);
  const c = new GetxapiClient({ apiKey: 'k', fetchImpl: fn, sleep: async () => {}, fallback: new ScrapeCreatorsClient({ apiKey: 's', fetchImpl: fn }) });
  await c.getTweetDetail('1');
  assert.equal(calls.some((u) => u.includes('scrapecreators')), false);
});
