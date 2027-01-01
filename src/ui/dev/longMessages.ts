// Long messages and reminders for the fake connection, all made up: a pasted log with a question under it, a long reply
// with code and links, a long unbroken string, and reminders whose text carries a bot's own notes and ids. For checking
// how the phone folds long messages and lists reminders:
//   ?signedIn&screen=thread:node-studio:t-long-messages
//   ?signedIn&screen=bot:node-studio:bot-release        (its long messages sit a few hours back)
//   ?signedIn&screen=bot:node-studio:bot-release:now    (its reminders)
import type { ChatItem } from '../../connection/types'
import type { BotReminderItem } from '../../connection/bots'

export const LONG_MESSAGES_THREAD_ID = 't-long-messages'

/** A made-up test run's output, as someone would paste it from a terminal. */
export const DEMO_LOG = Array.from({ length: 48 }, (_, index) => {
  const line = index + 1
  if (line === 31) return ' FAIL  tests/relay/reconnect.test.ts > reconnect > keeps the queue across a sleep'
  if (line === 32) return 'AssertionError: expected [ \'q-1\', \'q-2\' ] to deeply equal [ \'q-1\', \'q-2\', \'q-3\' ]'
  if (line === 33) return '    at tests/relay/reconnect.test.ts:88:31'
  return `[12:04:${String(line).padStart(2, '0')}.${String((line * 37) % 1000).padStart(3, '0')}] relay: socket ${line % 3 ? 'open' : 'closed'} attempt=${line} backoff=${Math.min(30_000, 250 * 2 ** (line % 8))}ms queue=${line % 5}`
}).join('\n')

export const DEMO_LOG_QUESTION = 'Why does only the reconnect test fail on CI, and never on my machine?'

/** The log pasted with a question under it. */
export const DEMO_PASTED_LOG = `${DEMO_LOG}\n\n${DEMO_LOG_QUESTION}`

/** A long reply: headings, a list, code, a link, and a question to end on. */
export const DEMO_LONG_REPLY = [
  '## Why it fails only on CI',
  '',
  'The test sleeps the fake socket for **250 ms** and then expects all three queued messages to arrive. On a fast laptop the third message is queued before the socket closes. On the CI runner the socket closes first, so `q-3` waits for the next attempt, which the test never gives it.',
  '',
  'Three things line up on CI:',
  '',
  '1. The runner is slower, so the queue fills after the close instead of before it.',
  '2. The backoff starts at 250 ms, the same as the sleep, so the two race.',
  '3. The test reads the queue once, right after the first reconnect.',
  '',
  '## The fix',
  '',
  'Wait for the queue to drain instead of a fixed time:',
  '',
  '```ts',
  "await vi.waitFor(() => expect(sent()).toEqual(['q-1', 'q-2', 'q-3']), { timeout: 2_000 })",
  '```',
  '',
  'And give the fake socket its own clock, so the backoff never races the sleep:',
  '',
  '```ts',
  'const clock = vi.useFakeTimers()',
  'relay.close()',
  'await clock.advanceTimersByTimeAsync(250)',
  '```',
  '',
  'The same race is described in [the relay notes](https://example.com/relay-notes#reconnect). Nothing else in the suite depends on the 250 ms sleep.',
  '',
  'Want me to open a pull request with this change?',
].join('\n')

/**
 * `&longReply=6`: a message sent in the demo is answered with a reply of that many parts, all but the last two already
 * written when it starts, to watch and measure a long reply as it grows.
 */
export function demoLongReply(search = typeof location === 'undefined' ? '' : location.search): { written: string; whole: string } | undefined {
  const parts = Number(new URLSearchParams(search).get('longReply')) || 0
  if (parts < 1) return undefined
  const all = Array.from({ length: parts }, (_, index) => `# Part ${index + 1}\n\n${DEMO_LONG_REPLY}\n\n`)
  return { written: all.slice(0, -2).join(''), whole: all.join('') }
}

/** One long word with no place to break: a made-up token. */
export const DEMO_UNBROKEN = `Here is the token from the test run: ${'a1B2c3D4e5F6g7H8i9J0'.repeat(40)}`

/** A long-message thread for the fake connection. */
export function longMessageItems(base: number): ChatItem[] {
  const t = (minutes: number) => base - minutes * 60_000
  return [
    { id: 'lm-u1', role: 'user', kind: 'message', text: DEMO_PASTED_LOG, createdAt: t(30), status: 'done' },
    { id: 'lm-a1', role: 'assistant', kind: 'message', text: DEMO_LONG_REPLY, createdAt: t(29), status: 'done' },
    { id: 'lm-u2', role: 'user', kind: 'message', text: 'Yes, please. Keep it small.', createdAt: t(20), status: 'done' },
    { id: 'lm-u3', role: 'user', kind: 'message', text: DEMO_UNBROKEN, createdAt: t(10), status: 'done' },
    { id: 'lm-a2', role: 'assistant', kind: 'message', text: 'That token is only for the test run, so it is safe to leave in the log.', createdAt: t(9), status: 'done' },
  ]
}

/**
 * A bot's reminders as a computer sends them: a wake-up whose text is the bot's own brief to itself, wake-ups with no
 * text at all, and a reminder of several lines.
 */
export function demoReminders(minutesFromNow: (minutes: number) => string): BotReminderItem[] {
  return [
    {
      id: 'rem_wake_7Hq2kLm9Pz',
      dueAt: minutesFromNow(60 * 5),
      wake: 'when acme/relay#4821 merges',
      text: 'Check whether acme/relay#4821 merged. If it merged, pull main in the primary worktree, run npm test, and tell the owner in this chat with the commit SHA. If checks failed, read the failing job log (run 9876543210), sum up the first error, and retry once at most. Context: thread mousse://thread/3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f, delegation dlg_7Hq2kLm9Pz, clientRequestId 0b9e6c2a-55aa-4f1e-8d7c-2e9f1a0b3c4d.',
    },
    { id: 'rem_wake_3Kd8', dueAt: minutesFromNow(40), wake: '', text: '' },
    { id: 'rem_wake_9Xa1', dueAt: minutesFromNow(60 * 30), wake: 'when “Fix the flaky relay test” is done', text: '' },
    {
      id: 'rem_rotate_key',
      dueAt: minutesFromNow(60 * 26),
      text: '**Rotate the staging deploy key**\n\nSteps:\n1. Open the vault entry `staging/deploy-key` (item id 01HZX4R8V7M2K9Q3T5W6Y8B0CD).\n2. Make a new key and paste it into the CI settings.\n3. Delete the old key only after the next deploy goes green.',
    },
    { id: 'rem_audit', dueAt: minutesFromNow(60 * 50), work: true, text: 'Run the weekly dependency audit and open an issue for anything critical (job job_01HZX4R8V7M2K9Q3T5W6Y8B0CD).' },
  ]
}
