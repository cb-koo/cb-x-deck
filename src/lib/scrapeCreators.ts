// ScrapeCreators — getxapi 크레딧이 바닥났을 때(402) 대신 쓰는 X 조회 출처.
// 12-18 22:58 getxapi 크레딧 소진으로 게시 확인·성과 측정·링크 미리보기가 한꺼번에 멈춘 일(ISSUE-019)이 계기.
// 응답은 X 원본 모양(GraphQL)이라, 앱 전체가 읽는 getxapi 모양(RawTweet·UserInfo)으로 바꿔서 돌려준다 —
// 그래서 부르는 쪽(postMetrics·tweetPreview·addByLink·postAttach…)은 출처가 바뀐 걸 모른다.

import type { RawTweet, UserInfo } from './getxapi.ts';

const BASE = 'https://api.scrapecreators.com';

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
}
function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}
function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v); // 조회수는 "2280" 문자열로 온다
  return null;
}

// 가려진 게시물(민감 표시 등)은 Tweet이 TweetWithVisibilityResults 안에 한 번 더 싸여 온다
function unwrap(result: unknown): Obj | null {
  const r = obj(result);
  if (!r) return null;
  if (r.__typename === 'TweetWithVisibilityResults') return obj(r.tweet);
  return r;
}

function scUserToAuthor(u: Obj | null): Obj | null {
  if (!u) return null;
  const core = obj(u.core) ?? {};
  const legacy = obj(u.legacy) ?? {};
  const handle = str(core.screen_name) ?? str(legacy.screen_name);
  return {
    type: 'user',
    id: str(u.rest_id),
    userName: handle,
    name: str(core.name) ?? str(legacy.name),
    url: handle ? `https://x.com/${handle}` : null,
    profilePicture: str(obj(u.avatar)?.image_url) ?? str(legacy.profile_image_url_https),
    coverPicture: str(legacy.profile_banner_url),
    description: str(legacy.description) ?? str(obj(u.profile_bio)?.description),
    followers: num(legacy.followers_count),
    following: num(legacy.friends_count),
    tweets: num(legacy.statuses_count),
    isBlueVerified: typeof u.is_blue_verified === 'boolean' ? u.is_blue_verified : null,
    createdAt: str(core.created_at) ?? str(legacy.created_at),
  };
}

// 영상은 화질이 가장 높은 mp4를 고른다(getxapi의 video_url과 같은 뜻)
function bestVideoUrl(m: Obj): string | null {
  const variants = obj(m.video_info)?.variants;
  if (!Array.isArray(variants)) return null;
  let best: { url: string; bitrate: number } | null = null;
  for (const v of variants) {
    const o = obj(v);
    if (!o || o.content_type !== 'video/mp4' || !str(o.url)) continue;
    const bitrate = num(o.bitrate) ?? 0;
    if (!best || bitrate > best.bitrate) best = { url: o.url as string, bitrate };
  }
  return best?.url ?? null;
}

// X 원본 게시물(GraphQL Tweet) → getxapi 모양. id가 없으면 null.
export function scTweetToRaw(result: unknown, depth = 0): RawTweet | null {
  const t = unwrap(result);
  if (!t) return null;
  const legacy = obj(t.legacy) ?? {};
  const id = str(t.rest_id) ?? str(legacy.id_str);
  if (!id) return null;

  const author = scUserToAuthor(unwrap(obj(t.core)?.user_results && obj(obj(t.core)!.user_results)!.result));
  const handle = str(author?.userName);

  // 280자를 넘는 긴 글은 본문과 링크가 note_tweet에 따로 온다
  const note = obj(obj(obj(t.note_tweet)?.note_tweet_results)?.result);
  const legacyEntities = obj(legacy.entities) ?? {};
  const noteUrls = Array.isArray(obj(note?.entity_set)?.urls) ? (obj(note!.entity_set)!.urls as unknown[]) : [];
  const legacyUrls = Array.isArray(legacyEntities.urls) ? (legacyEntities.urls as unknown[]) : [];

  const mediaRaw = obj(legacy.extended_entities)?.media;
  const media = Array.isArray(mediaRaw)
    ? mediaRaw.map(obj).filter((m): m is Obj => m !== null).map((m) => ({
        id: str(m.id_str),
        url: str(m.media_url_https),
        type: str(m.type) ?? 'photo',
        video_url: bestVideoUrl(m),
        media_key: str(m.media_key),
        display_url: str(m.display_url),
        expanded_url: str(m.expanded_url),
      }))
    : [];

  // 인용·리포스트 원글은 한 단계만 푼다(getxapi도 인용 원글의 인용은 null로 준다)
  const quoted = depth === 0 ? scTweetToRaw(obj(t.quoted_status_result)?.result, depth + 1) : null;
  const retweeted = depth === 0 ? scTweetToRaw(obj(legacy.retweeted_status_result)?.result, depth + 1) : null;
  const quotedAuthor = quoted ? obj(quoted.author) : null;

  const inReplyToId = str(legacy.in_reply_to_status_id_str);
  return {
    type: 'tweet',
    id,
    url: handle ? `https://x.com/${handle}/status/${id}` : `https://x.com/i/status/${id}`,
    twitterUrl: handle ? `https://twitter.com/${handle}/status/${id}` : null,
    text: str(note?.text) ?? str(legacy.full_text) ?? '',
    lang: str(legacy.lang),
    createdAt: str(legacy.created_at),
    author,
    viewCount: num(obj(t.views)?.count),
    likeCount: num(legacy.favorite_count),
    retweetCount: num(legacy.retweet_count),
    replyCount: num(legacy.reply_count),
    quoteCount: num(legacy.quote_count),
    bookmarkCount: num(legacy.bookmark_count),
    isReply: inReplyToId !== null,
    inReplyToId,
    inReplyToUserId: str(legacy.in_reply_to_user_id_str),
    inReplyToUsername: str(legacy.in_reply_to_screen_name),
    conversationId: str(legacy.conversation_id_str),
    display_text_range: Array.isArray(legacy.display_text_range) ? legacy.display_text_range : null,
    entities: { ...legacyEntities, urls: noteUrls.length > 0 ? noteUrls : legacyUrls },
    media,
    quoted_tweet: quoted
      ? { ...quoted, user: { name: quotedAuthor?.name ?? null, screen_name: quotedAuthor?.userName ?? null } }
      : null,
    retweeted_tweet: retweeted,
    source: 'scrapecreators', // 어느 출처에서 받았는지 — 저장된 raw를 나중에 볼 때 구분용
  };
}

export function scProfileToUserInfo(p: Obj, fallbackHandle: string): UserInfo {
  const a = scUserToAuthor(p) ?? {};
  const legacy = obj(p.legacy) ?? {};
  const pinned = legacy.pinned_tweet_ids_str;
  return {
    id: String(a.id ?? ''),
    userName: String(a.userName ?? fallbackHandle),
    name: (a.name as string | null) ?? null,
    followers: (a.followers as number | null) ?? null,
    profilePicture: (a.profilePicture as string | null) ?? null,
    description: (a.description as string | null) ?? null,
    isBlueVerified: (a.isBlueVerified as boolean | null) ?? null,
    createdAt: (a.createdAt as string | null) ?? null,
    pinnedTweetIds: Array.isArray(pinned) ? pinned.map(String) : [],
  };
}

export interface ScrapeCreatorsOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  onUsage?: (ev: { operation: string; ok: boolean; status: number }) => void;
}

export class ScrapeCreatorsClient {
  private fetchImpl: typeof fetch;
  constructor(private opts: ScrapeCreatorsOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  // 404 = 없음(삭제·비공개) → null(getxapi 관례와 같다), 그 밖의 실패는 던진다
  private async get(path: string, operation: string): Promise<Obj | null> {
    const res = await this.fetchImpl(BASE + path, { headers: { 'x-api-key': this.opts.apiKey } });
    this.opts.onUsage?.({ operation, ok: res.ok, status: res.status });
    if (res.status === 404) return null;
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`scrapecreators ${res.status} from ${path}: ${txt.slice(0, 200)}`);
    }
    return (await res.json()) as Obj;
  }

  async getTweetDetail(tweetId: string): Promise<RawTweet | null> {
    const qs = new URLSearchParams({ url: `https://x.com/i/status/${tweetId}` });
    const body = await this.get(`/v1/twitter/tweet?${qs}`, 'scrapecreators.tweetDetail');
    return body ? scTweetToRaw(body) : null;
  }

  async getUserInfo(userName: string): Promise<UserInfo | null> {
    const qs = new URLSearchParams({ handle: userName });
    const body = await this.get(`/v1/twitter/profile?${qs}`, 'scrapecreators.userInfo');
    return body ? scProfileToUserInfo(body, userName) : null;
  }
}
