# 공용 메모 연동 API (정산 ↔ x-deck)

> 2026-12-21 추가. 설계: cb-marketing-ex `docs/api/settlement-handoff/31_공용동기화메모_설계_20261221.md`(Owner 승인).
> 빈칸(오류 코드·아직 안 쓴 메모의 값 등)은 2026-12-21 양쪽 합의로 채웠다.
> 같은 연동의 다른 엔드포인트는 [`settlement-external-api.md`](./settlement-external-api.md)에 있다.
> 이 문서에서 "우리"는 cb-x-deck, "그쪽"은 정산 프로덕트다.

## 1. 개요

- **공용 메모는 x-deck 작업(협찬물) 1건에 1개다.** 원본은 우리 DB 한 곳에만 있다. 그쪽은 이 API로 바로 읽고 고친다. 그쪽 DB에는 메모 글도 이미지도 저장하지 않는다.
- **그쪽은 요청 id로 부른다.** 우리가 요청 → 작업을 찾는다. 취소 후 재요청으로 요청이 여러 건이어도 작업이 같으면 같은 메모다.
- 우리 화면에서는 "공용 메모(정산팀과 함께)"로 보인다. 기존 "작업 메모(내부)"(`campaign_task.note`)와는 다른 칸이고, 그 칸은 그쪽에 가지 않는다.
- **편집 범위는 양쪽 누구나, 언제나다.** 요청 상태(지급 전·후, 취소)와 관계없이 읽고 고칠 수 있다. 상대가 쓴 글·이미지도 고치고 지울 수 있다. 모든 변경은 우리 쪽 이력 표에 남아 이전 판을 되찾을 수 있다.
- **메모를 저장해도 요청의 `updated_at`은 바뀌지 않는다.** 그래서 메모 변경은 폴링 목록(`GET /requests`)에 다시 내려가지 않는다. Item에도 메모를 싣지 않는다.
- 같은 방문 묶음(게시물 2 이후)의 작업은 정산 요청이 없어 그 작업의 공용 메모는 그쪽에 보이지 않는다. 그쪽에 보일 내용은 묶음의 첫 작업 메모에 쓴다(우리 화면에 안내가 있다).

### 엔드포인트 5개 (`/api/external/settlement/requests/{request_id}/…`)

| 메서드·경로 | 하는 일 | 성공 |
|---|---|---|
| `GET shared-memo` | 메모 읽기 | `200` Memo |
| `PUT shared-memo` | 글 저장(통째로 바꿈) | `200` Memo |
| `POST shared-memo/images` | 이미지 올리기 | `201 { image }` |
| `DELETE shared-memo/images/{image_id}` | 이미지 지우기 | `200 { deleted: true }` |
| `GET shared-memo/images/{image_id}` | 이미지 파일 받기 | `200` 이미지 바이트 |

환경(Base URL)과 키는 [`settlement-external-api.md`](./settlement-external-api.md) §1과 같다. 스테이징에서 먼저 확인한다.

## 2. 공통 규칙

- **인증:** 지금 쓰는 키 그대로 `Authorization: Bearer <API 키>`. 새 키는 없다. 키가 없거나 틀리면 **401, 본문 없음**.
- 모든 응답에 `Cache-Control: no-store`. 캐시하지 않는다.
- **응답에는 이 문서에 적힌 키만 있다.** 맨 위 `version` 키나 사람용 `error` 문구는 없다.
- **오류 본문은 `{ "code": "…" }`** 하나다. 400만 `{ "code": "bad-request", "field": "…" }`로 어느 값이 틀렸는지 함께 준다.
- **판정 순서:** 키 → 요청 찾기 → 본문 검사. (상태 POST와 달리 요청을 먼저 찾는다 — 없는 요청이면 본문이 틀려도 404다.)
- **요청·작업 404 (다섯 경로 공통):**

  | 상황 | 응답 |
  |---|---|
  | 그런 요청이 없다(uuid 형식이 아닌 값 포함) | `404 { "code": "request-not-found" }` |
  | 요청은 있는데 x-deck에서 작업이 지워졌다 | `404 { "code": "task-deleted" }` |

  작업은 진행 중이거나 지급 완료된 요청이 있으면 지울 수 없다. 그래서 `task-deleted`는 취소된 요청만 남은 작업에서만 생긴다. 화면에는 "x-deck에서 작업이 지워져 공용 메모가 없어요"를 보여 준다.
- **누가 고쳤나:** 이 키로 들어온 변경은 모두 `product: "settlement"`로 기록한다. 본문 값을 믿지 않는다. 작성자 이름은 그쪽이 `editor.name`으로 보낸 값을 쓴다(상태 POST의 `operator`와 같은 방식).
- 시각은 ISO 8601 UTC(`Z`).
- 예상하지 못한 서버 오류는 `500 { "code": "internal-error" }`. 쓴 글은 그쪽 화면에 남겨 두고 다시 시도하게 한다.
- 모든 호출은 우리 외부 호출 기록에 남는다. **메모 글과 이미지 바이트는 기록하지 않는다**(결과와 요청 id만).

## 3. 객체

### Memo

```json
{
  "task_id": "uuid",
  "memo_version": 3,
  "text": "글 (최대 2000자)",
  "updated_at": "2026-12-21T05:03:00.000Z",
  "updated_by": { "product": "settlement", "name": "홍길동" },
  "images": [ /* Image, 올린 순 */ ]
}
```

| 키 | 뜻 |
|---|---|
| `task_id` | x-deck 작업 id. 같은 작업의 요청이면 같은 값 |
| `memo_version` | 판 번호. **글을 저장할 때만** 1 오른다(이미지 추가·삭제는 안 바뀐다). 아직 안 썼으면 `0` |
| `text` | 글. 아직 안 썼으면 `""`. 최대 2000자(글자 수 기준 — 이모지 1개 = 1자) |
| `updated_at` | 마지막 변경 시각(글·이미지 어느 쪽이든). 아직 아무것도 안 했으면 `null` |
| `updated_by` | 마지막 변경한 사람 `{ product: "x-deck" \| "settlement", name }`. 아직 아무것도 안 했으면 `null` |
| `images` | 이미지 목록(최대 5장). 없으면 `[]` |

화면 표시 예: "마지막 수정: 정산 · 홍길동 · 12/21 14:03"

### Image

```json
{
  "id": "uuid",
  "url": "https://cb-x-deck.vercel.app/api/external/settlement/requests/{request_id}/shared-memo/images/{id}",
  "content_type": "image/png",
  "size_bytes": 123456,
  "uploaded_at": "2026-12-20T01:00:00.000Z",
  "uploaded_by": { "product": "x-deck", "name": "김○○" }
}
```

- `url`은 **만료되지 않는 고정 주소**다. 여는 데 같은 키(`Authorization: Bearer`)가 필요하다. 브라우저에 그대로 넘기지 말고 그쪽 서버가 받아서 넘긴다.
- 그쪽 서버는 `url`을 그대로 따라가지 말고 **설정한 Base URL + 요청 id + 이미지 `id`로 다시 조립해서** 부르길 권한다(키가 다른 곳으로 새지 않게).
- `content_type`은 `image/png` · `image/jpeg` · `image/webp` 중 하나.

## 4. `GET shared-memo` — 메모 읽기

```
GET /api/external/settlement/requests/{request_id}/shared-memo
Authorization: Bearer <API 키>
```

- `200` Memo. 아직 아무도 안 쓴 메모는 `{ task_id, memo_version: 0, text: "", updated_at: null, updated_by: null, images: [] }`.
- 404는 §2 표.

## 5. `PUT shared-memo` — 글 저장

```
PUT /api/external/settlement/requests/{request_id}/shared-memo
Authorization: Bearer <API 키>
Content-Type: application/json

{ "base_memo_version": 3, "text": "새 글 전체", "editor": { "id": "그쪽 사용자 id", "name": "홍길동" } }
```

| 키 | 필수 | 규칙 |
|---|---|---|
| `base_memo_version` | 예 | 화면을 열 때 받은 `memo_version`. 0 이상의 정수 |
| `text` | 예 | 글 전체(부분 수정 없음). 문자열, 최대 2000자. 빈 글자 `""`로 지울 수 있다 |
| `editor.name` | 예 | 앞뒤 공백을 뺀 1~100자 |
| `editor.id` | 아니오 | 문자열(숫자도 받아 문자열로 저장), 100자까지. 우리 이력에만 남고 응답에는 나가지 않는다 |

**판정(위에서부터):**

| 상황 | 응답 |
|---|---|
| 본문이 위 규칙에 맞지 않는다 | `400 { "code": "bad-request", "field": "base_memo_version" \| "text" \| "editor" \| "body" }` |
| 보낸 `text`가 지금 글과 **똑같다** | `200` Memo — 아무것도 바꾸지 않는다(판 번호 그대로). `base_memo_version`과 상관없다 → **재시도해도 충돌로 보이지 않는다** |
| `base_memo_version`이 지금 판과 **다르다** | `409 { "code": "memo-version-conflict", "memo": <최신 Memo> }` — 저장하지 않는다 |
| 판이 맞다 | `200` Memo — 글이 바뀌고 `memo_version` +1, `updated_by`는 `{ product: "settlement", name: editor.name }` |

**409를 받으면:** 자동으로 합치지 않는다. 최신 Memo를 화면에 보여 주고, 사람이 쓴 글은 지우지 않고 따로 남겨 둔다. 안내 예: "x-deck · 김○○ · 14:03에 먼저 고쳤어요. 최신 내용을 불러왔어요. 내가 쓴 글은 아래에 남겨 뒀어요(복사해서 다시 넣어 주세요)." 우리 화면도 같은 규칙이다.

**이미지는 판 번호를 바꾸지 않는다.** 그래서 이미지를 올리거나 지운 뒤에도 처음 받은 판으로 글을 저장할 수 있고, 그 사이 상대가 글을 고쳤다면 409로 막힌다(이미지 응답의 판으로 글을 덮어쓰는 구멍이 없다).

## 6. `POST shared-memo/images` — 이미지 올리기

```
POST /api/external/settlement/requests/{request_id}/shared-memo/images
Authorization: Bearer <API 키>
Content-Type: application/json

{ "filename": "receipt.png", "content_type": "image/png", "data_base64": "iVBORw0KGgo…", "editor": { "id": "…", "name": "홍길동" } }
```

| 키 | 필수 | 규칙 |
|---|---|---|
| `content_type` | 예 | `image/png` · `image/jpeg` · `image/webp` (`image/jpg`도 jpeg로 받는다) |
| `data_base64` | 예 | 파일 바이트의 base64. `data:image/png;base64,` 머리가 붙어 와도 받는다. **파일 내용이 `content_type`과 같은 형식이어야 한다**(앞부분으로 확인) |
| `editor.name` / `editor.id` | name 예 | PUT과 같다 |
| `filename` | 아니오 | 지금은 저장하지 않는다(받아도 무해) |

| 상황 | 응답 |
|---|---|
| 형식이 목록에 없거나, 내용이 선언한 형식과 다르다 | `400 { "code": "bad-request", "field": "content_type" }` |
| `data_base64`가 비었거나 base64가 아니다 | `400 { "code": "bad-request", "field": "data_base64" }` |
| `editor`가 없거나 틀렸다 | `400 { "code": "bad-request", "field": "editor" }` |
| 파일이 2MB(2,097,152바이트)를 넘는다 | `413 { "code": "image-too-large" }` |
| 이미 5장이다 | `409 { "code": "image-limit" }` |
| 성공 | `201 { "image": <Image> }` |

- 파일은 우리 비공개 저장소에만 저장된다. 그쪽 서버·DB에 남기지 않는다(그쪽은 받은 그대로 넘긴다).
- `memo_version`은 바뀌지 않는다. `updated_at`·`updated_by`는 이 이미지로 갱신된다.
- base64로 바꾸면 약 2.7MB라 서버 요청 크기 한도 안이다. 다만 본문이 훨씬 크면(약 4.5MB 넘음) 우리 코드에 닿기 전에 호스팅 플랫폼이 직접 413을 돌려줄 수 있고, 그때는 본문에 `code`가 없다. **`code`와 상관없이 413은 "너무 크다"로 처리한다.**

## 7. `DELETE shared-memo/images/{image_id}` — 이미지 지우기

```
DELETE /api/external/settlement/requests/{request_id}/shared-memo/images/{image_id}
Authorization: Bearer <API 키>
Content-Type: application/json

{ "editor": { "id": "…", "name": "홍길동" } }      ← 선택
```

- 본문은 **선택**이다. 없거나 읽을 수 없으면 작성자 이름을 `"정산"`으로 남긴다. 누가 지웠는지 남기려면 보내 준다.
- `200 { "deleted": true }`. 저장소의 파일도 지운다.
- 이미 없거나 **그 요청의 작업 이미지가 아니면** `404 { "code": "image-not-found" }`.
- `memo_version`은 바뀌지 않는다. `updated_at`·`updated_by`는 갱신된다.

## 8. `GET shared-memo/images/{image_id}` — 이미지 파일 받기

```
GET /api/external/settlement/requests/{request_id}/shared-memo/images/{image_id}
Authorization: Bearer <API 키>
```

- `200` 이미지 바이트. `Content-Type`은 Image의 `content_type`, `Cache-Control: no-store`. 리다이렉트(302)가 아니라 바이트를 직접 준다.
- 없거나 그 요청의 작업 이미지가 아니면 `404 { "code": "image-not-found" }`.

## 9. 오류 코드 한눈에

| HTTP | `code` | 경로 | 뜻 |
|---|---|---|---|
| 401 | (본문 없음) | 전부 | 키가 없거나 틀림 |
| 400 | `bad-request` (+`field`) | PUT, POST images | 본문 값이 규칙에 맞지 않음 |
| 404 | `request-not-found` | 전부 | 그런 요청이 없음 |
| 404 | `task-deleted` | 전부 | x-deck에서 작업이 지워짐 |
| 404 | `image-not-found` | images/{id} | 이미지가 없거나 그 요청의 것이 아님 |
| 409 | `memo-version-conflict` (+`memo`) | PUT | 다른 곳에서 먼저 고침 |
| 409 | `image-limit` | POST images | 이미 5장 |
| 413 | `image-too-large` | POST images | 2MB 초과 |
| 500 | `internal-error` | 전부 | 서버 오류 — 다시 시도 |

## 10. curl 예시

```bash
BASE=https://cb-x-deck-staging.vercel.app
KEY=…   # 스테이징 키
RID=…   # 요청 id

# 읽기
curl -s -H "Authorization: Bearer $KEY" "$BASE/api/external/settlement/requests/$RID/shared-memo"

# 글 저장 (판 0 → 1)
curl -s -X PUT -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"base_memo_version":0,"text":"2건 중 1건째만 정산","editor":{"id":"u-1","name":"홍길동"}}' \
  "$BASE/api/external/settlement/requests/$RID/shared-memo"

# 이미지 올리기
curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d "{\"filename\":\"a.png\",\"content_type\":\"image/png\",\"data_base64\":\"$(base64 < a.png | tr -d '\n')\",\"editor\":{\"name\":\"홍길동\"}}" \
  "$BASE/api/external/settlement/requests/$RID/shared-memo/images"

# 이미지 받기
curl -s -H "Authorization: Bearer $KEY" -o out.png "$BASE/api/external/settlement/requests/$RID/shared-memo/images/$IMAGE_ID"

# 이미지 지우기
curl -s -X DELETE -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  -d '{"editor":{"name":"홍길동"}}' "$BASE/api/external/settlement/requests/$RID/shared-memo/images/$IMAGE_ID"
```
