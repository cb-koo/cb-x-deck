'use client';
import { useState } from 'react';
import { GUIDE_MESSAGE_MAX } from '@/lib/campaignTaskInput';
import { PanelSection } from './PanelSection';

// 안내 메시지(092, koo 12-16) — 이 작업의 인플에게 DM으로 보낼 요청문을 적어 두고 [복사]로 꺼낸다.
// 덱은 보내지 않는다(복사해서 X 대화창에 붙인다). 자리 표시 치환·보냄 표시는 없다(koo 결정).
// 저장은 메모 칸과 같다: 칸을 벗어날 때 값이 바뀌었으면 저장. 줄바꿈이 많은 글이라 Enter는 줄바꿈이다.
// 길이 상한은 입력 자체가 막는다(maxLength) — 서버도 같은 상한으로 거절한다.
// 취소된 작업은 서버가 메모 말고는 고치지 못하게 하므로 읽기 전용(복사는 된다).
export function GuideMessageSection({ value, readOnly, onSave }: {
  value: string; readOnly: boolean; onSave: (next: string) => void;
}) {
  const [buf, setBuf] = useState(value);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');
  const text = buf.trim();

  async function copy() {
    try { await navigator.clipboard.writeText(text); setCopied('done'); }
    catch { setCopied('failed'); }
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
                  onBlur={() => { if (buf.trim() !== value) onSave(buf.trim()); }}
                  placeholder="인플에게 보낼 DM을 적어 두고 복사해 보내요"
                  className="block max-h-96 min-h-24 w-full resize-y rounded-md border border-x-border-strong bg-white px-2.5 py-2 text-content leading-relaxed outline-none [field-sizing:content] focus:border-x-blue" />
      )}
    </PanelSection>
  );
}
