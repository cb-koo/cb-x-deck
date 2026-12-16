import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visitOnlyGateError, TIME_MESSAGE, TIME_ONLY_VISIT_MESSAGE, VISIT_TIME_NO_DATE_MESSAGE, SCHEDULED_TIME_NO_DATE_MESSAGE } from './campaignTaskInput.ts';
import { AGREEMENT_VALUE_MESSAGE, AGREEMENT_ONLY_VISIT_MESSAGE } from './taskAgreementGuard.ts';
import { parseTaskCreate, parseTaskPatch, proofGateError, normalizeTargetTweetUrl, parseTaskIdPatch, TASK_TYPE_MESSAGE, TARGET_MESSAGE, POST_URL_MESSAGE, VISIT_ON_MESSAGE, DRAFT_MULTI_MESSAGE, POSTED_AT_NULL_MESSAGE, DATE_MESSAGE, influencerChangeGuard, CANCELLED_TASK_MESSAGE, POSTED_TASK_MESSAGE, REPLACE_AFTER_VISIT_MESSAGE, REPLACE_REQUIRED_MESSAGE, PAYMENT_METHOD_ID_MESSAGE, PAYMENT_METHOD_NO_INFLUENCER_MESSAGE, postedAtFromLinkGate, POST_URL_REQUIRED_MESSAGE } from './campaignTaskInput.ts';
import { PROOF_VALUE_MESSAGE, PROOF_ONLY_RT_MESSAGE, PROOF_KEEP_MESSAGE, PROOF_REQUIRED_MESSAGE } from './taskProofGuard.ts';

const U = '11111111-1111-1111-1111-111111111111';

test('생성 — 정규화된 핸들·비용, 대상 링크 permalink 정규화, 빈 인플 허용, 오류 문구', () => {
  const ok = parseTaskCreate({ type: 'rt', targetTweetUrl: 'twitter.com/Mika/status/123?s=20', influencers: [{ handle: '@Rio', cost: { amount: '3,000', currency: 'JPY' } }, { handle: 'sora' }], scheduledOn: '2026-09-03', note: ' 메모 ' });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.targetTweetUrl, 'https://x.com/Mika/status/123');
    assert.deepEqual(ok.value.influencers, [
      { handle: 'Rio', cost: { amount: 3000, currency: 'JPY' }, scheduledOn: null, visitOn: null },
      { handle: 'sora', cost: null, scheduledOn: null, visitOn: null },
    ]);
    assert.equal(ok.value.note, '메모'); assert.equal(ok.value.draftId, null); assert.equal(ok.value.visitOn, null); assert.equal(ok.value.cost, null);
  }
  assert.ok(parseTaskCreate({ type: 'post', influencers: [] }).ok);
  assert.ok(parseTaskCreate({ type: 'post' }).ok);   // influencers 생략 = []
  assert.deepEqual(parseTaskCreate({ type: 'x' }), { ok: false, message: TASK_TYPE_MESSAGE });
  assert.deepEqual(parseTaskCreate({ type: 'rt', targetTweetUrl: 'https://example.com' }), { ok: false, message: TARGET_MESSAGE });
  assert.deepEqual(parseTaskCreate({ type: 'rt', visitOn: '2026-09-01' }), { ok: false, message: VISIT_ON_MESSAGE });
  assert.deepEqual(parseTaskCreate({ type: 'post', draftId: U, influencers: [{ handle: 'a' }, { handle: 'b' }] }), { ok: false, message: DRAFT_MULTI_MESSAGE });
  assert.deepEqual(parseTaskCreate({ type: 'post', scheduledOn: '2026-9-1' }), { ok: false, message: DATE_MESSAGE });
  assert.equal(parseTaskCreate({ type: 'post', influencers: [{ handle: 'bad handle!' }] }).ok, false);
  assert.equal(parseTaskCreate({ type: 'rt', targetTaskId: 'nope' }).ok, false);
  assert.equal(parseTaskCreate({ type: 'visit', visitOn: '2026-09-10', influencers: [{ handle: 'h' }] }).ok, true);
});

test('생성 — 사람별 날짜(인플마다 게시일이 다르다), 형식 오류·방문일은 방문협찬만', () => {
  const ok = parseTaskCreate({ type: 'visit', scheduledOn: '2026-09-01', influencers: [
    { handle: 'Rio', scheduledOn: '2026-09-03', visitOn: '2026-09-02' },
    { handle: 'sora' },   // 줄에 날짜가 없으면 null — 기본값을 쓰는 건 저장소 쪽 규칙
  ] });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.deepEqual(ok.value.influencers, [
      { handle: 'Rio', cost: null, scheduledOn: '2026-09-03', visitOn: '2026-09-02' },
      { handle: 'sora', cost: null, scheduledOn: null, visitOn: null },
    ]);
    assert.equal(ok.value.scheduledOn, '2026-09-01');
  }
  assert.deepEqual(parseTaskCreate({ type: 'post', influencers: [{ handle: 'a', scheduledOn: '2026-9-3' }] }), { ok: false, message: DATE_MESSAGE });
  assert.deepEqual(parseTaskCreate({ type: 'post', influencers: [{ handle: 'a', visitOn: '2026-09-03' }] }), { ok: false, message: VISIT_ON_MESSAGE });
  // 빈 문자열은 '안 적음'과 같다(달력 칸을 비운 상태)
  const blank = parseTaskCreate({ type: 'post', influencers: [{ handle: 'a', scheduledOn: '' }] });
  assert.ok(blank.ok && blank.value.influencers[0].scheduledOn === null);
});

test('패치 — 온 키만, null=지움, postedAt null 거절, removedReason trim', () => {
  const p = parseTaskPatch({ scheduledOn: null, cost: { amount: 1, currency: 'KRW' }, removedAt: '2026-09-05', removedReason: ' 본인 요청 ', postUrl: 'x.com/a/status/9' });
  assert.ok(p.ok);
  if (p.ok) {
    assert.deepEqual(p.value, { scheduledOn: null, cost: { amount: 1, currency: 'KRW' }, removedAt: '2026-09-05', removedReason: '본인 요청', postUrl: 'https://x.com/a/status/9' });
    assert.equal('note' in p.value, false);
  }
  // 같은 파서를 쓰지만 오류 문구는 사용자가 채운 칸을 가리킨다 — 게시물 링크는 'RT 대상'이라고 말하지 않는다
  assert.deepEqual(parseTaskPatch({ postUrl: 'nope' }), { ok: false, message: POST_URL_MESSAGE });
  assert.deepEqual(parseTaskPatch({ targetTweetUrl: 'nope' }), { ok: false, message: TARGET_MESSAGE });
  assert.deepEqual(parseTaskPatch({ postedAt: null }), { ok: false, message: POSTED_AT_NULL_MESSAGE });
  assert.ok(parseTaskPatch({ postedAt: '2026-09-01' }).ok);
  assert.ok(parseTaskPatch({ influencerHandle: null }).ok);
  assert.equal(parseTaskPatch({ influencerHandle: 'bad handle' }).ok, false);
  assert.equal(parseTaskPatch({}).ok, true);
  assert.equal(normalizeTargetTweetUrl('https://x.com/i/web/status/55'), 'https://x.com/i/status/55');
  assert.equal(normalizeTargetTweetUrl('nope'), null);
  assert.deepEqual(parseTaskIdPatch(undefined), { ok: true, value: undefined });
});

const P_TASK = '11111111-2222-3333-4444-555555555555';
const P_FILE = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const P_OK = `task/${P_TASK}/${P_FILE}.png`;

test('parseTaskPatch — 증빙 경로는 통과, 임의 URL은 거절', () => {
  const ok = parseTaskPatch({ proof: P_OK });
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.value.proofUrl, P_OK);

  const bad = parseTaskPatch({ proof: 'https://evil.example/pixel.png' });
  assert.equal(bad.ok, false);
  assert.equal(bad.ok === false && bad.message, PROOF_VALUE_MESSAGE);

  const obj = parseTaskPatch({ proof: { url: P_OK, byName: '남의 이름' } });
  assert.equal(obj.ok, false);   // 객체는 받지 않는다 — 서버가 by/byName/at을 채운다
});

test('parseTaskPatch — 증빙 null은 떼기(파서 단계에서는 허용)', () => {
  const r = parseTaskPatch({ proof: null });
  assert.equal(r.ok, true);
  assert.equal(r.ok && r.value.proofUrl, null);
});

test('parseTaskPatch — 증빙 키가 없으면 결과에도 없다(건드리지 않음)', () => {
  const r = parseTaskPatch({ note: '메모' });
  assert.equal(r.ok, true);
  assert.equal(r.ok && 'proofUrl' in r.value, false);
});

// ── proofGateError — RT 증빙 3규칙 판정(패치 후 상태로 봐야 한다) ──
// 픽스처는 실제 TaskProof 모양을 그대로 쓴다 — 껍데기 객체를 쓰면 테스트가 계약을 고정하지 못한다.
const savedProof = { url: P_OK, by: null, byName: '박구건', at: '2026-08-30T01:00:00.000Z' };
const rtUnposted = { id: P_TASK, type: 'rt' as const, postedAt: null, proof: savedProof };
const rtUnpostedNoProof = { id: P_TASK, type: 'rt' as const, postedAt: null, proof: null };
const rtPosted = { id: P_TASK, type: 'rt' as const, postedAt: '2026-08-20', proof: savedProof };
const postUnposted = { id: P_TASK, type: 'post' as const, postedAt: null, proof: null };

test('proofGateError — 구멍: 한 요청에 postedAt+proofUrl:null을 합치면(패치 전 증빙 있음, 미게시 RT) 거절', () => {
  // 이게 리뷰에서 Critical로 잡힌 우회다: cur.proof(패치 전)만 보면 통과해 버린다.
  // 문구는 '증빙이 필요하다'여야 한다 — 그 작업은 아직 게시됨이 아니라 '떼기 금지'가 사실과 어긋난다(문구-값 일치).
  assert.equal(proofGateError(rtUnposted, { postedAt: '2026-09-01', proofUrl: null }), PROOF_REQUIRED_MESSAGE);
});

test('proofGateError — 다른 작업의 경로는 거절(모양만 맞는 값으로 남의 객체를 가리킬 수 없다)', () => {
  const otherTask = '99999999-8888-7777-6666-555555555555';
  const otherPath = `task/${otherTask}/${P_FILE}.png`;
  assert.equal(proofGateError(rtUnpostedNoProof, { proofUrl: otherPath }), PROOF_VALUE_MESSAGE);
  // 자기 작업 경로는 통과한다 — 과잉 차단이 아닌지 함께 못박는다
  assert.equal(proofGateError(rtUnpostedNoProof, { proofUrl: P_OK }), null);
});

test('proofGateError — 한 요청에 postedAt+올바른 proofUrl은 통과', () => {
  assert.equal(proofGateError(rtUnpostedNoProof, { postedAt: '2026-09-01', proofUrl: P_OK }), null);
});

test('proofGateError — postedAt만, 패치 전 증빙 있음 → 통과(증빙을 안 건드리는 정상 경로)', () => {
  assert.equal(proofGateError(rtUnposted, { postedAt: '2026-09-01' }), null);
});

test('proofGateError — postedAt만, 증빙 없음, RT → 거절(필수)', () => {
  assert.equal(proofGateError(rtUnpostedNoProof, { postedAt: '2026-09-01' }), PROOF_REQUIRED_MESSAGE);
});

test('proofGateError — postedAt만, 증빙 없음, post 유형 → 통과(RT만 요구한다)', () => {
  assert.equal(proofGateError(postUnposted, { postedAt: '2026-09-01' }), null);
});

test('proofGateError — 이미 게시됨인 RT에서 증빙을 떼면 거절(떼기 금지)', () => {
  assert.equal(proofGateError(rtPosted, { proofUrl: null }), PROOF_KEEP_MESSAGE);
});

test('proofGateError — 미게시 RT는 증빙을 자유롭게 뗄 수 있다', () => {
  assert.equal(proofGateError(rtUnposted, { proofUrl: null }), null);
});

test('proofGateError — post 유형에 증빙을 붙이면 거절(범위)', () => {
  assert.equal(proofGateError(postUnposted, { proofUrl: P_OK }), PROOF_ONLY_RT_MESSAGE);
});

// ── influencerChangeGuard — 인플루언서 칸 변경(배정·해제·교체)의 공통 상태 제한(ADR 0005) ──
const T = '2026-09-16';
const cur = (o: Partial<{ postedAt: string | null; cancelledAt: string | null; type: 'post' | 'rt' | 'quoteRt' | 'visit'; visitOn: string | null; influencerHandle: string | null }> = {}) =>
  ({ postedAt: null, cancelledAt: null, type: 'post' as const, visitOn: null, influencerHandle: null, ...o });

test('인플 변경 가드 — 상태 제한은 배정·해제·교체에 같고, 다른 인플로의 PATCH는 교체로 보낸다 (ADR 0005)', () => {
  assert.equal(influencerChangeGuard(cur(), 'a', T), null);                                            // 배정
  assert.equal(influencerChangeGuard(cur({ influencerHandle: 'a' }), null, T), null);                  // 해제
  assert.equal(influencerChangeGuard(cur({ influencerHandle: 'a' }), 'A', T), null);                   // 같은 인플(대소문자 무시) = 변경 아님
  assert.equal(influencerChangeGuard(cur({ influencerHandle: 'a' }), 'b', T), REPLACE_REQUIRED_MESSAGE);
  assert.equal(influencerChangeGuard(cur({ influencerHandle: 'a' }), 'b', T, { allowReplace: true }), null);
  assert.equal(influencerChangeGuard(cur({ cancelledAt: '2026-09-15' }), 'a', T), CANCELLED_TASK_MESSAGE);
  assert.equal(influencerChangeGuard(cur({ postedAt: '2026-09-15', influencerHandle: 'a' }), null, T), POSTED_TASK_MESSAGE);
  assert.equal(influencerChangeGuard(cur({ type: 'visit', visitOn: '2026-09-15', influencerHandle: 'a' }), 'b', T, { allowReplace: true }), REPLACE_AFTER_VISIT_MESSAGE);
  assert.equal(influencerChangeGuard(cur({ type: 'visit', visitOn: T, influencerHandle: 'a' }), 'b', T, { allowReplace: true }), null);   // 당일은 허용
  assert.equal(influencerChangeGuard(cur({ type: 'visit', visitOn: null, influencerHandle: 'a' }), 'b', T, { allowReplace: true }), null); // 미정은 허용
  // C1-b — 게시 뒤에도 미배정 작업의 "최초 배정"은 허용한다(해제·재배정, 이미 배정된 채 바꾸기는 여전히 막는다)
  assert.equal(influencerChangeGuard(cur({ postedAt: '2026-09-15' }), 'a', T), null);
  assert.equal(influencerChangeGuard(cur({ postedAt: '2026-09-15', influencerHandle: 'a' }), 'b', T), POSTED_TASK_MESSAGE);
  assert.equal(influencerChangeGuard(cur({ postedAt: '2026-09-15', influencerHandle: 'a' }), null, T), POSTED_TASK_MESSAGE);
  assert.equal(influencerChangeGuard(cur({ postedAt: '2026-09-15' }), null, T), POSTED_TASK_MESSAGE);
  // 방문협찬 뼈대: 방문일이 지났어도 '방문한 사람'이 없으면 최초 배정을 막지 않는다 — 막으면 그 작업은 영영 못 채우고,
  // "방문한 인플루언서가 게시해야 해요"라는 문구도 사실이 아니게 된다.
  assert.equal(influencerChangeGuard(cur({ type: 'visit', visitOn: '2026-09-15' }), 'a', T), null);
  assert.equal(influencerChangeGuard(cur({ type: 'visit', visitOn: '2026-09-15', postedAt: '2026-09-16' }), 'a', T), null);
});

test('parseTaskCreate — count: 인플·원고 없는 뼈대만 1~20, 그 외는 거절', () => {
  const base = { type: 'post' };
  assert.equal(parseTaskCreate({ ...base, count: 5 }).ok && (parseTaskCreate({ ...base, count: 5 }) as { value: { count: number | null } }).value.count, 5);
  assert.equal((parseTaskCreate(base) as { value: { count: number | null } }).value.count, null);
  assert.equal(parseTaskCreate({ ...base, count: 0 }).ok, false);
  assert.equal(parseTaskCreate({ ...base, count: 21 }).ok, false);
  assert.equal(parseTaskCreate({ ...base, count: 2, influencers: [{ handle: 'a' }] }).ok, false);
  assert.equal(parseTaskCreate({ ...base, count: 2, draftId: '00000000-0000-0000-0000-000000000000' }).ok, false);
});

test('결제 수단 id(§8-2) — 패치: 온 키만, null·빈 문자열 = 기본으로, 모양이 틀리면 문구', () => {
  const a = parseTaskPatch({ paymentMethodId: 'b9f0c1d2-0000-4000-8000-000000000001' });
  assert.ok(a.ok && a.value.paymentMethodId === 'b9f0c1d2-0000-4000-8000-000000000001');
  const b = parseTaskPatch({ paymentMethodId: null });
  assert.ok(b.ok && b.value.paymentMethodId === null);
  const c = parseTaskPatch({ paymentMethodId: '' });
  assert.ok(c.ok && c.value.paymentMethodId === null);
  const d = parseTaskPatch({ note: 'x' });
  assert.ok(d.ok && !('paymentMethodId' in d.value));
  assert.deepEqual(parseTaskPatch({ paymentMethodId: 3 }), { ok: false, message: PAYMENT_METHOD_ID_MESSAGE });
  assert.deepEqual(parseTaskPatch({ paymentMethodId: 'a b' }), { ok: false, message: PAYMENT_METHOD_ID_MESSAGE });
  assert.deepEqual(parseTaskPatch({ paymentMethodId: 'x'.repeat(65) }), { ok: false, message: PAYMENT_METHOD_ID_MESSAGE });
});

test('결제 수단 id(§8-2) — 생성: 사람 줄에 있으면 싣고, 없으면 키 자체가 없다', () => {
  const ok = parseTaskCreate({ type: 'post', influencers: [{ handle: 'Rio', paymentMethodId: 'm-1' }, { handle: 'sora' }] });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.value.influencers[0].paymentMethodId, 'm-1');
    assert.equal('paymentMethodId' in ok.value.influencers[1], false);
  }
  assert.deepEqual(parseTaskCreate({ type: 'post', influencers: [{ handle: 'Rio', paymentMethodId: 7 }] }), { ok: false, message: PAYMENT_METHOD_ID_MESSAGE });
  // 리뷰 추가 요구: paymentMethodId는 핸들 없는 줄엔 실릴 자리가 없다 — 핸들 파싱이 먼저 실패하므로
  // (이 규칙 전용 가드가 새로 필요하지 않다. 문구는 핸들 오류 문구이지 PAYMENT_METHOD_ID_MESSAGE가 아니다)
  assert.equal(parseTaskCreate({ type: 'post', influencers: [{ paymentMethodId: 'm-1' }] }).ok, false);
});

test('결제 수단 id(§8-2, 리뷰 추가) — 패치: 인플루언서를 같이 떼면서 결제 수단(실제 id)을 주면 거절', () => {
  assert.deepEqual(
    parseTaskPatch({ paymentMethodId: 'b9f0c1d2-0000-4000-8000-000000000001', influencerHandle: null }),
    { ok: false, message: PAYMENT_METHOD_NO_INFLUENCER_MESSAGE },
  );
  // 둘 다 비우기(기본 수단으로 + 인플 해제)는 허용 — null은 '고른 수단'이 아니다
  const cleared = parseTaskPatch({ paymentMethodId: null, influencerHandle: null });
  assert.ok(cleared.ok && cleared.value.paymentMethodId === null && cleared.value.influencerHandle === null);
  // 인플루언서를 유지·배정하면서 결제 수단을 주는 건 정상
  const withHandle = parseTaskPatch({ paymentMethodId: 'x', influencerHandle: 'Rio' });
  assert.ok(withHandle.ok && withHandle.value.paymentMethodId === 'x' && withHandle.value.influencerHandle === 'Rio');
  // 모양이 틀린 값은 콤보 검사보다 먼저 문구가 나온다(값 검증이 우선)
  assert.deepEqual(parseTaskPatch({ paymentMethodId: 3, influencerHandle: null }), { ok: false, message: PAYMENT_METHOD_ID_MESSAGE });
});

// ── postedAtFromLinkGate — 투고·인용RT·방문협찬의 게시일은 링크(트윗 id)에서 정한다(koo 09-26 결정 1) ──
// 라우트 테스트 하네스가 없어 proofGateError처럼 순수 함수로 판정한다. 픽스처 id는 tweetPostedOn.test.ts와 같다(한국 9/24 00:00).
const LINK_0924 = 'https://x.com/sakura_tokyo/status/2102774990238646272';
const LINK_0923 = 'https://x.com/sakura_tokyo/status/2102774990234451968';

test('postedAtFromLinkGate — 게시 확인이 아닌 패치는 건드리지 않는다(값 없음)', () => {
  assert.deepEqual(postedAtFromLinkGate({ type: 'post', postUrl: null }, { note: 'x' } as never), { ok: true, value: undefined });
  assert.deepEqual(postedAtFromLinkGate({ type: 'post', postUrl: null }, { postUrl: LINK_0924 }), { ok: true, value: undefined });
});

test('postedAtFromLinkGate — 투고·인용RT·방문협찬은 링크가 없으면 거절', () => {
  for (const type of ['post', 'quoteRt', 'visit'] as const) {
    assert.deepEqual(postedAtFromLinkGate({ type, postUrl: null }, { postedAt: '2026-09-25' }), { ok: false, message: POST_URL_REQUIRED_MESSAGE });
    // 같은 요청이 링크를 비우면(null) 저장된 링크가 있어도 거절 — 패치 후 상태로 본다
    assert.deepEqual(postedAtFromLinkGate({ type, postUrl: LINK_0923 }, { postedAt: '2026-09-25', postUrl: null }), { ok: false, message: POST_URL_REQUIRED_MESSAGE });
  }
});

test('postedAtFromLinkGate — 보낸 날짜는 무시하고 링크의 한국 날짜로 정한다', () => {
  assert.deepEqual(postedAtFromLinkGate({ type: 'post', postUrl: null }, { postedAt: '2026-01-01', postUrl: LINK_0924 }), { ok: true, value: '2026-09-24' });
  assert.deepEqual(postedAtFromLinkGate({ type: 'visit', postUrl: null }, { postedAt: '2026-09-24', postUrl: LINK_0923 }), { ok: true, value: '2026-09-23' });
  // 링크를 이번에 안 보냈으면 저장된 링크에서
  assert.deepEqual(postedAtFromLinkGate({ type: 'quoteRt', postUrl: LINK_0923 }, { postedAt: '2026-09-30' }), { ok: true, value: '2026-09-23' });
});

test('postedAtFromLinkGate — 날짜를 알 수 없는 링크(스노플레이크 이전 id)는 링크 형식 오류로 거절', () => {
  assert.deepEqual(postedAtFromLinkGate({ type: 'post', postUrl: null }, { postedAt: '2026-09-24', postUrl: 'https://x.com/jack/status/20' }), { ok: false, message: POST_URL_MESSAGE });
});

test('postedAtFromLinkGate — RT는 지금처럼 사람이 적은 날짜 그대로(링크 불필요)', () => {
  assert.deepEqual(postedAtFromLinkGate({ type: 'rt', postUrl: null }, { postedAt: '2026-09-25' }), { ok: true, value: '2026-09-25' });
});

// ── 063 방문협찬 시간·동의서 ──
const VT = '11111111-2222-3333-4444-555555555555';
const VF = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const AG = { path: `task/${VT}/${VF}.pdf`, name: '동의서.pdf', size: 1000, mime: 'application/pdf' };

test('063) 생성 — 시간은 HH:MM, 방문협찬만(다른 유형이면 거절), 빈 값은 미정', () => {
  const v = parseTaskCreate({ type: 'visit', visitOn: '2026-09-26', visitTime: '14:00', scheduledTime: '' });
  assert.ok(v.ok);
  if (v.ok) { assert.equal(v.value.visitTime, '14:00'); assert.equal(v.value.scheduledTime, null); }
  assert.deepEqual(parseTaskCreate({ type: 'visit', visitTime: '24:00' }), { ok: false, message: TIME_MESSAGE });
  assert.deepEqual(parseTaskCreate({ type: 'post', scheduledOn: '2026-09-26', scheduledTime: '14:00' }), { ok: false, message: TIME_ONLY_VISIT_MESSAGE });
  const post = parseTaskCreate({ type: 'post' });
  assert.ok(post.ok && post.value.visitTime === null && post.value.scheduledTime === null);
});

test('063) 패치 파싱 — 시간 3값·형식, 동의서는 {경로·이름·크기·형식} | null', () => {
  assert.deepEqual(parseTaskPatch({ visitTime: '09:05', scheduledTime: null }), { ok: true, value: { visitTime: '09:05', scheduledTime: null } });
  assert.deepEqual(parseTaskPatch({ visitTime: '' }), { ok: true, value: { visitTime: null } });
  assert.deepEqual(parseTaskPatch({ visitTime: '9:5' }), { ok: false, message: TIME_MESSAGE });
  assert.deepEqual(parseTaskPatch({ scheduledTime: '14:00:00' }), { ok: false, message: TIME_MESSAGE });
  assert.deepEqual(parseTaskPatch({ agreement: AG }), { ok: true, value: { agreementInput: AG } });
  assert.deepEqual(parseTaskPatch({ agreement: null }), { ok: true, value: { agreementInput: null } });
  assert.deepEqual(parseTaskPatch({ agreement: 'https://evil.example/a.pdf' }), { ok: false, message: AGREEMENT_VALUE_MESSAGE });
  assert.deepEqual(parseTaskPatch({ agreement: { ...AG, mime: 'text/html' } }), { ok: false, message: AGREEMENT_VALUE_MESSAGE });
});

test('063) visitOnlyGateError — 방문협찬만, 이 작업의 동의서만, 시간은 패치 후 날짜가 있어야', () => {
  const visit = { id: VT, type: 'visit' as const, visitOn: '2026-09-26', scheduledOn: null };
  const post = { id: VT, type: 'post' as const, visitOn: null, scheduledOn: '2026-09-26' };
  // 다른 유형 — 키가 오기만 해도(null 포함) 거절
  assert.equal(visitOnlyGateError(post, { scheduledTime: '14:00' }), TIME_ONLY_VISIT_MESSAGE);
  assert.equal(visitOnlyGateError(post, { scheduledTime: null }), TIME_ONLY_VISIT_MESSAGE);
  assert.equal(visitOnlyGateError(post, { agreementInput: AG }), AGREEMENT_ONLY_VISIT_MESSAGE);
  assert.equal(visitOnlyGateError(post, { agreementInput: null }), AGREEMENT_ONLY_VISIT_MESSAGE);
  assert.equal(visitOnlyGateError(post, { scheduledOn: null }), null);   // 날짜만 바꾸는 건 그대로
  // 방문협찬 — 동의서 경로는 이 작업 것이어야
  assert.equal(visitOnlyGateError(visit, { agreementInput: AG }), null);
  assert.equal(visitOnlyGateError({ ...visit, id: '99999999-2222-3333-4444-555555555555' }, { agreementInput: AG }), AGREEMENT_VALUE_MESSAGE);
  assert.equal(visitOnlyGateError(visit, { agreementInput: null }), null);
  // 시간 — 저장된 날짜 또는 같은 요청의 날짜가 있어야 한다
  assert.equal(visitOnlyGateError(visit, { visitTime: '14:00' }), null);
  assert.equal(visitOnlyGateError(visit, { visitOn: null, visitTime: '14:00' }), VISIT_TIME_NO_DATE_MESSAGE);
  assert.equal(visitOnlyGateError(visit, { scheduledTime: '14:00' }), SCHEDULED_TIME_NO_DATE_MESSAGE);
  assert.equal(visitOnlyGateError(visit, { scheduledOn: '2026-09-28', scheduledTime: '14:00' }), null);
  assert.equal(visitOnlyGateError(visit, { scheduledTime: null }), null);   // 비우기는 날짜와 무관
});

// 안내 메시지(092) — 줄바꿈은 보존, 앞뒤 공백만 정리. 빈 글자는 지우기. 상한을 넘으면 자르지 않고 거절. 문자열이 아니면 거절
test('parseTaskPatch: guideMessage 정리·상한·타입', async () => {
  const { GUIDE_MESSAGE_MAX, GUIDE_MESSAGE_TOO_LONG_MESSAGE } = await import('./campaignTaskInput.ts');
  const body = '[協賛]\n@a様\n\n・引用元：URL\n';
  assert.deepEqual(parseTaskPatch({ guideMessage: `  ${body}  ` }), { ok: true, value: { guideMessage: body.trim() } });
  assert.deepEqual(parseTaskPatch({ guideMessage: '   ' }), { ok: true, value: { guideMessage: '' } });
  assert.deepEqual(parseTaskPatch({ guideMessage: 'あ'.repeat(GUIDE_MESSAGE_MAX) }), { ok: true, value: { guideMessage: 'あ'.repeat(GUIDE_MESSAGE_MAX) } });
  assert.deepEqual(parseTaskPatch({ guideMessage: 'あ'.repeat(GUIDE_MESSAGE_MAX + 1) }), { ok: false, message: GUIDE_MESSAGE_TOO_LONG_MESSAGE });
  assert.equal(parseTaskPatch({ guideMessage: null }).ok, false);
  assert.deepEqual(parseTaskPatch({ note: 'x' }), { ok: true, value: { note: 'x' } });   // 안 보내면 건드리지 않는다
});
