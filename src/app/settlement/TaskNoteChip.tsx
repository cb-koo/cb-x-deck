// 작업 메모 한 칸(koo 12-21) — 정산 처리자가 행을 펼치기 전에 "이 작업엔 사정이 있다"를 보게(예: 2건 중 1건째만 정산).
// 행은 한 줄 그대로(koo 표 선호) — 앞부분만 잘라 보이고, 전체는 마우스를 올리거나 행을 펼치면 보인다.
// 우리 화면에만: 작업 메모는 정산팀 내보내기(toExternalItem)에 들어가지 않는다.
export function TaskNoteChip({ note }: { note: string }) {
  if (!note) return null;
  return (
    <span title={`작업 메모 (우리 화면에만 보여요)\n${note}`}
          className="ml-2 inline-flex max-w-[16rem] items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 align-middle text-ui font-normal text-amber-800">
      <span className="shrink-0 font-semibold">메모</span>
      <span className="truncate">{note}</span>
    </span>
  );
}

// 펼침 맨 위 — 작업 메모 전체. 정산팀에 안 간다는 걸 같이 적는다(요청 '메모'와 헷갈리지 않게)
export function TaskNoteBlock({ note }: { note: string }) {
  if (!note) return null;
  return (
    <section className="rounded-xl border border-amber-200 bg-amber-50 px-[22px] py-3.5 text-amber-900">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2 text-ui">
        <span className="font-semibold">작업 메모</span>
        <span className="text-amber-700">우리 화면에만 보여요 · 정산팀에는 안 가요</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.55]">{note}</p>
    </section>
  );
}
