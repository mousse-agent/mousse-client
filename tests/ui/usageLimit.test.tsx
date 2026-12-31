import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ChatItem, RunPause, ThreadDisplayState } from '../../src/connection/types'
import type { BotChatMessage, ListBot } from '../../src/connection/bots'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { PausedRunNotice } from '../../src/ui/components/PausedRunNotice'
import { ErrorLine } from '../../src/ui/bots/BotChat'
import { botHeaderStatus, botRowLine, chatRows } from '../../src/ui/bots/botChatShape'
import { pinnedOf } from '../../src/ui/bots/BotChat'
import { toChatItem } from '../../src/connection/timelineItems'
import { formatResetAt } from '../../src/ui/lib/pausedRun'
import { collapseBotLimits, collapseUsageLimits, isUsageLimitError, usageLimitLine } from '../../src/ui/lib/usageLimit'

afterEach(cleanup)

const idle: ThreadDisplayState = { questions: [] }
const now = Date.now()
const reset = now + 2 * 3_600_000
const user = (id: string): ChatItem => ({ id, role: 'user', kind: 'message', text: 'Go on', createdAt: 1_000, status: 'done' })
const failed = (id: string, error: ChatItem['error']): ChatItem => ({ id, role: 'assistant', kind: 'message', text: '', createdAt: 2_000, status: 'done', error })

describe('usage limits are calm', () => {
  it('knows a usage limit by its code or an older computer’s text', () => {
    expect(isUsageLimitError({ code: 'provider_usage_limit', message: 'The provider usage limit was reached.' })).toBe(true)
    expect(isUsageLimitError({ message: '429 {"type":"error","error":{"type":"rate_limit_error"}}' })).toBe(true)
    expect(isUsageLimitError({ code: 'provider_error', message: "This request would exceed your account's rate limit." })).toBe(true)
    expect(isUsageLimitError({ code: 'provider_auth_invalid', message: 'Sign in again.' })).toBe(false)
    expect(isUsageLimitError({ code: 'tool_failed', message: 'usage limit in the docs' })).toBe(false)
  })

  it('reads the reset the computer sends with the error', () => {
    const item = toChatItem({ id: 'm1', role: 'assistant', content: '', createdAt: 1, error: { code: 'provider_usage_limit', message: 'The provider usage limit was reached.', details: { resetsAt: new Date(reset).toISOString(), estimated: false } } } as never)
    expect(item?.error).toMatchObject({ code: 'provider_usage_limit', resetsAt: reset })
    expect(usageLimitLine(item?.error, now)).toBe(`Usage limit reached. Paused until ${formatResetAt(reset, now)}.`)
    expect(usageLimitLine({ resetsAt: reset, estimated: true }, now)).toBe('Usage limit reached.')
  })

  it('shows a usage-limit error as one calm line with the reset time, not a red error', () => {
    render(<Timeline items={[user('u1'), failed('a1', { code: 'provider_usage_limit', message: 'The provider usage limit was reached.', resetsAt: reset })]} display={idle} active={false} />)
    const note = screen.getByTestId('usage-limit')
    expect(note).toHaveTextContent(`Usage limit reached. Paused until ${formatResetAt(reset, now)}.`)
    expect(note).toHaveAttribute('role', 'status')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('collapses usage-limit errors in a row into one', () => {
    const legacy = (id: string) => failed(id, { code: 'provider_rate_limited', message: '429 rate_limit_error: over the limit' })
    const items = [user('u1'), legacy('a1'), legacy('a2'), legacy('a3')]
    expect(collapseUsageLimits(items).map((item) => item.id)).toEqual(['u1', 'a3'])
    // A paused notice says it already: the trailing ones go.
    expect(collapseUsageLimits(items, true).map((item) => item.id)).toEqual(['u1'])
    render(<Timeline items={items} display={idle} active={false} />)
    expect(screen.getAllByTestId('usage-limit')).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps a real failure red', () => {
    render(<Timeline items={[user('u1'), failed('a1', { code: 'provider_auth_invalid', message: 'Sign in again.' })]} display={idle} active={false} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Provider error')
    expect(screen.queryByTestId('usage-limit')).toBeNull()
  })

  it('shows a run that failed on a usage limit calmly', () => {
    render(<Timeline items={[user('u1')]} display={{ questions: [], phase: 'failed', turnError: 'rate_limit_error: usage limit' }} active={false} />)
    expect(screen.getByTestId('usage-limit')).toHaveTextContent('Usage limit reached.')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows a subagent that hit a usage limit as a calm line', () => {
    const task: ChatItem = {
      id: 'k1', role: 'tool', kind: 'tool', text: '', createdAt: 3_000, status: 'error',
      tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: 'Survey reconnect UX' }, output: 'Failed: provider_usage_limit. The provider usage limit was reached.' },
    }
    render(<Timeline items={[user('u1'), task]} display={{ questions: [], phase: 'streaming' }} active />)
    const row = screen.getByRole('button', { name: 'Survey reconnect UX, Hit a usage limit' })
    expect(row).toHaveTextContent('Hit a usage limit')
    expect(screen.getByTestId('tool-task')).toHaveAttribute('data-state', 'limited')
  })

  it('heads the paused notice as the desktop does and never tries again by itself', () => {
    vi.useFakeTimers()
    try {
      const onAction = vi.fn(() => Promise.resolve())
      const pause: RunPause = { runId: 'r1', until: Date.now() + 60_000, estimated: false, autoResume: false }
      const { rerender } = render(<PausedRunNotice pause={pause} queued={false} onAction={onAction} />)
      expect(screen.getByTestId('paused-run')).toHaveTextContent(/^Usage limit reached · resets /)
      rerender(<PausedRunNotice pause={{ ...pause, again: true }} queued={false} onAction={onAction} />)
      expect(screen.getByTestId('paused-run')).toHaveTextContent(/^Still limited/)
      vi.advanceTimersByTime(10 * 60_000)
      expect(onAction).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a bot at its usage limit', () => {
  const bot = (extra: Partial<ListBot> = {}) => ({ id: 'b1', name: 'Scout', state: 'paused', stateText: 'Paused until 14:00', ...extra }) as ListBot
  const limitMessage = (id: string, text = 'Paused until 14:00 (your Claude usage limit)'): BotChatMessage =>
    ({ seq: 1, kind: 'text', id, author: 'bot', at: '2026-12-14T10:00:00Z', text: '', chips: [], error: { text, action: { kind: 'resume', label: 'Resume' } } }) as BotChatMessage

  it('says until when in the bot list and the chat header', () => {
    expect(botRowLine(bot()).text).toBe('Paused until 14:00')
    expect(botHeaderStatus(bot(), { typing: false, offline: false })?.label).toBe('Paused until 14:00')
    expect(botRowLine(bot({ stateText: 'Paused' })).text).toBe('Paused')
  })

  it('draws the computer’s usage-limit note calmly', () => {
    render(<ErrorLine error={limitMessage('m1').error!} onResume={() => {}} />)
    const line = screen.getByTestId('bot-usage-limit')
    expect(line).toHaveTextContent('Paused until 14:00 (your Claude usage limit)')
    expect(line).toHaveClass('is-limit')
  })

  it('draws an older computer’s rate-limit error as one calm line', () => {
    render(<ErrorLine error={{ text: 'Provider error: 429 rate_limit_error' }} onResume={() => {}} />)
    expect(screen.getByTestId('bot-usage-limit')).toHaveTextContent('Usage limit reached.')
  })

  it('keeps a real failure red', () => {
    render(<ErrorLine error={{ text: 'Sign in to Claude', action: { kind: 'sign_in', label: 'Sign in' } }} onResume={() => {}} />)
    expect(screen.queryByTestId('bot-usage-limit')).toBeNull()
    expect(screen.getByRole('status')).not.toHaveClass('is-limit')
  })

  it('collapses runs that hit the limit in a row into one note, and pins it only until its own row is in', () => {
    const messages = [limitMessage('m1'), limitMessage('m2'), limitMessage('m3')]
    const { rows } = chatRows(messages, 'Scout')
    expect(rows.map((row) => (row.kind === 'message' ? row.message.id : row.id))).toEqual(['m3'])
    // While the bot is paused, its pause line says it: the runs before it go too.
    expect(collapseBotLimits([...messages, { ...limitMessage('m4'), author: 'owner', error: undefined, text: 'Hi' }], 'm3').map((message) => message.id)).toEqual(['m4'])
    expect(collapseBotLimits(messages, 'm3').map((message) => message.id)).toEqual([])
    // The limit's own row is in the chat: nothing pinned. A limit whose row has not loaded is pinned as its calm line.
    expect(pinnedOf(messages, { name: 'Scout', state: 'idle', error: { text: 'Paused until 14:00 (your Claude usage limit)' } })).toEqual([])
    expect(pinnedOf(messages, { name: 'Scout', state: 'idle', error: { text: 'Provider error: 429 rate_limit_error' } })).toEqual([{ kind: 'limit', text: 'Usage limit reached.' }])
  })

  it('never folds away a usage-limit message with something else to act on, and pins the calm line until one loads', () => {
    const held = { ...limitMessage('h1'), action: { id: 'act', title: 'Send the reply', status: 'held' } }
    const pick = { ...limitMessage('p1'), error: { text: 'Paused until 14:00 (your Claude usage limit)', action: { kind: 'pick_model' as const, label: 'Pick a model' } } }
    expect(collapseBotLimits([held, limitMessage('m9')]).map((message) => message.id)).toEqual(['h1', 'm9'])
    expect(collapseBotLimits([pick, limitMessage('m9')]).map((message) => message.id)).toEqual(['p1', 'm9'])
    // An unpaused bot whose limit row has not loaded yet: its calm line is pinned rather than nothing showing.
    expect(pinnedOf([], { name: 'Scout', state: 'idle', error: { text: 'Provider error: 429 rate_limit_error' } })).toEqual([{ kind: 'limit', text: 'Usage limit reached.' }])
    // Only the row for this very limit counts: an older limit's row still leaves the current one pinned, calmly.
    const older = limitMessage('o1', 'Paused until 09:00 (your Claude usage limit)')
    expect(pinnedOf([older], { name: 'Scout', state: 'idle', error: { text: 'Paused until 14:00 (your Claude usage limit)' } })).toEqual([{ kind: 'limit', text: 'Paused until 14:00 (your Claude usage limit)' }])
    expect(pinnedOf([older, limitMessage('n1', 'Paused until 14:00 (your Claude usage limit)')], { name: 'Scout', state: 'idle', error: { text: 'Paused until 14:00 (your Claude usage limit)' } })).toEqual([])
  })

  it('never folds away a usage-limit message that also asks a question or shows an applet', () => {
    const asks = { ...limitMessage('q1'), questions: [{ id: 'q', text: 'Which inbox?', options: [{ label: 'Work' }] }] }
    const applet = { ...limitMessage('a1'), applets: [{ reference: { appletId: 'x', revisionId: 'r' } }] }
    expect(collapseBotLimits([asks, limitMessage('m9')]).map((message) => message.id)).toEqual(['q1', 'm9'])
    // The pause line itself shows under the chat (m9), and the applet message before it stays.
    expect(collapseBotLimits([applet, limitMessage('m9')], 'm9').map((message) => message.id)).toEqual(['a1'])
  })
})
