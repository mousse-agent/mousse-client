// What a bot did for a reply, for the demo build (`VITE_FAKE_CONNECTION=1`), behind `?stepsDemo`: the end of Pip's chat
// has a reply with steps of each kind, a quote of a message with Markdown, settings the bot changed, and a background
// command that ended. `?stepsDemo=80` puts that many earlier replies with steps above them, to measure a long chat.
// Made-up words only.
//   ?signedIn&stepsDemo&screen=bot:node-studio:bot-inbox
import type { BotChatMessage } from '../../connection/bots'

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
    { id: 'sd-3', at: minutesAgo(6), author: 'owner', kind: 'text', text: 'Good. Make your texts bigger and copy my lake photos over while I pack.', chips: [], replyTo: { id: 'sd-2', author: 'bot', text: `${PLAN.replace(/\s+/g, ' ').slice(0, 159)}…` } },
    {
      id: 'sd-4', at: minutesAgo(6), author: 'bot', kind: 'notice', systemLine: true, chips: [],
      text: 'Text size: 14 → 16\nFollow the system theme: On → Off',
      cards: [{ type: 'settings', undo: true, changes: [{ name: 'Text size', from: '14', to: '16' }, { name: 'Follow the system theme', from: 'On', to: 'Off' }] }],
    },
    { id: 'sd-5', at: minutesAgo(5), author: 'bot', kind: 'text', workedMs: 4000, text: 'The text is bigger now. The photos are on their way, and I’ll tell you when they are all there.', chips: [{ icon: 'edit', text: 'changed', highlight: 'two settings' }], cards: [{ type: 'watcher', watcherId: 'w-photos', title: 'Copy the lake photos', command: 'rsync -a --stats camera/lake/ photos/lake/', started: true }] },
    {
      id: 'sd-6', at: minutesAgo(2), author: 'bot', kind: 'text', workedMs: 3000, text: 'All 214 lake photos are copied.', chips: [],
      cards: [{ type: 'watcher', watcherId: 'w-photos', title: 'Copy the lake photos', command: 'rsync -a --stats camera/lake/ photos/lake/', result: { status: 'done', tail: 'Number of files: 214\nTotal file size: 1.9G bytes\nCopied in 2m 41s' } }],
    },
  )
  const kept = messages.filter((message) => message.at < added[0]!.at)
  return [...kept, ...added].map((message, index) => ({ ...message, seq: index + 1 }))
}
