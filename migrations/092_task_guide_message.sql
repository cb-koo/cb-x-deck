-- 092 작업 안내 메시지(koo 12-16) — 이 작업의 인플에게 DM으로 보낼 요청문을 작업에 적어 둔다.
-- 덱 안에서만 쓴다(작업 패널의 '안내 메시지' 칸에서 쓰고 복사한다). 자리 표시 치환·보냄 표시·익스텐션 노출은 없다.
-- 추가만 한다(옛 코드는 이 칸을 모르니 무해, AGENTS.md 마이그레이션 규칙). 전 문장 멱등.
alter table campaign_task add column if not exists guide_message text not null default '';
comment on column campaign_task.guide_message is
  '인플에게 보낼 안내 메시지(092). 작업 패널에서 쓰고 복사해 DM으로 보낸다 — 덱은 보내지 않는다';
