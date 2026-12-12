import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildUsList, checkUsList, classifyUs, hasErrors, type JpRow } from './trendUsList.ts';

const J = (id: string, name: string, en: string | null, major = '리프팅'): JpRow => ({ id, major, major_order: 1, middle: '', name, kr: name, en });
const flat = (n = 1) => Array.from({ length: 48 }, (_, i) => n + (i % 3));
const codes = (iss: ReturnType<typeof checkUsList>) => iss.map((i) => `${i.code}:${i.en}`);

test('buildUsList applies names.json, skips nulls and duplicate terms, appends extras', () => {
  const { rows, skipped } = buildUsList(
    [J('a', '울쎄라', 'ultherapy'), J('b', '울쎄라', 'ultherapy prime'), J('c', '마운자로', 'mounjaro'), J('d', '실리프팅', 'ultherapy')],
    { c: null, b: 'Ultherapy Prime' }, [{ en: 'daxxify', name: '닥시파이', major: '톡신·윤곽' }],
  );
  assert.deepEqual(rows.map((r) => [r.id, r.en, r.from]), [['us-a', 'ultherapy', 'jp'], ['us-b', 'ultherapy prime', 'names'], ['us-x-daxxify', 'daxxify', 'extra']]);
  assert.equal(skipped.length, 2);
});

test('US rows find the taxonomy by Japanese id — concern words land in 피부 고민, not 기타', () => {
  // 12/12 검토: 'us-p100' 그대로 찾으면 분류표에 안 걸려 '기타'가 됐다
  assert.equal(classifyUs({ id: 'us-p100', name: '주름', major: '일반/증상', middle: '고민 해결' }).category, '피부 고민');
  assert.equal(classifyUs({ id: 'us-p298', name: '줄기세포정맥', major: '', middle: '' }).area, '다른 과');
});

test('checkUsList blocks out-of-scope names but allows injectable aliases and non-surgical', () => {
  const { rows } = buildUsList([], {}, [
    { en: 'under eye fat repositioning', name: '눈밑지방재배치', major: '필러·볼륨' },
    { en: 'svf therapy', name: '안티에이징', major: '안티에이징 주사' },
    { en: 'liquid rhinoplasty', name: '코필러', major: '필러·볼륨' },
    { en: 'non surgical face lift', name: '리프팅', major: '리프팅' },
  ]);
  const iss = checkUsList(rows, { jpIds: new Set(), nameKeys: [] });
  assert.deepEqual(codes(iss).filter((c) => c.startsWith('out-of-scope')), ['out-of-scope:under eye fat repositioning', 'out-of-scope:svf therapy']);
  assert.ok(hasErrors(iss));
});

test('checkUsList flags stale names.json ids, identical series within one name, bare acronyms, Korean aliases', () => {
  const { rows } = buildUsList([J('a', '아이써마지', 'thermage eyes'), J('b', '아이써마지', 'eye thermage'), J('c', 'IPL', 'ipl'), J('d', 'HPL', 'girl group injection')], {}, []);
  const iss = checkUsList(rows, { jpIds: new Set(['a', 'b', 'c', 'd']), nameKeys: ['gone'], series: { 'thermage eyes': flat(800), 'eye thermage': flat(800) } });
  const c = codes(iss);
  assert.ok(c.includes('stale-id:'));
  assert.ok(c.includes('same-series:eye thermage'));
  assert.ok(c.includes('short-acronym:ipl'));
  assert.ok(c.includes('local-alias:girl group injection'));
});

test('checkUsList warns when one term is most of a category and when a measured term is tiny', () => {
  const { rows } = buildUsList([], {}, [
    { en: 'prp injections', name: 'PRP', major: '안티에이징 주사' }, { en: 'glutathione injection', name: '백옥주사', major: '안티에이징 주사' },
    { en: 'nad injection', name: 'NAD', major: '안티에이징 주사' }, { en: 'isotinone', name: '이소티논', major: '여드름·모공' },
  ]);
  const iss = checkUsList(rows, { jpIds: new Set(), nameKeys: [], series: { 'prp injections': flat(9000), 'glutathione injection': flat(1000), 'nad injection': flat(1000), isotinone: flat(10) } });
  const c = codes(iss);
  assert.ok(c.includes('dominates-category:prp injections'));
  assert.ok(c.includes('tiny-volume:isotinone'));
  assert.ok(!hasErrors(iss));
});
