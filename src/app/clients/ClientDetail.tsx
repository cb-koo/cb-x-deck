'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/apiFetch';
import { kstMonthDay } from '@/lib/datetime';
import { Button, PANEL, PANEL_SPLIT, PANEL_TITLE } from '@/components/ui';
import { procedureSummary } from '@/lib/clientSummary';
import type { ClientRow, ProcedureRow } from '@/lib/clientStore';
import { BudgetPanel } from './BudgetPanel';
import { XAccountPanel } from './XAccountPanel';
import { useSearchParams } from 'next/navigation';
import { ClinicSettingsTab, type ClinicTab } from './ClinicSettingsTab';
import { BranchesTab } from './BranchesTab';
import { SponsorMemoTab } from './SponsorMemoTab';
import { useProductFeatures } from '@/lib/extensionProductClient';

// 클라이언트 상세 탭('sponsor' = 협찬 항목 메모).
type ClientTab = 'basic' | 'branches' | 'sponsor' | ClinicTab;

// 부모(page)가 미저장 확인·일괄 저장에 쓰는 핸들
export interface DetailHandle { isDirty: () => boolean; saveAll: () => Promise<boolean> }
// 내부 편집기(기본 정보/펼친 시술)가 레지스트리에 등록하는 인터페이스
export type Editor = { isDirty: () => boolean; save: () => Promise<boolean> };
export type Register = (key: string, editor: Editor) => () => void;

// 줄바꿈 textarea ↔ string[] (금지 표현 입력)
const toLines = (arr: string[]) => arr.join('\n');
const fromLines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

async function errOf(r: Response): Promise<string> {
  return ((await r.json().catch(() => ({}))) as { error?: string }).error ?? `오류 ${r.status}`;
}

// 리포트 페이지와 연결할 수 있는 클리닉 코드 — 고정 6개 (자유 입력이 아니라 select)
const CLINIC_CODES = [
  { code: 'velybjp', label: '블리비의원' }, { code: 'mimodreamjp', label: '미모드림의원' },
  { code: 'maindskinjp', label: '마인드피부과' }, { code: 'sonyounajp', label: '손유나클리닉' },
  { code: 'brightskinjp', label: '브라이트피부과' }, { code: 'triomphejp', label: '트리옹프닥터' },
];

export function ClientDetail({ data, handleRef, onChanged, onDeleted }: {
  data: { client: ClientRow; procedures: ProcedureRow[] };
  handleRef: React.RefObject<DetailHandle | null>;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}) {
  const { client, procedures } = data;
  // 비활성화·다시 활성화(087, ISSUE-013) — 되돌릴 수 있어 확인 창 없이 바로, 결과는 머리글 아래 한 줄이 말한다
  const [activeBusy, setActiveBusy] = useState(false);
  const [activeErr, setActiveErr] = useState('');
  const inactive = client.deactivatedAt !== null;
  async function setActive(active: boolean) {
    setActiveBusy(true); setActiveErr('');
    try {
      const r = await apiFetch(`/api/clients/${client.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ active }) });
      if (!r.ok) { setActiveErr(((await r.json().catch(() => ({}))) as { error?: string }).error ?? '바꾸지 못했어요 — 다시 시도해 주세요'); return; }
      await onChanged();
    } finally { setActiveBusy(false); }
  }
  const editors = useRef(new Map<string, Editor>());
  const register: Register = useCallback((key, editor) => {
    editors.current.set(key, editor);
    return () => { editors.current.delete(key); };
  }, []);
  useEffect(() => {
    const reg = editors.current;
    handleRef.current = {
      isDirty: () => [...reg.values()].some((e) => e.isDirty()),
      saveAll: async () => {
        for (const e of reg.values()) if (e.isDirty() && !(await e.save())) return false;
        return true;
      },
    };
    return () => { handleRef.current = null; };
  }, [handleRef]);

  // 이름 변경 (인라인) — workspaces/page.tsx saveRename 패턴
  const [editingName, setEditingName] = useState(false);
  const [editName, setEditName] = useState('');
  const renaming = useRef(false); // IME Enter 이중 발화 방지
  // 삭제 모달 — 이름 입력 확인 (워크스페이스 삭제와 동일 격: 시술·초안 연결 파급이 있음)
  const [deleting, setDeleting] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const deletingBusy = useRef(false);
  const [deleteErr, setDeleteErr] = useState('');
  // 시술 추가
  const [newProc, setNewProc] = useState('');
  const addingProc = useRef(false);
  const [err, setErr] = useState('');
  // 탭(기본 정보 / 운영시간 / 방문 안내·양식) — ?tab=으로 바로 열 수 있다(작업 상세의 '클리닉 양식 설정' 링크).
  // 탭은 숨기기만 하고 내리지 않는다 — 다른 탭을 보고 와도 저장 전 입력(레지스트리 dirty)이 남아야 한다.
  // 클리닉 탭은 새 기능이 켜졌을 때만(설정 적용 전·운영 비활성이면 기본 정보만 — 저장할 곳이 없다).
  const searchParams = useSearchParams();
  const features = useProductFeatures();
  const clinicEnabled = !!features?.reservations;
  const [tab, setTab] = useState<ClientTab>(() => {
    const t = searchParams.get('tab'); return t === 'hours' || t === 'forms' || t === 'branches' || t === 'sponsor' ? t : 'basic';
  });
  // 운영시간·양식 탭(ClinicSettingsTab)만 clinicTab을 쓴다 — 지점 탭 값이 거기로 흘러가지 않게 따로 둔다.
  const [clinicTab, setClinicTab] = useState<ClinicTab>(tab === 'hours' || tab === 'forms' ? tab : 'hours');
  const [clinicOpened, setClinicOpened] = useState(tab === 'hours' || tab === 'forms');
  const [branchesOpened, setBranchesOpened] = useState(tab === 'branches');
  const [sponsorOpened, setSponsorOpened] = useState(tab === 'sponsor');
  const shownTab = clinicEnabled ? tab : 'basic';
  const chooseTab = useCallback((next: ClientTab) => {
    setTab(next);
    if (next === 'hours' || next === 'forms') { setClinicTab(next); setClinicOpened(true); }
    if (next === 'branches') setBranchesOpened(true);
    if (next === 'sponsor') setSponsorOpened(true);
    const url = new URL(window.location.href);
    if (next === 'basic') url.searchParams.delete('tab'); else url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url);
  }, []);

  async function saveRename() {
    const name = editName.trim();
    if (!name || renaming.current) return;
    renaming.current = true;
    try {
      const r = await apiFetch(`/api/clients/${client.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
      });
      if (!r.ok) { setErr(await errOf(r)); return; }
      setEditingName(false); setErr(''); await onChanged();
    } finally { renaming.current = false; }
  }

  async function confirmDelete() {
    if (confirmText !== client.name || deletingBusy.current) return;
    deletingBusy.current = true;
    try {
      const r = await apiFetch(`/api/clients/${client.id}`, { method: 'DELETE' });
      if (!r.ok) { setDeleteErr(await errOf(r)); return; } // 모달 유지해 재시도 가능하게
      setDeleting(false); setConfirmText(''); setDeleteErr('');
      onDeleted();
    } finally { deletingBusy.current = false; }
  }

  async function addProc() {
    const name = newProc.trim();
    if (!name || addingProc.current) return;
    addingProc.current = true;
    try {
      const r = await apiFetch(`/api/clients/${client.id}/procedures`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
      });
      if (!r.ok) { setErr(await errOf(r)); return; }
      setErr(''); setNewProc(''); await onChanged();
    } finally { addingProc.current = false; }
  }

  return (
    // 연회색 바닥(page.tsx의 bg-x-surface) 위 흰 패널 4장: 헤더 / 기본 정보 / 시술 / 월 마케팅 예산 — 캠페인 상세와 같은 구조
    <div className="min-w-0 flex-1 space-y-5 p-5 pb-24">
      <div className={PANEL}>
      <div className="flex items-baseline justify-between gap-3">
        {editingName ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <input value={editName} onChange={(e) => setEditName(e.target.value)} autoFocus
                   onKeyDown={(e) => {
                     if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveRename();
                     if (e.key === 'Escape') setEditingName(false);
                   }}
                   className="w-full max-w-[320px] rounded-lg border border-x-border-strong bg-white px-3 py-1.5 text-content outline-none focus:border-x-blue" />
            <Button type="button" variant="ghost" className="shrink-0 whitespace-nowrap" onClick={() => setEditingName(false)}>취소</Button>
            <Button type="button" variant="primary" className="shrink-0 whitespace-nowrap" onClick={saveRename}>저장</Button>
          </div>
        ) : (
          <>
            <h1 className={`min-w-0 truncate text-[20px] font-bold ${inactive ? 'text-x-secondary' : ''}`}>{client.name}</h1>
            {inactive && <span className="shrink-0 rounded-full bg-x-surface px-2 py-0.5 text-ui text-x-secondary">비활성</span>}
            <span className="ml-auto flex shrink-0 items-center gap-3">
              <button onClick={() => void setActive(inactive)} disabled={activeBusy}
                      title={inactive ? '새 캠페인, 원고, 트래킹 링크 목록에 다시 나와요' : '계약이 끝나거나 멈춘 클라이언트 — 새 캠페인, 원고, 트래킹 링크 목록에서 빠져요. 지난 캠페인과 정산은 그대로예요'}
                      className="text-ui text-x-secondary hover:text-x-text disabled:opacity-50">
                {activeBusy ? '바꾸는 중…' : inactive ? '다시 활성화' : '비활성화'}
              </button>
              <button onClick={() => { setEditingName(true); setEditName(client.name); }}
                      className="text-ui text-x-secondary hover:text-x-text">이름 변경</button>
              <button onClick={() => { setDeleting(true); setConfirmText(''); setDeleteErr(''); }}
                      className="text-ui text-x-secondary hover:text-red-500">삭제</button>
            </span>
          </>
        )}
      </div>
      {err && <p className="mt-2 text-ui text-red-500">{err}</p>}
      {activeErr && <p className="mt-2 text-ui text-red-500">{activeErr}</p>}
      {inactive && (
        <p className="mt-2 text-ui text-x-secondary">
          비활성 클라이언트예요{client.deactivatedByName ? ` (${client.deactivatedByName}, ${kstMonthDay(client.deactivatedAt!)})` : ''}.
          새 캠페인, 원고, 트래킹 링크 목록에 나오지 않아요. 지난 캠페인과 정산은 그대로예요.
        </p>
      )}
      </div>

      <nav className="flex gap-1 border-b border-x-border" aria-label="클라이언트 설정 항목">
        {([['basic', '기본 정보'], ...(clinicEnabled ? [['branches', '지점'], ['sponsor', '협찬 항목'], ['hours', '운영시간'], ['forms', '방문 안내·양식']] as const : [])] as const).map(([value, label]) => (
          <button key={value} type="button" onClick={() => chooseTab(value)} aria-current={shownTab === value ? 'page' : undefined}
                  className={`-mb-px border-b-2 px-3 py-2 text-content ${shownTab === value ? 'border-x-blue font-semibold text-x-text' : 'border-transparent text-x-secondary hover:text-x-text'}`}>
            {label}
          </button>
        ))}
      </nav>
      {clinicEnabled && branchesOpened && (
        <div className={shownTab === 'branches' ? undefined : 'hidden'}><BranchesTab key={client.id} clientId={client.id} /></div>
      )}
      {clinicEnabled && sponsorOpened && (
        <div className={shownTab === 'sponsor' ? undefined : 'hidden'}><SponsorMemoTab key={client.id} clientId={client.id} register={register} /></div>
      )}
      {clinicEnabled && clinicOpened && (
        <div className={shownTab === 'hours' || shownTab === 'forms' ? undefined : 'hidden'}><ClinicSettingsTab key={client.id} clientId={client.id} tab={clinicTab} register={register} visible={shownTab === 'hours' || shownTab === 'forms'} /></div>
      )}

      <div className={shownTab === 'basic' ? 'space-y-5' : 'hidden'}>
      <BasicInfoEditor key={client.id} client={client} register={register} onSaved={onChanged} />
      <XAccountPanel key={`x-${client.id}`} clientId={client.id} register={register} />

      <div className={PANEL_SPLIT}>
        <div className="px-5 py-4">
          <h2 className={PANEL_TITLE}>시술 <span className="text-ui font-normal text-x-secondary">{procedures.length}개</span></h2>
          <p className="text-caption text-x-muted">원고를 만들 때 이번 건에 해당하는 시술만 골라 반영해요.</p>
        </div>
        <div className="border-t border-x-border px-5 py-5">
          <div className="space-y-2">
            {procedures.map((p) => (
              <ProcedureCard key={p.id} proc={p} register={register} onChanged={onChanged} />
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <input value={newProc} onChange={(e) => setNewProc(e.target.value)}
                   onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) addProc(); }}
                   placeholder="새 시술 이름 (예: 보톡스)"
                   className="w-56 rounded-md border border-x-border-strong px-2 py-1 text-ui outline-none focus:border-x-blue" />
            <Button onClick={addProc}>시술 추가</Button>
          </div>
        </div>
      </div>

      <BudgetPanel client={client} onChanged={onChanged} />
      </div>

      {deleting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => { setDeleting(false); setDeleteErr(''); }}>
          <div className="w-full max-w-[360px] rounded-xl bg-white p-5 shadow-[0_4px_24px_rgba(0,0,0,0.12)]"
               role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2 className="mb-2 text-[20px] font-bold">클라이언트 삭제</h2>
            <p className="mb-1 text-content">
              &lsquo;{client.name}&rsquo;과(와) 시술 {procedures.length}개가 함께 삭제됩니다. 되돌릴 수 없습니다.
            </p>
            <p className="mb-3 text-caption text-x-muted">이 클라이언트로 만든 초안은 스냅샷으로 남아요.</p>
            <p className="mb-1 text-ui text-x-secondary">계속하려면 클라이언트 이름을 입력하세요</p>
            <input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoFocus
                   onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) confirmDelete(); }}
                   placeholder={client.name}
                   className="mb-3 w-full rounded-lg border border-x-border-strong px-3 py-1.5 text-content outline-none focus:border-x-blue" />
            {deleteErr && <p className="mb-2 text-caption text-red-500">{deleteErr}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" onClick={() => { setDeleting(false); setDeleteErr(''); }}>취소</Button>
              <Button type="button" variant="danger" onClick={confirmDelete} disabled={confirmText !== client.name}>
                삭제
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 기본 정보(클리닉·의사 정보 + 공통 금지 표현) 편집기.
// baseline(마지막 저장값) 대비로 dirty를 판정하고, 저장 성공 시 "저장됨 ✓"를 잠시 표시한다.
function BasicInfoEditor({ client, register, onSaved }: {
  client: ClientRow; register: Register; onSaved: () => Promise<void>;
}) {
  const [info, setInfo] = useState(client.info);
  const [banned, setBanned] = useState(toLines(client.bannedPhrases));
  const [landingUrl, setLandingUrl] = useState(client.landingUrl);
  const [nameEn, setNameEn] = useState(client.nameEn);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');
  const baseline = useRef({ info: client.info, banned: toLines(client.bannedPhrases), landingUrl: client.landingUrl, nameEn: client.nameEn });
  const cur = useRef({ info, banned, landingUrl, nameEn });
  // 렌더 중 ref 쓰기는 금지(react-hooks/refs) — isDirty/save는 이벤트 핸들러에서만 읽으므로 커밋 후 갱신이면 충분
  useEffect(() => { cur.current = { info, banned, landingUrl, nameEn }; }, [info, banned, landingUrl, nameEn]);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); }, []);

  const save = useCallback(async (): Promise<boolean> => {
    setSaving(true);
    try {
      const r = await apiFetch(`/api/clients/${client.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          info: cur.current.info, bannedPhrases: fromLines(cur.current.banned),
          landingUrl: cur.current.landingUrl,
          // 영문 이름은 바뀐 때만 보낸다 — 서버가 빈 값을 거절하므로, 옛 빈 값 클라이언트도 다른 칸은 저장된다
          ...(cur.current.nameEn !== baseline.current.nameEn ? { nameEn: cur.current.nameEn } : {}),
        }),
      });
      if (!r.ok) { setErr(await errOf(r)); return false; }
      baseline.current = { ...cur.current };
      setErr(''); setSaved(true);
      if (savedTimer.current) clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 2500);
      await onSaved();
      return true;
    } finally { setSaving(false); }
  }, [client.id, onSaved]);

  useEffect(() => register('info', {
    isDirty: () =>
      cur.current.info !== baseline.current.info || cur.current.banned !== baseline.current.banned ||
      cur.current.landingUrl !== baseline.current.landingUrl || cur.current.nameEn !== baseline.current.nameEn,
    save,
  }), [register, save]);

  // 리포트 연결(clinic_code) — select라 즉시 저장, 디바운스/dirty 추적 불필요
  const savingCode = useRef(false);
  async function saveClinicCode(value: string | null) {
    if (savingCode.current) return;
    savingCode.current = true;
    try {
      const r = await apiFetch(`/api/clients/${client.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clinicCode: value }),
      });
      if (!r.ok) { setErr(await errOf(r)); return; }
      setErr('');
      await onSaved();
    } finally { savingCode.current = false; }
  }

  return (
    <div className={PANEL}>
      <h2 className={`${PANEL_TITLE} mb-3`}>기본 정보</h2>
      {err && <p className="mb-2 text-ui text-red-500">{err}</p>}
      <label className="block">
        <span className="text-ui font-bold">기본 랜딩페이지 주소 <span className="font-normal text-x-muted">선택</span></span>
        <p className="text-caption text-x-muted">트래킹 링크를 만들 때 이 주소가 자동으로 채워져요. (만들 때 바꿀 수도 있어요)</p>
        <input type="url" value={landingUrl} onChange={(e) => { setLandingUrl(e.target.value); setSaved(false); }}
               placeholder="https://…" autoComplete="off" spellCheck={false}
               className="mt-1 w-full rounded-md border border-x-border-strong p-2 text-ui outline-none focus:border-x-blue" />
      </label>
      <label className="mt-3 block">
        <span className="text-ui font-bold">영문 이름 <span className="font-normal text-x-muted">필수</span></span>
        <p className="text-caption text-x-muted">캠페인 코드와 트래킹 링크 캠페인명에 쓰여요 — 영어·숫자로. (예: yonsei-clinic)</p>
        {!nameEn.trim() && (
          <p className="text-caption text-[#b45309]">비어 있으면 캠페인 코드가 날짜만 남아요(예: 20261214)</p>
        )}
        <input value={nameEn} onChange={(e) => { setNameEn(e.target.value); setSaved(false); }}
               placeholder="yonsei-clinic" autoComplete="off" autoCapitalize="none" spellCheck={false}
               className="mt-1 w-full rounded-md border border-x-border-strong p-2 text-ui outline-none focus:border-x-blue" />
      </label>
      <label className="mt-3 block">
        <span className="text-ui font-bold">월간 리포트 연결</span>
        <p className="text-caption text-x-muted">연결하면 리포트 페이지에서 이 클라이언트의 마케팅 성과를 볼 수 있어요</p>
        <select value={client.clinicCode ?? ''} onChange={(e) => saveClinicCode(e.target.value || null)}
                className="mt-1 block h-8 w-56 rounded-md border border-x-border-strong bg-white px-2 text-ui outline-none focus:border-x-blue">
          <option value="">연결 안 함</option>
          {CLINIC_CODES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
        </select>
      </label>
      <label className="mt-3 block">
        <span className="text-ui font-bold">클리닉·의사 정보</span>
        <p className="text-caption text-x-muted">원고를 만드는 재료예요. 기존 소개 문서를 붙여넣어도 좋아요.</p>
        <textarea value={info} onChange={(e) => { setInfo(e.target.value); setSaved(false); }} rows={6}
                  className="mt-1 w-full rounded-md border border-x-border-strong p-2 text-ui leading-normal outline-none focus:border-x-blue" />
      </label>
      <label className="mt-3 block">
        <span className="text-ui font-bold">금지 표현 <span className="font-normal text-x-muted">한 줄에 하나</span></span>
        <p className="text-caption text-x-muted">원고에 절대 쓰면 안 되는 말 — 검수 기준으로도 쓰여요. (예: 경쟁사명, 계약상 못 쓰는 표현)</p>
        <textarea value={banned} onChange={(e) => { setBanned(e.target.value); setSaved(false); }} rows={3}
                  className="mt-1 w-full rounded-md border border-x-border-strong p-2 text-ui leading-normal outline-none focus:border-x-blue" />
      </label>
      <div className="mt-3 flex items-center gap-2.5">
        <Button variant="primary" onClick={save} disabled={saving}>{saving ? '저장 중…' : '저장'}</Button>
        {saved && <span className="text-ui font-medium text-x-green">저장됨 ✓</span>}
      </div>
    </div>
  );
}

// 시술 카드 — 접힘 시 요약 줄(채움 상태), 펼침 시 편집기. 삭제는 2단계 확인.
function ProcedureCard({ proc, register, onChanged }: {
  proc: ProcedureRow; register: Register; onChanged: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [err, setErr] = useState('');
  const summary = procedureSummary(proc);

  async function remove() {
    const r = await apiFetch(`/api/procedures/${proc.id}`, { method: 'DELETE' });
    if (!r.ok) { setErr(await errOf(r)); return; }
    setErr(''); await onChanged();
  }

  return (
    <div className="rounded-lg border border-x-border bg-x-surface px-3 py-2">
      <div className="flex items-baseline justify-between gap-3">
        <button onClick={() => setOpen(!open)} className="min-w-0 flex-1 text-left">
          <span className="text-ui font-medium hover:text-x-blue-text">{proc.name} {open ? '⌃' : '⌄'}</span>
          {!open && (
            <p className={`text-caption ${summary.empty ? 'text-[#b45309]' : 'text-x-secondary'}`}>{summary.text}</p>
          )}
        </button>
        {confirmDel ? (
          <span className="flex shrink-0 items-center gap-2 text-caption">
            <button type="button" onClick={() => setConfirmDel(false)} className="rounded border border-x-border-strong px-2 py-0.5">취소</button>
            <button type="button" onClick={remove} className="rounded bg-red-600 px-2 py-0.5 text-white hover:bg-red-700">삭제 확정</button>
          </span>
        ) : (
          <button onClick={() => setConfirmDel(true)} className="shrink-0 text-caption text-x-muted hover:text-red-500">삭제</button>
        )}
      </div>
      {err && <p className="mt-1 text-ui text-red-500">{err}</p>}
      {open && <ProcedureEditor proc={proc} register={register} onSaved={onChanged} onClose={() => setOpen(false)} />}
    </div>
  );
}

// 펼친 시술 편집기 — 펼쳐진 동안만 레지스트리에 등록된다 (접으면 dirty 대상에서 제외).
function ProcedureEditor({ proc, register, onSaved, onClose }: {
  proc: ProcedureRow; register: Register; onSaved: () => Promise<void>; onClose: () => void;
}) {
  const [description, setDescription] = useState(proc.description);
  const [effect, setEffect] = useState(proc.effectPhrases);
  const [banned, setBanned] = useState(toLines(proc.bannedPhrases));
  const [err, setErr] = useState('');
  const baseline = useRef({ description: proc.description, effect: proc.effectPhrases, banned: toLines(proc.bannedPhrases) });
  const cur = useRef({ description, effect, banned });
  // 렌더 중 ref 쓰기는 금지(react-hooks/refs) — isDirty/save는 이벤트 핸들러에서만 읽으므로 커밋 후 갱신이면 충분
  useEffect(() => { cur.current = { description, effect, banned }; }, [description, effect, banned]);

  const save = useCallback(async (): Promise<boolean> => {
    const r = await apiFetch(`/api/procedures/${proc.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: cur.current.description, effectPhrases: cur.current.effect,
        bannedPhrases: fromLines(cur.current.banned),
      }),
    });
    if (!r.ok) { setErr(await errOf(r)); return false; }
    baseline.current = { ...cur.current };
    setErr('');
    await onSaved();
    return true;
  }, [proc.id, onSaved]);

  useEffect(() => register(`proc:${proc.id}`, {
    isDirty: () =>
      cur.current.description !== baseline.current.description ||
      cur.current.effect !== baseline.current.effect ||
      cur.current.banned !== baseline.current.banned,
    save,
  }), [register, save, proc.id]);

  async function saveAndClose() { if (await save()) onClose(); }

  return (
    <div className="mt-2 space-y-2">
      {err && <p className="text-ui text-red-500">{err}</p>}
      <label className="block">
        <span className="text-caption font-bold text-x-secondary">시술 설명</span>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2}
                  className="mt-0.5 w-full rounded-md border border-x-border-strong bg-white p-2 text-ui outline-none focus:border-x-blue" />
      </label>
      <label className="block">
        <span className="text-caption font-bold text-x-secondary">효과·결과로 쓸 수 있는 표현</span>
        <p className="text-caption text-x-muted">여기 적힌 범위까지만 원고에 사용돼요.</p>
        <textarea value={effect} onChange={(e) => setEffect(e.target.value)} rows={2}
                  className="mt-0.5 w-full rounded-md border border-x-border-strong bg-white p-2 text-ui outline-none focus:border-x-blue" />
      </label>
      <label className="block">
        <span className="text-caption font-bold text-x-secondary">이 시술만의 금지 표현 <span className="font-normal text-x-muted">한 줄에 하나</span></span>
        <textarea value={banned} onChange={(e) => setBanned(e.target.value)} rows={2}
                  className="mt-0.5 w-full rounded-md border border-x-border-strong bg-white p-2 text-ui outline-none focus:border-x-blue" />
      </label>
      <Button variant="primary" onClick={saveAndClose}>시술 저장</Button>
    </div>
  );
}
