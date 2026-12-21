// 계획 변경 내역의 재료(planChanges.ts의 PlanEvent)를 DB에서 읽는다 — 읽기만 한다.
import type postgres from 'postgres';
import type { PlanEvent } from './planChanges.ts';

// (from, to] 사이에 campaignIds 캠페인에서 일어난 작업 추가·삭제·진행 안 됨.
// - 삭제: 같은 구간 안에서 만들었다가 지운 작업은 뺀다 — 그 추가는 행이 없어 안 보이니, 삭제만 보이면 숫자가 틀어진다.
// - 진행 안 됨: cancelled_at은 날짜뿐이라 시각을 추정한다. 그날 마지막 수정 시각(updated_at)이 같은 날이면 그 시각을,
//   아니면(취소 뒤 다른 날 다시 고침) 그날 정오(한국)를 쓴다. 되살린 작업(restore)은 cancelled_at이 지워져 기록이 남지 않는다.
export async function loadPlanEvents(sql: postgres.Sql, campaignIds: string[], from: Date, to: Date): Promise<PlanEvent[]> {
  if (!campaignIds.length) return [];
  const ids = sql(campaignIds);
  // 차례로 — 앱 풀이 5개라 한꺼번에 잡지 않는다(campaignOverviewStore.detailsOf와 같은 이유)
  const adds = await sql<Array<{ campaign_id: string; at: Date; who: string | null }>>`
      select t.campaign_id, t.created_at as at, m.name as who
        from campaign_task t left join member m on m.id = t.created_by
       where t.campaign_id in ${ids} and t.created_at > ${from} and t.created_at <= ${to}`;
  const deletes = await sql<Array<{ campaign_id: string; at: Date; who: string }>>`
      select d.campaign_id, d.deleted_at as at, d.deleted_by_name as who
        from campaign_task_deletion d
       where d.campaign_id in ${ids} and d.deleted_at > ${from} and d.deleted_at <= ${to}
         and not coalesce((d.snapshot->'task'->>'created_at')::timestamptz > ${from}, false)`;
  const cancels = await sql<Array<{ campaign_id: string; at: Date }>>`
      select campaign_id, at from (
        select t.campaign_id,
               case when (t.updated_at at time zone 'Asia/Seoul')::date = t.cancelled_at then t.updated_at
                    else (t.cancelled_at + time '12:00') at time zone 'Asia/Seoul' end as at
          from campaign_task t
         where t.campaign_id in ${ids} and t.cancelled_at is not null
           and t.cancelled_at >= (${from}::timestamptz at time zone 'Asia/Seoul')::date) x
       where at > ${from} and at <= ${to}`;
  const iso = (d: Date) => new Date(d).toISOString();
  return [
    ...adds.map((r) => ({ kind: 'add' as const, at: iso(r.at), who: r.who, campaignId: r.campaign_id })),
    ...deletes.map((r) => ({ kind: 'delete' as const, at: iso(r.at), who: r.who || null, campaignId: r.campaign_id })),
    ...cancels.map((r) => ({ kind: 'cancel' as const, at: iso(r.at), who: null, campaignId: r.campaign_id })),
  ];
}
