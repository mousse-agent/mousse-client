// Reminders a bot set and changed, for the demo build (`VITE_FAKE_CONNECTION=1`), behind `?reminderDemo`: the two replies
// that end Pip's chat, to check the line in their foot and the rows it opens. `?reminderDemo=80` puts that many earlier
// replies with reminders above them, to measure a long chat. Made-up words only.
//   ?signedIn&reminderDemo&screen=bot:node-studio:bot-inbox
import type { BotChatMessage, BotReminderItem, BotRunItem, RemoteBotCard } from '../../connection/bots'

/** How many earlier replies with reminders the chat has; undefined when the demo is off. */
export function reminderDemoCount(): number | undefined {
  const value = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('reminderDemo')
  return value === null ? undefined : Math.min(500, Number.parseInt(value, 10) || 0)
}

const WATER = 'Water the balcony plants. Look in garden.md for the ones that dry out first and name only those, driest first. After a rainy night, leave them for the next day and water the fern in the hall instead. In a heatwave, add the two pots by the south wall, and say to move the basil into the shade until the evening. When the can is empty, say so before anything else.'
const TOMATOES = 'Check the tomatoes. Ask for a photo of the leaves, and say whether they need feeding. Leave it out on days with rain.'
const GREENHOUSE = 'Close the greenhouse. Say to shut the vents before dark, and mention frost only when the forecast has it for the night.'
const SHED = 'Tidy the shed. Ask which shelf is next, and keep a list of what was thrown away.'

const daily = (hour: number, minute = 0) => ({ kind: 'cron' as const, expr: `${minute} ${hour} * * *` })
const nameOf = (words: string) => `${words.slice(0, 59).trimEnd()}…`

function automation(jobId: string, words: string, hour: number, minute: number, did: 'set' | 'removed'): RemoteBotCard {
  const time = `every day · ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  return { type: 'automation', jobId, name: nameOf(words), label: time, time, when: daily(hour, minute), did, ...(did === 'removed' ? { does: words } : {}) }
}

/** The bot's automations behind those rows, as its computer lists them. */
export function reminderDemoRuns(): BotRunItem[] {
  const next = (hour: number, minute: number) => {
    const at = new Date()
    at.setHours(hour, minute, 0, 0)
    if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
    return at.toISOString()
  }
  return ([['water', WATER, 8, 30], ['tomatoes', TOMATOES, 13, 0], ['greenhouse', GREENHOUSE, 18, 45]] as const).map(([id, words, hour, minute]) => ({
    id: `s-${id}`, jobId: `job-${id}`, name: nameOf(words), label: 'every day', kind: 'schedule' as const, createdBy: 'bot' as const,
    when: daily(hour, minute), nextAt: next(hour, minute), does: `${words.slice(0, 239).trimEnd()}…`, instructions: words,
  }))
}

export const reminderDemoReminders = (minutesFromNow: (minutes: number) => string): BotReminderItem[] => [{ id: 'rem_seeds', dueAt: minutesFromNow(47), text: 'Order the tomato seeds 🍅' }]

/** `messages` with `count` replies with reminders, then the two replies to look at. */
export function reminderDemoBotChat(messages: readonly BotChatMessage[], count: number, minutesAgo: (minutes: number) => string): BotChatMessage[] {
  const set = [automation('job-water', WATER, 8, 30, 'set'), automation('job-tomatoes', TOMATOES, 13, 0, 'set'), automation('job-greenhouse', GREENHOUSE, 18, 45, 'set')]
  const added: Array<Omit<BotChatMessage, 'seq'>> = []
  for (let n = 0; n < count; n++) {
    const at = 60 * 11 - n
    added.push({ id: `rd-q${n}`, at: minutesAgo(at), author: 'owner', kind: 'text', text: `And bed number ${n + 1}?`, chips: [] })
    added.push({ id: `rd-a${n}`, at: minutesAgo(at), author: 'bot', kind: 'text', text: `Bed ${n + 1} is on the list too. I read **garden.md** first, so I only bring up what needs doing that day.`, chips: [{ icon: 'read', text: 'read', highlight: 'garden.md' }], workedMs: 4000, cards: set })
  }
  added.push(
    { id: 'rd-1', at: minutesAgo(9), author: 'owner', kind: 'text', text: 'Help me keep the garden alive? Three reminders a day is plenty.', chips: [] },
    {
      id: 'rd-2', at: minutesAgo(8), author: 'bot', kind: 'text', workedMs: 13_000, cards: set,
      text: 'All set, every day at **8:30, 13:00 and 18:45**. I read the notes in garden.md first, so I only bring up what needs doing that day.\n\nWhen it rains, I leave out the watering.',
      chips: [{ icon: 'read', text: 'read', highlight: 'garden.md' }, { icon: 'schedule', text: 'scheduled', highlight: 'three reminders' }],
    },
    { id: 'rd-3', at: minutesAgo(4), author: 'owner', kind: 'text', text: 'Move the watering to 8:30 and add the seed order this hour. Drop the compost, shed and nursery ones.', chips: [] },
    {
      id: 'rd-4', at: minutesAgo(3), author: 'bot', kind: 'text', workedMs: 9000,
      text: 'The watering moved to 8:30. The seed order is on, and the others are gone.',
      chips: [{ icon: 'schedule', text: 'scheduled', highlight: 'the watering' }, { icon: 'schedule', text: 'removed', highlight: 'three reminders' }],
      cards: [
        automation('job-water-old', WATER, 10, 0, 'removed'), automation('job-water', WATER, 8, 30, 'set'),
        { type: 'reminder', reminderId: 'rem_seeds', text: 'Order the tomato seeds 🍅', dueAt: minutesAgo(-47), did: 'set' },
        automation('job-compost', 'Turn the compost', 11, 0, 'removed'), automation('job-shed', SHED, 16, 0, 'removed'),
        { type: 'reminder', reminderId: 'rem_nursery', text: 'Call the nursery about the pear tree', dueAt: minutesAgo(-60 * 42), did: 'removed' },
      ],
    },
  )
  const kept = messages.filter((message) => message.at < added[0]!.at)
  return [...kept, ...added].map((message, index) => ({ ...message, seq: index + 1 }))
}
