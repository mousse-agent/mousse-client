// What a bot did for a reply, for the demo build (`VITE_FAKE_CONNECTION=1`), behind `?stepsDemo`: the end of Pip's chat
// has a reply with steps of each kind, a quote of a message with Markdown, settings the bot changed, and a background
// command that ended. `?stepsDemo=80` puts that many earlier replies with steps above them, to measure a long chat.
// Made-up words only.
//   ?signedIn&stepsDemo&screen=bot:node-studio:bot-inbox
import type { BotChatMessage } from '../../connection/bots'
import type { ChatItem, TurnPhase, TurnStep } from '../../connection/types'

/** How many earlier replies with steps the chat has; undefined when the demo is off. */
export function stepsDemoCount(): number | undefined {
  const value = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('stepsDemo')
  return value === null ? undefined : Math.min(500, Number.parseInt(value, 10) || 0)
}

const PLAN = `**1. Take the early bus.** [Timetable](https://example.com/lake-bus): 8:10 from the square, back at 17:40.

**2. Pack for wind.** It is 14° by the water, and the path along the north side is open again.`

/** `messages` with `count` replies with steps, then the ones to look at. */
export function stepsDemoBotChat(messages: readonly BotChatMessage[], count: number, minutesAgo: (minutes: number) => string): BotChatMessage[] {
  const added: Array<Omit<BotChatMessage, 'seq'>> = []
  for (let n = 0; n < count; n++) {
    const at = 60 * 11 - n
    added.push(
      { id: `sd-q${n}`, at: minutesAgo(at), author: 'owner', kind: 'text', text: `And lake number ${n + 1}?`, chips: [] },
      { id: `sd-a${n}`, at: minutesAgo(at), author: 'bot', kind: 'text', workedMs: 4000 + n * 1000, text: `Lake ${n + 1} has a bus every hour, and the café there is open until six.`, chips: [{ icon: 'web', text: 'searched the web', highlight: `lake ${n + 1} bus` }, { icon: 'read', text: 'read', highlight: 'trips.md' }] },
    )
  }
  added.push(
    { id: 'sd-1', at: minutesAgo(9), author: 'owner', kind: 'text', text: 'How do I get to the lake on Saturday, and what should I pack?', chips: [] },
    {
      id: 'sd-2', at: minutesAgo(8), author: 'bot', kind: 'text', workedMs: 13_000, text: PLAN,
      chips: [
        { icon: 'read', text: 'read', highlight: 'trips.md' },
        { icon: 'web', text: 'searched the web', highlight: 'lake bus times Saturday' },
        { icon: 'web', text: 'read a page', highlight: 'example.com' },
        { icon: 'think', text: 'started', highlight: 'Packing list', thread: 't-redesign', said: 'Make a short packing list for a windy day by a lake, 14° and no rain.' },
        { icon: 'memory', text: 'remembered', highlight: 'you like the early bus' },
      ],
    },
    { id: 'sd-3', at: minutesAgo(6), author: 'owner', kind: 'text', text: 'Good. Make your texts bigger and copy my lake photos over while I pack.', chips: [] },
    {
      id: 'sd-4', at: minutesAgo(6), author: 'bot', kind: 'notice', systemLine: true, chips: [],
      text: 'Text size: 14 → 16\nFollow the system theme: On → Off',
      cards: [{ type: 'settings', undo: true, changes: [{ name: 'Text size', from: '14', to: '16' }, { name: 'Follow the system theme', from: 'On', to: 'Off' }] }],
    },
    { id: 'sd-5', at: minutesAgo(5), author: 'bot', kind: 'text', workedMs: 4000, text: 'The text is bigger now. The photos are on their way, and I’ll tell you when they are all there.', chips: [{ icon: 'edit', text: 'changed', highlight: 'two settings' }], cards: [{ type: 'watcher', watcherId: 'w-photos', title: 'Copy the lake photos', command: 'rsync -a --stats camera/lake/ photos/lake/', started: true }] },
    { id: 'sd-5q', at: minutesAgo(4), author: 'owner', kind: 'text', text: 'Is there a later bus back?', chips: [], replyTo: { id: 'sd-2', author: 'bot', text: `${PLAN.replace(/\s+/g, ' ').slice(0, 159)}…` } },
    { id: 'sd-5a', at: minutesAgo(4), author: 'bot', kind: 'text', workedMs: 2000, text: 'Yes, one at 19:10. It stops at the station too.', chips: [{ icon: 'web', text: 'read a page', highlight: 'example.com' }] },
    {
      id: 'sd-6', at: minutesAgo(2), author: 'bot', kind: 'text', workedMs: 3000, text: 'All 214 lake photos are copied.', chips: [],
      cards: [{ type: 'watcher', watcherId: 'w-photos', title: 'Copy the lake photos', command: 'rsync -a --stats camera/lake/ photos/lake/', result: { status: 'done', tail: 'Number of files: 214\nTotal file size: 1.9G bytes\nCopied in 2m 41s' } }],
    },
  )
  const kept = messages.filter((message) => message.at < added[0]!.at)
  return [...kept, ...added].map((message, index) => ({ ...message, seq: index + 1 }))
}

/** One moment of a made-up turn: what its items and its state are from `at` (ms) on. */
export interface LiveMoment { at: number; phase: TurnPhase; step?: TurnStep; change?(list: ChatItem[]): void }

/**
 * With `?stepsDemo`, a message sent in a thread is worked on for some seconds before the answer comes: the model changed,
 * a thought, fast commands side by side, one that fails, a failed request tried again, and a wait for a build.
 *   ?signedIn&stepsDemo&screen=thread:node-studio:t-redesign
 */
export function liveStepsDemo(turnId: string, now: number): LiveMoment[] | undefined {
  if (stepsDemoCount() === undefined) return undefined
  const item = (id: string, over: Partial<ChatItem>): ChatItem => ({ id: `${turnId}-${id}`, role: 'assistant', text: '', createdAt: now + 2, status: 'streaming', turnId, ...over })
  const call = (id: string, name: string, input: Record<string, unknown>) => (list: ChatItem[]) => {
    list.push(item(id, { role: 'tool', kind: 'tool', tool: { name, title: name, summary: '', details: [], input }, createdAt: Date.now() }))
  }
  const end = (id: string, output?: string) => (list: ChatItem[]) => {
    const found = list.find((entry) => entry.id === `${turnId}-${id}`)
    if (!found) return
    found.status = 'done'
    if (found.tool) found.tool = { ...found.tool, output: output ?? 'ok' }
  }
  const think = (id: string, text: string) => (list: ChatItem[]) => {
    const found = list.find((entry) => entry.id === `${turnId}-${id}`)
    if (found) found.text = text
    else list.push(item(id, { kind: 'thinking', text, createdAt: Date.now() }))
  }
  const say = (id: string, text: string) => (list: ChatItem[]) => { list.push(item(id, { kind: 'message', text, status: 'done', createdAt: Date.now() })) }
  const and = (...changes: Array<(list: ChatItem[]) => void>) => (list: ChatItem[]) => changes.forEach((change) => change(list))
  const headline = '**Finding what moved in the header**\n\nThe title stands two pixels lower than the icons beside it.'
  return [
    { at: 0, phase: 'queued', change: (list) => { list.push(item('switch', { role: 'system', kind: 'handoff', status: 'done', handoff: { status: 'Model changed', from: 'Claude Opus 5.6 · High', to: 'Claude Haiku 5.5' } })) } },
    { at: 900, phase: 'thinking', step: { kind: 'waiting' } },
    { at: 2400, phase: 'thinking', change: think('t1', headline.slice(0, 60)) },
    { at: 2900, phase: 'thinking', change: think('t1', headline) },
    { at: 3900, phase: 'tool_running', change: and(end('t1'), call('c1', 'Bash', { command: 'git log --oneline -5 src/header' })) },
    { at: 4100, phase: 'tool_running', change: and(end('c1'), call('c2', 'Read', { file_path: 'src/header/Header.tsx' })) },
    { at: 4250, phase: 'tool_running', change: and(end('c2'), call('c3', 'Read', { file_path: 'src/header/header.css' })) },
    { at: 4400, phase: 'tool_running', change: and(end('c3'), call('c4', 'Grep', { pattern: 'line-height' })) },
    { at: 4600, phase: 'tool_running', change: and(end('c4'), call('c5', 'Bash', { command: 'npm run lint' }), call('c6', 'Bash', { command: 'npm test -- header' })) },
    { at: 7000, phase: 'tool_running', change: end('c5') },
    { at: 8000, phase: 'thinking', change: end('c6', 'Exit code 1\n1 failed') },
    { at: 8800, phase: 'streaming', change: say('m1', 'The header test fails as you saw it: the title’s line is two pixels taller than the icons beside it, so it sits lower. The icons are right, and every other screen uses their height.\n\nI’ll give the title the same line height, and then build the app to see that nothing else moves:\n\n- the thread’s header\n- the bot’s header, which shares the style\n- the tablet’s two-pane header') },
    { at: 9400, phase: 'thinking', step: { kind: 'retrying', until: now + 9400 + 4000 } },
    { at: 13_400, phase: 'thinking', step: { kind: 'waiting' } },
    { at: 14_200, phase: 'thinking', change: think('t2', '**Giving the title the icons’ line height**\n\nThen the build shows whether anything else moved.') },
    { at: 15_600, phase: 'tool_running', change: and(end('t2'), call('c7', 'Edit', { file_path: 'src/header/header.css', old_string: 'line-height: 22px', new_string: 'line-height: 20px' })) },
    { at: 16_300, phase: 'thinking', change: end('c7') },
    { at: 17_200, phase: 'streaming', change: say('m2', 'The title and the icons stand on one line now. The build runs in the background, and I’ll look at the three headers once it is done.') },
    { at: 17_600, phase: 'thinking', step: { kind: 'command', command: 'npm run build' } },
    { at: 20_600, phase: 'streaming' },
  ]
}
