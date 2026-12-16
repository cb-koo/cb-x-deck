-- 093 안내 메시지 한국어 번역(koo 12-16) — 092 안내 메시지를 AI로 번역한 결과를 작업에 저장해 다시 부르지 않는다.
-- 모양: {"source": 번역한 원문, "text": 한국어 번역}. 지금 안내 메시지와 source가 다르면 화면이 "글이 바뀌었어요"로 보여 준다.
-- 안내 메시지를 고쳐도 이 칸은 지우지 않는다(다시 번역할 때 덮어쓴다).
-- 추가만 한다(옛 코드는 이 칸을 모르니 무해, AGENTS.md 마이그레이션 규칙). 전 문장 멱등.
alter table campaign_task add column if not exists guide_message_ko jsonb;
comment on column campaign_task.guide_message_ko is
  '안내 메시지 한국어 번역(093) — {source, text}. source가 지금 guide_message와 같을 때만 최신 번역';
