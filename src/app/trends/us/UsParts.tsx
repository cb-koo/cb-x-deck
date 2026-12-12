// 미국 검색 트렌드 화면 조각 — 목록, 시술 표, 상세 패널, 한국 피부과 일반, 지역, 시술 추가·참고값 창.
// 문구는 스펙 '문구 원칙'(라벨은 명사, 기준은 식, 정의는 ⓘ)을 따른다.
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { InfoTip } from '@/components/InfoTip';
import { CATEGORIES } from '@/lib/procedureTaxonomy';
import type { UsProcRow, UsViewDoc, UsRef } from '@/lib/trendUsBuild';
import { fmtVolume, fmtPct, fmtBid, nameLabel, changeCell, shareCell, recentText, detailSentence } from '@/lib/trendUsView';
import { ratioText, isEmerging } from '@/lib/trendUsRules';
import { EMERGE, STATES } from '@/lib/trendUsConfig';
import { Spark, LinkedCharts } from './UsCharts';

export const CARD = 'rounded-xl border border-x-border bg-white p-5';
export const H3 = 'text-[15px] font-semibold text-x-text';
export const Q = 'mt-0.5 text-[13px] text-x-muted';
const CHIP = 'ml-1.5 inline-flex flex-none items-center rounded-full bg-x-surface px-2 py-0.5 text-[11.5px] font-medium text-x-text';

export function Name({ r }: { r: { en: string; name: string } }) {
  const n = nameLabel(r.en, r.name);
  return <span className="min-w-0 truncate">{n.main}{n.sub && <span className="ml-1.5 text-[12.5px] text-x-muted max-md:hidden">({n.sub})</span>}</span>;
}
export const Chip = ({ children }: { children: React.ReactNode }) => <span className={CHIP}>{children}</span>;
const RecentChip = ({ rc }: { rc: UsProcRow['recentUs'] }) => (rc ? <Chip>{recentText(rc)}</Chip> : null);

export function Legend({ kind }: { kind: '24' | 'recent' | '48' }) {
  return (
    <div className="mb-1 mt-2 flex flex-wrap items-center gap-x-3 text-[12px] text-x-muted">
      {kind === 'recent' ? <span><i className="mr-1 inline-block h-2 w-4 rounded-sm bg-x-blue/20 align-middle" />견준 두 구간(1년 전 같은 3개월, 최근 3개월)</span> : <>
        <span><i className="mr-1 inline-block h-0.5 w-4 bg-x-blue/40 align-middle" />{kind === '24' ? '직전 12개월' : '4년'}</span>
        <span><i className="mr-1 inline-block h-0.5 w-4 bg-x-blue align-middle" />최근 12개월</span></>}
      <span>그림마다 세로 눈금이 달라요</span>
    </div>
  );
}

// 목록: 시술 / 추이 / 값 / 변화 — 머리글 줄을 둔다
export function MoverList({ head, rows, onPick }: { head: [string, string, string, string]; rows: Array<{ key: string; name: React.ReactNode; spark: React.ReactNode; a: React.ReactNode; b: React.ReactNode; onClick?: () => void }>; onPick?: never }) {
  void onPick;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center text-[14px]">
      {head.map((h, i) => <div key={i} className={`h-7 border-b border-x-border text-[12px] text-x-muted ${i ? 'pl-3 text-right' : ''}`}>{h}</div>)}
      {rows.map((r) => (
        <div key={r.key} className="contents">
          <button type="button" onClick={r.onClick} disabled={!r.onClick} className="flex h-10 min-w-0 items-center border-b border-x-border text-left enabled:hover:text-x-blue-text">{r.name}</button>
          <div className="flex h-10 items-center justify-end border-b border-x-border pl-3">{r.spark}</div>
          <div className="flex h-10 items-center justify-end whitespace-nowrap border-b border-x-border pl-3 tabular-nums text-x-secondary">{r.a}</div>
          <div className="flex h-10 items-center justify-end whitespace-nowrap border-b border-x-border pl-3 tabular-nums">{r.b}</div>
        </div>
      ))}
      {!rows.length && <div className="col-span-4 py-4 text-[13px] text-x-muted">해당 없음</div>}
    </div>
  );
}
export const moverRow = (r: UsProcRow, onPick: (id: string) => void, opts: { recent?: boolean } = {}) => {
  const rc = r.recentUs;
  const against = rc && (rc.dir === 'down') === (r.usVolume! > r.usPrev!);   // 1년 방향과 반대인 최근 변화만 칩으로
  return {
    key: r.id, onClick: () => onPick(r.id),
    name: <><Name r={r} />{isEmerging(r.usSeries, EMERGE.us) && <Chip>새로 뜸</Chip>}{!opts.recent && against && <RecentChip rc={rc} />}</>,
    spark: <Spark series={r.usSeries} bands={opts.recent ? [[r.usSeries!.length - 15, r.usSeries!.length - 13], [r.usSeries!.length - 3, r.usSeries!.length - 1]] : undefined} />,
    a: opts.recent ? ratioText(r.usVolume!, r.usPrev!) : fmtVolume(r.usVolume),
    b: opts.recent && rc ? <>{rc.now - rc.prev > 0 ? '+' : ''}{fmtVolume(rc.now - rc.prev)} <span className="text-x-muted">({ratioText(rc.now, rc.prev)})</span></> : changeCell(r.usVolume, r.usPrev),
  };
};

// ── 시술 표(탭마다) ──
type SortKey = 'usVolume' | 'korea' | 'koreaShare' | 'gain';
export function ProcTable({ kind, rows, selected, onPick, currency, general }: {
  kind: 'us' | 'kr'; rows: UsProcRow[]; selected: string | null; onPick: (id: string) => void; currency: string; general?: { total: number; onClick: () => void } | null;
}) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: kind === 'us' ? 'usVolume' : 'korea', dir: 'desc' });
  const val = (r: UsProcRow): number | null => sort.key === 'gain' ? (kind === 'us' ? (r.usVolume != null && r.usPrev != null ? r.usVolume - r.usPrev : null) : r.korea - r.koreaPrev) : (r[sort.key] as number | null);
  const sorted = [...rows].sort((a, b) => { const x = val(a), y = val(b); if (x == null) return 1; if (y == null) return -1; return sort.dir === 'desc' ? y - x : x - y; });
  const th = (label: React.ReactNode, key?: SortKey, align = 'text-right') => (
    <th className={`h-9 whitespace-nowrap border-b border-x-border px-2 text-[12.5px] font-medium text-x-muted ${align}`}>
      {key ? <button type="button" className="hover:text-x-text" onClick={() => setSort((s) => ({ key, dir: s.key === key && s.dir === 'desc' ? 'asc' : 'desc' }))}>{label}{sort.key === key ? (sort.dir === 'desc' ? ' ↓' : ' ↑') : ''}</button> : label}
    </th>
  );
  return (
    <table className="w-full border-collapse text-[14px]">
      <thead><tr>
        {th('시술', undefined, 'text-left')}
        {th('미국 검색(월)', 'usVolume')}
        {kind === 'kr' && th('한국행(월, 최대)', 'korea')}
        {th(kind === 'us' ? '4년 추이, 1년 변화' : '한국행 4년 추이, 1년 변화', 'gain')}
        {kind === 'us' ? th('한국행(최대)', 'korea') : th(<>한국 의존도<InfoTip text="한국행 검색 수 ÷ 시술 이름 검색 수. 따로 센 두 숫자의 비율이에요. 괄호는 급증이 끝난 시술의 최근 3개월 값." /></>, 'koreaShare')}
        {th(<>광고 단가<InfoTip text="구글 검색 광고 한 번 클릭의 예상 단가(상단 노출 하한~상한)예요." /></>)}
      </tr></thead>
      <tbody>
        {general && (
          <tr className="cursor-pointer hover:bg-x-hover" onClick={general.onClick}>
            <td className="h-11 border-b border-x-border px-2">📌 한국 피부과 일반</td><td className="border-b border-x-border px-2 text-right text-x-muted">—</td>
            <td className="border-b border-x-border px-2 text-right tabular-nums">{fmtVolume(general.total)}</td><td className="border-b border-x-border px-2 text-right text-x-muted">아래 카드</td>
            <td className="border-b border-x-border px-2 text-right text-x-muted">—</td><td className="border-b border-x-border px-2 text-right text-x-muted">—</td>
          </tr>
        )}
        {sorted.map((r) => {
          const sc = shareCell(r);
          return (
            <tr key={r.id} className={`cursor-pointer hover:bg-x-hover ${r.id === selected ? 'bg-x-hover font-semibold' : ''}`} onClick={() => onPick(r.id)}>
              <td className="h-11 max-w-[320px] border-b border-x-border px-2"><span className="flex min-w-0 items-center"><Name r={r} />{r.artifact != null && <Chip>측정 변화 의심</Chip>}</span></td>
              <td className="border-b border-x-border px-2 text-right tabular-nums">{fmtVolume(r.usVolume)}</td>
              {kind === 'kr' && <td className="border-b border-x-border px-2 text-right tabular-nums">{fmtVolume(r.korea)}</td>}
              <td className="border-b border-x-border px-2">
                <span className="flex items-center justify-end gap-2 whitespace-nowrap tabular-nums">
                  <Spark series={kind === 'us' ? r.usSeries : r.koreaSeries} mode="48" artifact={kind === 'us' ? r.artifact : null} />
                  <span className="min-w-[118px] text-right">{kind === 'us' ? changeCell(r.usVolume, r.usPrev) : changeCell(r.korea, r.koreaPrev)}</span>
                  <span className="min-w-[118px] text-left"><RecentChip rc={kind === 'us' ? r.recentUs : r.recentKr} /></span>
                </span>
              </td>
              {kind === 'us'
                ? <td className="border-b border-x-border px-2 text-right tabular-nums text-x-secondary">{fmtVolume(r.korea)}</td>
                : <td className="border-b border-x-border px-2 text-right tabular-nums">{sc.text}{sc.recent && <span className="text-x-muted"> (최근 {sc.recent})</span>}{sc.tip && <InfoTip text={sc.tip} />}</td>}
              <td className="border-b border-x-border px-2 text-right text-x-secondary">{fmtBid(r.bid, currency)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// ── 상세 패널 ──
export function Detail({ r, doc, events, onClose, onSaved }: { r: UsProcRow; doc: UsViewDoc; events: Array<{ index: number; label: string }>; onClose: () => void; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const sentence = detailSentence(r, doc.months);
  const ref = r.ref;
  const travel = ref && (ref.sessions || ref.interval || ref.downtime || ref.lasts)
    ? [ref.sessions && `${ref.sessions}회`, ref.interval && `${ref.interval} 간격`, ref.downtime && `다운타임 ${ref.downtime}`, ref.lasts && `유지 ${ref.lasts}`].filter(Boolean).join(', ') : null;
  return (
    <div>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[17px] font-semibold"><Name r={r} />{r.artifact != null && <Chip>측정 변화 의심</Chip>}</h2>
          <div className="text-[13px] text-x-muted">{r.category}{r.terms.length > 1 && <>, 묶은 이름 {r.terms.join(', ')}</>}</div>
        </div>
        <button type="button" aria-label="닫기 (Esc)" onClick={onClose} className="rounded-md px-2 py-1 text-x-muted hover:bg-x-hover">✕</button>
      </div>
      {sentence && <div className="mt-3 rounded-lg bg-x-surface px-3 py-2.5 text-[14px] leading-relaxed">{sentence}</div>}
      <LinkedCharts row={r} months={doc.months} events={events} />
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[14px]">
        <dt className="text-x-muted">미국 검색</dt><dd>월 {fmtVolume(r.usVolume)}, 1년 {changeCell(r.usVolume, r.usPrev)}<RecentChip rc={r.recentUs} /></dd>
        <dt className="text-x-muted">한국행(최대)</dt><dd>월 {fmtVolume(r.korea)}, 1년 {changeCell(r.korea, r.koreaPrev)}<RecentChip rc={r.recentKr} /></dd>
        <dt className="text-x-muted">한국 의존도</dt><dd>{shareCell(r).text}{shareCell(r).recent && <span className="text-x-muted"> (최근 {shareCell(r).recent})</span>}</dd>
        <dt className="text-x-muted">여행자 조건</dt><dd>{travel ?? <span className="text-x-muted">미입력</span>}{ref?.source && travel && <span className="text-x-muted">, 출처 {ref.source}</span>}</dd>
        <dt className="text-x-muted">미국 참고값</dt><dd>{ref?.usCost || ref?.rare ? <>{ref.usCost && `평균 비용 ${ref.usCost}`}{ref.rare && <Chip>미국에서 받기 어려움</Chip>}</> : <span className="text-x-muted">미입력</span>}
          <button type="button" className="ml-2 text-[13px] text-x-blue-text hover:underline" onClick={() => setEditing(true)}>[적기]</button></dd>
        <dt className="text-x-muted">가격 검색</dt><dd>{fmtPct(r.costShare)}</dd>
        <dt className="text-x-muted">광고 단가</dt><dd>{fmtBid(r.bid, doc.currency)}</dd>
        {r.localRef > 0 && <><dt className="text-x-muted">미국 안 한국식</dt><dd>월 {fmtVolume(r.localRef)} <span className="text-x-muted">(한국행 제외)</span></dd></>}
      </dl>
      {editing && <RefForm id={r.id} initial={ref} onCancel={() => setEditing(false)} onSaved={async () => { setEditing(false); await onSaved(); }} />}
      <h3 className="mt-5 text-[13px] text-x-muted">한국행 검색어 (월)</h3>
      {r.koreaKeywords.length ? r.koreaKeywords.map(([t, v]) => <div key={t} className="flex h-8 justify-between border-b border-x-border text-[13.5px]"><span className="truncate">{t}</span><span className="tabular-nums">{fmtVolume(v)}</span></div>)
        : <div className="text-[13px] text-x-muted">없음</div>}
      <div className="mt-1 text-[12px] text-x-muted">같은 숫자로 온 검색어는 한 번만 셌어요</div>
      {r.suggest.length > 0 && <><h3 className="mt-4 text-[13px] text-x-muted">함께 검색되는 말</h3><div className="text-[13.5px] leading-relaxed">{r.suggest.join(', ')}</div></>}
      {r.states.length > 0 && <><h3 className="mt-4 text-[13px] text-x-muted">몰린 주</h3><div className="text-[13.5px]">{r.states.map(([c, k, b, x]) => `${STATES.find((s) => s.code === c)?.name ?? c} ${x}배(한국행 ${fmtPct(k)}, 전체 ${fmtPct(b)})`).join(', ')}</div></>}
    </div>
  );
}

const INPUT = 'h-9 w-full rounded-lg border border-x-border-strong bg-white px-3 text-[14px] focus:border-x-blue focus:outline-none';
function RefForm({ id, initial, onCancel, onSaved }: { id: string; initial: UsRef | null; onCancel: () => void; onSaved: () => Promise<void> }) {
  const [v, setV] = useState<UsRef>(initial ?? {});
  const [err, setErr] = useState<string | null>(null);
  const f = (k: keyof UsRef, label: string, ph: string) => (
    <label className="block"><span className="text-[12.5px] text-x-muted">{label}</span>
      <input className={INPUT} placeholder={ph} value={(v[k] as string | undefined) ?? ''} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></label>
  );
  async function save() {
    const clean = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '' && x !== undefined));
    const r = await fetch(`/api/trends/procedures/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ market: 'us', ref: Object.keys(clean).length ? clean : null }) });
    if (!r.ok) { setErr((await r.json().catch(() => ({}))).error ?? '저장하지 못했어요'); return; }
    await onSaved();
  }
  return (
    <div className="mt-3 space-y-2 rounded-lg border border-x-border p-3">
      <div className="grid grid-cols-2 gap-2">{f('usCost', '미국 평균 비용', '$583')}{f('sessions', '회차', '3')}{f('interval', '간격', '4주')}{f('downtime', '다운타임', '1~2일')}{f('lasts', '유지 기간', '6개월')}{f('source', '출처', 'RealSelf 2025-10')}</div>
      <label className="flex items-center gap-2 text-[13.5px]"><input type="checkbox" checked={!!v.rare} onChange={(e) => setV({ ...v, rare: e.target.checked })} />미국에서 받기 어려움</label>
      {err && <div className="text-[13px] text-red-600">{err}</div>}
      <div className="flex justify-end gap-2"><Button onClick={onCancel}>취소</Button><Button variant="primary" onClick={save}>저장</Button></div>
    </div>
  );
}

// ── 시술로 추가 ──
export function AddModal({ text, onClose, onAdded }: { text: string; onClose: () => void; onAdded: (en: string) => void }) {
  const [en, setEn] = useState(text.replace(/ in korea$| korea$|^korean /i, '').split(',')[0].trim());
  const [name, setName] = useState('');
  const [cat, setCat] = useState<string>(CATEGORIES[0]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  async function add() {
    const r = await fetch('/api/trends/procedures', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ market: 'us', name: name || en, kr: name || en, jp: en, en, category: cat }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(j.error ?? '추가하지 못했어요'); return; }
    onAdded(en);
  }
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/35 pt-20" onClick={onClose}>
      <div className="w-[420px] max-w-[calc(100%-32px)] rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="mb-3 text-[16px] font-semibold">시술로 추가</h3>
        <label className="mb-3 block"><span className="text-[13px] text-x-muted">영어 검색어</span><input className={INPUT} value={en} onChange={(e) => setEn(e.target.value)} /></label>
        <label className="mb-3 block"><span className="text-[13px] text-x-muted">한국어 이름</span><input className={INPUT} value={name} placeholder="예: 글루타치온 주사" onChange={(e) => setName(e.target.value)} /></label>
        <label className="mb-3 block"><span className="text-[13px] text-x-muted">분류</span><select className={INPUT} value={cat} onChange={(e) => setCat(e.target.value)}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></label>
        <div className="text-[13px] text-x-muted">숫자는 다음 갱신부터 들어와요.</div>
        {err && <div className="mt-2 text-[13px] text-red-600">{err}</div>}
        <div className="mt-4 flex justify-end gap-2"><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={!en.trim()} onClick={add}>추가</Button></div>
      </div>
    </div>
  );
}

// ── 한국 피부과 일반 ──
export function General({ doc }: { doc: UsViewDoc }) {
  const kw = (l: Array<[string, number]>) => l.map(([t, v]) => <div key={t} className="flex h-8 justify-between gap-3 border-b border-x-border text-[13.5px]"><span className="truncate">{t}</span><span className="tabular-nums">{fmtVolume(v)}</span></div>);
  const asks: Array<[string, keyof UsViewDoc['general']['asks']]> = [['어디서', 'where'], ['안전, 후기', 'trust'], ['가격', 'price']];
  return (
    <div className={CARD} id="us-general">
      <h3 className={H3}>한국 피부과 일반</h3><div className={Q}>시술 이름 없는 한국 피부과 검색</div>
      <div className="mt-3 grid gap-5 md:grid-cols-3">
        <div><div className="mb-1 text-[13px] text-x-muted">일반 검색 (월)</div>{kw(doc.general.keywords)}{!doc.general.keywords.length && <div className="text-[13px] text-x-muted">없음</div>}</div>
        <div><div className="mb-1 text-[13px] text-x-muted">미국에서 검색되는 한국 클리닉 (월)</div>{kw(doc.general.clinics)}{!doc.general.clinics.length && <div className="text-[13px] text-x-muted">없음</div>}</div>
        <div><div className="mb-1 text-[13px] text-x-muted">한국행 검색에 붙는 말 (월, 전체)</div>
          {asks.map(([label, k]) => <div key={k}><div className="flex h-8 justify-between border-b border-x-border text-[13.5px]"><span className="font-medium">{label}</span><span className="tabular-nums">{fmtVolume(doc.general.asks[k].total)}</span></div>
            <div className="py-1 text-[12.5px] text-x-muted">{doc.general.asks[k].keywords.slice(0, 2).map(([t, v]) => `${t} ${fmtVolume(v)}`).join(', ')}</div></div>)}
        </div>
      </div>
      {doc.koreanStyle.total > 0 && (
        <div className="mt-4 border-l-[3px] border-x-border pl-3 text-[13px] leading-relaxed text-x-muted">
          <b className="font-medium text-x-text">미국 안 한국식 시술 검색 월 {fmtVolume(doc.koreanStyle.total)}</b>(한국행 제외)
          <InfoTip text="지명 없이 korean만 붙은 일반 시술 검색이에요. 대부분 미국 안의 한국식 클리닉을 찾는 것으로 봐요. 경쟁 상대 파악용." />: {doc.koreanStyle.keywords.slice(0, 4).map(([t, v]) => `${t} ${fmtVolume(v)}`).join(', ')}
        </div>
      )}
    </div>
  );
}

// ── 지역 ──
export function StatesCard({ doc }: { doc: UsViewDoc }) {
  if (!doc.states.length) return null;
  return (
    <div className={CARD}>
      <h3 className={H3}>한국행 검색이 몰린 주</h3>
      <div className={Q}>한국행 상위 검색어 30개 기준. 배수 = 한국행 비중 ÷ 같은 시술 전체 비중, 1보다 크면 한국행 관심이 상대적으로 큼</div>
      <table className="mt-2 w-full max-w-[680px] text-[14px]">
        <thead><tr className="text-[12.5px] text-x-muted">{['주', '한국행 비중', '같은 시술 전체 비중', '배수'].map((h, i) => <th key={h} className={`h-9 border-b border-x-border px-2 font-medium ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
        <tbody>{doc.states.slice(0, 10).map(([c, k, b, x]) => (
          <tr key={c}><td className="h-10 border-b border-x-border px-2">{STATES.find((s) => s.code === c)?.name ?? c}</td><td className="border-b border-x-border px-2 text-right">{fmtPct(k)}</td><td className="border-b border-x-border px-2 text-right">{fmtPct(b)}</td><td className="border-b border-x-border px-2 text-right">{x}배</td></tr>))}</tbody>
      </table>
      <div className="mt-2 text-[12.5px] text-x-muted">한국계 인구가 많은 주는 고향 방문 수요가 섞일 수 있어요.</div>
    </div>
  );
}
