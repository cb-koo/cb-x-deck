'use client';
import { useRef, useState } from 'react';
import { GUIDE_MESSAGE_MAX } from '@/lib/campaignTaskInput';
import { guideMessageKoState, type GuideMessageKo } from '@/lib/guideMessage';
import { PanelSection } from './PanelSection';

type TranslateResult = { ok: true; text: string; source: string } | { ok: false; error: string };

// 안내 메시지(092, koo 12-16) — 이 작업의 인플에게 DM으로 보낼 요청문을 적어 두고 [복사]로 꺼낸다.
// 덱은 보내지 않는다(복사해서 X 대화창에 붙인다). 자리 표시 치환·보냄 표시는 없다(koo 결정).
// 저장은 메모 칸과 같다: 칸을 벗어날 때 값이 바뀌었으면 저장. 줄바꿈이 많은 글이라 Enter는 줄바꿈이다.
// 길이 상한은 입력 자체가 막는다(maxLength) — 서버도 같은 상한으로 거절한다.
// 취소된 작업은 서버가 메모 말고는 고치지 못하게 하므로 읽기 전용(복사·번역 보기는 된다).
// 하단 [한국어로 보기](093) — 저장된 글을 서버가 번역하고 작업에 저장한다. 비용이 드는 호출이라 누를 때만(UX 원칙 6).
// 최신 번역이 저장돼 있으면 바로 펼친다. 펼친 뒤 글을 고치면 '글이 바뀌었어요 [다시 번역]'.
export function GuideMessageSection({ value, ko, readOnly, onSave, onTranslate }: {
  value: string; ko: GuideMessageKo | null; readOnly: boolean;
  onSave: (next: string) => Promise<boolean>;
  onTranslate: () => Promise<TranslateResult>;
}) {
  const [buf, setBuf] = useState(value);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const [koOpen, setKoOpen] = useState(false);
  const [koBusy, setKoBusy] = useState(false), [koError, setKoError] = useState('');
  const [koLocal, setKoLocal] = useState<GuideMessageKo | null>(ko);
  const saving = useRef<Promise<boolean> | null>(null);
  const text = buf.trim();
  const koNow = koLocal ?? ko;
  const koState = guideMessageKoState(value, koNow);

  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied('done'); }
    catch { setCopied('failed'); }
  }
  function save(): Promise<boolean> | null {
    if (readOnly || text === value) return null;
    saving.current = onSave(text);
    return saving.current;
  }
  // 번역은 저장된 글 기준 — 고치는 중이면 먼저 저장(칸을 벗어나며 시작된 저장이 있으면 그것을 기다린다)
  async function translate() {
    setKoError(''); setKoBusy(true);
    try {
      const pending = save() ?? saving.current;
      if (pending && !(await pending)) { setKoError('글을 저장하지 못해 번역하지 않았어요.'); return; }
      const r = await onTranslate();
      if (!r.ok) { setKoError(r.error); return; }
      setKoLocal({ source: r.source, text: r.text });
    } finally { setKoBusy(false); }
  }
  async function toggleKo() {
    if (koOpen) { setKoOpen(false); return; }
    setKoOpen(true);
    if (text !== value || koState !== 'fresh') await translate();
  }

  const copyButton = (
    <div className="flex items-center gap-2">
      {copied === 'done' && <span role="status" className="text-caption text-x-muted">복사했어요</span>}
      {copied === 'failed' && <span role="alert" className="text-caption text-red-600">복사하지 못했어요</span>}
      <button type="button" onClick={() => void copy()} disabled={!text}
              className="rounded-full border border-x-border-strong px-3 py-1 text-ui font-semibold text-x-text transition-colors hover:bg-x-hover disabled:cursor-default disabled:text-x-muted disabled:hover:bg-transparent">
        복사
      </button>
    </div>
  );

  return (
    <PanelSection id="task-message" title="안내 메시지" aside={copyButton}>
      {readOnly ? (
        text
          ? <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap font-sans text-content leading-relaxed text-x-secondary">{text}</pre>
          : <p className="text-content text-x-muted">적어 둔 메시지 없음</p>
      ) : (
        <textarea value={buf} maxLength={GUIDE_MESSAGE_MAX} rows={4} aria-label="안내 메시지"
                  onChange={(e) => { setBuf(e.target.value); setCopied('idle'); }}
                  onBlur={() => { void save(); }}
                  placeholder="인플에게 보낼 DM을 적어 두고 복사해 보내요"
                  className="block max-h-96 min-h-24 w-full resize-y rounded-md border border-x-border-strong bg-white px-2.5 py-2 text-content leading-relaxed outline-none [field-sizing:content] focus:border-x-blue" />
      )}
      {text && (
        <div className="mt-2.5">
          <button type="button" onClick={() => void toggleKo()} aria-expanded={koOpen} disabled={koBusy}
                  className="text-ui font-semibold text-x-blue-text hover:underline disabled:cursor-default disabled:text-x-muted disabled:no-underline">
            {koOpen ? '한국어 번역 접기' : '한국어로 보기'}
          </button>
          {koOpen && (
            <div className="mt-2 rounded-md bg-x-surface px-3 py-2.5">
              {koBusy ? <p className="text-content text-x-muted">번역하는 중…</p>
                : koError ? <p role="alert" className="text-content text-red-600">{koError}</p>
                : koNow && (
                  <>
                    <div className="mb-1.5 flex items-center gap-2">
                      <span className="text-[11px] font-bold text-x-blue-text" title="AI 자동 번역이에요. 원문을 함께 확인하세요">AI 번역</span>
                      {(text !== value || guideMessageKoState(value, koNow) === 'stale') && (
                        <>
                          <span className="text-caption text-amber-700">글이 바뀌었어요</span>
                          <button type="button" onClick={() => void translate()} className="text-caption font-semibold text-x-blue-text hover:underline">다시 번역</button>
                        </>
                      )}
                    </div>
                    <pre className="max-h-96 overflow-y-auto whitespace-pre-wrap font-sans text-content leading-relaxed text-x-secondary">{koNow.text}</pre>
                  </>
                )}
            </div>
          )}
        </div>
      )}
    </PanelSection>
  );
}
