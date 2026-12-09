// 캠페인 작업 여러 개 골라 지우기(ISSUE-018, koo 12-09) — 판단만 한다(화면·서버 호출 없음).
// 설계: docs/superpowers/specs/2026-12-09-flow-bulk-delete-design.md
//
// - 방문 예약이 연결된 작업은 일괄 삭제에서 뺀다 — 예약 기록은 지우면 되돌릴 수 없어 한 건씩 자세한 확인(행 메뉴)을 거친다.
// - 같은 방문의 원래 작업이 대상이면 연결 작업은 원래 작업의 withSameVisit가 함께 지운다 — 따로 DELETE하지 않는다
//   (따로 부르면 이미 지워진 행이라 실패로 잡힌다). 표에서는 함께 뺀다.

export type BulkTask = { id: string; draftId: string | null; sameVisitOf?: string | null; reservation?: 'waiting' | 'confirmed' | null };

export interface BulkDeletePlan {
  targets: { id: string; withSameVisit: boolean }[];   // 서버에 DELETE를 보낼 작업(차례로)
  hiddenIds: string[];                                 // 표에서 빠질 작업 — 함께 지워지는 연결 작업 포함
  linkedCount: number;                                 // 고르지 않았는데 함께 지워지는 연결 작업 수
  skippedReservation: number;                          // 예약 연결이라 뺀 작업 수
  keepsDraft: boolean;                                 // 원고가 붙은 작업이 대상에 있다(원고는 남는다)
}

const hasReservation = (t: BulkTask) => t.reservation === 'waiting' || t.reservation === 'confirmed';

export function planBulkDelete(selectedIds: ReadonlySet<string>, all: readonly BulkTask[]): BulkDeletePlan {
  const picked = all.filter((t) => selectedIds.has(t.id));
  const deletable = picked.filter((t) => !hasReservation(t));
  const deletableIds = new Set(deletable.map((t) => t.id));
  const childrenOf = (id: string) => all.filter((x) => x.sameVisitOf === id);
  const targets: BulkDeletePlan['targets'] = [];
  const hidden = new Set<string>();
  let linkedCount = 0;
  for (const t of deletable) {
    // 원래 작업이 함께 지워지면 이 연결 작업은 그쪽이 처리한다
    if (t.sameVisitOf && deletableIds.has(t.sameVisitOf)) continue;
    const children = childrenOf(t.id);
    targets.push({ id: t.id, withSameVisit: children.length > 0 });
    hidden.add(t.id);
    for (const c of children) {
      hidden.add(c.id);
      if (!selectedIds.has(c.id)) linkedCount += 1;
    }
  }
  return {
    targets,
    hiddenIds: [...hidden],
    linkedCount,
    skippedReservation: picked.length - deletable.length,
    keepsDraft: deletable.some((t) => t.draftId !== null),
  };
}

export function bulkDeleteConfirmMessage(p: BulkDeletePlan): string {
  const n = p.hiddenIds.length - p.linkedCount;
  const lines = [
    ...(p.keepsDraft ? ['· 붙어 있던 원고는 남아요'] : []),
    ...(p.linkedCount > 0 ? [`· 추가 게시물 작업 ${p.linkedCount}개도 함께 지워져요`] : []),
    ...(p.skippedReservation > 0 ? [`· 방문 예약이 연결된 작업 ${p.skippedReservation}개는 빼고 지워요 — 행 메뉴에서 한 건씩 지워 주세요`] : []),
  ];
  return `고른 작업 ${n}개를 삭제할까요?\n\n${lines.length ? `${lines.join('\n')}\n\n` : ''}삭제 후 5초 안에는 되돌릴 수 있어요.`;
}

// 화면에서 빠진 행은 선택에서도 뺀다 — 보이지 않는 작업이 함께 지워지지 않게. 바뀐 게 없으면 같은 객체(불필요한 렌더 방지).
export function pruneSelection(selected: ReadonlySet<string>, visibleIds: readonly string[]): ReadonlySet<string> {
  const visible = new Set(visibleIds);
  if ([...selected].every((id) => visible.has(id))) return selected;
  return new Set([...selected].filter((id) => visible.has(id)));
}

// 페이지를 떠날 때(새로고침·탭 닫기) 보낼 DELETE 주소 — keepalive로 한꺼번에 보낸다. 차례로 보내면 첫 응답을 기다리는 사이
// 페이지가 내려가 나머지가 나가지 않는다(최종 리뷰 #1). 대상끼리는 서로 다른 원래 작업이라 같은 방문 잠금이 겹치지 않는다.
// 예약을 함께 지우는 withReservation은 일괄 경로에서 절대 붙이지 않는다.
export function bulkDeleteUrls(campaignId: string, targets: BulkDeletePlan['targets']): string[] {
  return targets.map((t) => `/api/campaigns/${campaignId}/tasks/${t.id}${t.withSameVisit ? '?withSameVisit=1' : ''}`);
}

// 지우기 대기 중인 작업은 다시 읽어 온 목록에서도 뺀다 — 안 그러면 그 사이 다른 동작의 재조회로 '지웠다'던 행이 몇 초간 되살아난다(최종 리뷰 #2).
export function withoutPending<T extends { id: string }>(rows: T[], pending: ReadonlySet<string>): T[] {
  return pending.size === 0 ? rows : rows.filter((r) => !pending.has(r.id));
}
