-- 미국 검색 트렌드 매달 수집 타이머(스펙 2026-12-12 '수집') — 매달 1~2일에 10분마다 /api/trends/refresh?market=us를 부른다.
-- 한 번에 5분 안에서 이어 하기로 진행하고, 다 받으면 그 달은 'fresh'로 바로 끝난다(키워드 플래너는 지난달 값을 이달 초~중순에 준다 —
-- 1~2일에 아직 없으면 다음 달 1일에 받는다. 급하면 화면의 [지금 갱신]).
-- 마이그레이션이 아니다: 환경(운영·연습용)마다 주소가 달라서 환경별로 한 번만 손으로 돌린다. 다시 돌려도 안전하다(같은 이름 작업은 덮어쓴다).
-- 비밀키는 성과 자동 측정이 이미 Vault에 넣은 'measure_cron_secret'을 쓴다.
-- 실행:
--   psql "$DATABASE_URL" -v app_url='https://cb-x-deck.vercel.app' -f scripts/trends-us-cron.sql
-- 멈추기:
--   select cron.unschedule('trends-us-refresh');
-- 최근 실행 확인:
--   select started_at, finished_at, latest_month, detail from trend_run where market = 'us' order by started_at desc limit 5;

\set ON_ERROR_STOP on

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'measure_cron_secret') then
    raise exception 'measure_cron_secret이 없어요 — scripts/auto-measure-cron.sql을 먼저 돌려 주세요';
  end if;
end $$;

-- pg_cron은 UTC — '*/10 * 1-2 * *'는 UTC 1~2일(서울 1일 09:00 ~ 3일 08:59) 10분마다.
select cron.schedule('trends-us-refresh', '*/10 * 1-2 * *', format($job$
  select net.http_post(
    url := %L,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'measure_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 310000)
$job$, :'app_url' || '/api/trends/refresh?market=us'));

select jobname, schedule, active from cron.job where jobname = 'trends-us-refresh';
