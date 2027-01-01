// The reminders a bot set, changed, removed or listed in a reply: one line in its foot that opens a row for each, with its
// words, Pause, Resume, Cancel and Undo, as on the desktop (tests/renderer/botCards.test.ts and reminderRows.test.ts there).
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionBots, type BotChatMessage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { BotReminderRows } from '../../src/ui/bots/BotReminderRows'
import { BotChat } from '../../src/ui/bots/BotChat'
import { plainCards } from '../../src/ui/bots/botChatShape'
import { loadBotDetail, showBotChange } from '../../src/ui/bots/botDetailStore'
import { automationWords, isRowCard, reminderEntries, reminderName, reminderSummary, resetCancels, UNDO_MS, type ReminderRowCard } from '../../src/ui/bots/reminderRows'
import { repeatText } from '../../src/ui/bots/scheduleLabel'
import { fakeFollow, refreshChats } from '../../src/ui/dev/fakeFollow'
import { installMatchMedia } from './helpers'

const T0 = new Date('2026-12-18T00:30:00').getTime()
const fromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const WORDS = 'Derma stamp time 🪡 Clean scalp, stamp, then no minoxidil tonight.'
/** As a bot names an automation from its words: the first 59 characters and an ellipsis. */
const CUT = `${WORDS.slice(0, 59).trimEnd()}…`
const AUTOMATION: ReminderRowCard = { type: 'automation', jobId: 'job-1', name: CUT, label: `Says “${WORDS}” · every Thursday · 21:00`, say: WORDS, time: 'every Thursday · 21:00' }
const run = (over: Record<string, unknown> = {}) => ({ id: 's1', label: 'every Thursday · 21:00', kind: 'schedule', jobId: 'job-1', name: CUT, say: WORDS, when: { kind: 'cron', expr: '0 21 * * 4' }, nextAt: fromNow(3 * 1440), createdBy: 'bot', ...over })
const reminder = (text: string, dueAt: string, id = 'rem_1'): ReminderRowCard => ({ type: 'reminder', reminderId: id, text, dueAt })

const summary = { id: 'b1', name: 'Pip', description: '', look: {}, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }

/** A computer with one bot, over the calls a phone makes. */
function computer(runs: Array<Record<string, unknown>>, reminders: Array<Record<string, unknown>> = []) {
  const kept = { runs, reminders }
  const cancelled: Array<Record<string, unknown>> = []
  const calls: Array<[string, ...unknown[]]> = []
  const refuse: { next?: unknown } = {}
  const bots = new SessionBots(async (method, params) => {
    const { botId: _botId, ...rest } = params as Record<string, unknown>
    if (method !== 'bots.get') calls.push([method, ...Object.values(rest)])
    const refused = refuse.next
    if (refused && method !== 'bots.get') { delete refuse.next; throw refused }
    if (method === 'bots.schedules.setPaused') kept.runs = kept.runs.map((entry) => (entry.id === rest.scheduleId ? { ...entry, paused: rest.paused } : entry))
    if (method === 'bots.schedules.remove') kept.runs = kept.runs.filter((entry) => entry.id !== rest.scheduleId)
    if (method === 'bots.reminders.cancel') { cancelled.push(...kept.reminders.filter((entry) => entry.id === rest.reminderId)); kept.reminders = kept.reminders.filter((entry) => entry.id !== rest.reminderId) }
    if (method === 'bots.reminders.restore') kept.reminders = [...kept.reminders, ...cancelled.splice(0)]
    return { summary, permissions: [], runs: kept.runs, reminders: kept.reminders }
  })
  return { bots, kept, calls, refuse }
}

/** Lets fake time pass, and what is due with it settle. */
const pass = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

async function show(bots: ComputerBots, cards: ReminderRowCard[]) {
  const view = render(<BotReminderRows entries={reminderEntries(cards)} bots={bots} botId="b1" />)
  await pass()
  return view
}

const rows = () => screen.getAllByTestId('bot-reminder-row')
const row = (index = 0) => rows()[index]!
const button = (name: string, item = row()) => within(item).queryByRole('button', { name: new RegExp(`^${name}`) })
/** A row's own line: its name and time. */
const name = (item = row()) => item.querySelector<HTMLElement>('.bot-reminder-row__open')!
const openRow = async (item = row()) => { if (name(item).getAttribute('aria-expanded') === 'false') await act(async () => { fireEvent.click(name(item)) }) }
const press = async (label: string) => {
  if (label !== 'Undo') await openRow()
  await act(async () => { fireEvent.click(button(label)!) })
  await pass()
}
const time = (item = row()) => item.querySelector('.bot-reminder-row__meta')!.textContent

beforeEach(() => {
  installMatchMedia(() => false)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(T0)
})
afterEach(() => { act(() => resetCancels()); vi.useRealTimers() })

describe('reminder rows under a bot’s reply', () => {
  it('shows its name, and a tap on that all it says; Pause pauses it, and the row reads paused and offers Resume', async () => {
    const { bots, calls } = computer([run()])
    await show(bots, [AUTOMATION])
    expect(name().querySelector('.bot-reminder-row__name')).toHaveTextContent(/^Derma stamp time 🪡 .*…$/)
    expect(row()).not.toHaveTextContent('tonight')
    expect(button('Pause')).toBeNull()
    await openRow()
    expect(row().querySelector('.bot-reminder-row__detail')).toHaveTextContent(WORDS)
    expect(row()).not.toHaveTextContent('Says')
    expect(time()).toMatch(/^Thu 9:00/)
    await press('Pause')
    expect(calls).toEqual([['bots.schedules.setPaused', 's1', true]])
    expect(row()).toHaveAttribute('data-state', 'paused')
    expect(time()).toMatch(/^paused · Thu 9:00/)
    await press('Resume')
    expect(calls.at(-1)).toEqual(['bots.schedules.setPaused', 's1', false])
    expect(row()).toHaveAttribute('data-state', 'on')
  })

  it('Cancel pauses an automation at once and says "Cancelled … Undo"; Undo resumes it, and without Undo it is removed', async () => {
    const { bots, calls } = computer([run()])
    await show(bots, [AUTOMATION])
    await press('Cancel')
    expect(within(row()).getByRole('status')).toHaveTextContent(/^Cancelled Derma stamp time/)
    expect(calls).toEqual([['bots.schedules.setPaused', 's1', true]])
    await press('Undo')
    expect(calls.at(-1)).toEqual(['bots.schedules.setPaused', 's1', false])
    expect(within(row()).queryByRole('status')).toBeNull()
    await pass(UNDO_MS + 100)
    expect(row()).toHaveAttribute('data-state', 'on')

    await press('Cancel')
    await pass(UNDO_MS - 100)
    expect(calls.map(([method]) => method)).not.toContain('bots.schedules.remove')
    await pass(200)
    expect(calls.at(-1)).toEqual(['bots.schedules.remove', 's1'])
    expect(row()).toHaveAttribute('data-state', 'gone')
    expect(time()).toMatch(/^removed/)
    await openRow()
    expect([button('Pause'), button('Resume'), button('Cancel')]).toEqual([null, null, null])
  })

  it('still removes it when the chat is closed before Undo is gone', async () => {
    const { bots, calls } = computer([run()])
    const { unmount } = await show(bots, [AUTOMATION])
    await press('Cancel')
    unmount()
    await pass(UNDO_MS + 100)
    expect(calls.at(-1)).toEqual(['bots.schedules.remove', 's1'])
  })

  it('Undo on an automation that was paused already leaves it paused', async () => {
    const { bots, calls } = computer([run({ paused: true, nextAt: undefined })])
    await show(bots, [AUTOMATION])
    await press('Cancel')
    await press('Undo')
    expect(calls).toEqual([])
    expect(row()).toHaveAttribute('data-state', 'paused')
  })

  it('Cancel cancels a reminder at once; Undo brings it back', async () => {
    const { bots, calls } = computer([], [{ id: 'rem_1', dueAt: fromNow(30), text: 'Stretch' }])
    await show(bots, [reminder('Stretch', fromNow(30))])
    await openRow()
    expect(button('Pause')).toBeNull()
    await press('Cancel')
    expect(calls).toEqual([['bots.reminders.cancel', 'rem_1']])
    await press('Undo')
    expect(calls.at(-1)).toEqual(['bots.reminders.restore', 'rem_1'])
    expect(row()).toHaveAttribute('data-state', 'on')
    await press('Cancel')
    await pass(UNDO_MS + 100)
    expect(row()).toHaveAttribute('data-state', 'gone')
    expect(time()).toMatch(/^cancelled/)
    expect(calls).toHaveLength(3)
  })

  it('a reminder said on time never reads cancelled on a phone whose clock is a little behind', async () => {
    const { bots, kept } = computer([], [{ id: 'rem_1', dueAt: fromNow(1), text: 'Stretch' }])
    await show(bots, [reminder('Stretch', fromNow(1))])
    await pass(58_000)
    kept.reminders = []
    await act(async () => { await loadBotDetail(bots, 'b1') })
    expect(row()).toHaveAttribute('data-state', 'done')
    expect(time()).toMatch(/^Today/)
    expect(button('Cancel')).toBeNull()
  })

  it('says in the row why a button did not work, until the next try', async () => {
    const { bots, refuse } = computer([run()])
    await show(bots, [AUTOMATION])
    refuse.next = Object.assign(new Error('forbidden'), { code: 'forbidden', reason: 'bots_full_needed' })
    await press('Pause')
    expect(within(row()).getByRole('alert')).toHaveTextContent('This phone may not do this on the computer.')
    expect(row()).toHaveAttribute('data-state', 'on')
    await press('Pause')
    expect(within(row()).queryByRole('alert')).toBeNull()
    expect(row()).toHaveAttribute('data-state', 'paused')
  })

  it('a Cancel that did not work never says "Cancelled", and removes nothing', async () => {
    const { bots, calls, refuse } = computer([run()])
    await show(bots, [AUTOMATION])
    refuse.next = new Error('Not connected.')
    await press('Cancel')
    expect(within(row()).queryByRole('status')).toBeNull()
    expect(within(row()).getByRole('alert')).toHaveTextContent('Not connected.')
    await pass(UNDO_MS + 100)
    expect(calls).toHaveLength(1)
    expect(row()).toHaveAttribute('data-state', 'on')
  })

  it('the same automation under another reply has nothing to press while it can be undone, and stays folded after', async () => {
    const { bots, calls } = computer([run()])
    render(<>{[1, 2].map((reply) => <BotReminderRows key={reply} entries={reminderEntries([AUTOMATION])} bots={bots} botId="b1" />)}</>)
    await pass()
    await openRow(row(1))
    expect(button('Pause', row(1))).toBeEnabled()
    await press('Cancel')
    for (const item of rows()) {
      expect(item).toHaveTextContent('Cancelled')
      expect(name(item)).toHaveAttribute('aria-expanded', 'false')
      expect(button('Resume', item)).toBeNull()
    }
    await pass(UNDO_MS)
    expect(calls.map(([method]) => method)).toEqual(['bots.schedules.setPaused', 'bots.schedules.remove'])
    for (const item of rows()) {
      expect(item).toHaveAttribute('data-state', 'gone')
      expect(name(item)).toHaveAttribute('aria-expanded', 'false')
    }
  })

  it('a Cancel that worked shows as cancelled although the row could not be read before', async () => {
    const due = fromNow(120)
    const { bots } = computer([], [{ id: 'rem_1', text: 'Call Ravi', dueAt: due }])
    const get = vi.spyOn(bots, 'get').mockRejectedValue(new Error('offline'))
    await show(bots, [reminder('Call Ravi', due)])
    expect(get).toHaveBeenCalledTimes(1)
    await press('Cancel')
    await pass(UNDO_MS)
    expect(row()).toHaveAttribute('data-state', 'gone')
    expect(time()).toMatch(/^cancelled · /)
    expect(button('Cancel')).toBeNull()
  })

  it('counts down within the hour, and says the time it goes off', async () => {
    const due = new Date(T0 + 95_000).toISOString()
    const later = new Date(T0 + 2 * 3_600_000).toISOString()
    const { bots } = computer([], [{ id: 'rem_1', dueAt: due, text: 'Stretch' }, { id: 'rem_2', dueAt: later, text: 'Water the plants' }])
    await show(bots, [reminder('Stretch', due), reminder('Water the plants', later, 'rem_2')])
    expect(time()).toMatch(/^in 1:35 · Today /)
    expect(time(row(1))).toMatch(/^Today /)
    await pass(53_000)
    expect(time()).toMatch(/^in 42s/)
    await pass(3_600_000 - 53_000 + 1_000)
    expect(time(row(1))).toMatch(/^in \d+:\d\d/)
  })

  it('lists several as one list; those of the owner, said or gone have nothing to press', async () => {
    const { bots } = computer(
      [run({ createdBy: 'owner' }), run({ id: 's2', jobId: 'job-2', name: 'Morning inbox sort', say: undefined, does: 'Flag anything urgent.', when: { kind: 'cron', expr: '0 8 * * 1-5' } })],
      [{ id: 'rem_1', dueAt: fromNow(120), text: 'Tea', snoozed: true }],
    )
    await show(bots, [
      AUTOMATION,
      { type: 'automation', jobId: 'job-2', name: 'Morning inbox sort', label: 'every weekday · 08:00' },
      reminder('Tea', fromNow(60)), reminder('Call mum', fromNow(60), 'rem_2'), reminder('Bread', fromNow(-5), 'rem_3'),
    ])
    expect(screen.getAllByRole('list', { name: 'Reminders' })).toHaveLength(1)
    for (const item of rows()) await openRow(item)
    expect(rows().map((item) => [item.dataset.state, [...item.querySelectorAll('.bot-reminder-row__actions button')].map((each) => each.textContent)]))
      .toEqual([['on', []], ['on', ['Pause', 'Cancel reminder']], ['on', []], ['gone', []], ['done', []]])
    expect(row(1)).toHaveTextContent(/^Morning inbox sort.*Flag anything urgent\./)
    expect(time(row(1))).toMatch(/^Weekdays 8:00/)
  })

  it('an automation can be paused or cancelled only once the computer has said which it is', async () => {
    const { bots } = computer([run()])
    let answer = () => {}
    const asked = new Promise<void>((resolve) => { answer = resolve })
    const get = bots.get.bind(bots)
    vi.spyOn(bots, 'get').mockImplementationOnce(async (botId) => { await asked; return get(botId) })
    await show(bots, [AUTOMATION, reminder('Tea', fromNow(120))])
    await openRow()
    await openRow(row(1))
    expect([button('Pause'), button('Cancel'), button('Cancel', row(1))].map((each) => (each as HTMLButtonElement).disabled)).toEqual([true, true, false])
    answer()
    await pass()
    expect((button('Cancel') as HTMLButtonElement).disabled).toBe(false)
  })

  it('says what was done to each when that differs; one it removed still opens its instructions, and has no buttons', async () => {
    const { bots } = computer([run()])
    await show(bots, [
      { type: 'automation', jobId: 'job-old', name: CUT, label: 'every Monday · 08:00', say: WORDS, when: { kind: 'cron', expr: '0 8 * * 1' }, did: 'removed' },
      { ...reminder('Call the nursery', fromNow(120), 'rem_gone'), did: 'removed' },
      { type: 'automation', jobId: 'job-plants', name: 'Plant check', label: 'every day · 08:00', does: 'Plant check\nRead garden.md, then name the driest one.', when: { kind: 'cron', expr: '0 8 * * *' }, did: 'removed' },
      { ...AUTOMATION, did: 'set' },
    ])
    expect(rows().map((item) => item.dataset.state)).toEqual(['on', 'gone', 'gone'])
    expect(time()).toMatch(/^Was Mon 8:00.*, now Thu 9:00/)
    expect(time(row(1))).toMatch(/^Removed · Today /)
    expect(time(row(2))).toMatch(/^Removed · Daily 8:00/)
    await openRow(row(2))
    expect(row(2).querySelector('.bot-reminder-row__detail')!.textContent).toBe('Read garden.md, then name the driest one.')
    expect(row(2).querySelector('.bot-reminder-row__actions')).toBeNull()
  })

  it('shows long instructions in full', async () => {
    const all = `Check the beds. ${'Name the driest one first. '.repeat(40)}Stop there.`
    const { bots } = computer([run({ say: undefined, name: 'Check the beds', does: `${all.slice(0, 239)}…`, instructions: all })])
    await show(bots, [{ type: 'automation', jobId: 'job-1', name: 'Check the beds', label: 'every Thursday · 21:00', did: 'set' }])
    await openRow()
    expect(row().querySelector('.bot-reminder-row__detail')!.textContent).toMatch(/^Name the driest.*Stop there\.$/)
  })

  it('the countdown draws its own line again, not the row', async () => {
    const due = fromNow(30)
    const { bots } = computer([], [{ id: 'rem_1', dueAt: due, text: 'Stretch' }])
    await show(bots, [reminder('Stretch', due)])
    const changed: Node[] = []
    const seen = new MutationObserver((changes) => changed.push(...changes.map((change) => change.target)))
    seen.observe(row(), { subtree: true, childList: true, characterData: true, attributes: true })
    await pass(3_000)
    seen.takeRecords().forEach((change) => changed.push(change.target))
    seen.disconnect()
    expect(changed.length).toBeGreaterThan(0)
    expect(changed.every((node) => node.parentElement?.closest('.bot-reminder-row__now'))).toBe(true)
  })

  it('a change made on the bot’s page shows in the row', async () => {
    const { bots } = computer([run()])
    await show(bots, [AUTOMATION])
    await act(async () => { await showBotChange(bots, 'b1', bots.removeSchedule('b1', 's1')) })
    expect(row()).toHaveAttribute('data-state', 'gone')
  })

  it('a Cancel answered late never makes a reminder set meanwhile read cancelled', async () => {
    const [ravi, asha] = [{ id: 'rem_1', text: 'Call Ravi', dueAt: fromNow(120) }, { id: 'rem_2', text: 'Call Asha', dueAt: fromNow(180) }]
    const { bots, kept } = computer([], [ravi])
    const reply = (item: typeof ravi) => <BotReminderRows key={item.id} entries={reminderEntries([reminder(item.text, item.dueAt, item.id)])} bots={bots} botId="b1" />
    const view = render(<>{[ravi].map(reply)}</>)
    await pass()
    const cancel = bots.cancelReminder.bind(bots)
    let answer = () => {}
    const held = new Promise<void>((resolve) => { answer = resolve })
    vi.spyOn(bots, 'cancelReminder').mockImplementationOnce(async (...given) => { const value = await cancel(...given); await held; return value })
    await press('Cancel')
    kept.reminders = [...kept.reminders, asha]
    view.rerender(<>{[ravi, asha].map(reply)}</>)
    await pass()
    const get = vi.spyOn(bots, 'get').mockRejectedValueOnce(new Error('offline'))
    await act(async () => { answer() })
    await pass(UNDO_MS)
    expect(rows().map((item) => item.dataset.state)).toEqual(['gone', 'on'])
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('two changes on the bot’s page answered the wrong way round show what the last one left', async () => {
    const { bots } = computer([run(), run({ id: 's2', jobId: 'job-2' })])
    const first = await bots.removeSchedule('b1', 's1')
    const second = await bots.removeSchedule('b1', 's2')
    let answer = (_value: typeof first) => {}
    const slow = showBotChange(bots, 'b1', new Promise((resolve) => { answer = resolve }))
    expect((await showBotChange(bots, 'b1', Promise.resolve(second))).runs).toEqual([])
    answer(first)
    expect((await slow).runs).toEqual([])
  })

  it('a change answered while the detail is read is not undone by that read', async () => {
    const { bots } = computer([run()])
    await show(bots, [AUTOMATION])
    const old = await bots.get('b1')
    let answer = (_value: typeof old) => {}
    vi.spyOn(bots, 'get').mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const reading = loadBotDetail(bots, 'b1')
    await press('Pause')
    await act(async () => { answer(old); await reading })
    expect(row()).toHaveAttribute('data-state', 'paused')
  })
})

describe('a reply with reminders in the chat', () => {
  const bot = { ...summary, look: { colour: 'teal', accessory: 'none' } } as unknown as ListBot
  const message = (seq: number, cards: ReminderRowCard[], over: Partial<BotChatMessage> = {}): BotChatMessage => ({ seq, id: `m${seq}`, at: new Date(T0).toISOString(), author: 'bot', kind: 'text', text: 'Set.', chips: [], cards, ...over })
  const lines = () => screen.queryAllByRole('button', { name: /reminder/ }).filter((each) => each.matches('.bot-reminders-toggle'))
  const tap = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element) }); await pass(100) }
  async function chat(messages: BotChatMessage[], calls: ReturnType<typeof computer>['bots']) {
    const get = vi.fn((botId: string) => SessionBots.prototype.get.call(calls, botId))
    const bots = Object.assign(calls, fakeFollow, { chat: async () => ({ messages: [...messages] }), get, canReact: async () => false }) as ComputerBots
    render(<BotChat bot={bot} allBots={[bot]} bots={bots} findSignal={0} />)
    await pass(100)
    return get
  }

  it('is one line in place of its time worked, which then opens under the rows with its steps; nothing is read or timed until it opens', async () => {
    const { bots } = computer([run()], [{ id: 'rem_1', dueAt: fromNow(30), text: 'Stretch' }])
    const get = await chat([message(1, [{ ...AUTOMATION, did: 'set' }, { ...reminder('Stretch', fromNow(30)), did: 'set' }], { workedMs: 13_000, chips: [{ icon: 'read', text: 'read', highlight: 'garden.md' }] })], bots)
    const [line] = lines()
    expect([line!.textContent, line!.getAttribute('aria-expanded')]).toEqual(['2 reminders set', 'false'])
    expect([screen.queryByTestId('bot-reminder-row'), screen.queryByText('Worked for 13s'), get.mock.calls.length]).toEqual([null, null, 0])
    expect(document.querySelector('.bot-group-time time')).toHaveTextContent(/12:30/)
    await tap(line!)
    expect([rows().length, get.mock.calls.length, line!.getAttribute('aria-expanded')]).toEqual([2, 1, 'true'])
    await tap(screen.getByRole('button', { name: 'Worked for 13s' }))
    expect(screen.getAllByRole('listitem').at(-1)).toHaveTextContent('Read garden.md')
    await tap(line!)
    expect(screen.queryByTestId('bot-reminder-row')).toBeNull()
  })

  it('other replies keep their time worked and steps', async () => {
    const { bots } = computer([])
    await chat([message(1, [], { workedMs: 9_000, chips: [{ icon: 'read', text: 'read', highlight: 'garden.md' }] })], bots)
    expect(lines()).toHaveLength(0)
    await tap(screen.getByRole('button', { name: 'Worked for 9s' }))
    expect(screen.getByRole('listitem')).toHaveTextContent('Read garden.md')
  })

  it('a reminder just set never reads cancelled while the phone asks the computer about it', async () => {
    const messages = [message(1, [AUTOMATION])]
    const { bots, kept } = computer([run()])
    const get = await chat(messages, bots)
    await tap(lines()[0]!)
    expect(get).toHaveBeenCalledTimes(1)

    let answer = () => {}
    const asked = new Promise<void>((resolve) => { answer = resolve })
    kept.reminders = [{ id: 'rem_1', dueAt: fromNow(30), text: 'Stretch' }]
    messages.push(message(2, [reminder('Stretch', fromNow(30))]))
    await act(async () => { await refreshChats() })
    await pass(100)
    get.mockImplementationOnce(async (botId) => { await asked; return SessionBots.prototype.get.call(bots, botId) })
    await tap(lines()[1]!)
    expect(get).toHaveBeenCalledTimes(2)
    expect(rows().map((item) => item.dataset.state)).toEqual(['on', 'on'])
    answer()
    await pass(100)
    expect(rows().map((item) => item.dataset.state)).toEqual(['on', 'on'])
  })

  it('an answer that comes late never takes the place of a newer one', async () => {
    const { bots, kept } = computer([run()])
    await show(bots, [AUTOMATION])
    const old = await bots.get('b1')
    let answer = (_value: typeof old) => {}
    vi.spyOn(bots, 'get').mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const slow = loadBotDetail(bots, 'b1')
    kept.runs = []
    await act(async () => { await loadBotDetail(bots, 'b1') })
    expect(row()).toHaveAttribute('data-state', 'gone')
    await act(async () => { answer(old); await slow })
    expect(row()).toHaveAttribute('data-state', 'gone')
  })
})

describe('all of a reply’s reminders in a few words', () => {
  const one = (text: string, did?: 'set' | 'removed', dueAt = '2026-12-19T09:00:00'): ReminderRowCard => ({ type: 'reminder', reminderId: `rem_${text}_${did}_${dueAt}`, text, dueAt, ...(did ? { did } : {}) })
  it.each<[string, ReminderRowCard[], string, Array<string | undefined>]>([
    ['all set', [one('A', 'set'), one('B', 'set'), one('C', 'set')], '3 reminders set', ['set', 'set', 'set']],
    ['one removed', [one('A', 'removed')], '1 reminder removed', ['removed']],
    ['only listed, or from an older computer', [one('A'), one('B')], '2 reminders', [undefined, undefined]],
    ['removed and set again under its name: changed, once', [one('Tea', 'removed'), one('tea', 'set', '2026-12-19T10:00:00')], '1 reminder changed', ['changed']],
    ['two of one name removed, one set: one changed, one removed', [one('Tea', 'removed'), one('Tea', 'removed', '2026-12-19T11:00:00'), one('Tea', 'set', '2026-12-19T10:00:00')], '2 reminder changes', ['changed', 'removed']],
    ['a mix, with one it only listed, which is no change', [one('Kept'), one('Old', 'removed'), one('New', 'set')], '2 reminder changes', ['set', 'removed', undefined]],
  ])('%s', (_name, cards, summaryText, changes) => {
    const entries = reminderEntries(cards)
    expect(reminderSummary(entries)).toBe(summaryText)
    expect(entries.map((entry) => entry.change)).toEqual(changes)
  })
})

describe('a reminder’s name and words', () => {
  it.each<[string, string, string | undefined, { title: string; detail?: string }]>([
    ['a name cut from what it says: the start, then all of it', CUT, WORDS, { title: 'Derma stamp time 🪡 Clean scalp, stamp, then no minoxidil…', detail: WORDS }],
    ['instructions that start with a name: it, then the rest as written', 'Plant check. Read garden.md, then name the driest one and…', 'Plant check. Read garden.md, then name the driest one\nand stop.', { title: 'Plant check', detail: 'Read garden.md, then name the driest one\nand stop.' }],
    ['a name that is what it says: once', 'Water the fern 💧', 'Water the fern 💧', { title: 'Water the fern 💧' }],
    ['its own name: then what it says', 'Scalp care 🪡', WORDS, { title: 'Scalp care 🪡', detail: WORDS }],
    ['a short word before a full stop ends no name', 'Call Dr. Shah about the results…', 'Call Dr. Shah about the results. Ask for a copy.', { title: 'Call Dr. Shah about the results', detail: 'Ask for a copy.' }],
    ['nothing more', 'Stretch', undefined, { title: 'Stretch' }],
  ])('%s', (_name, given, more, expected) => {
    expect(automationWords(given, more)).toEqual(expected)
  })

  it('reads a name quickly from any text', () => {
    const started = performance.now()
    expect(reminderName('x'.repeat(200_000)).length).toBeLessThanOrEqual(60)
    reminderName(`${'word '.repeat(50_000)}.`)
    expect(performance.now() - started).toBeLessThan(50)
  })
})

describe('the words of a reminder row', () => {
  it('says a repeating time in a few words, and none for one it can’t', () => {
    const cron = (expr: string) => repeatText({ kind: 'cron', expr }, undefined, 'en-US')
    expect([cron('0 9 * * *'), cron('30 8 * * 1-5'), cron('0 10 * * 0,6'), cron('0 21 * * 1,4'), cron('35 */2 * * *'), cron('*/15 * * * *'), cron('0 9 1 * *')])
      .toEqual(['Daily 9:00 AM', 'Weekdays 8:30 AM', 'Weekends 10:00 AM', 'Mon, Thu 9:00 PM', 'Every 2 hours at :35', 'Every 15 min', undefined])
    const every = (minutes: number) => repeatText({ kind: 'interval', minutes }, new Date(T0), 'en-US')
    expect([every(1), every(30), every(60), every(120), every(1440), every(2880)]).toEqual(['Every minute', 'Every 30 min', 'Hourly', 'Every 2 hours', 'Daily 12:30 AM', 'Every 2 days'])
  })

  it('is copied as one line', () => {
    const card = reminder('Stretch', new Date(T0 + 3_600_000).toISOString())
    expect(isRowCard(card)).toBe(true)
    expect(plainCards([card])).toMatch(/^Reminder: Stretch · Today 1:30/)
    expect(plainCards([{ ...card, did: 'removed' }])).toMatch(/^Removed reminder: Stretch/)
  })
})
