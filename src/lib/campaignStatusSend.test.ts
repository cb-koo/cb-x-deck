import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendCampaignStatus, sendCampaignRecap, recapWeekStart, authorize, pickChannel, ALLOWED_CHANNELS, type SendDeps } from './campaignStatusSend.ts';
import { buildOverview, resolveWeek, type Overview } from './campaignOverview.ts';
import type { CampaignRow } from './campaignStore.ts';
import type { SlackBlock } from './campaignStatusSlack.ts';

const camp = (over: Partial<CampaignRow>): CampaignRow => ({
  id: 'c', clientId: 'A', clientName: '가', name: '캠페인', nameEn: '', startsOn: '2026-11-09', endsOn: '2026-11-15',
  kind: null, note: '', createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', closedAt: null, closedByName: null,
  taskCount: 0, progress: { planned: 0, posted: 0, assigned: 0, unassigned: 0 }, total: {}, influencerHandles: [], ...over,
});
const week = resolveWeek(null, '2026-11-12');
const withCard: Overview = buildOverview([{ campaign: camp({}), tasks: [], points: [], visitPhases: {}, perfUpdatedAt: null }], [], week, '2026-11-12');
const empty: Overview = buildOverview([], [], week, '2026-11-12');

type Posted = { channel: string; msg: { text: string; blocks: SlackBlock[] } };
function deps(over: Partial<SendDeps> & { at?: string; overview?: Overview } = {}) {
  const posted: Posted[] = [], logs: string[] = [];
  let renders = 0;
  const d: SendDeps = {
    now: () => new Date(over.at ?? '2026-11-12T01:30:00Z'),
    loadOverview: async () => over.overview ?? withCard,
    loadChanges: async () => [],
    renderPng: async () => { renders++; return new ArrayBuffer(4); },
    upload: async () => 'F9',
    post: async (channel, msg) => { posted.push({ channel, msg }); return { ts: '1.2' }; },
    log: (m) => { logs.push(m); },
    ...over,
  };
  return { d, posted, logs, renders: () => renders };
}

test('공휴일이면 보내지 않는다', async () => {
  const { d, posted } = deps({ at: '2026-12-25T01:30:00Z' });
  assert.deepEqual(await sendCampaignStatus('C0CGWSFBDPV', d), { skipped: 'holiday', name: '기독탄신일' });
  assert.equal(posted.length, 0);
});

test('이미지 실패해도 글은 보낸다', async () => {
  const { d, posted, logs } = deps({ renderPng: async () => { throw new Error('font missing'); } });
  const r = await sendCampaignStatus('C0CGWSFBDPV', d);
  assert.deepEqual(r, { sent: true, channel: 'C0CGWSFBDPV', ts: '1.2', withImage: false });
  assert.equal(posted.length, 1);
  assert.ok(!posted[0].msg.blocks.some((b) => b.type === 'image'));
  assert.equal(logs.length, 1);
});

test('업로드 실패도 글만 보낸다', async () => {
  const { d, posted } = deps({ upload: async () => { throw new Error('upload failed'); } });
  const r = await sendCampaignStatus('C0CGWSFBDPV', d);
  assert.equal('withImage' in r && r.withImage, false);
  assert.equal(posted.length, 1);
});

test('업로드 성공이면 image 블록에 그 파일 id', async () => {
  const { d, posted } = deps();
  const r = await sendCampaignStatus('C0AD9E5HE1K', d);
  assert.deepEqual(r, { sent: true, channel: 'C0AD9E5HE1K', ts: '1.2', withImage: true });
  const img = posted[0].msg.blocks.find((b) => b.type === 'image') as { slack_file: { id: string } };
  assert.equal(img.slack_file.id, 'F9');
});

test('목록 없는 해는 보내고 표시를 남긴다', async () => {
  const { d, posted, logs } = deps({ at: '2028-01-05T01:30:00Z' });
  const r = await sendCampaignStatus('C0CGWSFBDPV', d);
  assert.equal('holidayListMissing' in r && r.holidayListMissing, true);
  assert.equal(posted.length, 1);
  assert.equal(logs.length, 1);
});

test('카드 0개면 그리지 않는다', async () => {
  const { d, renders, posted } = deps({ overview: empty });
  const r = await sendCampaignStatus('C0CGWSFBDPV', d);
  assert.equal('withImage' in r && r.withImage, false);
  assert.equal(renders(), 0);
  assert.equal(posted.length, 1);
});

test('공휴일 판단은 한국 날짜 기준 — UTC로는 전날 밤이어도 한국이 공휴일이면 건너뛴다', async () => {
  const { d } = deps({ at: '2026-12-24T16:30:00Z' });   // 12/25 01:30 KST
  assert.deepEqual(await sendCampaignStatus('C0CGWSFBDPV', d), { skipped: 'holiday', name: '기독탄신일' });
});

test('전송 실패는 그대로 던진다(재전송 없음)', async () => {
  const { d } = deps({ post: async () => { throw new Error('not_in_channel'); } });
  await assert.rejects(sendCampaignStatus('C0CGWSFBDPV', d), /not_in_channel/);
});

test('authorize: 시크릿 없음, 틀림은 401, 맞으면 null', () => {
  const req = (h?: string) => new Request('https://x/api', { method: 'POST', headers: h ? { authorization: h } : {} });
  assert.equal(authorize(req('Bearer s'), undefined)?.status, 401);
  assert.equal(authorize(req('Bearer wrong'), 's')?.status, 401);
  assert.equal(authorize(req(), 's')?.status, 401);
  assert.equal(authorize(req('Bearer s'), 's'), null);
});

test('pickChannel: 본문 채널 > 환경 변수, 허용 목록 밖은 400', () => {
  assert.equal(pickChannel({ channel: 'C0CGWSFBDPV' }, 'C0AD9E5HE1K'), 'C0CGWSFBDPV');
  assert.equal(pickChannel({}, 'C0AD9E5HE1K'), 'C0AD9E5HE1K');
  assert.equal((pickChannel({ channel: 'CEVIL' }, 'C0AD9E5HE1K') as Response).status, 400);
  assert.equal((pickChannel({}, undefined) as Response).status, 400);
  assert.deepEqual([...ALLOWED_CHANNELS], ['C0AD9E5HE1K', 'C0CGWSFBDPV']);
});

test('이미지 블록이 끝내 거절되면(invalid_blocks) 이미지 없이 한 번 더 보낸다', async () => {
  const { SlackApiError } = await import('./slackUpload.ts');
  const posted: Array<{ blocks: SlackBlock[] }> = [];
  const { d, logs } = deps({
    post: async (_ch, msg) => {
      posted.push(msg);
      if (msg.blocks.some((b) => b.type === 'image')) throw new SlackApiError('chat.postMessage', 'invalid_blocks');
      return { ts: '3.4' };
    },
  });
  const r = await sendCampaignStatus('C0CGWSFBDPV', d);
  assert.deepEqual(r, { sent: true, channel: 'C0CGWSFBDPV', ts: '3.4', withImage: false });
  assert.equal(posted.length, 2);
  assert.ok(!posted[1].blocks.some((b) => b.type === 'image'));
  assert.equal(logs.length, 1);
});

test('이미지 없는 메시지의 전송 오류는 다시 보내지 않고 던진다', async () => {
  const { SlackApiError } = await import('./slackUpload.ts');
  let calls = 0;
  const { d } = deps({ overview: empty, post: async () => { calls++; throw new SlackApiError('chat.postMessage', 'invalid_blocks'); } });
  await assert.rejects(sendCampaignStatus('C0CGWSFBDPV', d), /invalid_blocks/);
  assert.equal(calls, 1);
});

// ── 계획 변경 내역(koo 12-21) ──────────────────────────────────────
const textOf = (blocks: SlackBlock[]) => JSON.stringify(blocks);

test('현황: 변경 내역은 직전 현황 회차부터 지금까지, 이번 주 캠페인만 묻는다', async () => {
  const calls: Array<{ ids: string[]; from: string; to: string }> = [];
  const { d, posted } = deps({
    loadChanges: async (ids, from, to) => {
      calls.push({ ids, from: from.toISOString(), to: to.toISOString() });
      return [{ kind: 'add', at: '2026-11-11T07:00:00Z', who: 'moeka aramaki', campaignId: 'c' }];
    },
  });
  await sendCampaignStatus('C0CGWSFBDPV', d);
  // 11/12(목) 10:30 회차 → 직전 = 11/11(수) 10:30 = 01:30Z
  assert.deepEqual(calls, [{ ids: ['c'], from: '2026-11-11T01:30:00.000Z', to: '2026-11-12T01:30:00.000Z' }]);
  const t = textOf(posted[0].msg.blocks);
  // withCard 계획 0건 → 직전 알림 때는 0 − 1 → 0으로 막힘
  assert.match(t, /📝 계획 변경: 직전 알림\(수 10:30\) 때 0건 → 지금 0건/);
  assert.match(t, /• 추가 1건: 모에카 \(가 1\)/);
});

test('현황: 변경 내역이 실패해도 본 알림은 보낸다', async () => {
  const { d, posted, logs } = deps({ loadChanges: async () => { throw new Error('db down'); } });
  const r = await sendCampaignStatus('C0CGWSFBDPV', d);
  assert.equal('sent' in r && r.sent, true);
  assert.ok(!textOf(posted[0].msg.blocks).includes('📝'));
  assert.match(logs[0], /변경 내역 없이 보냄/);
});

test('현황: 변경이 없으면 "변경 없음" 한 줄', async () => {
  const { d, posted } = deps();
  await sendCampaignStatus('C0CGWSFBDPV', d);
  assert.match(textOf(posted[0].msg.blocks), /📝 계획 변경 없음: 직전 알림\(수 10:30\) 때와 같은 0건/);
});

test('recapWeekStart: 월 09:00(한국)에 보내면 지난주 월요일', () => {
  assert.equal(recapWeekStart(new Date('2026-12-21T00:00:00Z')), '2026-12-14');
  // UTC로는 일요일 밤이지만 한국은 월요일
  assert.equal(recapWeekStart(new Date('2026-12-20T15:30:00Z')), '2026-12-14');
});

test('결산: 지난주를 읽고, 변경 내역은 그 주 첫 현황 알림(월 18:00)부터, 결산 이미지를 그린다', async () => {
  const weeks: Array<string | null> = [], windows: string[] = [], recapFlags: boolean[] = [];
  const { d, posted } = deps({
    at: '2026-11-16T00:00:00Z',   // 11/16(월) 09:00 KST
    loadOverview: async (w) => { weeks.push(w); return withCard; },
    loadChanges: async (_ids, from) => { windows.push(from.toISOString()); return []; },
    renderPng: async (_o, _at, recap) => { recapFlags.push(recap === true); return new ArrayBuffer(4); },
  });
  const r = await sendCampaignRecap('C0CGWSFBDPV', d);
  assert.deepEqual(r, { sent: true, channel: 'C0CGWSFBDPV', ts: '1.2', withImage: true });
  assert.deepEqual(weeks, ['2026-11-09']);
  assert.deepEqual(windows, ['2026-11-09T09:00:00.000Z']);   // 11/9(월) 18:00 KST (withCard의 주)
  assert.deepEqual(recapFlags, [true]);
  assert.match(posted[0].msg.text, /캠페인 결산/);
});

test('결산: 공휴일 월요일은 건너뛴다', async () => {
  const { d, posted } = deps({ at: '2026-10-04T15:00:00Z' });   // 10/5(월, 대체공휴일) 00:00 KST
  assert.deepEqual(await sendCampaignRecap('C0CGWSFBDPV', d), { skipped: 'holiday', name: '대체공휴일(개천절)' });
  assert.equal(posted.length, 0);
});

test('결산: 변경 내역 머리 줄은 첫 알림 때 계획 → 결산, 추가는 사람별, 취소는 캠페인별', async () => {
  const { d, posted } = deps({
    at: '2026-11-16T00:00:00Z',
    loadChanges: async () => [
      { kind: 'add', at: '2026-11-10T05:00:00Z', who: 'moeka aramaki', campaignId: 'c' },
      { kind: 'add', at: '2026-11-12T05:00:00Z', who: 'moeka aramaki', campaignId: 'c' },
      { kind: 'cancel', at: '2026-11-13T03:00:00Z', who: null, campaignId: 'c' },
    ],
  });
  await sendCampaignRecap('C0CGWSFBDPV', d);
  const t = textOf(posted[0].msg.blocks);
  // withCard의 계획은 0건 → 첫 알림 때 = 0 − 2 + 1 → 음수는 0
  assert.match(t, /📝 계획 변경: 첫 알림\(월 18:00\) 때 0건 → 결산 0건/);
  assert.match(t, /• 추가 2건: 모에카 \(가 2\)/);
  assert.match(t, /• 취소 1건: 가 1/);
});
