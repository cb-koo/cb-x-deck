-- 미국판(스펙 2026-12-12): 광고 단가·주별 값·자동완성, 시술의 미국 참고값. 추가만 — 옛 코드는 이 칸을 모른다.
alter table trend_keyword   add column if not exists metrics jsonb;
alter table trend_procedure add column if not exists ref jsonb;
-- 미국 [지금 갱신]·예약이 동시에 불려도 진행 중 실행은 하나만(insert … on conflict do nothing). 일본 실행(kind 'refresh' 등)은 해당 없음.
create unique index if not exists trend_run_us_open on trend_run (market, kind) where finished_at is null and kind = 'us-refresh';
