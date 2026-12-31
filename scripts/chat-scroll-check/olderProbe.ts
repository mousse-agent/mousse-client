// TEST ONLY (mousse-client ci/chat-scroll-check), copied into src/ui/dev of a demo build by probe.mjs and never
// merged. With `?olderProbe` in the address: Pip's demo chat (bot-inbox) has 150 more made-up messages before its own,
// so it has older pages, and each older page (a `chat` with `beforeSeq`) goes through `olderGate`, which the check
// drives from the page over the WebView's debug socket: `window.__olderProbe.holdMs` holds each older page that long,
// and `failNext` fails that many of them with the code `failCode` (default peer_offline) (after the hold) as a computer that can't be reached would. Every ask is logged.
import type { BotChatMessage } from '../../connection/bots'
import { NetError } from '../../net/errors'

interface OlderProbe { holdMs: number; failNext: number; failCode: string; log: { t: number; beforeSeq: number; outcome: string; count?: number; done?: number }[] }
const on = typeof location !== 'undefined' && new URLSearchParams(location.search).has('olderProbe')
const probe: OlderProbe = { holdMs: 0, failNext: 0, failCode: 'peer_offline', log: [] }
if (on) (globalThis as unknown as { __olderProbe?: OlderProbe }).__olderProbe = probe

const OLDER = 150
const LINES = [
  'Morning! Three newsletters came in overnight, none of them urgent.',
  'Can you flag anything from the landlord?',
  'Flagged one from the landlord about the boiler visit on Thursday.',
  'The dentist confirmed your appointment for next Tuesday at 10.',
  'Put the gym renewal in the “later” pile, please.',
  'Done. The gym renewal is in “later”.',
  'Your parcel from the bookshop was delivered at 14:12.',
  'Anything from the school this week?',
  'Yes: the trip form is due Friday. I added it to your list.',
  'Two receipts from the café, I filed them under Food.',
  'Unsubscribe me from the shoe shop emails.',
  'Unsubscribed. That was the fourth one this month.',
  'The council sent the new bin collection dates.',
  'Remind me about the car insurance next week.',
  'I will. The renewal date is the 14th.',
  'Your train tickets for Saturday are in the Travel folder.',
]
const pad = (n: number) => String(n).padStart(3, '0')

/** Pip's messages with the made-up older ones in front (their seqs first), when the probe is on. */
export function withOlder(messages: BotChatMessage[], minutesAgo: (minutes: number) => string): BotChatMessage[] {
  if (!on) return messages
  const older: BotChatMessage[] = Array.from({ length: OLDER }, (_, i) => ({
    seq: i + 1, id: `older-${pad(i + 1)}`, at: minutesAgo(60 * 24 * 10 - i * 30), author: i % 3 === 1 ? 'owner' : 'bot', kind: 'text',
    text: `${LINES[i % LINES.length]} (#${i + 1})`, chips: [],
  }))
  return [...older, ...messages.map((message) => ({ ...message, seq: message.seq + OLDER }))]
}

/** Every older page passes here first: logged, held `holdMs`, and failed while `failNext` lasts. */
export async function olderGate(beforeSeq: number): Promise<void> {
  if (!on) return
  const entry: OlderProbe['log'][number] = { t: Math.round(performance.now()), beforeSeq, outcome: 'asked' }
  probe.log.push(entry)
  if (probe.holdMs) await new Promise((resolve) => setTimeout(resolve, probe.holdMs))
  entry.done = Math.round(performance.now())
  if (probe.failNext > 0) {
    probe.failNext -= 1
    entry.outcome = `failed (made to fail by the check, ${probe.failCode})`
    throw new NetError(probe.failCode, probe.failCode === 'peer_offline' ? 'The computer can’t be reached.' : 'Something went wrong.')
  }
  entry.outcome = 'answered'
}
