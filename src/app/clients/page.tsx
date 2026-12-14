'use client';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { apiFetch } from '@/lib/apiFetch';
import { Button } from '@/components/ui';
import { clientSummary } from '@/lib/clientSummary';
import { isActiveClient } from '@/lib/clientActive';
import { findSimilarClients } from '@/lib/similarClients';
import { checkClientNameEn } from '@/lib/clientNameEn';
import { relTime } from '@/lib/relTime';
import { setNavGuard } from '@/lib/navGuard';
import { ClientDetail, type DetailHandle } from './ClientDetail';
import type { ClientRow, ProcedureRow } from '@/lib/clientStore';

type ClientWithProcs = { client: ClientRow; procedures: ProcedureRow[] };
// 미저장 확인 모달의 이동 대상 — 페이지 내 클라이언트 전환 또는 밖으로의 이동(워크스페이스 select)
type PendingNav = { kind: 'client'; id: string } | { kind: 'href'; href: string };

export default function ClientsPage() {
  // useSearchParams는 Suspense 경계 필수 (generate/page.tsx 선례)
  return <Suspense><ClientsSplit /></Suspense>;
}

function ClientsSplit() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlId = searchParams.get('client');

  const [rows, setRows] = useState<ClientWithProcs[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState(false);
  const [notice, setNotice] = useState(''); // 무효 딥링크 폴백 안내
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newNameEn, setNewNameEn] = useState('');
  const creating = useRef(false); // IME Enter 이중 발화·더블클릭 중복 생성 방지
  const [err, setErr] = useState('');
  const [pending, setPending] = useState<PendingNav | null>(null);
  const [guardErr, setGuardErr] = useState('');
  const guardBusy = useRef(false);
  const detailRef = useRef<DetailHandle | null>(null);

  const load = useCallback(async () => {
    setLoadErr(false);
    try {
      const r = await apiFetch('/api/clients');
      if (!r.ok) throw new Error(String(r.status));
      setRows(await r.json());
    } catch {
      setLoadErr(true); // 실패를 빈 상태로 위장하지 않는다
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const selected = rows.find((x) => x.client.id === urlId) ?? null;
  // 목록 순서 — 활성 먼저(원래 순서 그대로), 비활성은 아래 묶음으로(087, ISSUE-013)
  const activeRows = rows.filter((x) => isActiveClient(x.client));
  const inactiveRows = rows.filter((x) => !isActiveClient(x.client));
  // 같은 병원을 두 번 만드는 실수 방지(11-02 벤자민 사례) — 쓰는 동안 비슷한 기존 클라이언트를 보여준다
  const similar = adding ? findSimilarClients(newName, rows.map((x) => x.client)) : [];

  // 쿼리 없음/무효 → 첫 번째로 폴백. 무효 딥링크(삭제된 클라이언트 등)면 정직하게 알린다 (87f8353 원칙).
  useEffect(() => {
    if (!loaded || loadErr || rows.length === 0 || selected) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 폴백 안내는 URL 교체와 함께 1회 설정 (기존 코드베이스 관례)
    if (urlId) setNotice('링크가 가리키는 클라이언트를 찾을 수 없어 첫 번째 클라이언트를 표시했어요.');
    window.history.replaceState(null, '', `${pathname}?client=${rows[0].client.id}`);
  }, [loaded, loadErr, rows, selected, urlId, pathname]);

  // 탭 닫기·새로고침 유실 방지 (페이지 내 전환은 selectClient 모달이 담당)
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (detailRef.current?.isDirty()) e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  // 사이드바의 모든 클라이언트 사이드 이동(페이지 Link의 onNavigate + 워크스페이스 select의 onChange)이
  // 이 가드로 들어온다 — 둘 다 클라이언트 라우팅이라 위 beforeunload를 우회하기 때문. beforeunload는
  // 탭 닫기·새로고침·하드 이동(주소창 입력 등)만 잡는다.
  useEffect(() => setNavGuard((href) => {
    if (!detailRef.current?.isDirty()) return false;
    setPending({ kind: 'href', href });
    setGuardErr('');
    return true;
  }), []);

  // 클라이언트 전환은 서버를 거치지 않는다(koo 09-28 '누르면 바로 안 넘어감', 캠페인 목록과 같은 원인·같은 해법 —
  // campaigns/flow/page.tsx setUrlId). router.replace는 ?client=만 바꿔도 서버 왕복(로그인 확인 + 화면 조각)을 기다린 뒤
  // 화면을 바꾸고 그동안 아무 표시가 없다. 이 화면은 데이터를 브라우저에서 읽으므로(/api/clients) 왕복이 필요 없다 —
  // 기본 history API는 Next 라우터와 연동돼 useSearchParams가 그대로 따라온다.
  function setUrlClient(id: string | null) {
    window.history.replaceState(null, '', id ? `${pathname}?client=${id}` : pathname);
  }
  function applySelect(id: string) {
    setNotice('');
    setUrlClient(id);
  }
  function selectClient(id: string) {
    if (id === urlId) return;
    if (detailRef.current?.isDirty()) { setPending({ kind: 'client', id }); setGuardErr(''); return; }
    applySelect(id);
  }

  // 모달의 "이동" 실행 — 대상 종류에 따라 페이지 내 전환 또는 라우터 이동
  function proceedPending() {
    if (!pending) return;
    setPending(null);
    if (pending.kind === 'client') applySelect(pending.id);
    else router.push(pending.href);
  }

  async function guardSaveAndMove() {
    if (!pending || guardBusy.current) return;
    guardBusy.current = true;
    try {
      const ok = (await detailRef.current?.saveAll()) ?? true;
      if (!ok) { setGuardErr('저장하지 못했어요 — 네트워크를 확인하고 다시 시도해주세요.'); return; }
      proceedPending();
    } finally { guardBusy.current = false; }
  }

  async function createClient() {
    const name = newName.trim();
    if (creating.current) return;
    if (!name) { setErr('클라이언트 이름을 입력해 주세요'); return; }
    const en = checkClientNameEn(newNameEn);
    if (!en.ok) { setErr(en.error); return; }
    creating.current = true;
    try {
      // 편집 중이던 내용은 자동 저장 후 진행 — 생성 의사가 명확하므로 모달을 띄우지 않는다
      if (detailRef.current?.isDirty() && !(await detailRef.current.saveAll())) {
        setErr('편집 중인 내용을 저장하지 못해 생성을 멈췄어요 — 네트워크를 확인해주세요.');
        return;
      }
      const r = await apiFetch('/api/clients', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, nameEn: en.value }),
      });
      if (!r.ok) { setErr(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `오류 ${r.status}`); return; }
      const c = (await r.json()) as ClientRow;
      setNewName(''); setNewNameEn(''); setAdding(false); setErr('');
      await load();
      applySelect(c.id);
    } finally { creating.current = false; }
  }

  // 삭제 후: 쿼리를 비우면 폴백 effect가 첫 번째(남은 것)를 안내 없이 선택한다
  function handleDeleted() {
    setUrlClient(null);
    load();
  }

  return (
    <div className="flex min-h-full">
      <aside className="sticky top-0 max-h-screen w-[236px] shrink-0 self-start overflow-y-auto border-r border-x-border bg-white px-3 py-5">
        <div className="mb-3 flex items-center justify-between px-2">
          <h2 className="text-content font-bold">클라이언트</h2>
          <button onClick={() => setAdding(true)} className="text-ui font-medium text-x-blue-text hover:underline">+ 추가</button>
        </div>
        <p className="mb-3 px-2 text-caption text-x-muted">
          클리닉 정보와 금지 표현을 등록해두면 원고를 만들 때마다 자동으로 반영돼요.
        </p>
        {adding && (
          <div className="mb-2 px-1">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus
                   onKeyDown={(e) => {
                     if (e.key === 'Enter' && !e.nativeEvent.isComposing) createClient();
                     if (e.key === 'Escape') { setAdding(false); setNewName(''); setNewNameEn(''); }
                   }}
                   placeholder="새 클라이언트 이름"
                   className="w-full rounded-lg border border-x-border-strong px-2.5 py-1.5 text-ui outline-none focus:border-x-blue" />
            <input value={newNameEn} onChange={(e) => setNewNameEn(e.target.value)}
                   onKeyDown={(e) => {
                     if (e.key === 'Enter' && !e.nativeEvent.isComposing) createClient();
                     if (e.key === 'Escape') { setAdding(false); setNewName(''); setNewNameEn(''); }
                   }}
                   placeholder="영문 이름 (예: yonsei-clinic)" autoComplete="off" autoCapitalize="none" spellCheck={false}
                   className="mt-1.5 w-full rounded-lg border border-x-border-strong px-2.5 py-1.5 text-ui outline-none focus:border-x-blue" />
            <p className="mt-1 px-1 text-caption text-x-muted">영문 이름은 캠페인 코드에 쓰여요(itfting-20261214)</p>
            {similar.length > 0 && (
              <div className="mt-2">
                <p className="mb-1 px-1 text-caption font-medium text-[#b45309]">이미 있는 클라이언트</p>
                {similar.map((c) => (
                  <button key={c.id} type="button"
                          onClick={() => { setAdding(false); setNewName(''); selectClient(c.id); }}
                          className="mb-1 flex w-full items-center justify-between rounded-lg border border-x-border bg-x-surface px-2.5 py-1.5 text-left text-ui font-semibold hover:bg-x-hover">
                    <span className="min-w-0 truncate">{c.name}</span>
                    <span className="shrink-0 text-x-muted">›</span>
                  </button>
                ))}
              </div>
            )}
            <div className="mt-1.5 flex gap-1.5">
              <Button type="button" variant="ghost" onClick={() => { setAdding(false); setNewName(''); setNewNameEn(''); setErr(''); }}>취소</Button>
              <Button type="button" variant="primary" onClick={createClient}>만들기</Button>
            </div>
          </div>
        )}
        {err && <p className="mb-2 px-2 text-caption text-red-500">{err}</p>}

        {!loaded && <p className="px-2 py-4 text-ui text-x-muted">불러오는 중…</p>}
        {loaded && loadErr && (
          <div className="px-2 py-4">
            <p className="mb-2 text-ui text-x-secondary">목록을 불러오지 못했습니다</p>
            <Button onClick={load}>다시 시도</Button>
          </div>
        )}
        {loaded && !loadErr && activeRows.map((x) => (
          <ClientListItem key={x.client.id} data={x} on={x.client.id === urlId} onSelect={selectClient} />
        ))}
        {/* 비활성 클라이언트는 목록 아래 '비활성' 묶음으로, 회색 글자(087, ISSUE-013) */}
        {loaded && !loadErr && inactiveRows.length > 0 && (
          <p className="mb-1 mt-4 px-2.5 text-caption text-x-muted">비활성 {inactiveRows.length}</p>
        )}
        {loaded && !loadErr && inactiveRows.map((x) => (
          <ClientListItem key={x.client.id} data={x} on={x.client.id === urlId} onSelect={selectClient} />
        ))}
      </aside>

      <main className="min-w-0 flex-1 bg-x-surface">
        {notice && (
          <p className="mx-5 mt-5 rounded-lg border border-x-border bg-white px-3 py-2 text-ui text-x-secondary">{notice}</p>
        )}
        {loaded && !loadErr && rows.length === 0 && !adding && (
          <div className="px-6 py-16 text-center">
            <p className="mb-1 text-content font-bold">아직 클라이언트가 없어요</p>
            <p className="mb-4 text-ui text-x-secondary">
              클리닉 정보와 금지 표현을 등록해두면, 원고를 만들 때마다 자동으로 반영돼요.
            </p>
            <Button variant="primary" onClick={() => setAdding(true)}>+ 새 클라이언트</Button>
          </div>
        )}
        {selected && (
          <ClientDetail key={selected.client.id} data={selected}
                        handleRef={detailRef} onChanged={load} onDeleted={handleDeleted} />
        )}
      </main>

      {pending && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setPending(null)}>
          <div className="w-full max-w-[360px] rounded-xl bg-white p-5 shadow-[0_4px_24px_rgba(0,0,0,0.12)]"
               role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h2 className="mb-2 text-[20px] font-bold">저장 안 한 변경이 있어요</h2>
            <p className="mb-4 text-content">지금 이동하면 편집 중인 내용이 사라져요. 어떻게 할까요?</p>
            {guardErr && <p className="mb-2 text-caption text-red-500">{guardErr}</p>}
            <div className="flex flex-col gap-2">
              <Button variant="primary" onClick={guardSaveAndMove}>저장하고 이동</Button>
              <Button onClick={proceedPending}>저장 안 하고 이동</Button>
              <Button variant="ghost" onClick={() => setPending(null)}>취소</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 목록 한 줄 — 활성·비활성 묶음이 같이 쓴다. 비활성은 이름을 회색으로(087, ISSUE-013)
function ClientListItem({ data, on, onSelect }: { data: ClientWithProcs; on: boolean; onSelect: (id: string) => void }) {
  const { client, procedures } = data;
  const s = clientSummary(client, procedures);
  const off = !isActiveClient(client);
  return (
    <button onClick={() => onSelect(client.id)}
            className={`mb-0.5 block w-full rounded-lg px-2.5 py-2 text-left transition-colors ${
              on ? 'bg-[#e3f1fb]' : 'hover:bg-x-hover'
            }`}>
      <p className={`flex items-center gap-1.5 text-ui font-semibold ${on ? 'text-x-blue-text' : off ? 'text-x-secondary' : ''}`}>
        <span className="min-w-0 truncate">{client.name}</span>
        {s.infoMissing && <span title="클리닉 정보 미입력" className="shrink-0 text-caption text-[#b45309]">⚠️</span>}
      </p>
      <p className="text-caption text-x-muted">
        시술 {s.procedureCount} · {s.infoMissing ? '정보 미입력' : `금지 ${s.bannedTotal}`} · {relTime(client.updatedAt, '수정')}
      </p>
    </button>
  );
}
