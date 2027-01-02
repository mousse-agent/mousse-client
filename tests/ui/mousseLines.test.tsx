import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ChatItem } from '../../src/connection/types'
import { workedMs } from '../../src/ui/timeline/format'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { toChatItem } from '../../src/connection/timelineItems'
import type { DesktopMessage } from '../../src/connection/threadProjection'

const line = (fields: Partial<DesktopMessage> & Record<string, unknown>): DesktopMessage =>
  ({ id: 'l1', role: 'system', content: '', timestamp: '2026-12-08T10:00:00.000Z', ...fields }) as DesktopMessage

describe("Mousse's own lines", () => {
  it('keeps the notes it writes for agents out of the transcript, as the desktop does', () => {
    const launched = line({
      content: 'Created thread «Direct QUIC» (724dcd95-8123-4242-8db1-415de432900f) in project 0d7e889a-3f90-47fd-897a-45f17c545510: claude / opus (high reasoning), full mode, a worktree of its own, first message sent.',
      launchedThread: { threadId: '724dcd95-8123-4242-8db1-415de432900f' },
    })
    expect(toChatItem(launched)).toBeUndefined()
    expect(toChatItem(line({ content: 'Changed by an agent in thread «Reply images» (ecc23b99-0c1e-424f-a3df-c53501e156e4): sent a note' }))).toBeUndefined()
  })

  it('still shows a failed turn, shared secrets, warnings and turn ends', () => {
    expect(toChatItem(line({ content: 'The reply failed', error: { message: 'Provider down' } }))).toMatchObject({ role: 'system', status: 'error' })
    expect(toChatItem(line({ content: 'Shared API_KEY', secretShare: { shareId: 's', names: ['API_KEY'] } }))).toMatchObject({ role: 'system', text: 'Shared API_KEY', secretShare: { shareId: 's', names: ['API_KEY'] } })
    expect(toChatItem(line({ content: 'Careful', kind: 'warning' }))).toMatchObject({ kind: 'warning' })
    expect(toChatItem(line({ content: 'Turn stopped.' }))).toMatchObject({ turnEnd: { cause: 'user' } })
  })

  it('shows what changed on a watched pull request in the words for a person, no part of the turn before it', () => {
    const news = toChatItem(line({ content: 'Pull request acme/garden#7 changed. Read it before you go on.', noticeLine: 'Pull request #7: test failed, noor commented', timestamp: '2026-12-08T14:00:00.000Z' }))!
    expect(news).toMatchObject({ role: 'system', text: 'Pull request #7: test failed, noor commented' })
    const started = Date.parse('2026-12-08T10:00:00.000Z')
    const answer: ChatItem = { id: 'a', role: 'assistant', kind: 'message', text: 'Done.', createdAt: started, endedAt: started + 5000, status: 'done' }
    expect(workedMs([answer, news], started)).toBe(5000)
    render(<Timeline items={[answer, news]} display={{ questions: [] }} active={false} />)
    expect(screen.getByText('Pull request #7: test failed, noor commented')).toHaveClass('m-tl-system')
    expect(screen.queryByText(/Read it before/)).toBeNull()
  })

  it('shows shared secrets as a chip with their names, and a cleared context as a line', () => {
    const items = [
      toChatItem(line({ content: 'The user shared 2 secrets with you. Names: `EMAIL`, `TOKEN`.', secretShare: { shareId: 's', names: ['EMAIL', 'TOKEN'] } }))!,
      toChatItem(line({ id: 'l2', role: 'assistant', kind: 'context_cleared', content: 'Context cleared' }))!,
    ]
    render(<Timeline items={items} display={{ questions: [] }} active={false} />)
    // Until the computer lists the form, the chip has its names and no Revoke.
    expect(screen.getByTestId('secret-share-chip')).toHaveTextContent(/^Shared 2 secrets: EMAIL, TOKEN$/)
    expect(screen.queryByText(/shared 2 secrets with you/)).not.toBeInTheDocument()
    expect(screen.getByText('Context cleared')).toHaveClass('m-tl-system')
  })
})

describe('model switches', () => {
  const handoff = (contextHandoff: Record<string, unknown>, content = '') => toChatItem(line({ kind: 'context_handoff', content, contextHandoff }))?.handoff

  it('name the models as the desktop does, never by provider and model ids', () => {
    expect(handoff({ from: { provider: 'antigravity', model: 'gemini-4-neon', name: 'Gemini 4 Neon', effort: 'high' }, to: { provider: 'claude-subscription', model: 'opus', name: 'Claude Opus 5.5', effort: 'xhigh' } }))
      .toEqual({ status: 'Model changed', from: 'Gemini 4 Neon · High', to: 'Claude Opus 5.5 · XHigh' })
    // Stored before names were kept: a name made from the id.
    expect(handoff({ from: { provider: 'local-server-2', model: 'qwen4-35b-a3b' }, to: { provider: 'antigravity', model: 'gemini-4-neon' } }))
      .toEqual({ status: 'Model changed', from: 'Qwen4 35b A3b', to: 'Gemini 4 Neon' })
  })

  it('say a change of only the reasoning level on one line, and a fork by its own words', () => {
    expect(handoff({ from: { provider: 'claude', model: 'opus', name: 'Claude Opus 5.5', effort: 'medium' }, to: { provider: 'claude', model: 'opus', name: 'Claude Opus 5.5', effort: 'high' } }))
      .toEqual({ status: 'Reasoning', from: 'Medium', to: 'High' })
    expect(handoff({ from: { provider: 'local', model: 'qwen' }, to: { provider: 'local', model: 'qwen' }, transfer: 'fork' }, 'Forked from Dawg'))
      .toEqual({ status: 'Forked from Dawg', to: 'Qwen', transfer: 'fork' })
  })
})

describe('the handoff row', () => {
  it('reads what happened, then the models by name', () => {
    const items: ChatItem[] = [
      { id: 'u', role: 'user', kind: 'message', text: 'Go on', createdAt: 1, status: 'done' },
      { id: 'h', role: 'system', kind: 'handoff', text: '', createdAt: 2, status: 'done', handoff: { status: 'Model changed', from: 'Gemini 4 Neon · High', to: 'Claude Opus 5.5 · High' } },
      { id: 'r', role: 'system', kind: 'handoff', text: '', createdAt: 3, status: 'done', handoff: { status: 'Reasoning', from: 'Medium', to: 'High' } },
      // A Mousse line that still shows (a failed turn) is quiet left-aligned text.
      { id: 'e', role: 'system', kind: 'message', text: 'The reply failed', createdAt: 4, status: 'error' },
    ]
    render(<Timeline items={items} display={{ questions: [] }} active={false} />)
    expect(screen.getByRole('status', { name: 'Model changed: Gemini 4 Neon · High to Claude Opus 5.5 · High' })).toHaveTextContent('Model changedGemini 4 Neon · High→Claude Opus 5.5 · High')
    expect(screen.getByRole('status', { name: 'Reasoning: Medium to High' })).toBeInTheDocument()
    expect(screen.getByText('The reply failed')).toHaveClass('m-tl-system', 'm-tl-system--error')
  })
})
