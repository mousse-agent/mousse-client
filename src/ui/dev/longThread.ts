// A long demo thread for the fake connection: hundreds of turns of work, with long command output, edits and code in
// the replies, and more turns still on the computer, read a page at a time as the reader scrolls up. For checking how
// the phone opens, scrolls and draws a long thread: ?signedIn&screen=thread:node-studio:t-long
import type { ChatItem } from '../../connection/types'
import { REPLY_DEMO_QUOTED_TURN, replyDemoOn, replyDemoThreadPlan } from './replyDemo'

export const LONG_THREAD_ID = 't-long'
/** Turns the thread has in all, and how many of the newest the opening snapshot carries. */
export const LONG_THREAD_TURNS = 600
export const LONG_THREAD_SNAPSHOT_TURNS = 300
/** Turns in each older page read from the computer. */
export const LONG_THREAD_PAGE_TURNS = 50
/** Messages in an older page read with no `limit`, as a computer sends by default. */
export const LONG_THREAD_PAGE_MESSAGES = 100
/** The turn the newest message quotes, near the start of the thread (thousands of messages back). */
const QUOTED_TURN = 1

const WORDS = 'the relay socket closes after a sleep and the backoff starts again from its first step so the phone reconnects at once while the session keeps its queue and the reader sees no gap in the reply'.split(' ')

function sentence(seed: number, length: number): string {
  const words = Array.from({ length }, (_, index) => WORDS[(seed * 7 + index * 3) % WORDS.length]!)
  return `${words.join(' ')}.`.replace(/^./, (first) => first.toUpperCase())
}

function paragraph(seed: number, sentences: number): string {
  return Array.from({ length: sentences }, (_, index) => sentence(seed + index, 9 + ((seed + index) % 8))).join(' ')
}

function lines(seed: number, count: number, prefix: string): string {
  return Array.from({ length: count }, (_, index) => `${prefix}${String(index + 1).padStart(4)} ${sentence(seed + index, 6 + (index % 5))}`).join('\n')
}

/** The items of turn `turn` (0 is the oldest), at `at` ms. */
function turnItems(turn: number, at: number): ChatItem[] {
  const id = (name: string) => `long-${turn}-${name}`
  const time = (offset: number) => at + offset * 1000
  const items: ChatItem[] = [
    { id: id('u'), role: 'user', kind: 'message', text: `Step ${turn}: ${paragraph(turn, 1 + (turn % 3))}`, createdAt: time(0), status: 'done' },
    { id: id('th'), role: 'assistant', kind: 'thinking', text: `**Looking at step ${turn}**\n\n${paragraph(turn + 1, 2)}`, createdAt: time(1), status: 'done' },
    // Thoughts often come in parts, which the phone shows as one.
    ...(turn % 3 === 1 ? [{ id: id('th2'), role: 'assistant' as const, kind: 'thinking' as const, text: paragraph(turn + 4, 2), createdAt: time(1.5), status: 'done' as const }] : []),
    {
      id: id('grep'), role: 'tool', kind: 'tool', text: '', createdAt: time(2), status: 'done', toolName: 'Grep',
      tool: { name: 'Grep', title: 'Grep', summary: '', details: [], input: { pattern: `step${turn}` }, output: lines(turn, 15, 'src/net/relay.ts:') },
    },
    {
      id: id('read'), role: 'tool', kind: 'tool', text: '', createdAt: time(3), status: 'done', toolName: 'Read',
      tool: { name: 'Read', title: 'Read', summary: '', details: [], input: { file_path: `/home/ada/code/mousse/src/net/part${turn % 40}.ts` } },
    },
  ]
  // Every third turn runs the tests, with long output; every other turn edits a file.
  if (turn % 3 === 0) {
    items.push({
      id: id('bash'), role: 'tool', kind: 'tool', text: '', createdAt: time(4), status: 'done', toolName: 'Bash',
      tool: { name: 'Bash', title: 'Run', summary: '', details: [], input: { command: 'npm test -- tests/net' }, output: { stdout: lines(turn, 120, ' ✓ '), exitCode: 0, durationMs: 8400 } },
    })
  }
  if (turn % 2 === 0) {
    items.push({
      id: id('edit'), role: 'tool', kind: 'tool', text: '', createdAt: time(5), status: 'done', toolName: 'Edit',
      tool: {
        name: 'Edit', title: 'Edit', summary: '', details: [],
        input: { file_path: `/home/ada/code/mousse/src/net/part${turn % 40}.ts`, old_string: lines(turn, 12, '  // '), new_string: lines(turn + 1, 14, '  // ') },
      },
    })
  }
  // Now and then a reply points at another thread, to go there and come back.
  // The newest message quotes a reply from the start of the thread, to tap and jump far back.
  if (turn === LONG_THREAD_TURNS - 1) items[0] = { ...items[0]!, text: `"${LONG_THREAD_QUOTE.text}"\n\nIs this still true after the last change?` }
  const link = turn % 20 === 19 ? ' The same fix went into [the relay thread](mousse://thread/t-relay).' : ''
  const code = turn % 4 === 0 ? `\n\n\`\`\`ts\n${lines(turn, 30, '// ')}\n\`\`\`` : ''
  const reply = `${paragraph(turn + 2, 3)}${link}\n\n- ${sentence(turn, 8)}\n- ${sentence(turn + 1, 10)}\n- ${sentence(turn + 2, 7)}${code}\n\n${paragraph(turn + 3, 2)}`
  items.push({
    id: id('a'), role: 'assistant', kind: 'message', createdAt: time(6), status: 'done',
    // `?replies`: the reply the demo replies quote opens with a plan (replyDemo.ts).
    text: turn === REPLY_DEMO_QUOTED_TURN && replyDemoOn() ? replyDemoThreadPlan(reply) : reply,
  })
  return items
}

/** Turns `from` up to `to` (not included), oldest first, ending `base` ms. */
export function longThreadItems(base: number, from: number, to: number): ChatItem[] {
  const items: ChatItem[] = []
  for (let turn = from; turn < to; turn += 1) items.push(...turnItems(turn, base - (LONG_THREAD_TURNS - turn) * 120_000))
  return items
}

/** The quote the newest message replied to, and the message it came from. */
export const LONG_THREAD_QUOTE = { text: sentence(QUOTED_TURN + 2, 9 + ((QUOTED_TURN + 2) % 8)), sourceId: `long-${QUOTED_TURN}-a` }

/** How many messages each turn has, to read pages by message count. */
export function longTurnSize(turn: number): number {
  return turnItems(turn, 0).length
}
