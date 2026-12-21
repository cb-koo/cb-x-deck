# 실제 화면·익스텐션 연동 전달 문서

2026-10-06. 이 레포에서 구현한 웹 화면과 공통 API의 현재 계약이다. 익스텐션 레포의 화면·빌드는 별도 작업이다. 코드 적용 후 테스트·빌드·브라우저 확인은 수행하지 않았다.

## 적용 전제와 실제 화면

로컬 `.env.local`은 공유 staging DB를 사용한다. 준비 상태 조사에서 064 예약 테이블은 있고, 065 클리닉 설정과 첨부 요청 테이블은 없었다. **065 적용 전 새 저장 기능은 비활성**이다. DB 설정 적용은 소유자에게 요청하며, [로컬 테스트 문서 §10](extension-v1-local-test.md#10-065-적용--소유자-나는-요청)에 실행 방법이 있다. 063의 `task-agreement` 비공개 버킷도 필요하다.

실제 화면의 경로:

| 화면 | 경로 | 저장하는 내용 |
| --- | --- | --- |
| 방문 작업 상세 | `/campaigns/flow?id=<campaignId>&task=<taskId>` | 예약 원문·최종 기재 시트·확정·변경 내역·동의서·종료 |
| 클리닉 설정 | `/clients?client=<clientId>&tab=hours` · `&tab=forms` (클라이언트 상세의 운영시간·방문 안내·양식 탭) | 본점 운영시간·날짜별 예외·지도·언어별 안내·고객 양식·기재 시트. 소개·금지 표현은 기존 기본 정보 탭 |
| 빠른 메시지 | `/quick-messages` (사이드바 설정 묶음) | 팀 메시지·언어·순서·사용 여부 |
| 인물 상세 | `/influencers?i=<personId>` | 기존 메모·단가와 각 항목의 저장 버전 |

`/mockup/x-extension`은 참고용 샘플 화면이다. 실제 업무 화면에는 샘플 예약·지도·공휴일·운영시간을 넣지 않았다. 공휴일 자료가 없는 연도는 운영 여부를 확인하도록 표시한다. 담당자가 저장한 양식은 새 버전으로 보관하며 과거 예약의 최종 시트는 유지한다.

## 인증과 공통 저장 계약

- 확장 API 기준 주소: `http://127.0.0.1:3100/api/extension/v1` (실제 개발 서버 포트에 맞춘다).
- 확장 요청: `Authorization: Bearer <회사 계정 access token>`. 쿠키로 확장을 인증하지 않는다.
- 웹은 같은 경로를 `/api/extension-product` 아래로 호출하며 웹 로그인 쿠키를 사용한다. 두 경로는 동일한 업무 처리 함수를 사용한다.
- 조회 성공: `{ data, meta: { apiVersion, serverNow, requestId } }`.
- 실패: `{ error: { code, message }, meta: { requestId } }`.
- 저장 요청은 `Content-Type: application/json`, `Idempotency-Key: <새 UUID>`가 필요하다. 같은 저장을 재시도할 때는 같은 키·내용·버전을 보낸다. 입력 또는 저장 대상이 바뀌면 새 키를 만든다.
- 기존 기록 수정에는 `If-Match: "<version>"`도 필요하다. 생성은 제외하며 기존 task에 예약을 연결할 때는 `target.expectedTaskVersion`을 보낸다.
- 개별 자원 응답은 현재 `version` 또는 `revision`에 대응하는 `ETag`를 제공한다. task와 reservation의 version은 서로 다르다.
- `/session`의 `featureFlags.writes/reservations/consents`를 보고 쓰기 화면을 연다(`writes`가 false면 모든 비GET이 `503 SERVER_NOT_READY`). 064·070 테이블이 있으면 기본으로 켜진다(2026-10-12 결정). 비상시 `EXTENSION_PRODUCT_ENABLED=false`로 끈다.

다른 담당자가 먼저 저장한 경우 `409 VERSION_CONFLICT`다. 입력을 지우지 말고 최신 GET 결과와 비교한 뒤 새 버전·새 키로 저장한다. 같은 키로 다른 입력을 보내면 `409 IDEMPOTENCY_KEY_REUSED`, 이미 예약이 연결된 작업은 `409 RESERVATION_ALREADY_EXISTS`, 준비가 안 된 서버는 `503 SERVER_NOT_READY`다.

서버가 실제로 내는 오류 코드(정본은 코드 — `src/lib/productCommand.ts`, `reservationPolicy.ts`, `reservationCommands.ts`, `reservationAgreement.ts`). 같은 코드가 다른 HTTP 상태로 올 수 있으므로 분기는 `code`로 한다.

| 코드 | 상태 | 어디서 |
| --- | --- | --- |
| `INVALID_INPUT` | 400 (드물게 409) | 모든 쓰기 — 본문 모양·필수 값 |
| `IDEMPOTENCY_KEY_REQUIRED` | 400 | 모든 쓰기 |
| `VERSION_REQUIRED` | 428 | `If-Match` 없음(생성에서 `expectedTaskVersion` 없음 포함) |
| `VERSION_CONFLICT` | 409 | 버전 불일치 |
| `IDEMPOTENCY_KEY_REUSED` | 409 | 같은 키·다른 본문 |
| `RESOURCE_NOT_FOUND` | 404 | 없는 기록 |
| `SERVER_NOT_READY` | 503 | `writes`가 false인 서버의 비GET |
| `STATE_CHANGED` | 409 | 지금 단계에서 허용되지 않는 저장·종료·동의서 |
| `CHANGE_LIMIT_REACHED` | 409 | 3회 이후의 고객 요청 변경 |
| `REASON_REQUIRED` | 422 | 확정 후 저장에 사유 없음 |
| `CONFIRM_FIELDS_MISSING` | 422 | 확정에 희망 일시·이름 없음 |
| `DATE_INVALID` | 422 (캘린더 month는 400) | 기한·방문 일시 형식 |
| `DEADLINE_BEFORE_VISIT` | 422 | 직접 지정한 기한이 방문일보다 이름 |
| `PERSON_REQUIRED` · `LOCATION_MISMATCH` · `TEMPLATE_MISMATCH` · `RESERVATION_ALREADY_EXISTS` | 422 / 422 / 422 / 409 | 예약 생성 |
| `CLIENT_INACTIVE` | 422 | 예약 생성 — 비활성화된 클라이언트(2026-11-06). 웹 클라이언트 화면에서 [다시 활성화]한 뒤 가능 |
| `IDENTITY_MISMATCH` | 422 (register는 409) | 시트 계정이 작업의 인플루언서와 다름 |
| `UNSUPPORTED_FILE` · `FILE_TOO_LARGE` · `UPLOAD_INCOMPLETE` | 422 | 동의서 prepare / finalize |
| `PROVIDER_UNAVAILABLE` | 503 | 저장소·AI 호출 실패 |
| `SETTLEMENT_REQUESTED` · `ACTIVE_SETTLEMENT` · `RESERVATION_COMMAND_REQUIRED` | 409 | 작업 삭제·정산 중인 작업·레거시 경로의 우회 변경 |
| `PROFILE_LOOKUP_FAILED` | 502 | `/people/register`의 외부 프로필 조회 실패 |
| `POST_DUPLICATE` | 409 | `/tasks/{id}/confirm-post` — 그 게시물 링크(트윗)가 이미 다른(취소 안 된) 작업에 등록됨(2026-11-10). 문구가 어느 작업인지 말한다 |
| `SAME_VISIT_DELETE_CONFIRM` | 409 | `DELETE /tasks/{id}` — 같은 방문의 게시물 작업이 연결된 원래 작업(2026-11-10). 웹에서 함께 지운다 |
| `HOURS_INVALID` · `MAP_URL_INVALID` | 400/422 | 클리닉 설정(익스텐션은 안 씀) |

`REASON_REQUIRED_FOR_END`는 `/end`에서 더 이상 나지 않는다 — 메모·사유 칩이 비면 서버가 '진행 안 됨'으로 채운다.

## 주요 API

### 공용 메모(정산팀과 함께) (2026-12-21)

작업 패널의 공용 메모(094, 정산팀과 같은 메모)를 확장에서도 읽고 고친다. 저장 함수·판 번호 규칙은 웹 작업 패널·정산 API와 같다(`src/lib/sharedMemoStore.ts`). 확장에서 고친 기록은 `product: 'x-deck'` + 담당자 이름으로 남는다 — 정산 화면의 "마지막 수정: x-deck · 이름"이 그대로 맞는다. 코드: `src/lib/extensionSharedMemo.ts`. DB 변경 없음(094 그대로).

- **카드 미리보기:** `TaskDto.sharedMemo`(`GET /people/{id}/tasks`, `GET /tasks/{id}`) = `{ excerpt, truncated, imageCount, memoVersion, updatedAt, updatedBy: { product, name } | null }`. `excerpt`는 공백을 접은 앞 100자. 글도 이미지도 없으면 `null`. 094 표가 없는 DB면 칸 자체가 없다(확장은 칸이 없으면 옛 서버로 보고 아무것도 그리지 않는다). 배지·`ReservationDto.task`에는 싣지 않는다.
- **판 번호는 본문 `baseMemoVersion`으로 보낸다**(If-Match 아님) — 메모 판은 0(아직 안 씀)에서 시작하고 작업 version과 다른 번호다. 판은 글만 지킨다. 이미지 추가·삭제는 판을 보지도 올리지도 않는다.
- **이미지는 바이트(base64)로 주고받는다.** 확장은 X 페이지 안에 그리는데 X의 `img-src`에 우리 저장소가 없어 서명 주소를 쓸 수 없다(`data:`·`blob:`은 허용). 응답에 저장소 경로·서명 주소를 싣지 않는다 — 저장 응답은 `api_idempotency`에 남고 `/operations/lookup`이 그대로 돌려주므로 만료되는 값이 없어야 한다.
- 확장이 볼 수 있는 작업만(등록된 인플루언서의 작업, `GET /tasks/{id}`와 같은 기준). 아니면 `RESOURCE_NOT_FOUND`.

| 요청 | 경로 | 입력·결과 |
| --- | --- | --- |
| GET | `/tasks/{id}/shared-memo` | `{ taskId, memoVersion, text, updatedAt, updatedBy, images: [{ id, contentType, sizeBytes, uploadedAt, uploadedBy }] }`. 아직 안 쓴 메모는 판 0·빈 글 |
| PATCH | `/tasks/{id}/shared-memo` | `{ baseMemoVersion, text }` + `Idempotency-Key` → `{ result: 'saved' \| 'unchanged', memo }`. 2,000자(코드 포인트)까지. 지금 글과 같으면 판과 상관없이 `unchanged`. 판이 어긋나면 `VERSION_CONFLICT`(409, 문구가 누가 언제 먼저 고쳤는지 말함 — 저장하지 않음, 최신은 GET으로) |
| POST | `/tasks/{id}/shared-memo/images` | `{ contentType: 'image/png'\|'image/jpeg'\|'image/webp', data: <base64> }` + `Idempotency-Key` → 201 `{ image, memo }`. 같은 키 재시도는 한 장. 형식이 다르거나 실제 파일이 선언과 다르면 `UNSUPPORTED_FILE`(422), 2MB 초과 `FILE_TOO_LARGE`(413), 5장째 뒤 `STATE_CHANGED`(409) |
| GET | `/tasks/{id}/shared-memo/images/{imageId}` | `{ id, contentType, data: <base64> }`. 그 작업의 이미지가 아니거나 지워졌으면 `RESOURCE_NOT_FOUND` |
| DELETE | `/tasks/{id}/shared-memo/images/{imageId}` | → `{ memo }`. 중복 방지 키 없음 — 다시 보내면 `RESOURCE_NOT_FOUND`(이미 지워짐)라 자연히 멱등. 행 삭제를 커밋한 뒤 파일을 지운다 |

### 같은 방문의 게시물 (2026-11-10, ISSUE-016)

방문협찬은 "15,000엔에 게시물 2건"처럼 방문 한 번 = 묶음 가격으로 협상한다. 금액은 원래 작업 하나에만 두고, 두 번째 게시물부터는 웹 작업 패널의 [게시물 하나 더]로 **연결 작업**을 만든다(DB `campaign_task.same_visit_of`, 마이그레이션 089). 연결 작업은 항상 방문협찬·비용 없음(`noCost: true`, 금액 없음)·예약 없음이다.

- `TaskDto`(`GET /people/{id}/tasks`, `GET /tasks/{id}`)에 `sameVisitOf: string | null`을 추가했다 — 같은 방문의 원래 작업 id, 일반 작업은 `null`. 배지(`POST /people/badges`)의 작업 요약에도 `sameVisitOf`를 싣는다(2026-11-11). 확장 0.1.12는 이 값을 몰라 방문 작업 수가 `activeVisitCount`와 달라지면 배지를 숨긴다 — 0.1.13부터 연결 작업을 걸러 맞춘다.
- 게시 전 연결 작업의 `visitPhase`는 `visited`(방문은 원래 작업으로 이미 했다), 게시 뒤는 `completed`다. `allowedActions`는 늘 빈 배열이다 — 게시 확인·취소는 웹의 작업 패널에서 한다. `nextSchedule`은 게시 예정일이 있으면 `upload`.
- `activeVisitCount`는 연결 작업을 세지 않는다(방문 수 = 실제 방문 횟수). `activeCount`와 `tasks`에는 그대로 들어간다 — 목록의 고유 방문 수를 맞출 때 `sameVisitOf`가 있는 작업은 빼 주세요.
- `GET /campaigns/{id}/visit-task-candidates`는 연결 작업을 돌려주지 않는다.
- 연결 작업에 예약을 붙이면(`POST /reservations`, `target.kind = existingTask`) `STATE_CHANGED`(409) "같은 방문의 게시물 작업이에요. 예약은 원래 작업에 있어요."가 돌아온다. `POST /tasks/{id}/end`도 `STATE_CHANGED`로 막힌다.
- 원래 작업을 지우려 하면(`DELETE /tasks/{id}`) 연결 작업이 있는 동안 `SAME_VISIT_DELETE_CONFIRM`(409)이 돌아온다 — 웹 화면에서 함께 지울지 확인한 뒤 지운다.
- 원래 작업을 취소(예약 종료 포함)하면 게시 전 연결 작업도 같은 사유로 함께 취소된다. 게시된 연결 작업이 있으면 `STATE_CHANGED`(409)로 막힌다(금액이 원래 작업에 있어서).
- 같은 게시물 링크(트윗)를 두 작업에 등록하지 않는다 — `POST /tasks/{id}/confirm-post`에 이미 다른(취소 안 된) 작업에 등록된 링크를 보내면 `POST_DUPLICATE`(409)와 "이미 게시물 1에 등록된 링크예요."(같은 방문) / "이미 ○○ 캠페인의 @x 작업에 등록된 링크예요." 같은 문구가 돌아온다. 웹 게시 확인과 웹 [게시물 연결(트래킹)]도 같은 판정이다.
- 원래 작업을 취소해 함께 취소된 연결 작업은 원래 작업을 되돌리면 함께 돌아온다(웹, DB `cancelled_with`, 마이그레이션 090). 원래 작업이 취소 상태면 연결 작업만 따로 되돌릴 수 없다.
- 날짜 없는 게시 전 연결 작업은 원래 작업 게시 후 7일이 지나면 정산 대기에서 '안 올라옴'으로 알린다. 캠페인을 마감하면 기다림이 풀리고 원래 작업의 묶음 금액이 다음 자동 전송 회차에 나간다(같은 주 함께 보내기와 같은 규칙).
- 기존 필드·코드는 바뀌지 않는다(`POST_DUPLICATE`·`SAME_VISIT_DELETE_CONFIRM` 코드만 추가). 정산팀에 보내는 Item에는 키를 추가하지 않았다.

**확장에서 게시물 추가·게시 확인 (2026-11-11, 태정)** — 위 계약(연결 작업도 목록·배지에 그대로, `sameVisitOf`로 구분)은 그대로 두고 아래만 더했다.

- `TaskDto.posts: VisitPost[]` — 원래 작업일 때 연결 작업 요약(만든 순서, 취소 제외). `VisitPost = { taskId, version, postedAt, postUrl, scheduledOn }`. 연결 작업·일반 작업은 `[]`.
- `TaskDto.allowedActions`에 `add_post` — 웹 [게시물 하나 더]와 같은 판정(방문협찬·취소 아님·연결 작업 아님·인플 있음, 게시·정산 요청 여부와 상관없음). 예약 상세(`ReservationDto.allowedActions`)에는 싣지 않는다(`ReservationDto.task.allowedActions`에는 있다).
- `POST /tasks/{원래 작업 id}/posts` (body `{}`, `If-Match` = 원래 작업 version, `Idempotency-Key`) → 원래 작업 `TaskDto` + `reservationId`(`posts`에 새 줄). 빈 연결 작업(링크·게시 예정일·메모·원고 없음)이 이미 있으면 새로 만들지 않고 그것을 둔다(웹과 같음). 원래 작업 version은 오르지 않는다. 거절: `STATE_CHANGED`(409, 웹과 같은 문구), `VERSION_CONFLICT`·`VERSION_REQUIRED`.
- `POST /tasks/{연결 작업 id}/confirm-post` (body `{ postUrl }`, `If-Match` = 그 연결 작업의 version) → **원래 작업의 예약** `ReservationDto`(`task.posts` 갱신, 예약 version +1). 원래 작업에 예약이 없으면 `RESERVATION_COMMAND_REQUIRED`(409, 웹에서 확인), 원래 작업이 방문 전·취소면 `STATE_CHANGED`(409), 연결 작업이 취소·이미 게시면 `STATE_CHANGED`(409). 작성자 확인·`POST_DUPLICATE`는 원래 작업과 같다. 연결 작업의 `allowedActions`는 계속 `[]`이므로, 확장은 원래 작업의 `posts`와 예약 단계를 보고 버튼을 그린다.

### 작업 종류 `kind`에 `other`(기타 협찬) 추가 (2026-11, 스테이징 먼저)

`TaskDto.kind` 값은 `'visit' | 'post' | 'rt' | 'quote_rt' | 'other'`다(코드: `src/lib/extensionTasks.ts` `WireTaskKind`). `other`는 새 작업 유형 **기타 협찬**(X 게시물이 아닌 협찬 — 구글맵 리뷰, 상담회 참석 등)이다. 제목은 `{캠페인} · 기타 협찬`, 분류는 방문이 아닌 콘텐츠 작업과 같은 규칙(`visitPhase: null`, 완료 확인 + 지급이면 `completed`)이다. 방문 예약 API(`/campaigns/{id}/visit-task-candidates` 등)와 `activeVisitCount`는 `visit`만 보므로 영향이 없다. `activeCount`·`tasks`에는 다른 종류처럼 포함된다. 확장이 모르는 `kind`에서 멈추지 않는지 확인해 주시고, 표시 라벨은 '기타 협찬'을 써 주세요. 스테이징에 `[QA]` 캠페인의 기타 협찬 2건이 있다.

`TaskDto`(목록·단건·배지 `tasks[]`·`ReservationDto.task`)에 `otherKind: string | null`(무엇을 했는지 — `kind`가 `other`일 때만, 비어 있으면 `null`)과 `doneNote: string | null`(링크 없이 완료한 건의 확인 메모, 없으면 `null`)을 추가했다(2026-11-11). 기존 필드는 그대로다.

### 대화 목록 협찬 요약 (2026-10-13)

`POST /people/badges`의 상대별 응답에 `personId`(미등록·상대 불일치이면 `null`), `activeVisitCount`, `asOfDate`(서울 `YYYY-MM-DD`)를 추가했다. 기존 `activeCount`와 `tasks`는 여전히 **모든 종류**의 전체 진행 중 협찬이다. 확장은 방문협찬만 추려 `activeVisitCount`와 목록의 고유 작업 수를 맞추고, 대표 1건을 제외한 `+N`을 표시한다. 패널 첫 페이지 20건으로 이 전체 결과를 덮어쓰지 않는다.

배지의 각 작업 및 작업 목록·상세의 `TaskDto`에 `nextSchedule: { kind: 'visit' | 'upload', on: 'YYYY-MM-DD', dDay: number } | null`을 추가했다. 대기·확정은 희망/방문일, 방문 단계는 업로드 기한이며, 게시·정산·완료·종료·예약 전에는 `null`이다. 잘못된 날짜도 `null`로 반환한다. `classifyTask`의 방문 `nextDate`·`dDay`와 동일한 계산을 쓴다. 비방문 협찬의 기존 `dDay` 계산은 바꾸지 않으며 `nextSchedule`은 `null`이다.

날짜 오름차순(지난 일정부터), 날짜 없음은 뒤, 같으면 작업 ID 순이다. 추가 목록은 전체 응답을 재사용하고 작업을 선택할 때만 해당 상대를 다시 확인한 뒤 필요한 서버 페이지와 최신 상세를 조회한다. 완료·삭제된 작업은 다른 카드를 대신 강조하지 않고 갱신 안내를 보여준다. 계정 변경·대화 전환 시 이전 선택을 적용하지 않는다.

서버를 먼저 배포한다. 확장에서는 새 필드 **누락**과 명시적인 `null`을 구별하고, 구 서버 응답에는 기존 배지를 유지한다. 새 계약의 전체 건수가 맞지 않으면 해당 상대만 한 번 재조회하고, 계속 실패하면 열린 목록에 재시도를 제공한다. DB 변경은 없다.

아래 경로는 `/api/extension/v1` 기준이다. 기존 `/session`, `/people/resolve`, `/people/badges`, `/people/{id}/tasks`도 유지한다.

| 요청 | 경로 | 입력·결과 |
| --- | --- | --- |
| POST | `/people/register` | `{handle, observedXUserId?}` → `{created, renamed, person}`. 버튼을 누를 때 외부 프로필을 조회할 수 있어 비용 발생 |
| GET | `/people/{id}` | 기존 인물 상세 |
| GET / PATCH | `/people/{id}/note` | PATCH `{note}`, 메모 독립 버전 |
| GET / PATCH | `/people/{id}/pricing` | PATCH `{pricing: <변경 키>}`, 단가 독립 버전 |
| GET | `/tasks/{id}` | 작업 단계·비용·예약 요약·version·allowedActions·webUrl·reservationId |
| GET | `/tasks/{id}/reservation` | 예약 상세 또는 `null` |
| GET | `/campaigns?kind=visit&includeEnded=false` | `{items,total}`, 캠페인·본점 ID·`clientActive`(2026-11-06, 비활성 클라이언트는 걸러서 보여 주세요) |
| GET | `/campaigns/{id}/visit-task-candidates?personId=<id>` | 같은 상대의 미취소·미게시 방문 작업·version·reservationId(같은 방문의 연결 작업은 제외, 2026-11-10) |
| GET | `/clinics` | `{items,total}`, 본점 목록·configured·`clientActive`(2026-11-06, 지점의 `active`와 별개. 비활성 클라이언트는 걸러서 보여 주세요) |
| GET | `/clinics/{id}` | 기존 소개·금지 표현·settings·version·templates |
| GET | `/clinics/{id}/guidance?language=JA` | 지도·언어별 안내·고객 양식·기재 시트 버전 |
| GET | `/clinics/{id}/calendar?month=2026-10` | days·공휴일 자료의 범위·출처. 자료 없는 연도는 unknown |
| PATCH | `/clinics/{id}/settings` | `{settings}`, 설정 version |
| PATCH | `/clinics/{id}/templates/form` 또는 `/sheet` | `{body}`, 각각의 revision. 변경 후 parserCompatible=false |
| GET | `/quick-messages?language=JA&q=...` | `{items,total}`. 기본은 사용 중인 메시지만, 관리 화면은 includeInactive=true |
| POST / PATCH | `/quick-messages` 또는 `/{id}` | `{title,language,body,order,active}`, 수정 시 version 필요 |
| DELETE | `/quick-messages/{id}` | version(If-Match) 필요. 되돌릴 수 없음 — 잠시 숨기려면 PATCH로 active=false |
| POST | `/reservation-extractions` | `{sourceText,personId,locationId}` → 202 `{id,status:'succeeded',result}`. 현재 요청 안에서 AI 추출을 마치며 예약 저장·확정은 하지 않음 |
| GET | `/reservation-extractions/{id}` | 본인 결과만 1시간 동안 조회 가능 |
| POST | `/reservations` | 아래 생성 예시. 대기 상태로 저장 |
| GET / PATCH | `/reservations/{id}` | 원문·최종 시트·fields·sheetFields·phase·version·task·allowedActions·consent |
| POST | `/reservations/{id}/confirm` | 현재 최종 시트와 기한 방식 → 필수 항목 검증 후 확정 |
| GET | `/reservations/{id}/changes?cursor=0&limit=3` | `{items,total,nextCursor}`, 전후 값·담당자·고객 요청 회차 |
| POST | `/tasks/{id}/complete-visit` | `{}`, task version. 허용되는 당일 수동 완료 |
| POST | `/tasks/{id}/end` | `{reason?:'declined'|'no_response'|'other', note?}`, task version. 웹 작업 취소 창과 같은 입력. 종료 종류는 서버가 단계로 정한다(취소 가능하면 취소 → 아니면 업로드 노쇼 → 방문 노쇼). `kind`를 함께 보내면 그 종류로 검증(선택, 방문 노쇼 명시용). 예약 없는 방문 작업은 일반 취소와 같아 되돌릴 수 있고, 응답은 예약 상세가 아니라 작업 사실 객체 — 끝난 뒤 `GET /tasks/{id}`를 다시 읽는다 |
| POST | `/reservations/{id}/stop-for-change-limit` | `{}`, reservation version. 3회 이후 명시적인 추가 요청 기록·종료 |
| POST | `/reservations/{id}/consents/uploads` | `{name,mime,size}`, reservation version → `{uploadId,path,signedUrl,token,mime,size}`. 취소·노쇼로 끝나기 전 어느 단계든 가능(대기·완료 포함, 2026-10-07) |
| POST | `/reservations/{id}/consents/finalize` | `{uploadId}`, reservation version → 실제 파일 검증 후 연결 |
| GET | `/reservations/{id}/consent-url` | `{url}`. 기존 동의서를 여는 5분 유효 URL |
| DELETE | `/reservations/{id}/consent` | 첨부 연결 제거, reservation version |
| POST | `/operations/lookup` | `{operation:'PATCH:/reservations/<id>',key:'<저장 때 쓴 UUID>'}` → 본인 요청 상태·result |

동의서 업로드는 `signedUrl`에 파일을 PUT한 뒤 finalize를 호출한다. PDF/JPEG/PNG, 최대 10MiB. 파일 내용과 크기를 서버에서 검증한다. 첨부 교체 실패 시 기존 연결은 유지한다. task-agreement 비공개 버킷을 재사용한다.

## 예약 생성·수정 예시

기존 방문 작업에 연결:

```json
{
  "target": { "kind": "existingTask", "taskId": "<uuid>", "expectedTaskVersion": 3 },
  "locationId": "<본점 uuid>",
  "sourceText": "<고객 응답 원문>",
  "sheetText": "<담당자가 확인한 최종 기재 시트>",
  "deadlineMode": "default",
  "templateRevisionId": null
}
```

작업까지 새로 만들 때는 target을 `{ "kind":"createTask", "campaignId":"<uuid>", "personId":"<uuid>" }`로 바꾼다. 본점은 해당 캠페인의 클라이언트와 일치해야 한다. templateRevisionId가 있으면 해당 본점의 sheet 양식이어야 한다.

수정·확정은 `{ "sheetText":"<최종 시트>", "deadlineMode":"default", "reason":"customer_request" }`처럼 보낸다. 확정 전 수정은 reason 생략 가능. 확정 후에는 `customer_request` 또는 `correction`을 명시한다. 실제 변경이 있는 고객 요청만 회차로 센다. 정정은 요청 횟수에 포함하지 않는다.

시트 대신 `fields`의 변경 키를 보낼 수도 있다. `visitAt`·`preferred`·`preferred2`, `name`·`romanizedName`, `treatment`·`uploadDeadline` 등을 지원한다. 날짜·시간은 서울 현지 `YYYY-MM-DDTHH:mm` 또는 명시적인 시간대가 있는 ISO 값이다. 서로 모순되는 fields와 sheetText를 함께 보내면 거부한다. 업로드 기한의 기본 방식은 방문 후 14일이며 직접 지정은 `deadlineMode:'manual'`이다.

종료는 예약·시트·동의서·변경 내역을 보존한다. 작업에는 웹 취소와 같은 효과를 낸다 — 취소일·사유 칩·메모를 적고, 붙어 있던 원고는 떼어 다른 작업에 쓸 수 있게 하며(제목은 기억), 거절·무응답은 인플루언서 타임라인에 남긴다. 예약이 연결된 작업의 종료는 되돌릴 수 없다. 화면 버튼은 API의 allowedActions를 따르고, 서버도 현재 단계와 요청 횟수를 다시 판정한다. 기존 날짜 PATCH·취소·복원·교체·삭제 경로로 예약 기록을 우회 변경할 수 없다.

## 로컬 적용에서 남은 일

1. 소유자 승인으로 공유 staging에 065를 적용한다.
2. 익스텐션 레포에서 실제 서버 주소·공개 로그인 설정으로 개발 빌드를 만든다.
3. 사용자가 [로컬 테스트 절차](extension-v1-local-test.md)에 따라 웹 ↔ 익스텐션 연동 테스트를 진행한다.

main 머지·배포는 이 작업에 포함하지 않았다. 배포 전에 QA와 업데이트 소식 추가 절차를 별도로 진행한다.
