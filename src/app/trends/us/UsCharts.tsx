// 미국 검색 트렌드 차트(SVG) — 작은 추이 그림, 요약 월별 선, 분류 변화 막대, 시술 지도, 달별 흐름, 상세의 맞물린 차트 셋.
// 색은 차트 키트 토큰(C)만 쓴다. 감소 막대만 주황(늘고 줄고를 색으로 가르는 자리, 값 글자를 함께 적는다).
import { useMemo, useRef, useState } from 'react';
import { C } from '@/components/charts/tokens';
import type { UsProcRow } from '@/lib/trendUsBuild';
import { fmtVolume, fmtPct, nameLabel, shareCell } from '@/lib/trendUsView';
import { steadyMonths } from '@/lib/trendUsRules';

export const DOWN = '#ea7a2f';
const SURFACE = '#ffffff';

// ── 마우스 위치 상자 ──
export function useTip() {
  const [tip, setTip] = useState<{ x: number; y: number; html: React.ReactNode } | null>(null);
  const node = tip ? (
    <div className="pointer-events-none fixed z-50 max-w-[260px] rounded-md border border-x-border bg-white px-2.5 py-1.5 text-[12.5px] leading-snug text-x-text shadow-md"
      style={{ left: Math.min(tip.x + 12, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 270), top: tip.y + 12 }}>{tip.html}</div>
  ) : null;
  return { show: (e: React.MouseEvent, html: React.ReactNode) => setTip({ x: e.clientX, y: e.clientY, html }), hide: () => setTip(null), node };
}

// ── 작은 추이 그림 ── mode '24': 최근 24개월(직전 12개월 옅게·최근 12개월 진하게) / '48': 4년(최근 12개월 진하게)
// bands: 견준 구간을 옅게 칠한다 / artifact: 측정 변화 의심 시작 달부터 주황
export function Spark({ series, mode = '24', bands, artifact, w = 96, h = 26 }: { series: number[] | null; mode?: '24' | '48'; bands?: Array<[number, number]>; artifact?: number | null; w?: number; h?: number }) {
  if (!series?.length) return <span className="inline-block text-center text-x-muted" style={{ width: w }}>—</span>;
  const st = mode === '24' ? Math.max(0, series.length - 24) : 0;
  const v = series.slice(st), n = v.length, mx = Math.max(...v, 1), mn = Math.min(...v);
  const lo = mn > mx * 0.6 ? mn * 0.9 : 0, P = 3;  // 작은 변화가 바닥에 붙지 않게(그림 안에만)
  const X = (i: number) => P + (i * (w - 2 * P)) / Math.max(n - 1, 1), Y = (x: number) => h - P - ((x - lo) / (mx - lo || 1)) * (h - 2 * P);
  const seg = (a: number, b: number) => v.slice(a, b + 1).map((x, k) => `${k ? 'L' : 'M'}${X(a + k).toFixed(1)},${Y(x).toFixed(1)}`).join('');
  const cut = Math.max(0, n - 12);
  const art = artifact != null ? artifact - st : null;
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden className="flex-none">
      {(bands ?? []).map(([a, b], i) => <rect key={i} x={X(a - st) - 2} y={1} width={X(b - st) - X(a - st) + 4} height={h - 2} rx={2} fill={C.primary} fillOpacity={0.16} />)}
      <path d={seg(0, cut)} fill="none" stroke={C.primary} strokeOpacity={0.38} strokeWidth={1.5} />
      <path d={seg(cut, n - 1)} fill="none" stroke={C.primary} strokeWidth={1.8} />
      {art != null && art >= 0 && <path d={seg(Math.max(art - 1, 0), n - 1)} fill="none" stroke={DOWN} strokeWidth={1.8} />}
      <circle cx={X(n - 1)} cy={Y(v[n - 1])} r={2.6} fill={art != null ? DOWN : C.primary} />
    </svg>
  );
}

// ── 요약 카드의 월별 선 + 해별 평균선 ──
export function HeroLine({ monthly, yearly, months, note }: { monthly: number[]; yearly: number[]; months: string[]; note?: string }) {
  const tip = useTip();
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 230, H = 110, T = 8, B = 18, mx = Math.max(...monthly, 1) * 1.05, n = monthly.length;
  const X = (i: number) => 2 + (i * (W - 4)) / Math.max(n - 1, 1), Y = (v: number) => T + (1 - v / mx) * (H - T - B);
  const d = monthly.map((v, i) => `${i ? 'L' : 'M'}${X(i)},${Y(v)}`).join('');
  return (
    <div>
      <svg ref={ref} width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block"
        onMouseMove={(e) => { const r = ref.current!.getBoundingClientRect(); const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))); setHover(i); const y = Math.floor(i / 12);
          tip.show(e, <><b>{months[i]}</b> 월 {fmtVolume(monthly[i])}회<br />{months[y * 12]}~{months[y * 12 + 11]} 월평균 {fmtVolume(yearly[y])}회{y === 0 && note ? <><br />{note}</> : null}</>); }}
        onMouseLeave={() => { setHover(null); tip.hide(); }}>
        <line x1={0} x2={W} y1={H - B} y2={H - B} stroke={C.axis} />
        <path d={d} fill="none" stroke={C.primary} strokeOpacity={0.35} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
        {yearly.map((v, i) => <line key={i} x1={X(i * 12)} x2={X(Math.min(i * 12 + 11, n - 1))} y1={Y(v)} y2={Y(v)} stroke={C.primary} strokeWidth={i === 3 ? 3 : 2} strokeOpacity={i === 3 ? 1 : 0.55} strokeLinecap="round" vectorEffect="non-scaling-stroke" />)}
        {hover != null && <line x1={X(hover)} x2={X(hover)} y1={T} y2={H - B} stroke={C.muted} strokeOpacity={0.5} vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="flex justify-between text-[11.5px] text-x-muted"><span>{months[0]}</span><span>{months[n - 1]}</span></div>
      <div className="mt-0.5 text-[12px] text-x-muted">연한 선 월별, 굵은 선 해별 평균</div>
      {tip.node}
    </div>
  );
}

// ── 분류별 1년 변화 ── 가운데 0선, 늘면 파랑 오른쪽, 줄면 주황 왼쪽, 이름 옆 4년 추이
export function CategoryBars({ cats, series }: { cats: { name: string; now: number; prev: number }[]; series: Record<string, number[]> }) {
  const tip = useTip();
  const max = Math.max(1, ...cats.map((c) => Math.abs(c.now - c.prev)));
  return (
    <div className="space-y-1">
      {cats.map((c) => {
        const g = c.now - c.prev, w = (Math.abs(g) / max) * 36;   // 반쪽(50%) 중 36%까지 — 값 글자 자리를 남긴다
        const label = `${g > 0 ? '+' : ''}${fmtVolume(g)} (${c.prev ? `${g >= 0 ? '+' : '−'}${Math.abs(Math.round((g / c.prev) * 100))}%` : '—'})`;
        return (
          <div key={c.name} className="flex h-7 items-center gap-3" onMouseMove={(e) => tip.show(e, <><b>{c.name}</b><br />월 {fmtVolume(c.prev)} → {fmtVolume(c.now)}</>)} onMouseLeave={tip.hide}>
            <span className="w-[92px] flex-none text-right text-[13.5px] text-x-text">{c.name}</span>
            <Spark series={series[c.name] ?? null} mode="48" w={90} h={22} />
            <div className="relative h-4 flex-1">
              <div className="absolute inset-y-[-4px] left-1/2 w-px bg-x-border-strong" />
              <div className="absolute top-0 h-4 rounded-[4px]" style={g >= 0 ? { left: '50%', width: `${w}%`, background: C.primary } : { right: '50%', width: `${w}%`, background: DOWN }} />
              <span className="absolute top-0 whitespace-nowrap text-[12px] leading-4 text-x-secondary" style={g >= 0 ? { left: `calc(50% + ${w}% + 6px)` } : { right: `calc(50% + ${w}% + 6px)` }}>{label}</span>
            </div>
          </div>
        );
      })}
      {tip.node}
    </div>
  );
}

// ── 시술 지도 ── 가로 미국 검색, 세로 한국 의존도(둘 다 로그), 점 크기 √한국행
export function ProcMap({ rows, labels, selected, onPick }: { rows: UsProcRow[]; labels: Set<string>; selected: string | null; onPick: (id: string) => void }) {
  const tip = useTip();
  const W = 900, H = 360, L = 52, R = 16, T = 12, B = 34;
  const pts = rows.filter((r) => r.shown && r.usVolume && r.koreaShare && r.artifact == null);
  const xs = (v: number) => L + ((Math.log10(v) - 2.5) / 3.5) * (W - L - R), ys = (v: number) => T + (1 - (Math.log10(v * 100) + 1.5) / 3) * (H - T - B);
  return (
    <div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} className="block">
        {[[1000, '1천'], [10000, '1만'], [100000, '10만'], [1000000, '100만']].map(([v, t]) => (
          <g key={t}><line x1={xs(v as number)} x2={xs(v as number)} y1={T} y2={H - B} stroke={C.grid} /><text x={xs(v as number)} y={H - B + 16} textAnchor="middle" fontSize={12} fill={C.muted}>{t}</text></g>))}
        {[[0.001, '0.1%'], [0.01, '1%'], [0.1, '10%']].map(([v, t]) => (
          <g key={t}><line x1={L} x2={W - R} y1={ys(v as number)} y2={ys(v as number)} stroke={C.grid} /><text x={L - 6} y={ys(v as number) + 4} textAnchor="end" fontSize={12} fill={C.muted}>{t}</text></g>))}
        <text x={W - R} y={H - 4} textAnchor="end" fontSize={12} fill={C.muted}>미국 검색(월) →</text>
        <text x={4} y={T + 10} fontSize={12} fill={C.muted}>↑ 한국 의존도</text>
        {pts.map((r) => {
          const x = xs(r.usVolume!), y = ys(r.koreaShare!), rad = 3 + Math.sqrt(r.korea) / 7, on = r.id === selected, nl = nameLabel(r.en, r.name), sc = shareCell(r);
          return (
            <g key={r.id} className="cursor-pointer" onClick={() => onPick(r.id)}
              onMouseMove={(e) => tip.show(e, <><b>{nl.main}</b>{nl.sub ? ` (${nl.sub})` : ''}<br />미국 {fmtVolume(r.usVolume)}회, 한국행 {fmtVolume(r.korea)}회<br />한국 의존도 {sc.text}{sc.recent ? ` (최근 ${sc.recent})` : ''}</>)} onMouseLeave={tip.hide}>
              <circle cx={x} cy={y} r={rad} fill={C.primary} fillOpacity={on ? 1 : 0.5} stroke={SURFACE} strokeWidth={2} />
              <circle cx={x} cy={y} r={Math.max(rad, 10)} fill="transparent" />
              {(labels.has(r.en) || on) && <text x={x + rad + 4} y={y + 4} fontSize={12.5} fill={C.text} fontWeight={on ? 600 : 400}>{r.en}</text>}
            </g>
          );
        })}
      </svg>
      {tip.node}
    </div>
  );
}

// ── 달별 흐름 ── 달마다 해별 점(진할수록 최근), 점 사이 폭, 세 해 모두 같은 방향인 달만 칠함
export function SeasonDots({ years }: { years: { label: string; values: (number | null)[] }[] }) {
  const tip = useTip();
  const steady = useMemo(() => steadyMonths(years), [years]);
  if (!years.length) return null;
  const W = 900, H = 170, L = 36, B = 20, T = 12, bw = (W - L - 10) / 12, Y = (v: number) => T + (1 - (v - 0.8) / 0.45) * (H - T - B);
  const op = (k: number) => [0.3, 0.55, 1][Math.max(0, k - (years.length - 3))] ?? 0.3;
  return (
    <div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} className="block">
        {[0.9, 1, 1.1, 1.2].map((g) => <g key={g}><line x1={L} x2={W - 6} y1={Y(g)} y2={Y(g)} stroke={C.grid} strokeOpacity={g === 1 ? 1 : 0.6} /><text x={L - 5} y={Y(g) + 4} textAnchor="end" fontSize={12} fill={C.muted}>{Math.round(g * 100)}</text></g>)}
        {Array.from({ length: 12 }, (_, m) => {
          const vs = years.map((y) => y.values[m]), ok = vs.filter((v): v is number => v != null), cx = L + m * bw + bw / 2;
          const mark = steady.up.includes(m + 1) ? C.primary : steady.down.includes(m + 1) ? DOWN : null;
          return (
            <g key={m} onMouseMove={(e) => tip.show(e, <><b>{m + 1}월</b> (100 = 평소)<br />{years.map((y, k) => <span key={k}>{y.label}: {vs[k] == null ? '—' : Math.round(vs[k]! * 100)}<br /></span>)}</>)} onMouseLeave={tip.hide}>
              {mark && <rect x={cx - bw / 2 + 3} y={T} width={bw - 6} height={H - T - B} rx={4} fill={mark} fillOpacity={0.08} />}
              {ok.length > 1 && <line x1={cx} x2={cx} y1={Y(Math.min(...ok))} y2={Y(Math.max(...ok))} stroke={C.muted} strokeWidth={1.5} strokeOpacity={0.6} />}
              {vs.map((v, k) => (v == null ? null : <circle key={k} cx={cx + (k - (years.length - 1) / 2) * 7} cy={Y(v)} r={k === years.length - 1 ? 5 : 4} fill={C.primary} fillOpacity={op(k)} stroke={SURFACE} strokeWidth={1.5} />))}
              <text x={cx} y={H - 4} textAnchor="middle" fontSize={12} fill={C.muted}>{m + 1}월</text>
              <rect x={cx - bw / 2} y={0} width={bw} height={H} fill="transparent" />
            </g>
          );
        })}
      </svg>
      {tip.node}
    </div>
  );
}

// ── 상세: 맞물린 차트 셋 ── 같은 가로축, 한쪽에 올리면 세 차트에 같은 달 세로선·점
export function LinkedCharts({ row, months, events }: { row: UsProcRow; months: string[]; events: Array<{ index: number; label: string }> }) {
  const [hover, setHover] = useState<number | null>(null);
  const tip = useTip();
  const n = Math.max(row.koreaSeries.length, months.length);
  const burst = row.burst && row.burst[1] < n - 3 ? row.burst : row.burst;
  const charts: Array<{ title: string; v: (number | null)[]; fmt: (x: number) => string; band?: [number, number, string] | null }> = [
    { title: '미국 검색 (월)', v: row.usSeries ?? [], fmt: (x) => fmtVolume(Math.round(x)), band: row.artifact != null ? [row.artifact, n - 1, DOWN] : null },
    { title: '한국행 검색 (월, 최대)', v: row.koreaSeries, fmt: (x) => fmtVolume(Math.round(x)), band: burst ? [burst[0], burst[1], C.primary] : null },
    { title: '한국 의존도 (3개월 평균)', v: row.shareSeries, fmt: (x) => fmtPct(x), band: burst ? [burst[0], burst[1], C.primary] : null },
  ];
  const W = 520, H = 104, L = 48, R = 10, T = 8, B = 18;
  const X = (i: number) => L + (i * (W - L - R)) / Math.max(n - 1, 1);
  const ticks = [0, 12, 24, 36, n - 1].filter((i) => i < n);
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1)))); setHover(i);
    tip.show(e, <><b>{months[i]}</b><br />미국 {fmtVolume(row.usSeries?.[i] ?? null)}회<br />한국행 {fmtVolume(row.koreaSeries[i])}회<br />한국 의존도 {fmtPct(row.shareSeries[i] ?? null)}</>);
  };
  return (
    <div>
      {charts.map((c) => {
        const vv = c.v.filter((x): x is number => x != null), mx = Math.max(...vv, 1e-9), Y = (x: number) => T + (1 - x / mx) * (H - T - B);
        const d = c.v.map((x, i) => (x == null ? '' : `${i && c.v[i - 1] != null ? 'L' : 'M'}${X(i)},${Y(x)}`)).join('');
        return (
          <div key={c.title}>
            <div className="mt-3 text-[13px] text-x-secondary">{c.title}</div>
            {vv.length ? (
              <svg width="100%" viewBox={`0 0 ${W} ${H}`} className="block" onMouseMove={onMove} onMouseLeave={() => { setHover(null); tip.hide(); }}>
                {c.band && <rect x={X(c.band[0]) - 3} y={T} width={X(c.band[1]) - X(c.band[0]) + 6} height={H - T - B} fill={c.band[2]} fillOpacity={0.12} />}
                {[0, mx / 2, mx].map((g, k) => <g key={k}><line x1={L} x2={W - R} y1={Y(g)} y2={Y(g)} stroke={C.grid} /><text x={L - 5} y={Y(g) + 4} textAnchor="end" fontSize={11} fill={C.muted}>{c.fmt(g)}</text></g>)}
                {ticks.map((i) => <text key={i} x={X(i)} y={H - 3} textAnchor={i === n - 1 ? 'end' : 'middle'} fontSize={11} fill={C.muted}>{(months[i] ?? '').slice(2).replace('-', '.')}</text>)}
                {events.filter((ev) => ev.index >= 0 && ev.index < n).map((ev) => <g key={ev.index}><line x1={X(ev.index)} x2={X(ev.index)} y1={T} y2={H - B} stroke={C.muted} strokeDasharray="2 3" /><text x={X(ev.index) + 3} y={T + 9} fontSize={10.5} fill={C.muted}>{months[ev.index]}</text></g>)}
                <path d={d} fill="none" stroke={C.primary} strokeWidth={2} />
                {hover != null && c.v[hover] != null && <><line x1={X(hover)} x2={X(hover)} y1={T} y2={H - B} stroke={C.muted} strokeOpacity={0.5} /><circle cx={X(hover)} cy={Y(c.v[hover]!)} r={4} fill={C.primary} stroke={SURFACE} strokeWidth={2} /></>}
                <rect x={L} y={0} width={W - L - R} height={H} fill="transparent" />
              </svg>
            ) : <div className="py-3 text-[13px] text-x-muted">값 없음</div>}
          </div>
        );
      })}
      {events.length > 0 && <div className="mt-2 text-[12px] text-x-muted">┆ {events.map((e) => `${months[e.index] ?? ''} ${e.label}`).join('　┆ ')}</div>}
      {tip.node}
    </div>
  );
}

