// How long a turn worked: its time less what it spent waiting on the person. After the desktop's
// utils/assistant-blocks.ts (`activeMs`, `turnWaitSpans`).

/** Time the agent waited on the person (an approval, a question, a secret); without `to`, it still waits. */
export interface WaitSpan {
  from: number
  to?: number
}

/** The time from `from` to `to` less the time in `waits`; overlapping waits count once. */
export function activeMs(from: number, to: number, waits: readonly WaitSpan[]): number {
  let waited = 0
  let reach = from
  for (const wait of [...waits].sort((a, b) => a.from - b.from)) {
    const start = Math.max(wait.from, reach)
    const end = Math.min(wait.to ?? to, to)
    if (end <= start) continue
    waited += end - start
    reach = end
  }
  return Math.max(0, to - from - waited)
}
