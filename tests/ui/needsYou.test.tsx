import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BotBoxBar } from '../../src/ui/bots/BotBoxBar'
import { botPageNeeds, NEEDS_YOU_ACTION, type NeedsYou } from '../../src/ui/components/needsYou'
import type { BackgroundJob } from '../../src/connection/backgroundWork'
import type { BotChatMessage, ListBot } from '../../src/connection/bots'
import { installMatchMedia, renderApp } from './helpers'

afterEach(cleanup)

const job: BackgroundJob = { key: 'job-1', kind: 'command', title: 'npm test', since: Date.now() } as BackgroundJob
const page = (title: string, open = vi.fn()): NeedsYou => ({ key: `page:bot:${title}`, kind: 'page', title, open })

describe('a page the bot asks its owner to step in on, above the message box', () => {
  it('comes before the work, is one tap, and says what the tap does', () => {
    const open = vi.fn()
    const props = { bot: { id: 'b1', name: 'Kaveri' }, pinned: [], onShow: vi.fn(), waiting: [], secrets: { requests: [], status: {}, elsewhere: [], scope: 's', threadId: 't', onAnswer: vi.fn() }, onDismissError: vi.fn(), behind: false, onRetry: vi.fn(), goTo: () => undefined } as unknown as Parameters<typeof BotBoxBar>[0]
    const view = render(<BotBoxBar {...props} needs={[page('Kaveri: type the OTP', open)]} jobs={[job]} onOpenWork={vi.fn()} />)
    const bar = within(view.container).getByRole('region', { name: 'Above the message box' })
    const row = within(bar).getByRole('group', { name: 'Waiting on you' })
    expect(within(bar).queryByRole('group', { name: 'Background work' })).toBeNull()
    expect(within(bar).getByRole('button', { name: 'Show 1 more' })).toBeInTheDocument()
    expect(row).toHaveTextContent('Open page')
    fireEvent.click(within(row).getByRole('button', { name: 'Kaveri: type the OTP. Open page' }))
    expect(open).toHaveBeenCalledOnce()
    expect(NEEDS_YOU_ACTION).toEqual({ page: 'Open page' })
  })
})

describe('which pages those are', () => {
  const bot = (fields: Partial<ListBot>) => ({ id: 'b1', state: 'needs_you', ...fields }) as Pick<ListBot, 'id' | 'state' | 'browser'>
  const openCard = { id: 'm1', author: 'bot', text: 'Which account?', at: '', questions: [{ status: 'open' }] } as unknown as BotChatMessage

  it('takes a bot’s page from what its browser asks (`BotSummary.browser.asks`)', () => {
    const open = vi.fn()
    expect(botPageNeeds(bot({ browser: { title: 'Kaveri', site: 'kaveri.bank', asks: 'Type the OTP' } }), [], open))
      .toEqual([{ key: 'page:bot:b1:kaveri.bank', kind: 'page', title: 'Type the OTP', open }])
    // A computer that sends `asks` and asks nothing: no row, however the bot waits.
    expect(botPageNeeds(bot({ browser: { title: 'Kaveri', site: 'kaveri.bank', asks: '' } }), [], open)).toEqual([])
    expect(botPageNeeds(bot({ state: 'working', browser: { title: 'Kaveri', site: 'kaveri.bank' } }), [], open)).toEqual([])
  })

  it('on an older computer without `asks`: a bot that waits on its owner with a page open, and no card saying why', () => {
    const open = vi.fn()
    const older = bot({ browser: { title: 'Kaveri sign-in', site: 'kaveri.bank' } })
    expect(botPageNeeds(older, [], open)).toEqual([{ key: 'page:bot:b1:kaveri.bank', kind: 'page', title: 'Kaveri sign-in', open }])
    // An open question explains the wait: it is a card, and no page row.
    expect(botPageNeeds(older, [openCard], open)).toEqual([])
    expect(botPageNeeds(bot({}), [], open)).toEqual([])
  })
})

describe('questions, approvals, asks and secrets', () => {
  beforeEach(() => installMatchMedia())
  afterEach(() => vi.unstubAllGlobals())

  it('stay as cards: a thread waiting on a question has no row for it', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-showcase' }] })
    await screen.findAllByTestId('question-prompt')
    expect(screen.queryByRole('group', { name: 'Waiting on you' })).toBeNull()
    expect(screen.queryByRole('button', { name: /\. (Answer|Review|Enter secret)$/ })).toBeNull()
  })

  it('stay as cards in a bot chat: its open ask is pinned as before, once', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    await screen.findByPlaceholderText('Message Pip')
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Waiting on you' })).getByRole('button', { name: /^Pip wants to read your Gmail/ })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /\. Open page$/ })).toBeNull()
  })
})
