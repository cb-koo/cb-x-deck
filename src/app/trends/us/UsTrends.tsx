// 미국 검색 트렌드(스펙 2026-12-12, 시안 E) — 요약 → 탭 [미국 시장 흐름] [한국행 수요] → 시술 상세는 오른쪽 패널.
// 데이터: 수집 때 만들어 둔 완성본(trend_view 'us')을 /api/trends?market=us로 읽는다. 갱신은 /api/trends/refresh(이어 하기).
'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { InfoTip } from '@/components/InfoTip';
import { useToast } from '@/lib/toastContext';
import type { UsViewDoc } from '@/lib/trendUsBuild';
import type { UsStep } from '@/lib/trendUsCollect';
import { fmtVolume, heroLines, abroadLine, movers, mapLabels, parsePicked, pickedQuery, changeCell } from '@/lib/trendUsView';
import { inUsTotal } from '@/lib/trendUsRules';
import { TREND_EVENTS, GENERAL_ID } from '@/lib/trendUsConfig';
import { HeroLine, CategoryBars, ProcMap, SeasonDots, Spark } from './UsCharts';
import { CARD, H3, Q, MoverList, moverRow, ProcTable, Detail, AddModal, General, StatesCard, Legend, Chip } from './UsParts';

type Doc = UsViewDoc & { builtAt: string };
type Status = { running: boolean; step: UsStep | null; lastDone: string | null; latest: string | null };
const STEP_LABEL: Record<UsStep, string> = { size: '미국 검색량 받는 중', abroad: '다른 나라 비교 받는 중', ideas: '관련 검색어 받는 중', discover: '새 검색어 찾는 중', recheck: '지난 검색어 다시 받는 중', suggest: '함께 검색되는 말 받는 중', states: '주별 숫자 받는 중', done: '정리 중' };
const STEP_ORDER: UsStep[] = ['size', 'abroad', 'ideas', 'discover', 'recheck', 'suggest', 'states', 'done'];
type Tab = 'us' | 'kr';

const readUrl = () => (typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(window.location.search));
function writeUrl(p: Record<string, string | null>) {
  const u = new URL(window.location.href);
  for (const [k, v] of Object.entries(p)) { if (v) u.searchParams.set(k, v); else u.searchParams.delete(k); }
  history.replaceState(null, '', u.toString());   // 서버 왕복 없이 주소만(공유용)
}
type Loaded = { doc: Doc | null; missing: boolean; error: string | null };
async function fetchDoc(): Promise<Loaded> {
  try {
    const r = await fetch('/api/trends?market=us', { cache: 'no-store' });
    if (r.status === 404) return { doc: null, missing: true, error: null };
    const j = await r.json();
    return r.ok ? { doc: j, missing: false, error: null } : { doc: null, missing: false, error: j.error ?? '불러오지 못했어요' };
  } catch (e) { return { doc: null, missing: false, error: (e as Error).message }; }
}
async function fetchStatus(): Promise<Status | null> {
  try { const r = await fetch('/api/trends/refresh?market=us', { cache: 'no-store' }); return r.ok ? await r.json() : null; } catch { return null; }
}
const md = (iso: string | null) => (iso ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : '—');

export function UsTrends() {
  const toast = useToast();
  const [doc, setDoc] = useState<Doc | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>(() => (readUrl().get('tab') === 'kr' ? 'kr' : 'us'));
  const [sel, setSel] = useState<string | null>(() => readUrl().get('p'));
  const [cat, setCat] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(() => parsePicked(readUrl().toString()));
  const [showAll, setShowAll] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [pickOpen, setPickOpen] = useState(false);

  const apply = useCallback((x: Loaded) => { if (x.error) setError(x.error); else { setMissing(x.missing); setDoc(x.doc); } }, []);
  const load = useCallback(async () => apply(await fetchDoc()), [apply]);
  const loadStatus = useCallback(async () => { const st = await fetchStatus(); if (st) setStatus(st); }, []);
  useEffect(() => {
    let alive = true;
    fetchDoc().then((x) => { if (alive) apply(x); });
    fetchStatus().then((st) => { if (alive && st) setStatus(st); });
    return () => { alive = false; };
  }, [apply]);

  // 다른 사람이 돌리는 중이면 같은 진행 표시 — 15초마다 상태만 본다
  useEffect(() => {
    if (!status?.running || busy) return;
    const t = setInterval(async () => { await loadStatus(); }, 15_000);
    return () => clearInterval(t);
  }, [status?.running, busy, loadStatus]);
  const wasRunning = useRef(false);
  useEffect(() => { if (wasRunning.current && status && !status.running) fetchDoc().then(apply); wasRunning.current = !!status?.running; }, [status, apply]);

  async function refresh() {
    setBusy(true);
    try {
      for (;;) {
        const r = await fetch('/api/trends/refresh?market=us', { method: 'POST' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { toast.show(j.error ?? '갱신하지 못했어요'); break; }
        setStatus((s) => ({ ...(s ?? { lastDone: null, latest: null }), running: j.status === 'running', step: j.step }));
        if (j.status === 'fresh') { toast.show('이번 달 숫자는 이미 받았어요'); break; }
        if (j.status === 'done') { await load(); await loadStatus(); toast.show('새 숫자를 받았어요'); break; }
        if (j.stoppedBy === 'busy') { await loadStatus(); break; }   // 다른 사람이 돌리는 중 — 다시 부르지 않고 상태만 지켜본다(15초마다)
        if (j.stoppedBy === 'rate-limit') await new Promise((res) => setTimeout(res, 60_000));   // 요청 과다 — 잠시 쉬고 이어 한다
      }
    } finally { setBusy(false); }
  }

  const pick = useCallback((id: string) => { setSel(id); writeUrl({ p: id }); }, []);
  const close = useCallback(() => { setSel(null); writeUrl({ p: null }); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [close]);
  const switchTab = (t: Tab) => { setTab(t); writeUrl({ tab: t === 'us' ? null : t }); };

  const view = useMemo(() => {
    if (!doc) return null;
    const rows = doc.procedures;
    const keep = (r: (typeof rows)[number]) => (!cat || r.category === cat) && (!picked || picked.has(r.id));
    const usRows = rows.filter((r) => r.usVolume != null && keep(r)).sort((a, b) => b.usVolume! - a.usVolume!);
    const krRows = rows.filter((r) => (r.shown || picked) && keep(r));
    const m = movers(rows, 10);
    const okRows = rows.filter(inUsTotal);
    const recent = okRows.filter((r) => r.recentUs);
    const catSeries: Record<string, number[]> = {};
    for (const r of okRows) catSeries[r.category] = (catSeries[r.category] ?? new Array(r.usSeries!.length).fill(0)).map((v, i) => v + r.usSeries![i]);
    const usMonthly = new Array(doc.months.length).fill(0).map((_, i) => okRows.reduce((s, r) => s + (r.usSeries![i] ?? 0), 0));
    const krMonthly = new Array(doc.months.length).fill(0).map((_, i) => rows.reduce((s, r) => s + (r.koreaSeries[i] ?? 0), 0));
    const events = TREND_EVENTS.map((e) => ({ index: doc.months.indexOf(e.month), label: e.label + (e.unconfirmed ? '(확인 필요)' : '') })).filter((e) => e.index >= 0);
    return {
      rows, usRows, krRows, m, catSeries, usMonthly, krMonthly, events,
      up: recent.filter((r) => r.recentUs!.dir === 'up').sort((a, b) => (b.recentUs!.now - b.recentUs!.prev) - (a.recentUs!.now - a.recentUs!.prev)).slice(0, 10),
      down: recent.filter((r) => r.recentUs!.dir === 'down').sort((a, b) => (a.recentUs!.now - a.recentUs!.prev) - (b.recentUs!.now - b.recentUs!.prev)).slice(0, 10),
      labels: mapLabels(rows, 5),
      artifacts: rows.filter((r) => r.artifact != null),
      cats: [...new Set(rows.map((r) => r.category))].sort(),
    };
  }, [doc, cat, picked]);

  const running = busy || !!status?.running;
  const stepIdx = status?.step ? STEP_ORDER.indexOf(status.step) : 0;
  const header = (
    <div className="mb-5">
      <h1 className="text-[20px] font-bold">미국 검색 트렌드</h1>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-x-secondary">
        <span>미국 구글 검색 월별 값(SNS, 예약 앱 제외)<InfoTip text="몇 주 만에 뜨고 지는 유행은 월 단위라 보이지 않아요." /></span>
        {doc && doc.months.length > 0 && <span>숫자는 {doc.months[doc.months.length - 12]}~{doc.months[doc.months.length - 1]} 월평균</span>}
        <span>매달 1일 갱신, 마지막 {md(status?.lastDone ?? doc?.builtAt ?? null)}</span>
        {running ? (
          <span className="inline-flex items-center gap-2 rounded-md border border-x-border px-2.5 py-1 text-x-text">
            {STEP_LABEL[status?.step ?? 'size']} ({stepIdx + 1}/{STEP_ORDER.length})
            <span className="relative h-1 w-20 overflow-hidden rounded bg-x-surface"><span className="absolute inset-y-0 left-0 rounded bg-x-blue" style={{ width: `${((stepIdx + 1) / STEP_ORDER.length) * 100}%` }} /></span>
          </span>
        ) : <Button onClick={refresh}>지금 갱신</Button>}
      </div>
    </div>
  );

  if (error) return <div className="px-6 py-8 text-[15px] text-x-secondary">미국 검색 트렌드를 불러오지 못했어요: {error}</div>;
  if (missing) return (
    <div className="mx-auto max-w-[1200px] px-6 py-6">{header}
      <div className={`${CARD} py-14 text-center`}><div className="text-[16px] font-semibold">아직 받은 숫자가 없어요</div>
        <p className="mt-2 text-[14px] text-x-secondary">[지금 갱신]으로 받아 와요(몇 분). 매달 1일에는 저절로 받아요.</p>
        {!running && <Button variant="primary" className="mt-4" onClick={refresh}>지금 갱신</Button>}</div>
    </div>
  );
  if (!doc || !view) return <div className="px-6 py-8 text-[15px] text-x-muted">불러오는 중…</div>;

  const s = doc.summary;
  const hl = heroLines(s);
  const usChange = s.us.prev ? (s.us.now / s.us.prev - 1) * 100 : null;
  const byEn = (en: string) => view.rows.find((r) => r.en === en);
  const gainOf = (en: string) => { const r = byEn(en); return r && r.usVolume != null && r.usPrev != null ? r.usVolume - r.usPrev : null; };
  const detailRow = sel ? view.rows.find((r) => r.id === sel) : null;
  const filters = (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      {[null, ...view.cats].map((c) => (
        <button key={c ?? 'all'} type="button" onClick={() => setCat(c)}
          className={`rounded-full border px-2.5 py-0.5 text-[13px] ${cat === c ? 'border-x-text font-medium text-x-text' : 'border-x-border text-x-secondary hover:bg-x-hover'}`}>{c ?? '전체'}</button>))}
      <Button className="ml-auto" onClick={() => setPickOpen(true)}>시술 골라 보기</Button>
    </div>
  );
  const pickedInfo = picked && (
    <div className="mb-2 rounded-md bg-x-surface px-3 py-1.5 text-[13px]">고른 시술 {picked.size}개만 보는 중이에요(주소에 저장돼 공유돼요).
      <button type="button" className="ml-2 text-x-blue-text hover:underline" onClick={() => { setPicked(null); writeUrl({ pick: null }); }}>모두 보기</button></div>
  );

  return (
    <div className="mx-auto max-w-[1200px] px-6 py-6">
      {header}
      {/* 요약 — 큰 숫자 두 개 */}
      <div className="mb-6 grid gap-4 md:grid-cols-2">
        <div className={`${CARD} grid grid-cols-[minmax(0,1fr)_230px] items-end gap-4`}>
          <div>
            <div className="text-[13px] text-x-secondary">미국 피부 시술 검색(시술 {s.us.rows}개 합)<InfoTip text="시술 목록에 있는 이름 검색의 합이에요. 시술 분류표 기준 피부과 시술만 세요. 고민 검색(주름, 홍조 등), 다른 과 시술, 측정 변화 의심은 빠져요." /></div>
            <div className="text-[28px] font-bold tracking-tight">월 {fmtVolume(s.us.now)}회</div>
            {usChange != null && <div className="mb-2 text-[14px] font-medium">1년 전보다 {usChange >= 0 ? '+' : '−'}{Math.abs(Math.round(usChange))}%</div>}
            <div className="text-[13.5px] leading-7"><span className="mr-1.5 text-x-muted">증가</span>{s.us.topGain.map((en) => `${en} ${changeCell(byEn(en)?.usVolume ?? null, byEn(en)?.usPrev ?? null).split(' ')[0]}`).join(', ')}<br />
              <span className="mr-1.5 text-x-muted">감소</span>{s.us.topLoss.slice(0, 2).map((en) => `${en} ${fmtVolume(gainOf(en))}`).join(', ')}</div>
          </div>
          <HeroLine monthly={view.usMonthly} yearly={s.us.yearly} months={doc.months} />
        </div>
        <div className={`${CARD} grid grid-cols-[minmax(0,1fr)_230px] items-end gap-4`}>
          <div>
            <div className="text-[13px] text-x-secondary">한국행 검색(최대)<InfoTip text="'botox in korea'처럼 한국에서 받으려는 검색. 'korean botox'(한국산 제품, 한국식 시술)가 같은 숫자로 합쳐 와서 최대값이에요. 왼쪽 미국 검색과 따로 센 숫자라 그 안에 포함되지 않아요." /></div>
            <div className="text-[28px] font-bold tracking-tight">{hl.big}</div>
            {hl.change && <div className="mb-2 text-[14px] font-medium">{hl.change}</div>}
            <div className="text-[13.5px] leading-7">{hl.lines.map(([k, v]) => <div key={k}><span className="mr-1.5 text-x-muted">{k}</span>{v}</div>)}
              {s.general + s.clinics > 0 && <div><span className="mr-1.5 text-x-muted">별도</span>시술 이름 없는 한국 피부과 검색 월 {fmtVolume(s.general + s.clinics)}</div>}</div>
          </div>
          <HeroLine monthly={view.krMonthly} yearly={s.yearly} months={doc.months} note="한국 여행 회복기(전자여행허가 면제 2023-04~)" />
        </div>
      </div>

      {/* 탭 */}
      <div className="sticky top-0 z-10 mb-5 flex gap-1 border-b border-x-border bg-white" role="tablist">
        {([['us', '미국 시장 흐름'], ['kr', '한국행 수요']] as const).map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => switchTab(k)}
            className={`-mb-px border-b-2 px-3.5 py-2.5 text-[15px] ${tab === k ? 'border-x-text font-semibold text-x-text' : 'border-transparent text-x-secondary hover:text-x-text'}`}>{label}</button>))}
      </div>

      {tab === 'us' ? (
        <div className="space-y-4">
          <div className={CARD}><h3 className={H3}>분류별 1년 변화</h3><div className={Q}>월평균, 최근 12개월 − 직전 12개월. 이름 옆 그림은 4년 추이</div>
            <div className="mt-3"><CategoryBars cats={doc.categories} series={view.catSeries} /></div>
            {s.us.concern.now > 0 && <div className="mt-3 border-t border-x-border pt-2.5 text-[13.5px]"><span className="mr-1.5 text-x-muted">합계 밖</span>피부 고민 검색(주름, 홍조 등) 월 {fmtVolume(s.us.concern.now)}, 1년 {changeCell(s.us.concern.now, s.us.concern.prev)}</div>}</div>
          <div className="grid gap-4 md:grid-cols-2">
            <div className={CARD}><h3 className={H3}>많이 는 시술</h3><div className={Q}>1년 증가량 순</div><Legend kind="24" />
              <MoverList head={['시술', '추이 24개월', '지금(월)', '1년 변화']} rows={view.m.gain.map((r) => moverRow(r, pick))} /></div>
            <div className={CARD}><h3 className={H3}>많이 준 시술</h3><div className={Q}>1년 감소량 순</div><Legend kind="24" />
              <MoverList head={['시술', '추이 24개월', '지금(월)', '1년 변화']} rows={view.m.loss.map((r) => moverRow(r, pick))} /></div>
            <div className={CARD}><h3 className={H3}>최근 오르는 시술</h3><div className={Q}>최근 3개월 vs 1년 전 같은 3개월: 1.5배 이상, 월 +1,000회 이상<InfoTip text="계절을 맞춘 빠른 신호예요. 1년 비교에는 아직 덜 드러난 변화를 잡아요." /></div><Legend kind="recent" />
              <MoverList head={['시술', '추이 24개월', '1년 변화', '최근 3개월 변화']} rows={view.up.map((r) => moverRow(r, pick, { recent: true }))} /></div>
            <div className={CARD}><h3 className={H3}>최근 내리는 시술</h3><div className={Q}>최근 3개월 vs 1년 전 같은 3개월: 0.67배 이하, 월 −1,000회 이상</div><Legend kind="recent" />
              <MoverList head={['시술', '추이 24개월', '1년 변화', '최근 3개월 변화']} rows={view.down.map((r) => moverRow(r, pick, { recent: true }))} /></div>
          </div>
          {doc.usCandidates.length > 0 && (
            <div className={CARD}><h3 className={H3}>목록에 없는 미국 시술</h3><div className={Q}>시술 목록 밖, 월 1,000회 이상</div>
              <MoverList head={['검색어', '추이 24개월', '지금(월)', '1년 변화']} rows={doc.usCandidates.map((c) => ({ key: c.text, name: <span className="truncate">{c.text}</span>, spark: <Spark series={c.series} />, a: fmtVolume(c.now),
                b: <>{changeCell(c.now, c.prev)} <Button className="ml-2 !px-2 !py-0 text-[12px]" onClick={() => setAdding(c.text)}>시술로 추가</Button></> }))} /></div>)}
          {view.artifacts.length > 0 && (
            <div className="border-l-[3px] border-x-border pl-3 text-[13px] text-x-muted"><b className="font-medium text-x-text">합계와 순위에서 뺀 시술</b>(측정 변화 의심)
              <InfoTip text="한 달 새 4배 이상 뛰었는데 같은 시술의 near me, cost 검색은 그대로예요. 키워드 플래너의 검색어 묶음이 바뀐 것으로 추정해요. 표에는 주황으로 남겨요." />: {view.artifacts.map((r) => `${r.en} ${doc.months[r.artifact!]}~`).join(', ')}</div>)}
          <div className="pt-2">
            <div className="mb-1 flex items-baseline gap-2"><h2 className="text-[17px] font-semibold">전체 시술</h2><span className="text-[13px] text-x-muted">미국 검색 큰 순</span></div>
            {filters}{pickedInfo}<Legend kind="48" />
            <ProcTable kind="us" rows={showAll || picked ? view.usRows : view.usRows.slice(0, 30)} selected={sel} onPick={pick} currency={doc.currency} />
            {!picked && view.usRows.length > 30 && <button type="button" className="mt-2 px-2 text-[13.5px] text-x-blue-text hover:underline" onClick={() => setShowAll((x) => !x)}>{showAll ? '접기' : `나머지 ${view.usRows.length - 30}개 보기`}</button>}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {abroadLine(s) && <div className="text-[13.5px]"><span className="mr-1.5 text-x-muted">해외 시술 검색(월, &apos;시술 + 나라&apos; 검색)</span>{abroadLine(s)}</div>}
          <div className={CARD}><h3 className={H3}>시술 지도</h3><div className={Q}>가로 미국 검색, 세로 한국 의존도(둘 다 로그 눈금), 점 크기 한국행. 한국행 월 50회 이상</div>
            <div className="mt-2"><ProcMap rows={view.rows} labels={view.labels} selected={sel} onPick={pick} /></div></div>
          <div className="pt-2">
            <div className="mb-1 flex items-baseline gap-2"><h2 className="text-[17px] font-semibold">한국행 시술</h2><span className="text-[13px] text-x-muted">한국행 검색 큰 순, 월 50회 이상</span></div>
            {filters}{pickedInfo}<Legend kind="48" />
            <ProcTable kind="kr" rows={view.krRows} selected={sel} onPick={pick} currency={doc.currency}
              general={!cat && !picked ? { total: s.general + s.clinics, onClick: () => document.getElementById('us-general')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) } : null} />
            {!picked && <button type="button" className="mt-2 px-2 text-[13.5px] text-x-blue-text hover:underline" onClick={() => switchTab('us')}>한국행 월 50회 미만 {view.rows.length - view.rows.filter((r) => r.shown).length}개 → 미국 시장 흐름 탭 전체 시술 표</button>}
          </div>
          {s.seasonKr.length > 0 && (
            <div className={CARD}><h3 className={H3}>한국행 검색의 달별 흐름</h3><div className={Q}>추세를 뺀 달별 지수(100 = 평소). 점 = 해별, 진할수록 최근. 칠한 달 = 모든 해 같은 방향</div>
              <div className="mt-2"><SeasonDots years={s.seasonKr} /></div></div>)}
          {doc.discovered.length > 0 && (
            <div className={CARD}><h3 className={H3}>목록에 없는 한국행 검색어</h3><div className={Q}>어느 시술에도 속하지 않는 한국행 검색어(자동완성에서 찾음). 새로 뜸: 월 50회 이상, 1년 +50회 이상, 2배 이상</div><Legend kind="24" />
              <MoverList head={['검색어', '추이 24개월', '지금(월)', '1년 변화(3년 전)']} rows={doc.discovered.map((d) => ({ key: d.text, name: <span className="flex min-w-0 items-center"><span className="truncate">{d.text}</span>{d.emerging && <Chip>새로 뜸</Chip>}</span>,
                spark: <Spark series={d.series} />, a: fmtVolume(d.avg), b: <>{changeCell(d.avg, d.prev)} <span className="text-x-muted">({fmtVolume(d.first12)})</span> <Button className="ml-2 !px-2 !py-0 text-[12px]" onClick={() => setAdding(d.text)}>시술로 추가</Button></> }))} /></div>)}
          <General doc={doc} />
          <StatesCard doc={doc} />
        </div>
      )}

      {/* 오른쪽 상세 패널 */}
      <div className={`fixed inset-y-0 right-0 z-30 w-[560px] max-w-full overflow-y-auto border-l border-x-border bg-white px-6 pb-8 pt-5 shadow-[-8px_0_28px_rgba(0,0,0,0.12)] transition-transform ${detailRow ? 'translate-x-0' : 'translate-x-[105%]'}`}>
        {detailRow && detailRow.id !== GENERAL_ID && <Detail r={detailRow} doc={doc} events={view.events} onClose={close} onSaved={load} />}
      </div>

      {adding && <AddModal text={adding} onClose={() => setAdding(null)} onAdded={(en) => { setAdding(null); toast.show(`'${en}' 추가, 숫자는 다음 갱신부터`); load(); }} />}
      {pickOpen && <PickDialog rows={view.rows} initial={picked} onClose={() => setPickOpen(false)}
        onApply={(ids) => { setPickOpen(false); setPicked(ids); writeUrl({ pick: ids ? pickedQuery(ids).slice(5) : null }); }} />}
    </div>
  );
}

function PickDialog({ rows, initial, onClose, onApply }: { rows: UsViewDoc['procedures']; initial: Set<string> | null; onClose: () => void; onApply: (ids: Set<string> | null) => void }) {
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState(new Set(initial ?? []));
  const list = rows.filter((r) => r.usVolume != null).sort((a, b) => b.usVolume! - a.usVolume!).filter((r) => !q || r.terms.some((t) => t.includes(q.toLowerCase())) || r.name.includes(q)).slice(0, 80);
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/35 pt-20" onClick={onClose}>
      <div className="w-[380px] max-w-[calc(100%-32px)] rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-[16px] font-semibold">시술 골라 보기</h3>
        <div className="mt-1 text-[13px] text-x-muted">클라이언트 메뉴 시술만 보기. 고른 목록은 주소에 저장돼 공유돼요.</div>
        <input className="mt-3 h-9 w-full rounded-lg border border-x-border-strong px-3 text-[14px] focus:border-x-blue focus:outline-none" placeholder="시술 이름 찾기" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="mt-2 max-h-[300px] overflow-y-auto border-t border-x-border">
          {list.map((r) => (
            <label key={r.id} className="flex h-9 cursor-pointer items-center gap-2 border-b border-x-border text-[14px]">
              <input type="checkbox" checked={draft.has(r.id)} onChange={(e) => { const n = new Set(draft); if (e.target.checked) n.add(r.id); else n.delete(r.id); setDraft(n); }} />
              {r.en}{r.name.toLowerCase() !== r.en && <span className="text-[12.5px] text-x-muted">({r.name})</span>}
            </label>))}
        </div>
        <div className="mt-4 flex justify-end gap-2"><Button onClick={onClose}>취소</Button><Button variant="primary" onClick={() => onApply(draft.size ? draft : null)}>적용</Button></div>
      </div>
    </div>
  );
}
