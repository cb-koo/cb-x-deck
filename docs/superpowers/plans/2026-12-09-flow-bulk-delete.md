# 캠페인 작업 여러 개 골라 지우기 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 캠페인 작업 표(FlowTable)에서 여러 작업을 골라 확인 창 한 번과 5초 되돌리기로 한꺼번에 지운다.

**Architecture:** 판단 로직은 순수 함수 파일 `src/lib/flowBulkDelete.ts`에 둔다. 판단은 지울 대상 계산, 확인 문구, 선택 정리 세 가지다. FlowTable은 체크박스 칸만 그린다. FlowDetail은 선택 상태와 선택 줄을 가지고, 지연 삭제의 대기, 되돌리기, 즉시 보내기(flush)를 처리한다. 서버는 기존 단건 `deleteTaskApi`를 차례로 부른다.

**Tech Stack:** Next.js(app router, 클라이언트 컴포넌트), TypeScript, node:test(`node --import tsx --test`).

**Spec:** `docs/superpowers/specs/2026-12-09-flow-bulk-delete-design.md`

## Global Constraints

- 새 API와 마이그레이션은 없다. 기존 `deleteTaskApi(campaignId, taskId, withReservation=false, withSameVisit)`만 쓴다. 예약을 지우는 `withReservation`은 일괄 경로에서 절대 true로 보내지 않는다.
- 확인 창 문구:
  - 첫 줄: `고른 작업 N개를 삭제할까요?`
  - 해당할 때만 넣는 줄: `· 붙어 있던 원고는 남아요` / `· 추가 게시물 작업 K개도 함께 지워져요` / `· 방문 예약이 연결된 작업 M개는 빼고 지워요 — 행 메뉴에서 한 건씩 지워 주세요`
  - 마지막 줄: `삭제 후 5초 안에는 되돌릴 수 있어요.`
- 되돌리기 알림: `작업 N개를 지웠어요`, 동작 버튼 `되돌리기`, 5000ms 뒤 실제 삭제. 알림 duration도 5000으로 맞춘다.
- 일부 실패 알림: `작업 N개는 못 지웠어요 — <첫 오류 문구>`.
- 선택 줄: `N개 골랐어요` [선택 해제](subtle) [삭제](danger). 버튼 순서는 [취소성][주요] 규칙을 따른다.
- 화면 문구에 `·` 구분자를 새로 쓰지 않는다. 확인 창 목록의 줄머리 `·`는 기존 reservationDeleteConfirm 관례라 허용한다.
- `src/content/updates.ts` 맨 위에 '개선' 한 건을 넣고, 날짜는 배포일로 한다.

## Review Focus

1. 필터나 검색으로 화면에서 빠진 행은 선택에서도 빠져야 한다. 그래야 보이지 않는 작업이 지워지지 않는다(pruneSelection 테스트).
2. 같은 방문 원래 작업과 그 연결 작업을 같이 골랐을 때, 연결 작업을 따로 DELETE하지 않는다. 원래 작업의 withSameVisit가 이미 지운다(planBulkDelete 테스트).
3. 예약은 `t.reservation`에 표시가 없는데 서버에 예약 기록이 있는 작업(종료된 예약 등)은 409 RESERVATION_DELETE_CONFIRM으로 돌아온다. 이때는 실패로 세고 행을 되살린다. 예약을 지우는 재시도는 하지 않는다(Task 3 수동 QA).
4. 5초 안에 다른 캠페인으로 가거나 새로고침하면 대기 중인 삭제가 바로 나가야 한다(Task 3 수동 QA).
5. 대기 중에 두 번째 일괄 삭제를 하면 첫 대기분을 먼저 보내야 한다(Task 3 수동 QA).

---

### Task 1: 일괄 삭제 판단 함수

**Files:**
- Create: `src/lib/flowBulkDelete.ts`
- Test: `src/lib/flowBulkDelete.test.ts`

**Interfaces:**
- Produces:
  - `type BulkTask = { id: string; draftId: string | null; sameVisitOf: string | null; reservation?: 'waiting' | 'confirmed' | null }`
  - `interface BulkDeletePlan { targets: { id: string; withSameVisit: boolean }[]; hiddenIds: string[]; linkedCount: number; skippedReservation: number; keepsDraft: boolean }`
    - `hiddenIds`: 표에서 빠질 id 전부(대상과 함께 지워지는 연결 작업 포함).
    - `linkedCount`: 고르지 않았는데 함께 지워지는 연결 작업 수.
  - `planBulkDelete(selectedIds: ReadonlySet<string>, all: readonly BulkTask[]): BulkDeletePlan`
  - `bulkDeleteConfirmMessage(p: BulkDeletePlan): string`. N은 `hiddenIds.length - linkedCount`, 즉 고른 것 중 실제로 지울 수.
  - `pruneSelection(selected: ReadonlySet<string>, visibleIds: readonly string[]): ReadonlySet<string>`. 바뀐 게 없으면 같은 객체를 돌려준다.

- [ ] **Step 1: 실패하는 테스트 작성** — `node:test` + `assert/strict`, 예시 작업은 `{id,draftId:null,sameVisitOf:null}`로 만든다
  - `planBulkDelete skips reservation-linked visit tasks`: a(reservation:'waiting'), b(일반) 선택 → targets=[{id:'b',withSameVisit:false}], skippedReservation=1, hiddenIds=['b']
  - `planBulkDelete deletes linked same-visit tasks via the original`: o(원래), c(sameVisitOf:'o') 둘 다 선택 → targets=[{id:'o',withSameVisit:true}], hiddenIds 정렬=['c','o'], linkedCount=0
  - `planBulkDelete counts unselected linked tasks`: o만 선택, c 존재 → linkedCount=1, hiddenIds 정렬=['c','o']
  - `planBulkDelete keeps a lone linked task as a normal target`: c만 선택 → targets=[{id:'c',withSameVisit:false}]
  - `planBulkDelete keepsDraft when any target has a draft`: draftId:'d1' → keepsDraft=true
  - `bulkDeleteConfirmMessage includes only applicable lines`: 일반 2건 → `'고른 작업 2개를 삭제할까요?\n\n삭제 후 5초 안에는 되돌릴 수 있어요.'`와 정확히 일치. 원고·연결1·예약1 있는 경우는 세 줄 문구를 Global Constraints 그대로 포함하는지 확인한다.
  - `pruneSelection drops ids not visible and returns same set when unchanged`
- [ ] **Step 2: 실행해 실패 확인** — `node --import tsx --test src/lib/flowBulkDelete.test.ts` → 모듈 없음 FAIL
- [ ] **Step 3: 구현.** 원래 작업이 대상이면 그 연결 작업은 targets에서 빼고 hiddenIds에만 넣는다. 예약 표시(`reservation` 값이 waiting/confirmed)가 있으면 건너뛴다.
- [ ] **Step 4: 실행해 통과 확인** — 같은 명령 → 전부 PASS
- [ ] **Step 5: Commit** — `git add src/lib/flowBulkDelete.ts src/lib/flowBulkDelete.test.ts docs/superpowers && git commit -m "feat(flow): 일괄 삭제 판단 함수(대상·확인 문구·선택 정리)"`

### Task 2: 표에 체크박스 칸

**Files:**
- Modify: `src/app/campaigns/flow/FlowTable.tsx`

**Interfaces:**
- Produces: FlowTable에 선택 props를 추가한다. 셋 다 옵션이고, 없으면 체크박스 칸을 그리지 않는다.
  - `selectedIds?: ReadonlySet<string>`
  - `onToggleSelect?: (id: string) => void`
  - `onToggleSelectAll?: (on: boolean) => void`

- [ ] **Step 1: 체크박스 칸 추가.** `menu`처럼 `resizable:false`, 폭 40인 `select` 칸을 COLS 맨 앞에 둔다. 선택 props가 없으면 이 칸을 빼고 그린다.
  - 머리글: `checked`=보이는 행 전부 선택, `indeterminate`=일부 선택(ref로 설정), `aria-label="보이는 작업 모두 고르기"`.
  - 행: `aria-label={`@${handle ?? '미정'} 작업 고르기`}`, td에서 `onClick` `stopPropagation`.
  - 열 폭 저장 키는 그대로 둔다. select 칸은 리사이즈 대상이 아니다.
- [ ] **Step 2: 타입·린트 확인** — `npx tsc --noEmit -p . 2>&1 | grep FlowTable` 출력 없음. `npx eslint src/app/campaigns/flow/FlowTable.tsx` 오류 없음.
- [ ] **Step 3: Commit** — `feat(flow): 작업 표 선택 칸`

### Task 3: 선택 줄, 지연 삭제, 되돌리기, 업데이트 소식

**Files:**
- Modify: `src/app/campaigns/flow/FlowDetail.tsx` (선택 상태, 표 위 선택 줄, 대기 삭제)
- Modify: `src/content/updates.ts`

**Interfaces:**
- Consumes: Task 1의 `planBulkDelete`, `bulkDeleteConfirmMessage`, `pruneSelection`. Task 2의 FlowTable 선택 props. `deleteTaskApi`(`@/lib/campaignApi`). `show`(toast).

- [ ] **Step 1: 선택 상태.**
  - `const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())`
  - `shown`이 바뀌면 `pruneSelection`으로 정리한다(effect, 바뀐 경우만 set).
  - 캠페인 id가 바뀌면 비운다(기존 id 리셋 effect에 추가).
- [ ] **Step 2: 대기 삭제.**
  - 상태: `pendingRef = useRef<{ plan: BulkDeletePlan; campaignId: string } | null>`, `timerRef`. 표에 넘기는 행은 `hiddenIds`를 뺀 `shownVisible`(state `pendingHidden: ReadonlySet<string>`).
  - `requestBulkRemove()` 순서:
    1. 선택된 행으로 plan을 만든다.
    2. 지울 대상이 0개면 `show('방문 예약이 연결된 작업은 행 메뉴에서 한 건씩 지워 주세요')` 후 끝낸다.
    3. 패널에 열린 작업이 hiddenIds에 있으면 `confirmLoseDraftFor`를 거친다.
    4. `window.confirm(bulkDeleteConfirmMessage(plan))`를 띄운다.
    5. 앞선 대기분을 flush한다.
    6. hidden을 설정하고 선택을 비운다. 패널이 hidden 작업이면 닫는다.
    7. `show('작업 N개를 지웠어요', { actionLabel:'되돌리기', onAction: undo, duration: 5000 })`
    8. `setTimeout(flush, 5000)`
  - `flush(p)`:
    1. targets를 차례로 `await deleteTaskApi(p.campaignId, id, false, withSameVisit)`.
    2. 실패한 id(연결 작업 포함)는 hidden에서 다시 뺀다.
    3. 끝나면 `load()`, `onChanged()`, `setDeletionsVersion(v=>v+1)`. keepsDraft면 `reloadCandidates()`.
    4. 실패가 있으면 `작업 N개는 못 지웠어요 — <첫 r.error>`.
  - 언마운트, 캠페인 전환, `beforeunload`에서 대기분을 flush한다. ref 미러 관례(generate/page.tsx의 pendingRemoveRef 주석 참조)를 따른다.
  - `undo`: 타이머를 지우고, pendingRef를 비우고, hidden을 비운다.
- [ ] **Step 3: 선택 줄.** 필터 줄과 표 사이에 두고, `selectedIds.size>0`일 때만 그린다.
  - 내용: `N개 골랐어요` 텍스트, `<Button variant="subtle">선택 해제</Button>`, `<Button variant="danger">삭제</Button>`. Button variant 이름은 `src/components/Button`에서 확인한다.
  - 줄 높이는 h-9. 표에 `rows={shownVisible} selectedIds onToggleSelect onToggleSelectAll`를 넘긴다.
- [ ] **Step 4: 업데이트 소식.** `src/content/updates.ts` 맨 위에 넣는다.
  - 유형: '개선'
  - 제목: `캠페인 작업을 여러 개 골라 한 번에 지울 수 있어요`
  - 불릿: 표 앞 칸에서 고르기 / 확인 후 5초 안에 되돌리기 / 방문 예약이 연결된 작업은 한 건씩
  - link: 없음(캠페인은 워크스페이스 밖이라 `/campaigns/flow`)
  - 형식은 기존 항목을 따른다.
  - `node --import tsx --test src/lib/updates.test.ts` PASS
- [ ] **Step 5: 빌드·린트.** `npx tsc --noEmit -p .` 새 오류 없음. `npx eslint src/app/campaigns/flow src/lib/flowBulkDelete.ts` 오류 없음. `npm run build` 성공.
- [ ] **Step 6: 로컬 QA.** 방법은 메모리 cb-x-deck-local-qa-harness를 따른다(로컬 Postgres와 가짜 Supabase, build+start -p 3001, 127.0.0.1). 확인할 것:
  - 3건 골라 삭제 → 표에서 빠지고 알림이 뜨고, 5초 뒤 삭제 기록 3건
  - 되돌리기 → 서버 호출 없이 복원
  - 필터를 바꾸면 선택이 정리됨
  - 같은 방문 원래 작업과 연결 작업을 고르면 DELETE 1회
  - 5초 안에 새로고침하면 삭제가 반영됨
- [ ] **Step 7: Commit** — `feat(flow): 작업 여러 개 골라 지우기(ISSUE-018)`
