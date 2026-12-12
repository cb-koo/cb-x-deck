-- 미국판(스펙 2026-12-12): 광고 단가·주별 값·자동완성, 시술의 미국 참고값. 추가만 — 옛 코드는 이 칸을 모른다.
alter table trend_keyword   add column if not exists metrics jsonb;
alter table trend_procedure add column if not exists ref jsonb;
