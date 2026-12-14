import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BackgroundRail } from '../../src/ui/components/BackgroundRail'
import { botPageNeeds, NEEDS_YOU_ACTION, pageAsk, threadPageNeeds, type NeedsYou } from '../../src/ui/components/needsYou'
import type { BackgroundJob } from '../../src/connection/backgroundWork'
import type { ChatItem } from '../../src/connection/types'
import type { BotChatMessage, ListBot } from '../../src/connection/bots'
import { installMatchMedia, renderApp } from './helpers'

afterEach(cleanup)

const job: BackgroundJob = { key: 'job-1', kind: 'command', title: 'npm test', since: Date.now() } as BackgroundJob
const page = (title: string, open = vi.fn()): NeedsYou => ({ key: `page:thread:${title}`, kind: 'page', title, open })
const tool = (rawName: string, input: Record<string, unknown> = {}): ChatItem => ({ id: rawName + Math.random(), role: 'tool', text: '', createdAt: 0, kind: 'tool', tool: { name: 'Mcp', rawName, title: '', summary: '', details: [], input } })
const asked = (reason: string) => [tool('mcp__mousse__browser_open'), tool('mcp__mousse__browser_request_human', { reason })]

describe('a page chip in the rail above the composer', () => {
  it('leads the rail, with Open page, a globe, an accent outline, and the whole chip to tap', () => {
    const open = vi.fn()
    render(<BackgroundRail needs={[page('Kaveri: type the OTP', open)]} jobs={[job]} threadId="t" />)
    const chips = within(screen.getByRole('region', { name: 'Background work' })).getAllByRole('button')
    expect(chips.map((chip) => chip.getAttribute('data-needs-you') ?? 'work')).toEqual(['page', 'work'])
    const chip = chips[0]!
    expect(chip).toHaveAccessibleName('Kaveri: type the OTP. Open page')
    expect(within(chip).getByText('Open page')).toHaveClass('m-bg-pill__action')
    expect(chip.querySelector('svg.m-bg-pill__needs-icon')).not.toBeNull()
    expect(chip.querySelectorAll('button')).toHaveLength(0)
    // The rail's own pill: the running chip's classes, and no size rules of its own.
    expect(chip).toHaveClass('m-bg-pill')
    expect(chip.firstElementChild).toHaveClass('m-bg-pill__face')
    const css = readFileSync(resolve(__dirname, '../../src/ui/theme/app.css'), 'utf8')
    const own = css.split('\n').filter((line) => line.includes('data-needs-you') || line.includes('m-bg-pill__action') || line.includes('m-bg-pill__needs-icon')).join('\n')
    expect(own).not.toMatch(/height|padding|font-size|border-radius|danger|error|warning|red/)
    fireEvent.click(chip)
    expect(open).toHaveBeenCalledOnce()
    expect(NEEDS_YOU_ACTION).toEqual({ page: 'Open page' })
  })
})

describe('what goes in the rail', () => {
  it('takes a thread’s page while its agent waits on the person in its browser, one chip for the thread', () => {
    const open = vi.fn()
    expect(threadPageNeeds('t1', asked('Kaveri: type the OTP'), open)).toEqual([{ key: 'page:thread:t1', kind: 'page', title: 'Kaveri: type the OTP', open }])
    // A reminder in the reply, or the same ask made again, keeps one chip.
    const reminded = [...asked('Kaveri: type the OTP'), { id: 'a', role: 'assistant', text: 'Still need your answer', createdAt: 0 } as ChatItem, tool('mcp__mousse__browser_request_human', { reason: 'Kaveri: type the OTP' })]
    expect(threadPageNeeds('t1', reminded, open)).toHaveLength(1)
    // Handed back by writing, or the agent acting in its browser again: gone.
    expect(threadPageNeeds('t1', [...asked('x'), { id: 'u', role: 'user', text: 'done', createdAt: 0 }], open)).toEqual([])
    expect(threadPageNeeds('t1', [...asked('x'), tool('mcp__mousse__browser_act')], open)).toEqual([])
    expect(pageAsk([tool('mcp__mousse__browser_request_human')])).toBe('The agent needs you in its browser')
  })

  const bot = (fields: Partial<ListBot>) => ({ id: 'b1', state: 'needs_you', ...fields }) as Pick<ListBot, 'id' | 'state' | 'browser'>
  const openCard = { id: 'm1', author: 'bot', text: 'Which account?', at: '', question: { status: 'open' } } as unknown as BotChatMessage

  it('takes a bot’s page from what its browser asks (`BotSummary.browser.asks`)', () => {
    const open = vi.fn()
    expect(botPageNeeds(bot({ browser: { title: 'Kaveri', site: 'kaveri.bank', asks: 'Type the OTP' } }), [], open))
      .toEqual([{ key: 'page:bot:b1:kaveri.bank', kind: 'page', title: 'Type the OTP', open }])
    // A computer that sends `asks` and asks nothing: no chip, however the bot waits.
    expect(botPageNeeds(bot({ browser: { title: 'Kaveri', site: 'kaveri.bank', asks: '' } }), [], open)).toEqual([])
    expect(botPageNeeds(bot({ state: 'working', browser: { title: 'Kaveri', site: 'kaveri.bank' } }), [], open)).toEqual([])
  })

  it('on an older computer without `asks`: a bot that waits on its owner with a page open, and no card saying why', () => {
    const open = vi.fn()
    const older = bot({ browser: { title: 'Kaveri sign-in', site: 'kaveri.bank' } })
    expect(botPageNeeds(older, [], open)).toEqual([{ key: 'page:bot:b1:kaveri.bank', kind: 'page', title: 'Kaveri sign-in', open }])
    // An open question explains the wait: it is a card, and no page chip.
    expect(botPageNeeds(older, [openCard], open)).toEqual([])
    expect(botPageNeeds(bot({}), [], open)).toEqual([])
  })
})

describe('questions, approvals, asks and secrets', () => {
  beforeEach(() => installMatchMedia())
  afterEach(() => vi.unstubAllGlobals())

  it('stay as cards: a thread waiting on a question and an approval has no chip for them', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-showcase' }] })
    await screen.findAllByTestId('question-prompt')
    expect(document.querySelector('[data-needs-you]')).toBeNull()
    expect(screen.queryByRole('button', { name: /\. (Answer|Review|Enter secret)$/ })).toBeNull()
  })

  it('stay as cards in a bot chat: its open ask is pinned as before, with no chip in the rail', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    await screen.findByPlaceholderText('Message Pip')
    await waitFor(() => expect(within(screen.getByRole('status', { name: 'Waiting on you' })).getByRole('button', { name: 'Pip wants to read your Gmail' })).toBeInTheDocument())
    expect(document.querySelector('[data-needs-you]')).toBeNull()
  })
})
