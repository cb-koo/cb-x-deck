import { recordUsageSafe } from './usageStore.ts';
import { ScrapeCreatorsClient } from './scrapeCreators.ts';

const DEFAULT_BASE = 'https://api.getxapi.com';

export type RawTweet = Record<string, unknown>;

export interface SearchPage {
  has_more: boolean;
  next_cursor: string | null;
  tweets: RawTweet[];
}

export interface UserInfo {
  id: string;
  userName: string;
  name: string | null;
  followers: number | null;
  profilePicture: string | null;
  description: string | null;
  // 블루마크(X Premium 인증 체크) — 응답에 칸이 없으면 null(모름). 선택 필드: 테스트 스텁·워치리스트는 쓰지 않는다.
  isBlueVerified?: boolean | null;
  // 계정 개설일·고정 글 id — X 업로드 현황이 쓴다(개설 전 주는 '—', 고정 글은 시간순 목록에서 빠지므로 지워진 것으로 보지 않는다)
  createdAt?: string | null;
  pinnedTweetIds?: string[];
}

export interface UsersPage {
  has_more: boolean;
  next_cursor: string | null;
  users: Record<string, unknown>[];
}

export class GetxapiAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GetxapiAuthError';
  }
}

// 402 = getxapi 크레딧 소진(12-18 ISSUE-019). 대체 출처(ScrapeCreators)로 넘어가는 신호.
export class GetxapiCreditsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GetxapiCreditsError';
  }
}

// 크레딧이 떨어졌을 때 대신 묻는 곳 — 지금은 게시물 상세와 계정 조회만 대체한다(나머지는 대응 기능이 없거나 모양이 달라 범위 밖).
export interface GetxapiFallback {
  getTweetDetail(tweetId: string): Promise<RawTweet | null>;
  getUserInfo(userName: string): Promise<UserInfo | null>;
}

// 한 번 402를 보면 10분 동안은 getxapi를 건너뛰고 바로 대체 출처로 간다(매 호출마다 402 왕복을 안 하게).
// 서버 인스턴스마다 따로 기억한다 — 충전 후 늦어도 10분 안에 getxapi로 돌아온다.
const CREDITS_OUT_PAUSE_MS = 10 * 60 * 1000;
let creditsOutUntil = 0;
export function resetCreditsOutForTest(): void { creditsOutUntil = 0; }

export interface GetxapiClientOptions {
  apiKey: string;
  baseUrl?: string;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onUsage?: (ev: { operation: string; ok: boolean; status: number }) => void;
  // 사용량 화면에서 기능별로 나눠 보이게 — 'channels'면 getxapi.userTweets가 getxapi.channels.userTweets로 기록된다(usageFeatures 라벨)
  usagePrefix?: string;
  fallback?: GetxapiFallback;
  now?: () => number;
}

export class GetxapiClient {
  private fetchImpl: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private baseUrl: string;
  private maxRetries: number;

  constructor(private opts: GetxapiClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.baseUrl = opts.baseUrl ?? DEFAULT_BASE;
    this.maxRetries = opts.maxRetries ?? 5;
  }

  searchTweets(q: string, cursor?: string): Promise<SearchPage> {
    const qs = new URLSearchParams({ q, type: 'Top', ...(cursor ? { cursor } : {}) });
    return this.get<SearchPage>(`/twitter/tweet/advanced_search?${qs}`);
  }

  getUserTweets(userId: string, cursor?: string): Promise<SearchPage> {
    const qs = new URLSearchParams({ userId, ...(cursor ? { cursor } : {}) });
    return this.get<SearchPage>(`/twitter/user/tweets?${qs}`);
  }

  // 크레딧 소진(402)이면 대체 출처로. 대체 출처가 없으면 그대로 던진다.
  private async withFallback<T>(primary: () => Promise<T>, fallback: ((f: GetxapiFallback) => Promise<T>) | null): Promise<T> {
    const fb = this.opts.fallback;
    const now = this.opts.now ?? Date.now;
    if (fb && fallback && creditsOutUntil > now()) return fallback(fb);
    try {
      return await primary();
    } catch (e) {
      if (!(e instanceof GetxapiCreditsError) || !fb || !fallback) throw e;
      creditsOutUntil = now() + CREDITS_OUT_PAUSE_MS;
      console.warn('getxapi 크레딧 소진(402) — ScrapeCreators로 대신 조회합니다');
      return fallback(fb);
    }
  }

  async getUserInfo(userName: string): Promise<UserInfo> {
    return this.withFallback(() => this.getUserInfoPrimary(userName), async (fb) => {
      const info = await fb.getUserInfo(userName);
      if (!info) throw new Error(`404 from scrapecreators profile: ${userName}`);
      return info;
    });
  }

  private async getUserInfoPrimary(userName: string): Promise<UserInfo> {
    const qs = new URLSearchParams({ userName });
    const raw = await this.get<{ data?: Record<string, unknown> }>(`/twitter/user/info?${qs}`);
    const d = raw.data ?? {};
    return {
      id: String(d.id ?? ''),
      userName: String(d.userName ?? userName),
      name: typeof d.name === 'string' ? d.name : null,
      followers: typeof d.followers === 'number' ? d.followers : null,
      profilePicture: typeof d.profilePicture === 'string' ? d.profilePicture : null,
      description: typeof d.description === 'string' ? d.description : null,
      isBlueVerified: typeof d.isBlueVerified === 'boolean' ? d.isBlueVerified : null,
      createdAt: typeof d.createdAt === 'string' && d.createdAt ? d.createdAt : null,
      pinnedTweetIds: Array.isArray(d.pinnedTweetIds) ? d.pinnedTweetIds.map(String) : [],
    };
  }

  // 인용 트윗 보강용 상세 조회 — 404/400(삭제·비공개)은 재시도 없이 null
  async getTweetDetail(tweetId: string): Promise<RawTweet | null> {
    return this.withFallback(() => this.getTweetDetailPrimary(tweetId), (fb) => fb.getTweetDetail(tweetId));
  }

  private async getTweetDetailPrimary(tweetId: string): Promise<RawTweet | null> {
    const qs = new URLSearchParams({ id: tweetId });
    try {
      const raw = await this.get<{ data?: RawTweet }>(`/twitter/tweet/detail?${qs}`);
      return raw.data ?? null;
    } catch (e) {
      if (e instanceof GetxapiAuthError || e instanceof GetxapiCreditsError) throw e;
      if (/^(400|404) from /.test((e as Error).message)) return null;
      throw e;
    }
  }

  private static opFromPath(path: string): string {
    const p = path.split('?')[0];
    if (p.endsWith('/advanced_search')) return 'getxapi.search';
    if (p.endsWith('/user/tweets')) return 'getxapi.userTweets';
    if (p.endsWith('/user/info')) return 'getxapi.userInfo';
    if (p.endsWith('/tweet/detail')) return 'getxapi.tweetDetail';
    if (p.endsWith('/tweet/replies')) return 'getxapi.replies';
    if (p.endsWith('/tweet/thread')) return 'getxapi.thread';
    if (p.endsWith('/tweet/retweeters')) return 'getxapi.retweeters';
    return 'getxapi.other';
  }

  // 확장 탐색 — 응답 배열 키가 엔드포인트마다 다를 수 있어 관대하게 정규화(실계약은 smoke-expansion.ts로 확인)
  private static pageMeta(raw: Record<string, unknown>): { has_more: boolean; next_cursor: string | null } {
    return {
      has_more: raw.has_more === true,
      next_cursor: typeof raw.next_cursor === 'string' && raw.next_cursor ? raw.next_cursor : null,
    };
  }

  // 실계약 확인(smoke-expansion.ts): 쿼리 파라미터는 tweetId가 아니라 id (getTweetDetail과 동일 관례)
  async getTweetReplies(tweetId: string, cursor?: string): Promise<SearchPage> {
    const qs = new URLSearchParams({ id: tweetId, ...(cursor ? { cursor } : {}) });
    const raw = await this.get<Record<string, unknown>>(`/twitter/tweet/replies?${qs}`);
    const arr = [raw.tweets, raw.replies, raw.data].find(Array.isArray) as RawTweet[] | undefined;
    return { tweets: arr ?? [], ...GetxapiClient.pageMeta(raw) };
  }

  async getTweetThread(tweetId: string, cursor?: string): Promise<SearchPage> {
    const qs = new URLSearchParams({ id: tweetId, ...(cursor ? { cursor } : {}) });
    const raw = await this.get<Record<string, unknown>>(`/twitter/tweet/thread?${qs}`);
    const arr = [raw.tweets, raw.replies, raw.data].find(Array.isArray) as RawTweet[] | undefined;
    return { tweets: arr ?? [], ...GetxapiClient.pageMeta(raw) };
  }

  async getTweetRetweeters(tweetId: string, cursor?: string): Promise<UsersPage> {
    const qs = new URLSearchParams({ id: tweetId, ...(cursor ? { cursor } : {}) });
    const raw = await this.get<Record<string, unknown>>(`/twitter/tweet/retweeters?${qs}`);
    const arr = [raw.users, raw.retweeters, raw.data].find(Array.isArray) as Record<string, unknown>[] | undefined;
    return { users: arr ?? [], ...GetxapiClient.pageMeta(raw) };
  }

  private backoffMs(attempt: number): number {
    return Math.min(1000 * 2 ** (attempt - 1), 60000);
  }

  private async get<T>(path: string): Promise<T> {
    let attempt = 0;
    for (;;) {
      let res: Response;
      try {
        res = await this.fetchImpl(this.baseUrl + path, {
          method: 'GET',
          headers: { Authorization: `Bearer ${this.opts.apiKey}` },
        });
      } catch (e) {
        if (attempt++ >= this.maxRetries) throw e;
        await this.sleep(this.backoffMs(attempt));
        continue;
      }
      if (res.status === 401) {
        const txt = await res.text().catch(() => '');
        throw new GetxapiAuthError(`401 from ${path}: ${txt}`);
      }
      if (res.status === 402) {
        // 실패도 남긴다 — 성공만 기록하면 크레딧이 떨어진 뒤 사용량 화면에서 멈춘 걸 알 수 없다(ISSUE-019)
        this.opts.onUsage?.({ operation: GetxapiClient.opFromPath(path), ok: false, status: 402 });
        const txt = await res.text().catch(() => '');
        throw new GetxapiCreditsError(`402 from ${path}: ${txt}`);
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt++ >= this.maxRetries) throw new Error(`${res.status} from ${path} after ${this.maxRetries} retries`);
        const retryAfter = Number(res.headers.get('retry-after'));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.backoffMs(attempt);
        await this.sleep(wait);
        continue;
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`${res.status} from ${path}: ${txt}`);
      }
      const op = GetxapiClient.opFromPath(path);
      this.opts.onUsage?.({ operation: this.opts.usagePrefix ? op.replace('getxapi.', `getxapi.${this.opts.usagePrefix}.`) : op, ok: true, status: res.status });
      return (await res.json()) as T;
    }
  }
}

// maxRetries: best-effort 조회(인플 본인 댓글 찾기 등)는 429·5xx 재시도로 오래 붙잡히지 않게 작게 준다.
export function makeClient(opts: { maxRetries?: number; usagePrefix?: string } = {}): GetxapiClient {
  const apiKey = process.env.GETXAPI_KEY;
  if (!apiKey) throw new Error('GETXAPI_KEY not set');
  const scKey = process.env.SCRAPECREATORS_API_KEY;
  return new GetxapiClient({
    apiKey,
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    ...(opts.usagePrefix ? { usagePrefix: opts.usagePrefix } : {}),
    onUsage: (ev) => recordUsageSafe({ api: 'getxapi', operation: ev.operation, ok: ev.ok, httpStatus: ev.status, units: 1 }),
    ...(scKey ? { fallback: new ScrapeCreatorsClient({
      apiKey: scKey,
      onUsage: (ev) => recordUsageSafe({ api: 'scrapecreators', operation: ev.operation, ok: ev.ok, httpStatus: ev.status, units: 1 }),
    }) } : {}),
  });
}
