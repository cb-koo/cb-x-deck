'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PanelSection } from './PanelSection';
import { ImageLightbox } from '@/components/ImageLightbox';
import { FILE_BTN_LIGHT, FILE_BTN_TRASH, TRASH_ICON_PATH } from '@/components/fileFieldButtons';
import { fetchSharedMemoApi, saveSharedMemoApi, uploadSharedMemoImageApi, deleteSharedMemoImageApi } from '@/lib/campaignApi';
import {
  lastEditedLine, imageUploadedLine, conflictMessage, sharedMemoFileError, memoTextLength,
  SHARED_MEMO_MAX_TEXT, SHARED_MEMO_MAX_IMAGES, SHARED_MEMO_NOT_ASSIGNED_MESSAGE, type ScreenSharedMemo,
} from '@/lib/sharedMemo';

// 공용 메모(정산팀과 함께, 094) — 작업 메모(내부) 바로 아래 상자. 원본은 우리 DB 한 곳이고 정산팀은 같은 메모를 자기 화면에서 읽고 고친다.
// 설계: cb-marketing-ex 31_공용동기화메모_설계_20261221.md §4·§7·§9.
//  - 작업 목록과 따로 불러온다(패널을 열 때). 못 불러오면 '메모 없음'과 다른 모양으로 알린다 — 둘을 헷갈리면 메모를 놓친다.
//  - 저장은 [저장] 버튼으로만(작업 메모처럼 칸을 벗어날 때 자동 저장하지 않는다). 저장 안 한 글은 패널을 닫거나 옮길 때 묻는다(onDirtyChange).
//  - 판 번호 규칙: 열 때 받은 판으로 저장한다. 그 사이 정산(또는 다른 팀원)이 고쳤으면 서버가 거절하고 최신을 준다 —
//    자동으로 합치지 않고 최신을 보여 준 뒤 내가 쓴 글은 아래에 따로 남긴다([복사]).
//  - 인플루언서 배정 전에는 잠근다(서버도 막는다). 취소·지급 완료된 작업도 쓸 수 있다(편집 범위: 양쪽 누구나·언제나, 31 §12-3).
//  - 이미지는 한 장씩 바로 올리고 지운다(판 번호와 상관없음). 남이 올린 것도 지울 수 있다 — 이력에 남는다.
type Load = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ok' };

export function SharedMemoSection({ campaignId, taskId, assigned, linkedVisit, onDirtyChange }: {
  campaignId: string;
  taskId: string;
  assigned: boolean;       // 인플루언서가 배정됐는가 — 아니면 읽기만
  linkedVisit: boolean;    // 같은 방문의 게시물 2 이후(정산 요청이 없어 정산팀에 안 보인다)
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [memo, setMemo] = useState<ScreenSharedMemo | null>(null);
  // 편집 기준 — 마지막으로 불러오거나 저장한 판과 글. 이미지를 올리고 지워도 바뀌지 않는다(판 번호는 글만 지킨다).
  const [base, setBase] = useState<{ version: number; text: string }>({ version: 0, text: '' });
  const [buf, setBuf] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [conflict, setConflict] = useState<{ message: string; mine: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [imgErr, setImgErr] = useState('');
  const [viewIndex, setViewIndex] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const dirty = load.kind === 'ok' && buf !== base.text;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const applyLoaded = useCallback((m: ScreenSharedMemo) => {
    setMemo(m);
    setBase({ version: m.memoVersion, text: m.text });
    setBuf(m.text);
  }, []);

  const settle = useCallback((r: Awaited<ReturnType<typeof fetchSharedMemoApi>>) => {
    if (!r.ok) { setLoad({ kind: 'error', message: r.error }); return; }
    applyLoaded(r.data.memo);
    setLoad({ kind: 'ok' });
  }, [applyLoaded]);
  // 패널을 열 때 한 번(작업이 바뀌면 key로 다시 마운트된다). 처음 상태가 이미 '불러오는 중'이라 결과만 반영한다.
  useEffect(() => {
    let alive = true;
    void fetchSharedMemoApi(campaignId, taskId).then((r) => { if (alive) settle(r); });
    return () => { alive = false; };
  }, [campaignId, taskId, settle]);
  async function reload() {
    setLoad({ kind: 'loading' });
    settle(await fetchSharedMemoApi(campaignId, taskId));
  }

  async function save() {
    if (saving || !dirty) return;
    setSaving(true); setNote(null);
    try {
      const r = await saveSharedMemoApi(campaignId, taskId, { baseMemoVersion: base.version, text: buf });
      if (r.ok) {
        applyLoaded(r.data.memo);
        setConflict(null);
        setNote({ tone: 'ok', text: '저장했어요 — 정산팀 화면에도 같은 내용이 보여요' });
        return;
      }
      const body = r.body as { code?: string; memo?: ScreenSharedMemo } | undefined;
      if (r.status === 409 && body?.code === 'memo-version-conflict' && body.memo) {
        const mine = buf;
        applyLoaded(body.memo);
        setConflict({ message: conflictMessage(body.memo), mine });
        setCopied(false);
        return;
      }
      setNote({ tone: 'err', text: `${r.error} — 쓴 글은 그대로 있어요` });
    } finally {
      setSaving(false);
    }
  }

  function refresh() {
    if (dirty && !window.confirm('저장하지 않은 공용 메모가 사라져요. 최신 내용을 불러올까요?')) return;
    setConflict(null); setNote(null);
    void reload();
  }

  async function copyMine() {
    if (!conflict) return;
    try { await navigator.clipboard.writeText(conflict.mine); setCopied(true); } catch { setCopied(false); }
  }

  // 이미지 응답의 메모로는 이미지 목록과 '마지막 수정'만 바꾼다 — 글·판은 편집 기준(base)을 그대로 둔다(쓰던 글을 덮지 않게)
  const applyImages = (m: ScreenSharedMemo) => setMemo((cur) => (cur ? { ...cur, images: m.images, updatedAt: m.updatedAt, updatedBy: m.updatedBy } : m));

  async function upload(files: File[]) {
    if (uploading || !memo) return;
    setImgErr('');
    setUploading(true);
    let count = memo.images.length;
    try {
      for (const file of files) {
        const err = sharedMemoFileError(file, count);
        if (err) { setImgErr(err); break; }
        const r = await uploadSharedMemoImageApi(campaignId, taskId, file);
        if (!r.ok) { setImgErr(r.error); break; }
        applyImages(r.data.memo);
        count = r.data.memo.images.length;
      }
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function removeImage(imageId: string) {
    if (!window.confirm('이 이미지를 지울까요?\n\n정산팀 화면에서도 사라져요.')) return;
    setImgErr('');
    const r = await deleteSharedMemoImageApi(campaignId, taskId, imageId);
    if (!r.ok) {
      setImgErr(r.error);
      // 이미 지워졌으면(404) 이미지 목록만 다시 받는다 — 전체를 다시 불러오면 쓰던 글이 묻지 않고 사라진다
      if (r.status === 404) { const again = await fetchSharedMemoApi(campaignId, taskId); if (again.ok) applyImages(again.data.memo); }
      return;
    }
    applyImages(r.data.memo);
  }

  const edited = memo ? lastEditedLine(memo) : null;
  const len = memoTextLength(buf);
  const images = memo?.images ?? [];
  const viewable = images.filter((i) => i.url);

  return (
    <PanelSection id="task-shared-memo" title="공용 메모(정산팀과 함께)">
      {/* 행동 전 기대(UX 원칙 2) — 무엇이 어디에 보이는지 한 줄 */}
      <p className="mb-2 text-ui text-x-muted">
        정산팀 화면에도 그대로 보이고, 양쪽 누구나 고칠 수 있어요. [저장]을 눌러야 반영돼요.
      </p>
      {linkedVisit && (
        <p className="mb-2 rounded-md bg-amber-50 px-2.5 py-1.5 text-ui text-amber-800">
          이 게시물은 정산 요청이 따로 없어 정산팀에 보이지 않아요. 정산팀이 알아야 할 내용은 첫 게시물의 공용 메모에 써 주세요.
        </p>
      )}

      {load.kind === 'loading' && <p className="text-content text-x-muted">불러오는 중…</p>}
      {load.kind === 'error' && (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2">
          <span className="text-content text-red-700">공용 메모를 불러오지 못했어요 — 메모가 없는 것이 아니에요</span>
          <button type="button" onClick={() => void reload()} className={FILE_BTN_LIGHT}>다시 시도</button>
        </div>
      )}

      {load.kind === 'ok' && memo && (
        <>
          {conflict && (
            <div role="alert" className="mb-2.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5">
              <p className="text-content text-amber-900">{conflict.message}</p>
              <div className="mt-2 rounded border border-amber-200 bg-white px-2.5 py-2">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-x-secondary">내가 쓴 글(저장 안 됨)</span>
                  <span className="flex items-center gap-1.5">
                    {copied && <span role="status" className="text-caption text-x-muted">복사했어요</span>}
                    <button type="button" onClick={() => void copyMine()} className={FILE_BTN_LIGHT}>복사</button>
                    <button type="button" onClick={() => setConflict(null)} className={FILE_BTN_LIGHT}>닫기</button>
                  </span>
                </div>
                <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap font-sans text-content text-x-secondary">{conflict.mine || '(빈 글)'}</pre>
              </div>
            </div>
          )}

          {assigned ? (
            <>
              <textarea value={buf} maxLength={SHARED_MEMO_MAX_TEXT * 2} rows={4} aria-label="공용 메모"
                        onChange={(e) => { setBuf(e.target.value); setNote(null); }}
                        placeholder="정산팀과 함께 볼 내용을 적어요 — 예: 2건 중 1건째만 정산, 영수증은 아래 이미지"
                        className="block max-h-96 min-h-24 w-full resize-y rounded-md border border-x-border-strong bg-white px-2.5 py-2 text-content leading-relaxed outline-none [field-sizing:content] focus:border-x-blue" />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span className={`text-caption tabular-nums ${len > SHARED_MEMO_MAX_TEXT ? 'text-red-600' : 'text-x-muted'}`}>
                  {len.toLocaleString('ko-KR')} / {SHARED_MEMO_MAX_TEXT.toLocaleString('ko-KR')}자
                </span>
                <span className="flex items-center gap-2">
                  {dirty && !saving && <span className="text-caption text-amber-700">저장 안 됨</span>}
                  <button type="button" onClick={refresh} className={FILE_BTN_LIGHT} title="정산팀이 고친 최신 내용을 다시 불러와요">새로 고침</button>
                  <button type="button" onClick={() => void save()} disabled={!dirty || saving || len > SHARED_MEMO_MAX_TEXT}
                          className="h-8 rounded-full bg-x-blue px-3.5 text-ui font-semibold text-white hover:bg-x-blue-hover disabled:cursor-default disabled:opacity-50">
                    {saving ? '저장하는 중…' : '저장'}
                  </button>
                </span>
              </div>
            </>
          ) : (
            <>
              <p className="mb-1.5 text-ui text-x-secondary">{SHARED_MEMO_NOT_ASSIGNED_MESSAGE}</p>
              {memo.text && <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap font-sans text-content leading-relaxed text-x-secondary">{memo.text}</pre>}
            </>
          )}
          {note && <p role={note.tone === 'err' ? 'alert' : 'status'} className={`mt-1.5 text-ui ${note.tone === 'err' ? 'text-red-600' : 'text-x-muted'}`}>{note.text}</p>}
          <p className="mt-1.5 text-caption text-x-muted">{edited ?? '아직 아무도 쓰지 않았어요'}</p>

          {/* 이미지 — 최대 5장, PNG·JPG·WebP 2MB */}
          <div className="mt-3 border-t border-x-border pt-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-x-secondary">이미지 <span className="font-normal text-x-muted">{images.length} / {SHARED_MEMO_MAX_IMAGES}</span></span>
              {assigned && (
                <>
                  <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden"
                         onChange={(e) => { const fs = Array.from(e.target.files ?? []); if (fs.length) void upload(fs); }} />
                  <button type="button" onClick={() => inputRef.current?.click()} disabled={uploading || images.length >= SHARED_MEMO_MAX_IMAGES}
                          className={FILE_BTN_LIGHT} title="PNG·JPG·WebP, 장당 2MB까지">
                    {uploading ? '올리는 중…' : '이미지 올리기'}
                  </button>
                </>
              )}
            </div>
            {assigned && images.length === 0 && <p className="text-ui text-x-muted">영수증·캡처처럼 정산팀과 같이 볼 이미지를 올려요(PNG·JPG·WebP, 장당 2MB, 5장까지)</p>}
            {imgErr && <p role="alert" className="mb-1.5 text-ui text-red-600">{imgErr}</p>}
            {images.length > 0 && (
              <ul className="grid grid-cols-3 gap-2">
                {images.map((img) => (
                  <li key={img.id} className="min-w-0">
                    <div className="relative">
                      {img.url ? (
                        <button type="button" onClick={() => setViewIndex(viewable.findIndex((v) => v.id === img.id))}
                                className="block aspect-square w-full overflow-hidden rounded-md border border-x-border bg-x-surface" aria-label="이미지 크게 보기">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={img.url} alt="" className="h-full w-full object-cover" />
                        </button>
                      ) : (
                        <div className="flex aspect-square w-full items-center justify-center rounded-md border border-x-border bg-x-surface px-1 text-center text-caption text-x-muted">
                          이미지를 불러오지 못했어요
                        </div>
                      )}
                      {assigned && (
                        <button type="button" onClick={() => void removeImage(img.id)} aria-label="이미지 지우기"
                                className={`absolute right-1 top-1 bg-white/90 ${FILE_BTN_TRASH}`}>
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={TRASH_ICON_PATH} /></svg>
                        </button>
                      )}
                    </div>
                    <p className="mt-1 truncate text-caption text-x-muted" title={imageUploadedLine(img)}>{imageUploadedLine(img)}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {viewIndex !== null && viewIndex >= 0 && (
            <ImageLightbox urls={viewable.map((v) => v.url as string)} index={viewIndex} onIndexChange={setViewIndex} onClose={() => setViewIndex(null)} />
          )}
        </>
      )}
    </PanelSection>
  );
}
