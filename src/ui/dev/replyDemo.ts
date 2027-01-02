// Replies for the demo build (`VITE_FAKE_CONNECTION=1`), behind `?replies`: messages that quote others, as the desktop
// sends them (a Markdown quote, then the words) and with a reply id, to check how the phone shows them and how a tap on
// the quote finds the message it came from, far back or gone. Made-up words only.
//   ?signedIn&replies&screen=bot:node-studio:bot-inbox
//   ?signedIn&replies&screen=thread:node-studio:t-long
import type { BotChatMessage } from '../../connection/bots'
import type { ChatItem } from '../../connection/types'

/** Whether the demo replies are on (`?replies`). */
export function replyDemoOn(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).has('replies')
}

/** Whether the demo answers with a draft in a chat-only block, which voice chat leaves out (`?chatOnly`). */
export function chatOnlyDemoOn(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).has('chatOnly')
}

export const CHAT_ONLY_REPLY = `I’ve put the email in chat. Want me to send it?

\`\`\`chat-only
**Subject:** Lunch on Friday

Hi Sam,

Friday works for me. A few things before we meet:

- The table is booked for one o’clock.
- Bring the drawings if they are ready.
- Tell me if anyone else is coming.

---

Thanks, and see you then.
\`\`\``

const PLAN_LINES = [
  'Here’s how I’ll sort your inbox each morning:',
  '1. Read the mail that came in overnight.',
  '2. Put bills and receipts in one pile.',
  '3. Flag anything from the bank.',
  '4. Archive newsletters you never open.',
  '5. Draft short replies you can send as they are.',
  '6. Leave anything personal untouched.',
  '7. List what needs you, most urgent first.',
  '8. Send you that list at 8.',
  '9. Ask before I delete anything.',
]

/** The bot's plan, far back in its chat, and the owner's reply to it from the desktop: the whole plan quoted, then words. */
const PLAN = PLAN_LINES.join('\n')
const PLAN_REPLY = `${PLAN_LINES.map((line) => `> ${line}`).join('\n')}\n\nshow me mocks`

const CHATTER: Array<['owner' | 'bot', string]> = [
  ['owner', 'Anything new this morning?'],
  ['bot', 'Twelve new emails. Two need you: the dentist wants to move Thursday, and the bank sent a statement.'],
  ['owner', 'Move the dentist to Friday if they can.'],
  ['bot', 'I drafted a reply asking for Friday. It’s in your drafts.'],
  ['owner', 'Thanks.'],
  ['bot', 'Sorted. Nothing else needs you today.'],
]

/** Words the bot says every sixth message, quoted from one of the first times. */
const STATEMENT = 'the bank sent a statement'
const STATEMENT_AT = CHATTER[1]![1].indexOf(STATEMENT)

/**
 * Pip's chat with `?replies`: its plan and a long run of everyday messages before what it already holds, so the plan is
 * two pages back, then replies at the end: the plan quoted from the desktop, a few words selected far back, a reply
 * carrying the plan's id, and a quote of a message that is no longer there.
 */
export function replyDemoBotChat(messages: readonly BotChatMessage[], minutesAgo: (minutes: number) => string): BotChatMessage[] {
  const start = 60 * 24 * 10
  const early: BotChatMessage[] = [
    { seq: 0, id: 'r-hello', at: minutesAgo(start), author: 'owner', kind: 'text', text: 'Can you keep my inbox tidy?', chips: [] },
    { seq: 0, id: 'r-plan', at: minutesAgo(start - 1), author: 'bot', kind: 'text', text: PLAN, chips: [] },
    ...Array.from({ length: 108 }, (_, index): BotChatMessage => {
      const [author, text] = CHATTER[index % CHATTER.length]!
      return { seq: 0, id: `r-day-${index}`, at: minutesAgo(start - 60 * (index + 2)), author, kind: 'text', text, chips: [] }
    }),
  ]
  const late: BotChatMessage[] = [
    { seq: 0, id: 'r-mocks', at: minutesAgo(10), author: 'owner', kind: 'text', text: PLAN_REPLY, chips: [] },
    { seq: 0, id: 'r-mocks-answer', at: minutesAgo(9), author: 'bot', kind: 'text', text: 'Here are two ways the morning list could look. I kept both short.', chips: [] },
    { seq: 0, id: 'r-statement', at: minutesAgo(8.5), author: 'owner', kind: 'text', text: `> ${STATEMENT}\n\nWas this one for the shop?`, chips: [], quotes: [{ quote: 0, messageId: 'r-day-13', part: 0, start: STATEMENT_AT, end: STATEMENT_AT + STATEMENT.length }] },
    { seq: 0, id: 'r-receipts', at: minutesAgo(8), author: 'owner', kind: 'text', text: 'Add receipts from shops to the bills pile too.', chips: [], replyTo: { id: 'r-plan', author: 'bot', text: PLAN_LINES[0]! } },
    { seq: 0, id: 'r-parcel', at: minutesAgo(6), author: 'owner', kind: 'text', text: '> Your parcel from the post office is waiting at the front desk.\n\nWhich parcel was that?', chips: [] },
    // Replies to files and to pictures alone: the computer sends their names as the quote's words, marks of Markdown and all.
    { seq: 0, id: 'r-files', at: minutesAgo(5), author: 'bot', kind: 'text', text: '', chips: [], attachments: [{ name: '[draft] menu *new*.pdf', mime: 'application/pdf', path: 'out/menu.pdf' }, { name: 'prices ~old~, march.csv', mime: 'text/csv', path: 'out/prices.csv' }] },
    { seq: 0, id: 'r-pictures', at: minutesAgo(4), author: 'owner', kind: 'text', text: '', chips: [], attachments: [{ name: 'Front window.png', mime: 'image/png', image: true, path: 'inbox/window.png' }, { name: 'Back yard.png', mime: 'image/png', image: true, path: 'inbox/yard.png' }] },
    { seq: 0, id: 'r-files-reply', at: minutesAgo(3), author: 'owner', kind: 'text', text: 'Print the menu, please.', chips: [], replyTo: { id: 'r-files', author: 'bot', text: '[draft] menu *new*.pdf, prices ~old~, march.csv' } },
    { seq: 0, id: 'r-pictures-reply', at: minutesAgo(2), author: 'bot', kind: 'text', text: 'Both are sharp enough to print.', chips: [], replyTo: { id: 'r-pictures', author: 'owner', text: 'Front window.png, Back yard.png' } },
  ]
  return [...early, ...messages, ...late].map((message, index) => ({ ...message, seq: index + 1 }))
}

/** The far-back reply of the long thread that its last messages quote, by its turn. */
export const REPLY_DEMO_QUOTED_TURN = 4

/** With `?replies`, the long thread's reply in turn `REPLY_DEMO_QUOTED_TURN` opens with a plan the last message quotes. */
export function replyDemoThreadPlan(text: string): string {
  return `Here is the plan for the reconnect fix:\n\n1. Keep the session queue through a sleep.\n2. Start the backoff from its first step.\n3. Show no gap in the reply.\n\n${text}`
}

/**
 * The long thread's last turns with `?replies`: the plan quoted as the desktop sends it (no id), with an answer, and a
 * quote of something no message says.
 */
export function replyDemoThreadItems(at: number): ChatItem[] {
  return [
    { id: 'replies-u1', role: 'user', kind: 'message', text: '> Here is the plan for the reconnect fix:\n> 1. Keep the session queue through a sleep.\n> 2. Start the backoff from its first step.\n\nShow me mocks of step 2', createdAt: at, status: 'done' },
    { id: 'replies-a1', role: 'assistant', kind: 'message', text: 'Here is how the retry could look while the backoff starts again.', createdAt: at + 5_000, status: 'done' },
    { id: 'replies-u2', role: 'user', kind: 'message', text: '> The relay keeps a second socket open for voice.\n\nWhen did we drop this?', createdAt: at + 60_000, status: 'done' },
    { id: 'replies-a2', role: 'assistant', kind: 'message', text: 'I can’t find where that was said in this thread.', createdAt: at + 65_000, status: 'done' },
  ]
}
