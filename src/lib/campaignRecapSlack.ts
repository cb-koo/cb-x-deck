// 전주 캠페인 결산 슬랙 메시지(koo 12-21) — 매주 월 09:00(한국)에 지난주(월~일) 주차 캠페인의 최종 결과를 보낸다. 순수 함수.
// 숫자는 현황 알림과 같은 buildOverview에서 온다(지난주를 '오늘=월요일'로 계산 → 일요일까지 예정이던 미게시는 전부 '예정일 지남').
import type { Overview, OverviewCard } from './campaignOverview.ts';
import { sortCards } from './campaignOverview.ts';
import { weekLabel } from './campaignListView.ts';
import { asDateOnly, weekRangeLabel } from './datetime.ts';
import { sentAtLabel, type SlackBlock } from './campaignStatusSlack.ts';

export const RECAP_SCHEDULE_NOTE = '매주 월 09:00에 지난주 결산을 보내요.';
const LIST_MAX = 5;            // 캠페인 이름 나열 상한(넘치면 '외 N곳')
const ROWS_MAX = 15;           // 이미지가 없을 때 캠페인별 줄 상한

const mrkdwn = (text: string): SlackBlock => ({ type: 'section', text: { type: 'mrkdwn', text } });
const withMore = (items: string[], total: number) => items.join(', ') + (total > items.length ? `, 외 ${total - items.length}곳` : '');

export interface RecapNumbers {
  planned: number; posted: number;
  overdue: number; overdueBy: Array<{ title: string; count: number }>;
  undated: number; undatedBy: Array<{ title: string; count: number }>;
  carried: number;               // 예정일이 결산 시점 이후(이번 주 이후)인 미게시
  unset: string[];               // 작업이 하나도 없던 캠페인
}

// 캠페인별 미정 = 게시 전이고 예정일 없음, 이월 = 게시 전이고 예정일이 오늘 이후(지나지 않음)
export function recapNumbers(o: Overview): RecapNumbers {
  const by = (pick: (c: OverviewCard) => number) => o.cards
    .map((c) => ({ title: c.title, count: pick(c) }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, 'ko'));
  const carriedOf = (c: OverviewCard) => c.open.filter((r) => r.scheduledOn !== null && r.overdueDays === null).length;
  const t = o.tiles;
  return {
    planned: t.planned, posted: t.posted,
    overdue: t.overdue, overdueBy: by((c) => c.quantity.overdue),
    undated: t.undated, undatedBy: by((c) => c.quantity.undated),
    carried: o.cards.reduce((s, c) => s + carriedOf(c), 0),
    unset: o.cards.filter((c) => c.status === 'unset').map((c) => c.title),
  };
}

const pct = (posted: number, planned: number) => (planned > 0 ? Math.round((posted / planned) * 100) : 0);
const listOf = (xs: Array<{ title: string; count: number }>) => withMore(xs.slice(0, LIST_MAX).map((x) => `${x.title} ${x.count}건`), xs.length);

// 이미지가 없을 때만 쓰는 캠페인별 짧은 줄 — '• 더스퀘어치과  12 / 15건 (80%)  예정일 지남 3건'
export function recapRows(o: Overview): string[] {
  const rows = sortCards(o.cards, 'progress').map((c) => {
    const q = c.quantity;
    if (q.planned === 0) return `• ${c.title}  세팅 전`;
    const extra = [q.overdue ? `예정일 지남 ${q.overdue}건` : null, q.undated ? `미정 ${q.undated}건` : null].filter(Boolean).join(', ');
    return `• ${c.title}  ${q.posted} / ${q.planned}건 (${pct(q.posted, q.planned)}%)${q.open === 0 ? '  완료' : extra ? `  ${extra}` : ''}`;
  });
  return rows.length > ROWS_MAX ? [...rows.slice(0, ROWS_MAX), `• 외 ${rows.length - ROWS_MAX}곳`] : rows;
}

export function buildRecapMessage(
  o: Overview, sentAt: Date, opts: { pageUrl: string; imageFileId: string | null; changes: string | null },
): { text: string; blocks: SlackBlock[] } {
  const week = weekLabel(o.week.weekStart);
  const range = weekRangeLabel(asDateOnly(o.week.weekStart));
  const title = mrkdwn(`🧾 *${week} 캠페인 결산*  ${range}\n${sentAtLabel(sentAt)} 최종`);
  const link = mrkdwn(`👉 <${opts.pageUrl}|지난주 캠페인 현황 열기>  게시물과 성과는 여기서 봐요`);

  if (o.cards.length === 0) {
    const none = '지난주에 시작한 주차 캠페인이 없었어요.';
    return { text: `🧾 ${week} 캠페인 결산: ${none}`, blocks: [title, mrkdwn(none), link] };
  }

  const n = recapNumbers(o);
  const p = pct(n.posted, n.planned);
  const lines = [
    `✅ 계획 대비 게시 완료  *${n.posted} / ${n.planned}건* (${p}%)`,
    n.overdue > 0 ? `⏰ 예정일 지났는데 미게시  *${n.overdue}건*  ${listOf(n.overdueBy)}` : '✅ 예정일 지난 미게시 없음',
    ...(n.undated > 0 ? [`❔ 끝까지 예정일 미정  *${n.undated}건*  ${listOf(n.undatedBy)}`] : []),
    ...(n.carried > 0 ? [`➡️ 예정일이 이번 주 이후인 미게시  *${n.carried}건*`] : []),
    ...(n.unset.length ? [`⚪ 작업 없이 끝난 캠페인  *${n.unset.length}개*  ${withMore(n.unset.slice(0, LIST_MAX), n.unset.length)}`] : []),
  ];
  const blocks: SlackBlock[] = [title, mrkdwn(lines.join('\n'))];
  if (opts.changes) blocks.push(mrkdwn(opts.changes));
  blocks.push(link);
  if (opts.imageFileId) {
    blocks.push({ type: 'image', slack_file: { id: opts.imageFileId }, alt_text: `${week} 캠페인 결산: 계획 ${n.planned}건 중 ${n.posted}건 게시` });
  } else {
    // 이미지가 실패하면 캠페인별 결과를 글로라도
    blocks.push(mrkdwn(`*캠페인별 결과*\n${recapRows(o).join('\n')}`));
  }
  blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `방문협찬(장기) 캠페인은 빠져 있어요. ${RECAP_SCHEDULE_NOTE}` }] });
  const overdueText = n.overdue > 0 ? `예정일 지난 미게시 ${n.overdue}건` : '예정일 지난 미게시 없음';
  return { text: `🧾 ${week} 캠페인 결산: ${n.planned}건 중 ${n.posted}건 게시(${p}%), ${overdueText}`, blocks };
}
