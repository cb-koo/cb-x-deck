-- 094 공용 메모(정산팀과 함께) — 작업 1건에 메모 1개. 원본은 여기(x-deck) 한 곳에만 있고, 정산 프로덕트는
-- 외부 API(/api/external/settlement/requests/{id}/shared-memo)로 읽고 고친다. 설계: cb-marketing-ex
-- docs/api/settlement-handoff/31_공용동기화메모_설계_20261221.md §2(Owner 승인 12-21). 계약: docs/api/settlement-shared-memo-api.md.
--
-- 기존 campaign_task.note(작업 메모, 우리만 보는 칸)와는 다른 칸이다 — 화면에서도 '작업 메모(내부)'와 '공용 메모(정산팀과 함께)'로 나눈다.
-- 메모를 저장해도 payment_request.updated_at은 건드리지 않는다(정산 폴링 커서가 그 값을 따라간다, 31 §10).
--
-- 추가만 한다(옛 코드는 이 표들을 모르니 무해, AGENTS.md 마이그레이션 규칙). 전 문장 멱등.
-- 세 표 모두 RLS를 켜고 정책은 두지 않는다 — 앱 서버(DB 직접 접속)만 읽고 쓴다. 공개 키로 PostgREST를 불러도 글이 새지 않게(073 관례).

-- 메모 본체. 처음 쓸 때(글이든 이미지든) 만든다. memo_version은 글을 저장할 때만 오른다(이미지는 판 번호를 건드리지 않는다, 31 §4).
-- updated_*는 글·이미지 어느 쪽이든 마지막 변경. updated_by_id는 text — 정산 사람 id는 우리 member uuid가 아니다.
create table if not exists task_shared_memo (
  task_id            uuid primary key references campaign_task(id) on delete cascade,
  text               text not null default '' check (char_length(text) <= 2000),
  memo_version       integer not null default 0 check (memo_version >= 0),
  updated_at         timestamptz,
  updated_by_product text check (updated_by_product in ('x-deck', 'settlement')),
  updated_by_name    text not null default '',
  updated_by_id      text,
  created_at         timestamptz not null default now()
);
alter table task_shared_memo enable row level security;
comment on table task_shared_memo is
  '공용 메모(094) — 작업 1건에 1개. 정산 프로덕트와 함께 쓰고, 정산은 외부 API로 읽고 고친다. 작업 메모(campaign_task.note)와 별개';

-- 이미지. 파일은 비공개 버킷 task-shared-memo에만 있다(정산에서 올린 것도). 작업당 5장·장당 2MB·PNG/JPG/WebP는 앱이 지킨다
-- (5장은 작업 행을 잠그고 센다). 정산에는 만료 없는 고정 주소(…/shared-memo/images/{id})만 나간다.
create table if not exists task_shared_memo_image (
  id                  uuid primary key default gen_random_uuid(),
  task_id             uuid not null references campaign_task(id) on delete cascade,
  path                text not null unique,
  content_type        text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes          integer not null check (size_bytes > 0 and size_bytes <= 2097152),
  uploaded_by_product text not null check (uploaded_by_product in ('x-deck', 'settlement')),
  uploaded_by_name    text not null default '',
  uploaded_by_id      text,
  created_at          timestamptz not null default now()
);
create index if not exists idx_task_shared_memo_image_task on task_shared_memo_image (task_id, created_at);
alter table task_shared_memo_image enable row level security;

-- 이력 — 추가만 하는 표. 상대가 내 글을 통째로 지울 수 있으므로 이전 판을 되찾을 수 있게 모든 변경을 남긴다.
-- task_id에 FK를 두지 않는다: 작업이 지워져도(캠페인째 지워져도) 이력은 남는다. 작업·캠페인 삭제 때 마지막 행(kind='deleted')에
-- 지워지기 직전의 글과 이미지 목록을 남긴다 — 캠페인 삭제는 작업 삭제 기록(073)까지 함께 지우므로 이 표가 유일한 흔적이다.
create table if not exists task_shared_memo_history (
  id            bigint generated always as identity primary key,
  task_id       uuid not null,
  campaign_id   uuid,
  kind          text not null check (kind in ('text', 'image-added', 'image-deleted', 'deleted')),
  memo_version  integer not null,
  text          text not null default '',
  image         jsonb,             -- 이미지 추가·삭제: {id, path, content_type, size_bytes}. 삭제(deleted): 그때 남아 있던 이미지 목록(배열)
  by_product    text not null check (by_product in ('x-deck', 'settlement')),
  by_name       text not null default '',
  by_id         text,
  at            timestamptz not null default now()
);
create index if not exists idx_task_shared_memo_history_task on task_shared_memo_history (task_id, id);
alter table task_shared_memo_history enable row level security;

-- 비공개 버킷. 정책을 두지 않는다 — 브라우저(로그인 세션)도 직접 읽고 쓰지 못하고, 서버가 서비스 롤로만 만진다.
-- 화면은 서버가 만든 짧은 서명 주소로 보고, 정산은 우리 서버를 거쳐 바이트로 받는다.
-- file_size_limit은 src/lib/sharedMemo.ts의 SHARED_MEMO_MAX_IMAGE_BYTES와 반드시 같은 값(2MB).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-shared-memo', 'task-shared-memo', false, 2097152,
        array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

-- on conflict do nothing은 값을 바꾸지 않는다 — 이미 있던 버킷도 코드 상수와 맞춘다(044·059 관례).
update storage.buckets
   set file_size_limit = 2097152,
       allowed_mime_types = array['image/jpeg','image/png','image/webp'],
       public = false
 where id = 'task-shared-memo';
