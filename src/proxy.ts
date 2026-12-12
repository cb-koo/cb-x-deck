import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { isAllowedUser } from '@/lib/auth';

const PUBLIC_PREFIXES = ['/login', '/auth', '/denied'];

// 경계-안전 접두사 매칭: '/login' 은 '/login', '/login/x' 에는 매치하되 '/loginXYZ' 에는 매치하지 않는다.
const matchesPrefix = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

export async function proxy(request: NextRequest) {
  // Local, sample-only preview. No production route or API authentication is bypassed.
  if (process.env.NODE_ENV === 'development' && request.nextUrl.pathname === '/mockup/x-extension') {
    return NextResponse.next({ request });
  }

  // 브릿지 서버의 이벤트 push — 세션 쿠키가 없어 갱신할 것도 없고, 인가는 라우트가 시크릿으로 한다.
  // 아래 getUser()는 요청마다 인증 서버 왕복이라 이벤트 1건마다 붙일 이유가 없다(스펙 §수집 API).
  if (request.nextUrl.pathname === '/api/landing-events') return NextResponse.next({ request });
  // 성과 자동 측정 — DB 예약 실행이 5분마다 부른다. 세션이 없고 인가는 라우트가 시크릿으로 한다(위와 같은 이유).
  if (request.nextUrl.pathname === '/api/tracking/auto-measure') return NextResponse.next({ request });
  // 검색 트렌드 자동 수집 — DB 예약 실행이 주 1회 부른다(위와 같은 이유, 인가는 라우트가 시크릿으로).
  if (request.nextUrl.pathname === '/api/trends/collect') return NextResponse.next({ request });
  // 미국 검색 트렌드 매달 수집 — DB 예약 실행이 Bearer 시크릿으로 부른다(위와 같은 이유, 인가는 라우트가 시크릿으로).
  // 같은 주소를 화면의 [지금 갱신]도 쓰므로 Bearer가 붙은 요청만 건너뛴다(팀원 요청은 평소대로 세션을 갱신).
  if (request.nextUrl.pathname === '/api/trends/refresh' && request.headers.get('authorization')?.startsWith('Bearer ')) return NextResponse.next({ request });
  // 클리닉 지도 자동 수집 — DB 예약 실행이 매달 부른다(위와 같은 이유, 인가는 라우트가 시크릿으로).
  if (request.nextUrl.pathname === '/api/market-map/collect') return NextResponse.next({ request });
  // X 업로드 현황 자동 수집 — DB 예약 실행이 매일 07:00(한국)에 부른다(위와 같은 이유, 인가는 라우트가 시크릿으로).
  if (request.nextUrl.pathname === '/api/channels/collect') return NextResponse.next({ request });

  // 확장 API — 쿠키를 쓰지 않는 Bearer 경로라 세션 쿠키 갱신을 건너뛴다. 인증 우회가 아니다:
  // 이 prefix 아래의 모든 핸들러가 requireExtensionMember로 JWT를 검증한다(API 계획 §4-5). OPTIONS도 여기서 통과.
  if (matchesPrefix(request.nextUrl.pathname, '/api/extension/v1')) {
    const response = NextResponse.next({ request });
    response.headers.set('cache-control', 'no-store');
    return response;
  }

  let response = NextResponse.next({ request });

  // 리다이렉트 응답에도 setAll 로 갱신된(회전된) 인증 쿠키를 그대로 실어 보낸다.
  // 그렇지 않으면 새로 만든 NextResponse.redirect(...) 는 response 의 쿠키를 갖지 않아
  // Supabase refresh-token 회전 시 간헐적 강제 로그아웃이 발생한다.
  const withCookies = <T extends NextResponse>(target: T): T => {
    response.cookies.getAll().forEach((cookie) => target.cookies.set(cookie));
    return target;
  };

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  let user: Awaited<ReturnType<typeof supabase.auth.getUser>>['data']['user'] = null;
  try {
    const {
      data: { user: fetchedUser },
    } = await supabase.auth.getUser();
    user = fetchedUser;
  } catch (error) {
    // Supabase 장애/네트워크 오류 시 fail-closed: 인증되지 않은 것으로 간주하고
    // 아래의 no-user 로직(보호 경로는 /login 리다이렉트, 공개 경로는 통과)을 그대로 태운다.
    console.error('[proxy] supabase.auth.getUser() failed', error);
    user = null;
  }

  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PREFIXES.some((p) => matchesPrefix(pathname, p));

  // API는 리다이렉트하지 않는다 — 세션만 갱신하고 통과. 인가는 각 라우트의 가드가 JSON 401로 처리.
  if (matchesPrefix(pathname, '/api')) {
    // API 응답은 브라우저 캐시에 넣지 않는다. 이유가 둘이다.
    // (1) 느려 보이는 원인이었다: 캐시 금지 헤더가 없으면 크롬이 이 응답을 캐시 대상으로 잡고,
    //     같은 주소의 항목이 잠긴 동안 뒤따르는 요청을 최대 20초까지 세운다. 2026-08-31 로컬 실측에서
    //     /api/clients가 22초 걸렸는데 서버 안에서는 2.5초였고, 나머지 20초가 이 대기였다
    //     (cache:'no-store'로 부르면 1.3초).
    // (2) 응답은 로그인한 사람의 데이터다 — 디스크 캐시에 남길 이유가 없다.
    response.headers.set('cache-control', 'no-store');
    return response;
  }

  if (!user) {
    return isPublic ? response : withCookies(NextResponse.redirect(new URL('/login', request.url)));
  }

  if (!isAllowedUser(user)) {
    return pathname === '/denied'
      ? response
      : withCookies(NextResponse.redirect(new URL('/denied', request.url)));
  }

  // 허용 사용자가 로그인/거부 화면에 있으면 홈으로
  if (pathname === '/login' || pathname === '/denied') {
    return withCookies(NextResponse.redirect(new URL('/', request.url)));
  }

  return response;
}

export const config = {
  matcher: [
    // 정적 파일·이미지 제외한 모든 경로 (auth 로직이 CSS/JS/이미지를 막지 않도록)
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
