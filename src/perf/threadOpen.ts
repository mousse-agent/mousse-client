// Timings of opening a thread, step by step, for the Connection screen's speed log. Each open starts
// at the tap (`beginThreadOpen`) and records each step once, as ms since the tap, with a
// `performance.measure` named `mousse:thread.<step>` so a profiler shows the same marks.

/** The steps of opening a thread, in the order they usually happen. */
export type ThreadOpenStep =
  | 'route'
  | 'session'
  | 'saved'
  | 'open'
  | 'firstRecord'
  | 'caughtUp'
  | 'paint'
  | 'settled'

export interface ThreadOpenTrace {
  threadId: string
  startedAtMs: number
  /** Where the first drawn contents came from. */
  source?: 'memory' | 'saved' | 'computer'
  steps: Partial<Record<ThreadOpenStep, number>>
}

const MAX_TRACES = 10
const traces: ThreadOpenTrace[] = []
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** Starts timing an open of the thread, at the tap. */
export function beginThreadOpen(threadId: string): void {
  traces.push({ threadId, startedAtMs: now(), steps: {} })
  if (traces.length > MAX_TRACES) traces.shift()
  try {
    performance.mark(`mousse:thread.tap:${threadId}`)
  } catch {
    /* no perf API */
  }
}

/** Records a step of the thread's latest open, once; a step with no open in progress is ignored. */
export function markThreadOpen(threadId: string, step: ThreadOpenStep, source?: ThreadOpenTrace['source']): void {
  const trace = latest(threadId)
  if (!trace || trace.steps[step] !== undefined) return
  trace.steps[step] = Math.round(now() - trace.startedAtMs)
  if (source && !trace.source) trace.source = source
  try {
    performance.measure(`mousse:thread.${step}`, `mousse:thread.tap:${threadId}`)
  } catch {
    /* no perf API, or the tap mark was cleared */
  }
}

function latest(threadId: string): ThreadOpenTrace | undefined {
  for (let i = traces.length - 1; i >= 0; i--) if (traces[i].threadId === threadId) return traces[i]
  return undefined
}

export function threadOpenTraces(): ThreadOpenTrace[] {
  return traces.map((trace) => ({ ...trace, steps: { ...trace.steps } }))
}

/** One line per open, for the speed log: `thread.open <id> saved route=3ms saved=9ms ...`. */
export function threadOpenReport(): string[] {
  return traces.map((trace) => {
    const steps = Object.entries(trace.steps)
      .sort((a, b) => (a[1] ?? 0) - (b[1] ?? 0))
      .map(([name, ms]) => `${name}=${ms}ms`)
      .join(' ')
    return `js thread.open ${trace.threadId.slice(0, 12)}${trace.source ? ` ${trace.source}` : ''} ${steps}`.trim()
  })
}

/** For tests. */
export function resetThreadOpenTraces(): void {
  traces.length = 0
}
