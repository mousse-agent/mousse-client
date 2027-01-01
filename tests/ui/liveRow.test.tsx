// The live row of a running turn and what stands over its Working line (Timeline.tsx, heldStep.ts, SoftSwap.tsx).
import { act, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem, ThreadDisplayState, TurnStep } from '../../src/connection/types'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { installMatchMedia } from './helpers'

const at = Date.parse('2027-01-01T10:00:00Z')
const prompt: ChatItem = { id: 'q', role: 'user', kind: 'message', text: 'Run the tests', createdAt: at, status: 'done', turnId: 'run-1' }
const call = (id: string, command: string, status: ChatItem['status'] = 'done', output: unknown = 'ok'): ChatItem => ({
  id, role: 'tool', kind: 'tool', text: '', createdAt: at + 1000, status, tool: { name: 'Bash', title: '', summary: '', details: [], input: { command }, output },
})
const draw = (items: ChatItem[], phase: ThreadDisplayState['phase'] = 'tool_running', step?: TurnStep) =>
  <Timeline items={[prompt, ...items]} display={{ questions: [], phase, turnStartedAt: Date.now(), ...(step ? { step } : {}) }} active />

/** The line's words, without what fades out. */
const said = () => [...screen.getByTestId('turn-progress').querySelectorAll('.m-tl-live__words > [data-comes], .m-tl-live__more, .m-tl-live__failed')].map((words) => words.textContent).join(' ')
const spoken = () => within(screen.getByTestId('turn-live')).getByRole('status').textContent
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  installMatchMedia()
  vi.useFakeTimers({ now: at + 60_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
})
afterEach(() => vi.useRealTimers())

describe('the live row', () => {
  it('goes on to what the turn does now once the step before it could be read, and swaps it softly', async () => {
    const { rerender } = render(draw([call('1', 'npm ci', 'streaming')]))
    expect(said()).toBe('Running Bash…npm ci')
    expect(screen.getByTestId('turn-progress').querySelector('[data-leaves]')).toBeNull()
    rerender(draw([call('1', 'npm ci'), call('2', 'npm test', 'streaming')]))
    expect(said()).toBe('Running Bash…npm ci')
    await pass(620)
    expect(said()).toBe('Running Bash…npm test')
    // What it said before fades out over it, out of reach of a screen reader, and is gone a moment later.
    const leaving = screen.getByTestId('turn-progress').querySelector('.m-tl-live__words > [data-leaves]')!
    expect([leaving.textContent, leaving.getAttribute('aria-hidden')]).toEqual(['Running Bash…npm ci', 'true'])
    await pass(200)
    expect(screen.getByTestId('turn-progress').querySelector('[data-leaves]')).toBeNull()
    rerender(draw([call('1', 'npm ci'), call('2', 'npm test')], 'thinking'))
    await pass(350)
    expect(said()).toBe('Rannpm test')
    expect(screen.getByTestId('turn-progress').querySelector('.m-tl-live__icon > [data-comes] .m-tl-icon')).toHaveAttribute('data-state', 'done')
  })

  it('counts a retry down by itself, in place, and a screen reader hears it once', async () => {
    render(draw([], 'thinking', { kind: 'retrying', until: Date.now() + 3000 }))
    const words = screen.getByText('Retrying in 3s…')
    await pass(1000)
    expect(said()).toBe('Retrying in 2s…')
    expect(words).toHaveTextContent('Retrying in 2s…')
    expect(spoken()).toBe('Retrying')
    await pass(2000)
    expect(said()).toBe('Retrying…')
  })

  it('names the command the reply waits for, and how many calls run beside one', () => {
    const { unmount } = render(draw([call('1', 'npm run build')], 'thinking', { kind: 'command', command: 'npm run build' }))
    expect(said()).toBe('Waiting fornpm run build')
    unmount()
    render(draw([call('1', 'npm test', 'streaming'), call('2', 'npm run lint', 'streaming'), call('3', 'npm run typecheck', 'streaming')]))
    expect(said()).toBe('Running Bash…npm run typecheck +2 running')
  })

  it('says a call that failed once', async () => {
    render(draw([call('1', 'npm test', 'done', 'Exit code 1\nfailed')], 'thinking'))
    expect(said()).toBe('Failednpm test')
  })

  it('speaks a fast turn calmly: the latest step, at most every two seconds', async () => {
    const { rerender } = render(draw([call('1', 'one', 'streaming')]))
    expect(spoken()).toBe('Running Bash one')
    rerender(draw([call('1', 'one'), call('2', 'two', 'streaming')]))
    rerender(draw([call('1', 'one'), call('2', 'two'), call('3', 'three', 'streaming')]))
    await pass(1900)
    expect(spoken()).toBe('Running Bash one')
    await pass(100)
    expect(spoken()).toBe('Running Bash three')
  })
})

describe('a model switch', () => {
  const change: ChatItem = { id: 'sw', role: 'system', kind: 'handoff', text: '', createdAt: at + 1, status: 'done', turnId: 'run-1', handoff: { status: 'Model changed', from: 'Opus', to: 'Haiku' } }
  const answer: ChatItem = { id: 'a', role: 'assistant', kind: 'message', text: 'All pass.', createdAt: at + 9000, status: 'done', turnId: 'run-1' }
  const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('stands over the Working line from the start, and stays there', () => {
    const { rerender } = render(draw([change], 'queued'))
    const marker = screen.getByRole('status', { name: 'Model changed: Opus to Haiku' })
    expect(before(screen.getByText('Run the tests'), marker)).toBe(true)
    expect(before(marker, screen.getByTestId('work-status'))).toBe(true)
    expect(said()).toBe('Starting…')
    rerender(<Timeline items={[prompt, change, call('1', 'npm test'), answer]} display={{ questions: [], phase: 'idle' }} active={false} />)
    expect(screen.getAllByRole('status', { name: /^Model changed/ })).toEqual([marker])
    expect(before(marker, screen.getByTestId('work-status'))).toBe(true)
  })

  it('a turn with nothing else, a fork and a merge back keep their places', () => {
    const { unmount } = render(<Timeline items={[prompt, change]} display={{ questions: [], phase: 'idle' }} active={false} />)
    expect(screen.getByRole('status', { name: /^Model changed/ })).toBeInTheDocument()
    unmount()
    const fork = { ...change, createdAt: at + 2000, handoff: { status: 'Forked from Draft', to: 'Opus', transfer: 'fork' as const } }
    render(<Timeline items={[prompt, call('1', 'npm test'), answer, fork]} display={{ questions: [], phase: 'idle' }} active={false} />)
    expect(before(screen.getByText('All pass.'), screen.getByRole('status', { name: /^Forked from Draft/ }))).toBe(true)
  })
})
