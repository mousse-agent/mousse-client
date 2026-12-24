// The reminders and automations a bot set or listed, as rows under its reply, with Pause, Resume, Cancel and Undo, as on
// the desktop (tests/renderer/botCards.test.ts there).
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionBots, type BotChatMessage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { BotCards } from '../../src/ui/bots/BotCards'
import { BotChat } from '../../src/ui/bots/BotChat'
import { plainCards } from '../../src/ui/bots/botChatShape'
import { loadBotDetail, putBotDetail } from '../../src/ui/bots/botDetailStore'
import { isRowCard, resetCancels, rowKeyOf, UNDO_MS, type ReminderRowCard } from '../../src/ui/bots/reminderRows'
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
  const view = render(<BotCards cards={cards} bots={bots} botId="b1" messageId="m1" />)
  await act(async () => { await loadBotDetail(bots, 'b1', cards.map(rowKeyOf)) })
  return view
}

const rows = () => screen.getAllByTestId('bot-reminder-row')
const row = (index = 0) => rows()[index]!
const button = (name: string, item = row()) => within(item).queryByRole('button', { name: new RegExp(`^${name}`) })
const press = async (name: string) => { await act(async () => { fireEvent.click(button(name)!) }); await pass() }
const time = (item = row()) => item.querySelector('.bot-own-row__meta')!.textContent

beforeEach(() => {
  installMatchMedia(() => false)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(T0)
})
afterEach(() => { act(() => resetCancels()); vi.useRealTimers() })

describe('reminder rows under a bot’s reply', () => {
  it('shows the words once, in full; Pause pauses it, and the row reads paused and offers Resume', async () => {
    const { bots, calls } = computer([run()])
    await show(bots, [AUTOMATION])
    expect(row().querySelector('.bot-own-row__title')).toHaveTextContent(WORDS)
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
    expect(within(row()).getByRole('status')).toHaveTextContent(`Cancelled ${WORDS}`)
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
    expect(within(row()).queryByRole('button')).toBeNull()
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
    expect(within(row()).getByRole('alert')).toHaveTextContent('Give this phone Full control on the computer to change this.')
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
    expect(rows().map((item) => [item.dataset.state, within(item).queryAllByRole('button').length])).toEqual([['on', 0], ['on', 2], ['on', 0], ['gone', 0], ['done', 0]])
    expect(row(1).querySelector('.bot-own-row__title')).toHaveTextContent('Morning inbox sort · Flag anything urgent.')
    expect(time(row(1))).toMatch(/^Weekdays 8:00/)
  })

  it('a change made on the bot’s page shows in the row', async () => {
    const { bots } = computer([run()])
    await show(bots, [AUTOMATION])
    const without = await bots.removeSchedule('b1', 's1')
    act(() => putBotDetail(bots, 'b1', without))
    expect(row()).toHaveAttribute('data-state', 'gone')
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

describe('reminder rows in the chat', () => {
  const bot = { ...summary, look: { colour: 'teal', accessory: 'none' } } as unknown as ListBot
  const message = (seq: number, cards: ReminderRowCard[]): BotChatMessage => ({ seq, id: `m${seq}`, at: new Date(T0).toISOString(), author: 'bot', kind: 'text', text: 'Set.', chips: [], cards })

  it('a reminder just set never reads cancelled while the phone asks the computer about it', async () => {
    const messages = [message(1, [AUTOMATION])]
    const { bots: calls, kept } = computer([run()])
    const get = vi.fn((botId: string) => SessionBots.prototype.get.call(calls, botId))
    const bots = Object.assign(calls, fakeFollow, { chat: async () => ({ messages: [...messages] }), get, canReact: async () => false }) as ComputerBots
    render(<BotChat bot={bot} allBots={[bot]} bots={bots} findSignal={0} />)
    await pass(100)
    expect(rows()).toHaveLength(1)
    expect(get).toHaveBeenCalledTimes(1)

    let answer = () => {}
    const asked = new Promise<void>((resolve) => { answer = resolve })
    get.mockImplementationOnce(async (botId) => { await asked; return SessionBots.prototype.get.call(calls, botId) })
    kept.reminders = [{ id: 'rem_1', dueAt: fromNow(30), text: 'Stretch' }]
    messages.push(message(2, [reminder('Stretch', fromNow(30))]))
    await act(async () => { await refreshChats() })
    await pass(100)
    expect(get).toHaveBeenCalledTimes(2)
    expect(rows().map((item) => item.dataset.state)).toEqual(['on', 'on'])
    answer()
    await pass(100)
    expect(rows().map((item) => item.dataset.state)).toEqual(['on', 'on'])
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
  })
})
