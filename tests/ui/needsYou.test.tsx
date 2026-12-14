import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { BackgroundRail } from '../../src/ui/components/BackgroundRail'
import { byUrgency, NEEDS_YOU_ACTION, pageAsk, questionNeeds, revealCard, type NeedsYou } from '../../src/ui/components/needsYou'
import { botNeeds } from '../../src/ui/bots/BotChat'
import type { BackgroundJob } from '../../src/connection/backgroundWork'
import type { ChatItem } from '../../src/connection/types'
import type { BotChatMessage } from '../../src/connection/bots'

afterEach(cleanup)

const job: BackgroundJob = { key: 'job-1', kind: 'command', title: 'npm test', since: Date.now() } as BackgroundJob
const need = (kind: NeedsYou['kind'], title: string, open = vi.fn()): NeedsYou => ({ key: `${kind}:${title}`, kind, title, open })

describe('needs-you chips in the rail above the composer', () => {
  it('lead the rail, most urgent first, then the running work', () => {
    const needs = byUrgency([need('question', 'Which branch?'), need('page', 'Kaveri: type the OTP'), need('secret', 'Resend API key'), need('approval', 'Run the migration')])
    render(<BackgroundRail needs={needs} jobs={[job]} threadId="t" />)
    const rail = screen.getByRole('region', { name: 'Background work' })
    const chips = within(rail).getAllByRole('button').map((button) => button.getAttribute('data-needs-you') ?? 'work')
    expect(chips).toEqual(['approval', 'page', 'secret', 'question', 'work'])
  })

  it('give each kind its action word and icon, at the chip’s text size, with no dot or badge', () => {
    const needs = [need('page', 'Kaveri: type the OTP'), need('question', 'Which branch?'), need('approval', 'Run the migration'), need('secret', 'Resend API key')]
    render(<BackgroundRail needs={needs} jobs={[]} threadId="t" />)
    for (const entry of needs) {
      const chip = screen.getByRole('button', { name: `${entry.title}. ${NEEDS_YOU_ACTION[entry.kind]}` })
      expect(within(chip).getByText(NEEDS_YOU_ACTION[entry.kind])).toHaveClass('m-bg-pill__action')
      expect(chip.querySelector('svg.m-bg-pill__needs-icon')).not.toBeNull()
      // The whole chip is the tap target: nothing else to press inside it, and no ring, dot or badge.
      expect(chip.querySelectorAll('button')).toHaveLength(0)
      expect(chip.querySelector('.m-bg-ring')).toBeNull()
    }
    expect(NEEDS_YOU_ACTION).toEqual({ page: 'Open page', question: 'Answer', approval: 'Review', secret: 'Enter secret' })
    // Each kind's own icon.
    const icon = (kind: string) => document.querySelector(`button[data-needs-you="${kind}"] svg`)!.outerHTML
    expect(new Set(['page', 'question', 'approval', 'secret'].map(icon)).size).toBe(4)
  })

  it('reuse the running chip’s pill classes, so they share its 32 px height, padding, radius and 13 px text', () => {
    render(<BackgroundRail needs={[need('page', 'Kaveri: type the OTP')]} jobs={[job]} threadId="t" />)
    const [chip, work] = within(screen.getByRole('region', { name: 'Background work' })).getAllByRole('button')
    expect(chip).toHaveClass('m-bg-pill')
    expect(work).toHaveClass('m-bg-pill')
    expect(chip!.firstElementChild).toHaveClass('m-bg-pill__face')
    expect(work!.firstElementChild).toHaveClass('m-bg-pill__face')
    // Its own rules add only the outline and the accent, never a size of its own.
    const css = readFileSync(resolve(__dirname, '../../src/ui/theme/app.css'), 'utf8')
    const own = css.split('\n').filter((line) => line.includes('data-needs-you') || line.includes('m-bg-pill__action') || line.includes('m-bg-pill__needs-icon')).join('\n')
    expect(own).not.toMatch(/height|padding|font-size|border-radius/)
    expect(own).toContain('var(--accent)')
  })

  it('are never red', () => {
    render(<BackgroundRail needs={[need('approval', 'Run the migration'), need('page', 'Sign in')]} jobs={[]} threadId="t" />)
    for (const chip of document.querySelectorAll('button[data-needs-you]')) {
      expect(chip.outerHTML).not.toMatch(/danger|error|red|warning|attention/)
      expect(chip.querySelector('.m-bg-pill__face')).toHaveAttribute('data-tone', 'agent')
    }
    const css = readFileSync(resolve(__dirname, '../../src/ui/theme/app.css'), 'utf8')
    const own = css.split('\n').filter((line) => line.includes('data-needs-you') || line.includes('m-bg-pill__action') || line.includes('m-bg-pill__needs-icon')).join('\n')
    expect(own).not.toMatch(/danger|error|warning|red/)
  })

  it('run their action on a tap, and go away once handled', () => {
    const open = vi.fn()
    const view = render(<BackgroundRail needs={[need('question', 'Which branch?', open)]} jobs={[job]} threadId="t" />)
    fireEvent.click(screen.getByRole('button', { name: 'Which branch?. Answer' }))
    expect(open).toHaveBeenCalledOnce()
    view.rerender(<BackgroundRail needs={[]} jobs={[job]} threadId="t" />)
    expect(screen.queryByRole('button', { name: 'Which branch?. Answer' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Background work' })).toBeInTheDocument()
  })

  it('show the rail with no running work', () => {
    render(<BackgroundRail needs={[need('secret', 'Resend API key')]} jobs={[]} threadId="t" />)
    expect(screen.getByRole('button', { name: 'Resend API key. Enter secret' })).toBeInTheDocument()
  })
})

describe('what needs the person', () => {
  it('takes a thread’s questions and approvals, which go once answered', () => {
    const reveal = vi.fn()
    const needs = questionNeeds([
      { requestId: 'r1', questions: [{ id: 'approval', prompt: 'Run `rm -rf build`?\nIt deletes the folder.', options: [] }] },
      { requestId: 'r2', questions: [{ id: 'q1', prompt: 'Which branch?', options: [] }] },
    ], reveal)
    expect(needs.map((entry) => [entry.kind, entry.title])).toEqual([['approval', 'Run `rm -rf build`?'], ['question', 'Which branch?']])
    needs[1]!.open()
    expect(reveal).toHaveBeenCalledWith('r2')
    expect(questionNeeds([], reveal)).toEqual([])
  })

  it('takes a page the agent handed the person, until they write or the agent acts in the browser again', () => {
    const tool = (rawName: string, input: Record<string, unknown> = {}): ChatItem => ({ id: rawName + Math.random(), role: 'tool', text: '', createdAt: 0, kind: 'tool', tool: { name: 'Mcp', rawName, title: '', summary: '', details: [], input } })
    const user: ChatItem = { id: 'u', role: 'user', text: 'done', createdAt: 0 }
    const asked = [tool('mcp__mousse__browser_open'), tool('mcp__mousse__browser_request_human', { reason: 'Kaveri: type the OTP' })]
    expect(pageAsk(asked)).toBe('Kaveri: type the OTP')
    expect(pageAsk([...asked, { id: 'a', role: 'assistant', text: 'Tell me when done', createdAt: 0 }])).toBe('Kaveri: type the OTP')
    expect(pageAsk([...asked, user])).toBeUndefined()
    expect(pageAsk([...asked, tool('mcp__mousse__browser_act')])).toBeUndefined()
    expect(pageAsk([tool('mcp__mousse__browser_request_human')])).toBe('The agent needs you in its browser')
    expect(pageAsk([])).toBeUndefined()
  })

  it('takes a bot chat’s open asks, held actions and open questions, and none once answered', () => {
    const reveal = vi.fn()
    const messages = [
      { id: 'm1', author: 'bot', text: '', at: '', ask: { status: 'open', title: 'read your Gmail' } },
      { id: 'm2', author: 'bot', text: '', at: '', action: { status: 'open', title: 'Send the invoice' } },
      { id: 'm3', author: 'bot', text: 'Which account?\nPersonal or work.', at: '', question: { status: 'open' } },
      { id: 'm4', author: 'bot', text: '', at: '', ask: { status: 'allowed', title: 'read your Drive' } },
    ] as unknown as BotChatMessage[]
    const needs = botNeeds(messages, 'Pip', reveal)
    expect(needs.map((entry) => [entry.kind, entry.title])).toEqual([['approval', 'Pip wants to read your Gmail'], ['approval', 'Send the invoice'], ['question', 'Which account?']])
    needs[2]!.open()
    expect(reveal).toHaveBeenCalledWith('m3')
  })

  it('opens a waiting card: scrolled into view and its first control focused', () => {
    document.body.innerHTML = '<section data-needs="r9"><p>Which branch?</p><button>main</button></section>'
    const card = document.querySelector('section')!
    card.scrollIntoView = vi.fn()
    expect(revealCard('r9')).toBe(true)
    expect(card.scrollIntoView).toHaveBeenCalled()
    expect(document.activeElement).toBe(document.querySelector('button'))
    expect(revealCard('gone')).toBe(false)
  })
})
