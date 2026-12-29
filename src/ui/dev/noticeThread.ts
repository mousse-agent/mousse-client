// A demo thread where an agent hears back from its subagents, for the fake connection: a turn, then subagent results
// one after another, some with a short reply from the agent and some with none, as a lead agent's thread reads after a
// round of delegations. Each round of results woke the thread, so what follows it is a run of its own. For checking how
// notices and the answers between them sit in a turn: ?signedIn&screen=thread:node-studio:t-notices
import type { ChatItem } from '../../connection/types'
import type { SubagentNoticeItem } from '../../connection/mousseNotices'

export const NOTICE_THREAD_ID = 't-notices'

/** A subagent result as Mousse writes it: the structured item, and the text the agent reads with its quoted result. */
function result(id: string, at: number, results: Array<{ title: string; thread: string; text: string; status?: string; partial?: boolean }>): ChatItem {
  const items: SubagentNoticeItem[] = results.map((entry) => ({
    delegationId: `delegation:${id}-${entry.thread}`,
    childThreadId: entry.thread,
    title: entry.title,
    runStatus: entry.status ?? 'completed',
    fullyShown: !entry.partial,
  }))
  const text = results
    .map(
      (entry) =>
        `<mousse_notice kind="subagent_result" ref="delegation:${id}-${entry.thread}">\nSubagent "${entry.title}" (thread ${entry.thread}) ${entry.status === 'interrupted' ? 'ended its task (interrupted)' : 'finished its task'}.\n\n<quoted from="subagent result">\n${entry.text}\n</quoted>\n</mousse_notice>`,
    )
    .join('\n\n')
  return { id, role: 'user', kind: 'message', text, createdAt: at, status: 'done', notice: { subagent: items } }
}

export function noticeThreadItems(base: number): ChatItem[] {
  const t = (minutes: number) => base - minutes * 60_000
  const reply = (id: string, at: number, text: string): ChatItem => ({ id, role: 'assistant', kind: 'message', text, createdAt: t(at), status: 'done' })
  const mousseCall = (id: string, at: number, tool: string, input: Record<string, unknown>): ChatItem => ({
    id,
    role: 'tool',
    kind: 'tool',
    text: '',
    createdAt: t(at),
    status: 'done',
    toolName: `mcp__mousse__${tool}`,
    tool: { name: 'Mcp', rawName: tool, server: 'mousse', title: tool, summary: '', details: [], input },
  })
  /** The items of the runs, one after another: the first is the prompt's, each later one what a result woke. */
  const runs = (...items: ChatItem[][]): ChatItem[] => items.flatMap((run, index) => run.map((item) => ({ ...item, turnId: `n-run-${index + 1}` })))
  return runs([
    { id: 'n-u1', role: 'user', kind: 'message', text: 'Fix the scroll jump, the speech model and the Actions panel. Use a helper for each and tell me when they land.', createdAt: t(60), status: 'done' },
    mousseCall('n-c1', 59.5, 'thread_create', { kind: 'subagent', title: 'Scroll fixer', message: 'Fix the scroll jump.' }),
    mousseCall('n-c2', 59.4, 'thread_create', { kind: 'subagent', title: 'Speech model fixer', message: 'Use the computer’s speech model.' }),
    mousseCall('n-c3', 59.3, 'thread_create', { kind: 'subagent', title: 'Actions reviewer', message: 'Review the Actions panel.' }),
    reply('n-a1', 59, 'Three helpers are on it: the scroll jump, the speech model and a review of the Actions panel. I’ll report as each one finishes.'),
  ], [
    result('n-r1', t(40), [{ title: 'Actions reviewer', thread: 't-actions', partial: true, text: 'The panel opens, but **Run again** stays disabled after a failed run, and the list loses its place on refresh.' }]),
    mousseCall('n-c4', 39.5, 'thread_read', { thread: 't-actions', view: 'recent' }),
    reply('n-a2', 39, '**The Actions review is back.** Two problems: Run again stays off after a failure, and the list jumps on refresh. I’ve sent both to the panel’s helper.'),
  ], [
    result('n-r2', t(30), [{ title: 'Speech model fixer', thread: 't-speech', text: 'Dictation and voice chat now use the computer’s model. PR #63 is open and the suite passes.' }]),
    reply('n-a3', 29.5, '**Speech uses your computer’s model now** (PR #63). It merges when its checks pass.'),
  ], [
    result('n-r3', t(20), [{ title: 'Scroll fixer', thread: 't-scroll', text: 'The chat follows the end only while the reader is there. PR #62.' }]),
    result('n-r4', t(18), [
      { title: 'Actions panel builder', thread: 't-builder', status: 'interrupted', text: 'interrupted by daemon_restart' },
      { title: 'Subagent logo builder', thread: 't-logos', status: 'interrupted', text: 'interrupted by daemon_restart' },
    ]),
    mousseCall('n-c5', 17.5, 'thread_send', { subagent: 'Actions panel builder', message: 'Pick up where you left off.' }),
    reply('n-a4', 17, '**Scrolling is fixed** (PR #62). A restart interrupted two helpers; I’ve restarted both from where they left off.'),
  ])
}
