// Now → Reminders on the phone: each reminder is one compact row with a short title and a quiet line of when; its whole
// text, ids and details open in a sheet on a tap. Cancel is its own button, and closing the sheet never cancels.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotDetail, BotReminderItem, ComputerBots, ListBot } from '../../src/connection/bots'
import { BotPage } from '../../src/ui/bots/BotPage'
import { REMINDER_TITLE_MAX, reminderFallback, reminderHasMore, reminderTitle } from '../../src/ui/bots/reminderText'
import { demoReminders } from '../../src/ui/dev/longMessages'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { installMatchMedia } from './helpers'

const fromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const [brief, timeWake, threadWake, rotate, audit] = demoReminders(fromNow) as [BotReminderItem, BotReminderItem, BotReminderItem, BotReminderItem, BotReminderItem]

describe('a reminder’s title', () => {
  it('is the first sentence of a wake-up’s brief, without its links and ids', () => {
    const title = reminderTitle(brief)
    expect(title).toBe('Check whether acme/relay#4821 merged')
    expect(reminderHasMore(brief)).toBe(true)
  })

  it('leaves out Markdown marks, and brackets or words that only held an id', () => {
    expect(reminderTitle(rotate)).toBe('Rotate the staging deploy key')
    expect(reminderTitle(audit)).toBe('Run the weekly dependency audit and open an issue for anything critical')
    expect(reminderTitle({ text: 'Ping the reviewer about the retry (thread mousse://thread/3f2a9c1e-7b4d-4e8a-9c2f-1a2b3c4d5e6f).' })).toBe('Ping the reviewer about the retry')
    expect(reminderTitle({ text: 'Look at the failing build, run 9876543210' })).toBe('Look at the failing build')
    expect(reminderTitle({ text: 'Merge it once green, request id 0b9e6c2a-55aa-4f1e-8d7c-2e9f1a0b3c4d.' })).toBe('Merge it once green')
  })

  it('keeps what a person reads in a bracket, dropping only its id', () => {
    expect(reminderTitle({ text: 'Delete old backups (only after verifying restore; run 9876543210).' })).toBe('Delete old backups (only after verifying restore)')
  })

  it('keeps the words after a long link, bare or in Markdown', () => {
    const url = `https://example.com/${'x'.repeat(450)}`
    expect(reminderTitle({ text: `${url} Check the report.` })).toBe('Check the report')
    expect(reminderTitle({ text: `[Check the report](${url}) before noon.` })).toBe('Check the report before noon')
    expect(reminderTitle({ text: `[Check the report](${'x'.repeat(20000)}) before noon.` })).toBe('Check the report before noon')
    expect(reminderTitle({ text: '['.repeat(20000) })).toBe(`${'['.repeat(REMINDER_TITLE_MAX - 1)}…`)
    const started = performance.now()
    reminderTitle({ text: `${'[a](x'.repeat(20000)} end` })
    reminderTitle({ text: `${'[a]('.repeat(20000)} end` })
    expect(performance.now() - started).toBeLessThan(100)
  })

  it('reads a long first line quickly, however it is made', () => {
    const started = performance.now()
    const title = reminderTitle({ text: 'word-'.repeat(8000) })
    expect(performance.now() - started).toBeLessThan(50)
    expect(title.length).toBeLessThanOrEqual(REMINDER_TITLE_MAX)
  })

  it('keeps short everyday words, numbers and references a person reads', () => {
    expect(reminderTitle({ text: 'Pay the electricity bill' })).toBe('Pay the electricity bill')
    expect(reminderTitle({ text: 'Call Sam at 18:30 about PR #12.' })).toBe('Call Sam at 18:30 about PR #12')
    expect(reminderTitle({ text: 'Water the plants...' })).toBe('Water the plants...')
  })

  it('says what a wake-up with no words does', () => {
    expect(reminderTitle(timeWake)).toBe('Follow up in the chat')
    expect(reminderTitle(threadWake)).toBe('Follow up when “Fix the flaky relay test” is done')
    expect(reminderFallback({ work: true })).toBe('Start work')
    expect(reminderFallback({})).toBe('Reminder')
    expect(reminderHasMore(timeWake)).toBe(false)
    const longWait = `when ${'a very long thread title '.repeat(10)}is done`
    expect(reminderTitle({ text: '', wake: longWait }).length).toBeLessThanOrEqual(REMINDER_TITLE_MAX)
  })

  it('keeps a reminder that is only a link or an id as written, and cuts a long one', () => {
    expect(reminderTitle({ text: 'https://example.com/report' })).toBe('https://example.com/report')
    const long = reminderTitle({ text: 'word '.repeat(60) })
    expect(long.length).toBeLessThanOrEqual(REMINDER_TITLE_MAX)
    expect(long.endsWith('…')).toBe(true)
  })
})

const bot: ListBot = { id: 'b1', name: 'Juno', description: '', look: { colour: 'purple' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' } as ListBot

function page(reminders: BotReminderItem[]) {
  let detail: BotDetail = { summary: bot, permissions: [], runs: [], reminders }
  const cancelReminder = vi.fn(async (_bot: string, id: string) => {
    detail = { ...detail, reminders: detail.reminders!.filter((entry) => entry.id !== id) }
    return detail
  })
  const bots = { get: async () => detail, memory: async () => [], cancelReminder } as unknown as ComputerBots
  render(<BotPage bot={bot} bots={bots} tab="now" live onTab={vi.fn()} onClose={vi.fn()} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} />)
  return { cancelReminder }
}

const row = async (title: string) => (await screen.findAllByTestId('bot-reminder-row')).find((entry) => entry.textContent?.includes(title))!

beforeEach(() => { installMatchMedia(); resetBackLayers() })
afterEach(() => vi.unstubAllGlobals())

describe('Now → Reminders rows', () => {
  it('shows one short line for each, never the brief or its ids', async () => {
    page([brief, timeWake, rotate])
    const wake = await row('Check whether acme/relay#4821 merged')
    expect(wake.querySelector('.bot-own-row__title')).toHaveTextContent(/^Check whether acme\/relay#4821 merged$/)
    expect(wake.querySelector('.bot-own-row__meta')).toHaveTextContent('in 5h · when acme/relay#4821 merges')
    const page_ = screen.getByRole('region', { name: 'Reminders' })
    expect(page_).not.toHaveTextContent('mousse://thread')
    expect(page_).not.toHaveTextContent('0b9e6c2a')
    expect(page_).not.toHaveTextContent('dlg_7Hq2kLm9Pz')
    // A wake-up with no words says what it does, and its time.
    const bare = await row('Follow up in the chat')
    expect(bare.querySelector('.bot-own-row__meta')).toHaveTextContent(/^in 40 min$/)
    const open = within(wake).getByRole('button', { name: 'Check whether acme/relay#4821 merged' })
    expect(open).toHaveAttribute('aria-haspopup', 'dialog')
  })

  it('opens the whole text, its wait, time and id in a sheet, and closing it cancels nothing', async () => {
    const { cancelReminder } = page([brief, rotate])
    fireEvent.click(within(await row('Check whether')).getByRole('button', { name: 'Check whether acme/relay#4821 merged' }))
    const sheet = await screen.findByRole('dialog', { name: 'Check whether acme/relay#4821 merged' })
    const detail = within(sheet).getByTestId('bot-reminder-detail')
    expect(detail).toHaveTextContent(brief.text)
    expect(detail).toHaveTextContent('Follow-up')
    expect(detail).toHaveTextContent('Waits for')
    expect(detail).toHaveTextContent('When acme/relay#4821 merges')
    expect(detail).toHaveTextContent('rem_wake_7Hq2kLm9Pz')
    // Android's Back closes the sheet, as Escape and its X do, and leaves the reminder alone.
    act(() => { closeTopLayer() })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(within(await row('Rotate')).getByRole('button', { name: 'Rotate the staging deploy key' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(cancelReminder).not.toHaveBeenCalled()
    expect(screen.getAllByTestId('bot-reminder-row')).toHaveLength(2)
  })

  it('cancels from its sheet with a button of its own, and closes the sheet', async () => {
    const { cancelReminder } = page([brief, rotate])
    fireEvent.click(within(await row('Rotate')).getByRole('button', { name: 'Rotate the staging deploy key' }))
    const sheet = await screen.findByRole('dialog', { name: 'Rotate the staging deploy key' })
    expect(within(sheet).getByTestId('bot-reminder-detail')).toHaveTextContent('staging/deploy-key')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel reminder' }))
    await waitFor(() => expect(cancelReminder).toHaveBeenCalledWith('b1', 'rem_rotate_key'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(screen.getAllByTestId('bot-reminder-row')).toHaveLength(1))
  })

  it('cancels from the row’s own button without opening the sheet', async () => {
    const { cancelReminder } = page([timeWake, threadWake])
    fireEvent.click(within(await row('“Fix the flaky relay test”')).getByRole('button', { name: 'Cancel reminder: Follow up when “Fix the flaky relay test” is done' }))
    await waitFor(() => expect(cancelReminder).toHaveBeenCalledWith('b1', 'rem_wake_9Xa1'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says a follow-up with no note carries on in the chat', async () => {
    page([timeWake])
    fireEvent.click(within(await row('Follow up in the chat')).getByRole('button', { name: 'Follow up in the chat' }))
    const sheet = await screen.findByRole('dialog', { name: 'Follow up in the chat' })
    expect(within(sheet).getByText('Juno carries on in the chat then, with no note of its own.')).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Cancel follow-up' })).toBeInTheDocument()
  })
})
