import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildUsView, type UsKeywordInput } from './trendUsBuild.ts';
import { GENERAL_ID, CLINIC_ID } from './trendUsConfig.ts';

const S = (v: number) => new Array(48).fill(v);
const P = (id: string, en: string, o = {}) => ({ id, name: en, en, major: '', middle: '', hidden: false, ref: null, ...o });
const K = (text: string, procedureId: string | null, source: UsKeywordInput['source'], v: number | null, metrics: UsKeywordInput['metrics'] = null) => ({ text, procedureId, source, series: v === null ? null : S(v), metrics });

test('korea, shares and shown come from the owned keywords', () => {
  const doc = buildUsView({ fetchedAt: '2026-12-12', months: [], currency: 'KRW', procedures: [P('us-1', 'skin booster'), P('us-2', 'botox')], keywords: [
    K('skin booster', 'us-1', 'name', 4000, { bid: { low: 1, high: 5 } }), K('skin booster korea', 'us-1', 'korea', 1000), K('korea skin booster', 'us-1', 'korea', 1000),
    K('skin booster cost', 'us-1', 'template', 400), K('skin booster price', 'us-1', 'template', 400),
    K('botox', 'us-2', 'name', 100000), K('botox seoul', 'us-2', 'korea', 20),
  ] });
  const a = doc.procedures.find((p) => p.id === 'us-1')!;
  assert.equal(a.korea, 1000);            // 어순 쌍은 한 번
  assert.equal(a.koreaShare, 0.25);
  assert.equal(a.costShare, 0.1);         // cost·price 같은 숫자는 한 번
  assert.deepEqual(a.bid, { low: 1, high: 5 });
  assert.equal(a.shown, true);
  assert.equal(doc.procedures.find((p) => p.id === 'us-2')!.shown, false);
  assert.equal(doc.summary.named, 1020);
});
test('a procedure with no name volume gets empty shares, not a crash', () => {
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [P('us-1', 'aqua peel')], keywords: [K('aqua peel', 'us-1', 'name', null), K('aqua peel korea', 'us-1', 'korea', 90)] });
  const a = doc.procedures[0];
  assert.equal(a.usVolume, null); assert.equal(a.koreaShare, null); assert.equal(a.costShare, null); assert.equal(a.korea, 90);
});
test('products and near-me searches stay out of the Korea number', () => {
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [P('us-1', 'rejuran')], keywords: [
    K('rejuran', 'us-1', 'name', 30000), K('rejuran korea', 'us-1', 'korea', 600), K('rejuran mask korea', 'us-1', 'idea', 130), K('korean rejuran near me', 'us-1', 'idea', 40)] });
  assert.equal(doc.procedures[0].korea, 600);
  assert.equal(doc.procedures[0].localRef, 40);
});
test('general and clinic bundles feed the summary, not the table', () => {
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [P(GENERAL_ID, 'korea dermatology'), P(CLINIC_ID, 'clinics')], keywords: [
    K('korea dermatology', GENERAL_ID, 'idea', 700), K('best skin clinic in seoul', GENERAL_ID, 'idea', 120), K('ppeum clinic seoul', CLINIC_ID, 'idea', 118)] });
  assert.equal(doc.procedures.length, 0);
  assert.deepEqual(doc.summary, { ...doc.summary, general: 820, clinics: 118, koreaMax: 938 });
  assert.equal(doc.general.asks.where.total, 238);   // best … clinic, ppeum clinic
});
test('state rows compare the Korea share with the base share', () => {
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [P('us-2', 'botox')], keywords: [
    K('botox', 'us-2', 'name', 100000, { states: { CA: 14000, NY: 9000, TX: 77000 } }), K('botox in korea', 'us-2', 'korea', 4000, { states: { CA: 720, NY: 240, TX: 3040 } })] });
  assert.deepEqual(doc.states.find((s) => s[0] === 'CA'), ['CA', 0.18, 0.14, 1.286]);
});
test('flags, bursts and summary story numbers', () => {
  const sb = [30,40,30,30,10,50,30,40,50,50,50,70,90,90,70,90,110,90,90,140,140,140,140,90,70,170,140,260,210,210,210,170,260,590,320,260,1300,1900,1300,1900,1900,1600,720,480,480,320,390,320];
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [P('us-1', 'skin booster'), P('us-2', 'botox')], keywords: [
    K('skin booster', 'us-1', 'name', 4000), { text: 'skin booster korea', procedureId: 'us-1', source: 'korea', series: sb, metrics: null },
    K('botox', 'us-2', 'name', 100000), K('botox in korea', 'us-2', 'korea', 4000),
    K('korean facial', null, 'idea', 4800), K('facials in korea', null, 'idea', 4800), K('glutathione injection in korea', null, 'idea', 357)] });
  const a = doc.procedures.find((p) => p.id === 'us-1')!;
  assert.equal(a.recentKr, null); assert.deepEqual(a.burst, [36, 41]);
  assert.equal(doc.summary.yearly.length, 4);
  assert.equal(doc.koreanStyle.total, 4800);                                   // 한국행에 들어가지 않는다
  assert.ok(!doc.discovered.some((d) => d.text === 'facials in korea'));        // 한국식과 같은 숫자 — 한국행에서 뺀다
  assert.equal(doc.summary.named, 4000 + a.korea);
  assert.deepEqual(doc.discovered.map((d) => d.text), ['glutathione injection in korea']);
});
test('an artifact stays in the table but leaves totals and rankings', () => {
  const hair = [...new Array(26).fill(33100), ...new Array(22).fill(301000)];
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [P('us-1', 'hair loss treatment'), P('us-2', 'botox')], keywords: [
    { text: 'hair loss treatment', procedureId: 'us-1', source: 'name', series: hair, metrics: null }, K('hair loss treatment near me', 'us-1', 'template', 4000),
    K('botox', 'us-2', 'name', 100000)] });
  assert.equal(doc.procedures.find((p) => p.id === 'us-1')!.artifact, 26);
  assert.equal(doc.summary.us.now, 100000);
  assert.ok(!doc.summary.us.topGain.includes('hair loss treatment'));
});
test('a homonym name alone is not procedure demand', () => {
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [P('us-9', 'potenza')], keywords: [K('potenza', 'us-9', 'name', 5500), K('potenza korea', 'us-9', 'korea', 30)] });
  assert.equal(doc.procedures[0].usVolume, null);   // 이름 단독은 타이어 검색
});

// 12/12 검토: 일본 목록은 한 시술에 검색어 여러 행(써마지 = thermage, thermage flx …)이다. 미국판도 한국어 이름으로 묶어 한 줄로 보인다.
test('rows with the same Korean name become one row; identical series count once', () => {
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [
    P('us-a', 'thermage eyes', { name: '아이써마지' }), P('us-b', 'eye thermage', { name: '아이써마지' }),
    P('us-c', 'thermage', { name: '써마지' }), P('us-d', 'thermage flx', { name: '써마지' }),
  ], keywords: [
    K('thermage eyes', 'us-a', 'name', 800), K('eye thermage', 'us-b', 'name', 800),
    K('thermage', 'us-c', 'name', 12000), K('thermage flx', 'us-d', 'name', 3000),
    K('thermage korea', 'us-c', 'korea', 300), K('thermage flx korea', 'us-d', 'korea', 90), K('korea thermage flx', 'us-d', 'korea', 90),
  ] });
  assert.equal(doc.procedures.length, 2);
  const eyes = doc.procedures.find((r) => r.name === '아이써마지')!;
  assert.equal(eyes.usVolume, 800);                       // 같은 4년치는 한 번
  const th = doc.procedures.find((r) => r.name === '써마지')!;
  assert.equal(th.en, 'thermage');                        // 대표 이름 = 검색량이 가장 큰 것
  assert.deepEqual(th.terms, ['thermage', 'thermage flx']);
  assert.equal(th.usVolume, 15000);
  assert.equal(th.korea, 390);                            // 어순 쌍은 한 번, 이름끼리는 더함
  assert.equal(doc.summary.us.now, 15800);
});

// 12/12 검토: 미국 행 id('us-p100')로는 분류표가 안 걸려 고민어가 '기타'로, 다른 과 시술이 피부과로 섞였다
test('the taxonomy decides what counts in the US total; concern searches are a separate line', () => {
  const doc = buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: [
    P('us-p100', 'neck wrinkles', { name: '주름' }), P('us-p298', 'stem cell iv', { name: '줄기세포정맥' }), P('us-x-daxxify', 'daxxify', { name: '닥시파이', major: '톡신·윤곽' }),
  ], keywords: [K('neck wrinkles', 'us-p100', 'name', 5000), K('stem cell iv', 'us-p298', 'name', 2000), K('daxxify', 'us-x-daxxify', 'name', 9000)] });
  const by = (n: string) => doc.procedures.find((r) => r.name === n)!;
  assert.equal(by('주름').category, '피부 고민');
  assert.equal(by('주름').derm, false);
  assert.equal(by('줄기세포정맥').derm, false);
  assert.equal(by('닥시파이').derm, true);
  assert.equal(doc.summary.us.now, 9000);
  assert.equal(doc.summary.us.rows, 1);
  assert.deepEqual(doc.summary.us.concern, { now: 5000, prev: 5000 });
  assert.deepEqual(doc.categories.map((c) => c.name), ['톡신·윤곽']);
});

test('an added US alias takes the taxonomy of its listed sibling, whatever the order', () => {
  const mk = (order: 'a' | 'b') => {
    const ps = [P('us-p38', 'cafe au lait spots', { name: '밀크커피반점' }), P('us-x-cafe-au-lait-spot-removal', 'cafe au lait spot removal', { name: '밀크커피반점', major: '색소·홍조' })];
    return buildUsView({ fetchedAt: '', months: [], currency: 'KRW', procedures: order === 'a' ? ps : [...ps].reverse(), keywords: [
      K('cafe au lait spots', 'us-p38', 'name', 20000), K('cafe au lait spot removal', 'us-x-cafe-au-lait-spot-removal', 'name', 90000)] });
  };
  for (const o of ['a', 'b'] as const) {
    const d = mk(o);
    assert.equal(d.procedures.length, 1);
    assert.equal(d.procedures[0].derm, false);        // 분류표: 질환·병변
    assert.equal(d.procedures[0].id, 'us-p38');
    assert.equal(d.summary.us.now, 0);
  }
});
