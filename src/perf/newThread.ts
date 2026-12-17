// Timings of starting a thread from the New thread screen, for the Connection screen's speed log: from the tap on Send
// until the thread shows the person's message and the agent's first row. Each step is recorded once, as ms since the
// tap, with a `performance.measure` named `mousse:thread.new.<step>`, so the log tells the phone's part (the screen,
// the calls it makes) from the computer's (preparing the thread and starting the agent).

/** The steps of starting a thread, in the order they usually happen. */
export type NewThreadStep =
  /** The computer made the thread (`threads.create` answered). */
  | 'created'
  /** The model and access picked on the screen are set on the thread. */
  | 'settings'
  /** The thread's screen is open, showing the message on its way. */
  | 'opened'
  /** The computer took the first message (`orchestrator.send` answered). */
  | 'sent'
  /** The thread shows the computer's copy of the message. */
  | 'shown'
  /** The agent's first row: the reply has started. */
  | 'reply'

export interface NewThreadTrace {
  /** Set once the computer made the thread. */
  threadId?: string
  startedAtMs: number
  steps: Partial<Record<NewThreadStep, number>>
}

const MAX_TRACES = 10
const traces: NewThreadTrace[] = []
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
let marks = 0

/** Starts timing a new thread, at the tap on Send. The returned trace takes the thread's id once it is made. */
export function beginNewThread(): NewThreadTrace & { mark: string } {
  const trace = { startedAtMs: now(), steps: {}, mark: `mousse:thread.new.tap:${(marks += 1)}` }
  traces.push(trace)
  if (traces.length > MAX_TRACES) traces.shift()
  try {
    performance.mark(trace.mark)
  } catch {
    /* no perf API */
  }
  return trace
}

/** Records a step of `trace`, once. */
export function markNewThreadTrace(trace: NewThreadTrace & { mark?: string }, step: NewThreadStep): void {
  if (trace.steps[step] !== undefined) return
  trace.steps[step] = Math.round(now() - trace.startedAtMs)
  if (!trace.mark) return
  try {
    performance.measure(`mousse:thread.new.${step}`, trace.mark)
  } catch {
    /* no perf API, or the tap mark was cleared */
  }
}

/** Records a step of the thread's start, once; a thread not started from this screen is ignored. */
export function markNewThread(threadId: string, step: NewThreadStep): void {
  for (let i = traces.length - 1; i >= 0; i--) {
    if (traces[i]!.threadId === threadId) {
      markNewThreadTrace(traces[i]!, step)
      return
    }
  }
}

/** One line per start, for the speed log: `js thread.new <id> created=180ms sent=420ms shown=450ms reply=9000ms`. */
export function newThreadReport(): string[] {
  return traces.map((trace) => {
    const steps = Object.entries(trace.steps)
      .sort((a, b) => (a[1] ?? 0) - (b[1] ?? 0))
      .map(([name, ms]) => `${name}=${ms}ms`)
      .join(' ')
    return `js thread.new ${trace.threadId ? trace.threadId.slice(0, 12) : '(not made)'} ${steps}`.trim()
  })
}

/** For tests. */
export function resetNewThreadTraces(): void {
  traces.length = 0
}
