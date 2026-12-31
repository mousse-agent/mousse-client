// Timings of opening a Groups channel chat or Group info, step by step, for the Connection screen's speed log, as
// `threadOpen.ts` does for threads. Each open starts when its screen mounts and records each step once, as ms since
// then. Only a short id is shown, never a name or message text: the log may be shared.

/** What was opened: a channel's chat (keyed by its channel) or a Group's page (keyed by its Group). */
export type GroupsOpenKind = 'chat' | 'info'

/**
 * - `saved`: saved details or saved messages first drawn.
 * - `details`: the live Group (and channel) details answered.
 * - `messages`: the chat's first live page taken.
 * - `watch`: the live watch asked for.
 */
export type GroupsOpenStep = 'saved' | 'details' | 'messages' | 'watch'

interface GroupsOpenTrace {
  kind: GroupsOpenKind
  id: string
  startedAtMs: number
  steps: Partial<Record<GroupsOpenStep, number>>
}

const MAX_TRACES = 10
const traces: GroupsOpenTrace[] = []
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** Starts timing an open, when its screen mounts. */
export function beginGroupsOpen(kind: GroupsOpenKind, id: string): void {
  traces.push({ kind, id, startedAtMs: now(), steps: {} })
  if (traces.length > MAX_TRACES) traces.shift()
}

/** Records a step of the latest open of `id`, once; a step with no open of it is ignored. */
export function markGroupsOpen(kind: GroupsOpenKind, id: string, step: GroupsOpenStep): void {
  let trace: GroupsOpenTrace | undefined
  for (let i = traces.length - 1; i >= 0 && !trace; i--) if (traces[i].kind === kind && traces[i].id === id) trace = traces[i]
  if (!trace || trace.steps[step] !== undefined) return
  trace.steps[step] = Math.round(now() - trace.startedAtMs)
}

/** One line per open, for the speed log: `js groups.chat <id> saved=4ms details=820ms messages=1310ms watch=1312ms`. */
export function groupsOpenReport(): string[] {
  return traces.map((trace) => {
    const steps = Object.entries(trace.steps)
      .sort((a, b) => (a[1] ?? 0) - (b[1] ?? 0))
      .map(([name, ms]) => `${name}=${ms}ms`)
      .join(' ')
    return `js groups.${trace.kind} ${trace.id.slice(0, 8)} ${steps}`.trim()
  })
}

/** For tests. */
export function resetGroupsOpenTraces(): void {
  traces.length = 0
}
