import { createRef } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll } from 'vitest'
import type { ChatItem, SteerWait, SteerWaitRef, ThreadDisplayState } from '../../src/connection/types'
import { JumpToLatest } from '../../src/ui/components/JumpToLatest'
import { Timeline, type TurnWindow } from '../../src/ui/timeline/Timeline'
import { Markdown, keepLiteralBackslashes } from '../../src/ui/timeline/Markdown'
import { toChatItem } from '../../src/connection/timelineItems'
import { SubagentProvidersContext } from '../../src/ui/lib/subagentProvider'
import { OfflineComputerContext } from '../../src/ui/timeline/context'

afterEach(() => cleanup())
// The highlighter is a lazy chunk; load it up front so its first compile does not eat the waitFor timeout.
beforeAll(() => import('../../src/ui/timeline/highlight'))

const at = Date.parse('2026-10-21T10:00:00Z')
const items: ChatItem[] = [
  { id: 'u1', role: 'user', kind: 'message', text: 'Fix the relay', createdAt: at, status: 'done', files: [{ name: 'log.txt' }], references: [{ kind: 'file', title: 'relay.ts' }] },
  { id: 't1', role: 'assistant', kind: 'thinking', text: '**Reading** the relay code', createdAt: at + 1000, status: 'done' },
  {
    id: 'b1',
    role: 'tool',
    kind: 'tool',
    text: '',
    createdAt: at + 2000,
    status: 'done',
    tool: { name: 'Bash', title: 'Run', summary: '', details: [], input: { command: 'npm test -- relay' }, output: { stdout: '4 passed', exitCode: 0 } },
  },
  {
    id: 'e1',
    role: 'tool',
    kind: 'tool',
    text: '',
    createdAt: at + 3000,
    status: 'done',
    tool: { name: 'Edit', title: 'Edit', summary: '', details: [], input: { file_path: '/w/src/relay.ts', old_string: 'retry(1)', new_string: 'retry(3)' } },
  },
  {
    id: 'a1',
    role: 'assistant',
    kind: 'message',
    text: 'Done. See the table:\n\n| Case | Result |\n|---|---|\n| retry | ok |\n\n```ts\nconst retries = 3\n```\n\n[Docs](https://example.com) and <b>raw</b>',
    createdAt: at + 60_000,
    status: 'done',
    meta: { modelName: 'claude', tokensUsed: 1200, totalResponseTimeMs: 4200, tokensPerSecond: 41.5 },
  },
  { id: 'u2', role: 'user', kind: 'message', text: 'Make a plan for the rest', createdAt: at + 120_000, status: 'done' },
  { id: 'p1', role: 'assistant', kind: 'plan', text: '1. Step', createdAt: at + 121_000, status: 'done', plan: { title: 'Finish relay', markdown: '1. Step' } },
]
const idle: ThreadDisplayState = { questions: [] }
/** Opens every older answer of a turn, which is one row until then. */
const openOlder = () => { for (let row; (row = screen.queryAllByTestId('older-answer')[0]);) fireEvent.click(row) }

describe('timeline', () => {
  it('renders turns like the desktop: groups, cards, markdown, toolbar and edits', async () => {
    const { container } = render(<Timeline items={items} display={idle} active={false} />)
    // User pills and bubble.
    expect(screen.getByText('Fix the relay')).toBeInTheDocument()
    expect(screen.getByText('log.txt')).toBeInTheDocument()
    expect(screen.getByText('relay.ts')).toBeInTheDocument()
    // The finished turn folds its work behind its Worked line; the answer stays.
    expect(screen.queryByTestId('tool-group')).not.toBeInTheDocument()
    const worked = screen.getByRole('button', { name: 'Worked for 1m' })
    expect(worked).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(worked)
    // The thought and the two calls are one group, headed by the thought with a tag of what the calls did.
    const group = screen.getByRole('button', { name: /Reading the relay code · 2 actions/ })
    expect(group).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(group)
    expect(screen.getByRole('button', { name: /npm test -- relay/ })).toBeInTheDocument()
    const edit = screen.getByRole('button', { name: /Edited relay\.ts/ })
    expect(within(edit).getByText('+1')).toBeInTheDocument()
    fireEvent.click(edit)
    expect(screen.getByRole('table', { name: 'Changes to relay.ts' })).toHaveTextContent('retry(3)')
    // Markdown: table, highlighted code, safe link, raw HTML as text.
    expect(screen.getByRole('columnheader', { name: 'Case' }).closest('table')).toHaveTextContent('retry')
    expect(screen.getByText('ts')).toBeInTheDocument()
    // The highlighter loads on first use (preloaded above), then colours the block.
    await waitFor(() => expect(container.querySelector('.m-code .hljs-keyword')).toHaveTextContent('const'))
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute('href', 'https://example.com/')
    expect(screen.getByText(/<b>/)).toBeInTheDocument()
    // Worked-for line, turn file changes and response metadata.
    expect(screen.getByTestId('turn-edits')).toHaveTextContent('1 changed file')
    fireEvent.click(screen.getByRole('button', { name: 'Response metadata' }))
    expect(screen.getByRole('dialog', { name: 'Response metadata' })).toHaveTextContent('41.5 tok/s')
  })

  it('approves a plan and answers questions', async () => {
    const approve = vi.fn(async () => undefined)
    const answer = vi.fn(async () => undefined)
    const dismiss = vi.fn(async () => undefined)
    const display: ThreadDisplayState = {
      questions: [
        { requestId: 'q1', questions: [{ id: 'color', prompt: 'Which colour?', options: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] }] },
      ],
    }
    render(<Timeline items={items} display={display} active={false} onApprovePlan={approve} onAnswer={answer} onDismiss={dismiss} />)
    expect(screen.getByTestId('plan-card')).toHaveTextContent('Awaiting approval')
    fireEvent.click(within(screen.getByTestId('plan-card')).getByRole('button', { name: 'Approve' }))
    expect(approve).toHaveBeenCalledWith('1. Step')
    expect(await screen.findByText('Approved')).toBeInTheDocument()

    const question = screen.getByTestId('question-prompt')
    const send = within(question).getByRole('button', { name: 'Send' })
    expect(send).toBeDisabled()
    fireEvent.click(within(question).getByRole('radio', { name: /Blue/ }))
    fireEvent.click(send)
    expect(answer).toHaveBeenCalledWith('q1', { color: 'blue' })

    fireEvent.click(within(question).getByRole('button', { name: 'Dismiss' }))
    expect(dismiss).toHaveBeenCalledWith('q1')
  })

  it('shows live and end states', () => {
    const live: ChatItem[] = [
      items[0],
      { id: 'x1', role: 'tool', kind: 'tool', text: '', createdAt: at + 1000, status: 'streaming', tool: { name: 'Bash', title: '', summary: '', details: [], input: { command: 'make' } } },
    ]
    const { rerender } = render(<Timeline items={live} display={{ questions: [], phase: 'tool_running', turnStartedAt: Date.now() - 5000 }} active />)
    // The running call is the turn's current run: the live row stands for it, with no group line, and says what runs.
    expect(screen.queryByRole('button', { name: /Ran 1 command/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('tool-bash')).not.toBeInTheDocument()
    const progress = screen.getByTestId('turn-progress')
    expect(progress).toHaveTextContent('Running Bash…make')
    expect(progress.querySelector('.m-tl-icon')).toHaveAttribute('data-state', 'running')
    // Its chevron opens the run's rows.
    fireEvent.click(screen.getByRole('button', { name: "Show this run's steps" }))
    expect(screen.getByTestId('tool-bash')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: "Hide this run's steps" })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('work-status')).toHaveTextContent(/^Working · \d+s$/)
    rerender(<Timeline items={live} display={{ questions: [], phase: 'stopped' }} active={false} />)
    expect(screen.getByTestId('run-interrupted')).toHaveTextContent('Run interrupted')
    rerender(<Timeline items={live} display={{ questions: [], phase: 'failed', turnError: 'Rate limited', connectionFailed: 'Provider unreachable.' }} active={false} />)
    expect(screen.getByText('Rate limited')).toBeInTheDocument()
    expect(screen.getByTestId('connection-failed')).toHaveTextContent('Provider unreachable.')
    // How that run ended is not said under a message still on its way, which no run belongs to yet.
    const sending: ChatItem = { ...items[0]!, id: 'pending:send:1', text: 'And then?', sending: true }
    rerender(<Timeline items={[...live, sending]} display={{ questions: [], phase: 'failed', turnError: 'Rate limited', connectionFailed: 'Provider unreachable.' }} active={false} />)
    expect(screen.getByText('And then?')).toBeInTheDocument()
    expect(screen.queryByText('Rate limited')).not.toBeInTheDocument()
    expect(screen.queryByTestId('connection-failed')).not.toBeInTheDocument()
    rerender(<Timeline items={[...live, sending]} display={{ questions: [], phase: 'stopped' }} active={false} />)
    expect(screen.queryByTestId('run-interrupted')).not.toBeInTheDocument()
  })

  it('says why the run failed after a call that failed in it, and not twice under a message that says it', () => {
    const failedCall: ChatItem = { ...items[2]!, id: 'x1', status: 'error' }
    const steer: ChatItem = { ...items[0]!, id: 'u9', text: 'Go on', createdAt: at + 5000, steered: true }
    const said: ChatItem = { id: 'e1', role: 'assistant', kind: 'message', text: 'Rate limited', createdAt: at + 4000, status: 'error' }
    const failed: ThreadDisplayState = { questions: [], phase: 'failed', turnError: 'The folder isn’t answering.' }
    const { rerender } = render(<Timeline items={[items[0]!, failedCall]} display={failed} active={false} />)
    expect(screen.getByText('The run failed')).toBeInTheDocument()
    expect(screen.getByText('The folder isn’t answering.')).toBeInTheDocument()
    rerender(<Timeline items={[items[0]!, failedCall, said]} display={failed} active={false} />)
    expect(screen.queryByText('The run failed')).not.toBeInTheDocument()
    // That message is from before what was sent last: it does not say how that ended.
    rerender(<Timeline items={[items[0]!, said, steer]} display={failed} active={false} />)
    expect(screen.getByText('The folder isn’t answering.')).toBeInTheDocument()
  })

  it('says the last run failed from the lists after a restart, unless a notice says it or the run goes on', () => {
    const { rerender } = render(<Timeline items={items} display={idle} active={false} failure="The folder isn’t answering." />)
    expect(screen.getByText('The run failed')).toBeInTheDocument()
    expect(screen.getByText('The folder isn’t answering.')).toBeInTheDocument()
    rerender(<Timeline items={items} display={idle} active={false} failure="" />)
    expect(screen.getByText('The computer reported an error.')).toBeInTheDocument()
    rerender(<Timeline items={items} display={idle} active={false} failure="The folder isn’t answering." failureShown />)
    expect(screen.queryByText('The run failed')).not.toBeInTheDocument()
    rerender(<Timeline items={items} display={{ questions: [], phase: 'thinking' }} active failure="The folder isn’t answering." />)
    expect(screen.queryByText('The run failed')).not.toBeInTheDocument()
    rerender(<Timeline items={items} display={{ questions: [], phase: 'stopped' }} active={false} failure="The folder isn’t answering." />)
    expect(screen.queryByText('The run failed')).not.toBeInTheDocument()
    rerender(<Timeline items={items} display={idle} active={false} />)
    expect(screen.queryByText('The run failed')).not.toBeInTheDocument()
  })

  it('marks only the live reply so its new blocks fade in', () => {
    const reply: ChatItem = { id: 'r1', role: 'assistant', kind: 'message', text: 'First block.\n\nSecond block.', createdAt: at + 1000, status: 'streaming' }
    const { container, rerender } = render(<Timeline items={[items[0], reply]} display={{ questions: [], phase: 'streaming' }} active />)
    expect(container.querySelector('.m-tl-assistant .m-md')).toHaveAttribute('data-streaming', 'true')
    // A finished reply, or one in a thread that stopped, replays nothing when opened.
    rerender(<Timeline items={[items[0], { ...reply, status: 'done' }]} display={idle} active={false} />)
    expect(container.querySelector('.m-tl-assistant .m-md')).not.toHaveAttribute('data-streaming')
    rerender(<Timeline items={[items[0], reply]} display={idle} active={false} />)
    expect(container.querySelector('.m-tl-assistant .m-md')).not.toHaveAttribute('data-streaming')
  })

  it('fades Go to latest out and makes it inert while the view follows the end', () => {
    const onClick = vi.fn()
    const { container, rerender } = render(<JumpToLatest live={false} shown={false} onClick={onClick} />)
    const pill = container.querySelector('.m-to-latest')!
    expect(pill).toHaveAttribute('data-hidden')
    expect(pill).toHaveAttribute('inert')
    expect(screen.queryByRole('button', { name: 'Go to latest' })).not.toBeInTheDocument()
    rerender(<JumpToLatest live shown onClick={onClick} />)
    const button = screen.getByRole('button', { name: 'Go to latest' })
    expect(button).not.toHaveAttribute('data-hidden')
    expect(button).not.toHaveAttribute('inert')
    expect(button.querySelector('.m-to-latest__dot')).toBeInTheDocument()
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalled()
  })

  it('opens a reply image large on a tap and closes it', () => {
    const reply: ChatItem = { id: 'img', role: 'assistant', kind: 'message', text: 'Here:\n\n![Chart of sales](https://example.com/chart.png)', createdAt: at, status: 'done' }
    render(<Timeline items={[reply]} display={idle} active={false} />)
    const open = screen.getByRole('button', { name: 'Open image: Chart of sales' })
    open.focus()
    fireEvent.click(open)
    const viewer = screen.getByRole('dialog', { name: 'Chart of sales' })
    expect(viewer.querySelector('img')).toHaveAttribute('src', 'https://example.com/chart.png')
    expect(screen.getByRole('button', { name: 'Close image' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Close image' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(open).toHaveFocus()
  })

  it('pulses the thinking brain and shimmers its label only while the model thinks', () => {
    const thought: ChatItem = { id: 'th', role: 'assistant', kind: 'thinking', text: 'Weighing options', createdAt: at + 1000, status: 'streaming' }
    const { container, rerender } = render(<Timeline items={[items[0], thought]} display={{ questions: [], phase: 'streaming' }} active />)
    // The live row: the thought's headline, then Thinking with the desktop's brain (Hugeicons Brain 03), pulsing.
    expect(screen.getByTestId('turn-live')).toHaveTextContent('Weighing options')
    // The headline shimmers, as the desktop's live headline does.
    expect(screen.getByTestId('turn-live').querySelector('.m-tl-live__headline')).toHaveClass('m-tl-shimmer--active')
    const progress = screen.getByTestId('turn-progress')
    expect(progress).toHaveTextContent('Thinking…')
    const pulsing = progress.querySelector('.m-thinking-icon')!
    expect(pulsing).toHaveAttribute('data-thinking', 'active')
    expect(pulsing).toHaveClass('is-thinking')
    expect(pulsing.querySelector('circle')).toBeNull()
    // The thought itself is one of the run's rows, under the live row's chevron.
    expect(screen.queryByTestId('tool-thinking')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: "Show this run's steps" }))
    // Its row reads its headline, as the desktop's does, and shows open while it is written, so it can be read as it
    // grows. No line of its newest words follows the headline.
    const row = screen.getByTestId('tool-thinking')
    expect(row.querySelector('.m-tl-row__label')).toHaveTextContent(/^Weighing options$/)
    expect(row.querySelector('.m-tl-row__detail')).toBeNull()
    expect(row.querySelector('button')).toHaveAttribute('aria-expanded', 'true')
    expect(row.querySelector('.m-tl-thought')).toHaveTextContent('Weighing options')
    // Its brain pulses and its label holds still (thinking-tool.tsx): the live row's headline is the line that shimmers.
    expect(row.querySelector('.m-tl-row__label')).not.toHaveClass('m-tl-shimmer--active')
    rerender(<Timeline items={[items[0], { ...thought, status: 'done' }]} display={idle} active={false} />)
    const icon = () => container.querySelector('.m-thinking-icon')!
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(icon()).toHaveAttribute('data-thinking', 'done')
    expect(icon()).not.toHaveClass('is-thinking')
  })

  it("heads a thought, and a group it leads, with the thought's latest title, and opens it flush under its row", () => {
    const thought: ChatItem = {
      id: 'th',
      role: 'assistant',
      kind: 'thinking',
      text: '**Reading the relay**\n\nIt retries once.\n\n**Checking the backoff**\n\nThe delay doubles each time. Then it stops.',
      createdAt: at + 1000,
      status: 'done',
    }
    const read = (id: string, createdAt: number): ChatItem => ({
      id,
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt,
      status: 'done',
      tool: { name: 'Read', title: 'Read', summary: '', details: [], input: { file_path: `/w/src/${id}.ts` } },
    })
    const answer: ChatItem = { id: 'a', role: 'assistant', kind: 'message', text: 'Fixed.', createdAt: at + 9000, status: 'done' }
    render(<Timeline items={[items[0], thought, read('one', at + 2000), read('two', at + 3000), answer]} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    // The group line reads the thought's latest title, not its first line.
    const group = screen.getByTestId('tool-group')
    expect(group.querySelector('.m-tl-row__label')).toHaveTextContent(/^Checking the backoff$/)
    fireEvent.click(within(group).getByRole('button', { name: /Checking the backoff/ }))
    const row = within(group).getByTestId('tool-thinking')
    expect(row.querySelector('.m-tl-row__label')).toHaveTextContent(/^Checking the backoff$/)
    // Its latest paragraph is the tooltip; opened, the whole thought shows.
    expect(row.querySelector('.m-tl-row__label [title]')).toHaveAttribute('title', 'The delay doubles each time. Then it stops.')
    fireEvent.click(within(row).getByRole('button'))
    expect(row.querySelector('.m-tl-thought')).toHaveTextContent('It retries once.')
  })

  it('keeps an open thought being written at its newest words as its Markdown draws them, unless the reader scrolled up', () => {
    const observers: Array<() => void> = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        observers.push(callback)
      }
      observe() {}
      disconnect() {}
    })
    try {
      const thought: ChatItem = { id: 'th', role: 'assistant', kind: 'thinking', text: 'Weighing options', createdAt: at + 1000, status: 'streaming' }
      const { container } = render(<Timeline items={[items[0], thought]} display={{ questions: [], phase: 'streaming' }} active />)
      fireEvent.click(screen.getByRole('button', { name: "Show this run's steps" }))
      const box = container.querySelector<HTMLElement>('.m-tl-thought')!
      let top = 0
      Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 500 })
      Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 175 })
      Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value } })
      expect(observers.length).toBeGreaterThan(0)
      // The words drawn after the text came in move the box to its end.
      observers.forEach((callback) => callback())
      expect(top).toBe(500)
      // Scrolled up, the reader stays where they are.
      top = 100
      fireEvent.scroll(box)
      observers.forEach((callback) => callback())
      expect(top).toBe(100)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("keeps the live row's open steps at their end as a row in them grows, unless the reader scrolled up", () => {
    const observed: Array<{ target: Element; callback: () => void }> = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) {
        observed.push({ target, callback: this.callback })
      }
      disconnect() {}
    })
    try {
      const thought: ChatItem = { id: 'th', role: 'assistant', kind: 'thinking', text: 'Weighing options', createdAt: at + 1000, status: 'streaming' }
      const { container } = render(<Timeline items={[items[0], thought]} display={{ questions: [], phase: 'thinking' }} active />)
      fireEvent.click(screen.getByRole('button', { name: "Show this run's steps" }))
      const box = container.querySelector<HTMLElement>('.m-tl-live .m-tl-group-scroll')!
      const list = box.querySelector('.m-tl-group')!
      const watch = observed.filter((entry) => entry.target === list)
      expect(watch.length).toBe(1)
      let top = 0
      Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 400 })
      Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 288 })
      Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value } })
      watch[0]!.callback()
      expect(top).toBe(400)
      top = 20
      fireEvent.scroll(box)
      watch[0]!.callback()
      expect(top).toBe(20)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('follows the drawn words of an open thought that started empty, from its first words on', () => {
    const observed: Array<{ target: Element; callback: () => void }> = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) {
        observed.push({ target, callback: this.callback })
      }
      disconnect() {}
    })
    try {
      const thought: ChatItem = { id: 'th', role: 'assistant', kind: 'thinking', text: '', createdAt: at + 1000, status: 'streaming' }
      const display: ThreadDisplayState = { questions: [], phase: 'thinking' }
      const run = (text: string) => [items[0], { ...thought, text }, { ...items[2], id: 'b-live', createdAt: at + 900, status: 'streaming' as const }]
      const { container, rerender } = render(<Timeline items={run('')} display={display} active />)
      fireEvent.click(screen.getByRole('button', { name: "Show this run's steps" }))
      expect(container.querySelector('.m-tl-thought')).toBeNull()
      rerender(<Timeline items={run('Weighing options')} display={display} active />)
      const box = container.querySelector<HTMLElement>('.m-tl-thought')!
      expect(box).not.toBeNull()
      const watch = observed.filter((entry) => box.contains(entry.target))
      expect(watch.length).toBeGreaterThan(0)
      let top = 0
      Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 300 })
      Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => top, set: (value: number) => { top = value } })
      watch.forEach((entry) => entry.callback())
      expect(top).toBe(300)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("caps a row's label at 70% of the whole row, so a short detail does not cut it", () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/timeline.css'), 'utf8')
    expect(css).not.toMatch(/m-tl-row__content/)
    const row = items.find((item) => item.id === 'b1')!
    render(<Timeline items={[items[0], row, items.find((item) => item.id === 'a1')!]} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    const label = screen.getByTestId('tool-bash').querySelector('.m-tl-row__label')!
    expect(label.parentElement).toHaveClass('m-tl-row__header')
  })

  it('draws work rows at the desktop sizes: 14px rows with no fade or rule, and a 13px Worked line', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/timeline.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = (selector: string) => {
      const match = new RegExp(`(?:^|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css)
      expect(match, selector).not.toBeNull()
      return match![1]!
    }
    expect(rule('.m-tl-row__header')).toMatch(/font-size:\s*14px/)
    expect(rule('.m-tl-row__header')).toMatch(/line-height:\s*22px/)
    expect(rule('.m-tl-row__header')).toMatch(/font-weight:\s*400/)
    expect(rule('.m-tl-live')).toMatch(/font-size:\s*14px/)
    expect(rule('.m-tl-work')).toMatch(/font-size:\s*13px/)
    expect(rule('.m-tl-group')).not.toMatch(/border/)
    expect(css).not.toMatch(/\.m-tl-chrome[^{]*\{[^}]*opacity/)
  })

  it('draws a run text closed as a group line, and the current run as the live row only', () => {
    const call = (id: string, command: string, createdAt: number, status: ChatItem['status'] = 'done', output: unknown = 'ok'): ChatItem => ({
      id,
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt,
      status,
      tool: { name: 'Bash', title: '', summary: '', details: [], input: { command }, output },
    })
    const live: ChatItem[] = [
      items[0],
      { id: 't1', role: 'assistant', kind: 'thinking', text: 'Checking the build', createdAt: at + 1000, status: 'done' },
      call('c1', 'npm run build', at + 1100),
      call('c2', 'npm test', at + 1200),
      { id: 'm1', role: 'assistant', kind: 'message', text: 'The build passes.', createdAt: at + 1300, status: 'done' },
      { id: 't2', role: 'assistant', kind: 'thinking', text: 'Looking at the failing check', createdAt: at + 1400, status: 'done' },
      call('c3', 'git status', at + 1500, 'done', 'Exit code 1\nfatal'),
      call('c4', 'git log', at + 1600, 'streaming'),
    ]
    render(<Timeline items={live} display={{ questions: [], phase: 'tool_running', turnStartedAt: Date.now() - 5000 }} active />)
    // The run the reply's text closed is one line, titled by its thought.
    expect(screen.getByRole('button', { name: /Checking the build.*Ran 2 commands/ })).toBeInTheDocument()
    // The current run has no line of its own: the live row says its thought, what runs now and what failed.
    expect(screen.queryByRole('button', { name: /Looking at the failing check.*Ran/ })).not.toBeInTheDocument()
    const row = screen.getByTestId('turn-live')
    expect(row).toHaveTextContent('Looking at the failing check')
    expect(screen.getByTestId('turn-progress')).toHaveTextContent('Running Bash…git log· 1 failed')
    expect(screen.queryByText('git status')).not.toBeInTheDocument()
    fireEvent.click(within(row).getByRole('button', { name: "Show this run's steps" }))
    expect(within(row).getAllByTestId('tool-bash')).toHaveLength(2)
  })

  it('keeps the live thought headline mounted when a new empty or markdown-only thought arrives', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    // (A headline stays long enough to read.)
    const read = () => act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    const firstThought: ChatItem = { id: 't1', role: 'assistant', kind: 'thinking', text: 'Checking the store', createdAt: at + 1000, status: 'done' }
    const { rerender } = render(<Timeline items={[items[0], firstThought]} display={{ questions: [], phase: 'streaming' }} active />)
    const live = screen.getByTestId('turn-live')
    const line = live.querySelector('.m-tl-live__thought')!
    expect(line).toHaveTextContent('Checking the store')

    // A second thought starts empty: the line stays mounted with the previous headline.
    rerender(
      <Timeline
        items={[items[0], firstThought, { id: 't2', role: 'assistant', kind: 'thinking', text: '', createdAt: at + 1100, status: 'streaming' }]}
        display={{ questions: [], phase: 'streaming' }}
        active
      />,
    )
    expect(live.querySelector('.m-tl-live__thought')).toBe(line)
    expect(line).toHaveTextContent('Checking the store')

    // Transient markdown-only stub on the new thought keeps the previous headline too.
    rerender(
      <Timeline
        items={[items[0], firstThought, { id: 't2', role: 'assistant', kind: 'thinking', text: '** **', createdAt: at + 1100, status: 'streaming' }]}
        display={{ questions: [], phase: 'streaming' }}
        active
      />,
    )
    expect(live.querySelector('.m-tl-live__thought')).toBe(line)
    expect(line).toHaveTextContent('Checking the store')

    // Once real text lands, the same mounted element swaps to the new headline.
    rerender(
      <Timeline
        items={[items[0], firstThought, { id: 't2', role: 'assistant', kind: 'thinking', text: 'Reading the tests', createdAt: at + 1100, status: 'streaming' }]}
        display={{ questions: [], phase: 'streaming' }}
        active
      />,
    )
    await read()
    expect(live.querySelector('.m-tl-live__thought')).toBe(line)
    expect(line).toHaveTextContent('Reading the tests')

    // Even if that single active thought transiently becomes empty, the ref keeps the line mounted mid-run.
    rerender(
      <Timeline
        items={[items[0], { id: 't1', role: 'assistant', kind: 'thinking', text: '** **', createdAt: at + 1000, status: 'streaming' }]}
        display={{ questions: [], phase: 'streaming' }}
        active
      />,
    )
    expect(live.querySelector('.m-tl-live__thought')).toBe(line)
    expect(line).toHaveTextContent('Reading the tests')

    // When a new run begins with no thinking items, the remembered headline is cleared.
    rerender(
      <Timeline
        items={[
          items[0],
          firstThought,
          { id: 'm1', role: 'assistant', kind: 'message', text: 'Done.', createdAt: at + 1200, status: 'done' },
          { id: 'c1', role: 'tool', kind: 'tool', text: '', createdAt: at + 1300, status: 'streaming', tool: { name: 'Bash', title: '', summary: '', details: [], input: { command: 'npm test' }, output: '' } },
        ]}
        display={{ questions: [], phase: 'tool_running' }}
        active
      />,
    )
    expect(screen.getByTestId('turn-live').querySelector('.m-tl-live__thought')).toBeNull()
    vi.useRealTimers()
  })

  it('keeps the work before an approval as a group line while the turn waits on the person', () => {
    const live: ChatItem[] = [
      items[0],
      { id: 'w1', role: 'tool', kind: 'tool', text: '', createdAt: at + 1000, status: 'done', tool: { name: 'Bash', title: '', summary: '', details: [], input: { command: 'npm ci' }, output: 'ok' } },
      { id: 'w2', role: 'tool', kind: 'tool', text: '', createdAt: at + 1100, status: 'done', tool: { name: 'Bash', title: '', summary: '', details: [], input: { command: 'npm test' }, output: 'ok' } },
    ]
    render(<Timeline items={live} display={{ questions: [], phase: 'awaiting_input' }} active />)
    expect(screen.queryByTestId('turn-live')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Ran 2 commands/ }))
    expect(screen.getAllByTestId('tool-bash')).toHaveLength(2)
  })

  it('keeps steps opened while the turn waits on the person open in the live row when it goes on', () => {
    const call = (id: string, command: string, createdAt: number, status: ChatItem['status'] = 'done'): ChatItem => ({
      id, role: 'tool', kind: 'tool', text: '', createdAt, status, tool: { name: 'Bash', title: '', summary: '', details: [], input: { command }, output: 'ok' },
    })
    const work = [items[0], call('a1', 'npm ci', at + 1000), call('a2', 'npm test', at + 1100)]
    const { rerender } = render(<Timeline items={work} display={{ questions: [], phase: 'awaiting_input' }} active />)
    fireEvent.click(screen.getByRole('button', { name: /Ran 2 commands/ }))
    rerender(<Timeline items={[...work, call('a3', 'npm run build', at + 1200, 'streaming')]} display={{ questions: [], phase: 'tool_running', turnStartedAt: Date.now() - 5000 }} active />)
    expect(screen.getByRole('button', { name: "Hide this run's steps" })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByTestId('tool-bash')).toHaveLength(3)
  })

  it('keeps the live row open when an earlier group is opened or closed', () => {
    const call = (id: string, command: string, createdAt: number, status: ChatItem['status'] = 'done'): ChatItem => ({
      id, role: 'tool', kind: 'tool', text: '', createdAt, status, tool: { name: 'Bash', title: '', summary: '', details: [], input: { command }, output: 'ok' },
    })
    const live: ChatItem[] = [
      items[0],
      call('g1', 'npm ci', at + 1000),
      call('g2', 'npm test', at + 1100),
      { id: 'gm', role: 'assistant', kind: 'message', text: 'Tests pass.', createdAt: at + 1200, status: 'done' },
      call('g3', 'npm run build', at + 1300, 'streaming'),
    ]
    render(<Timeline items={live} display={{ questions: [], phase: 'tool_running', turnStartedAt: Date.now() - 5000 }} active />)
    fireEvent.click(screen.getByRole('button', { name: "Show this run's steps" }))
    const group = screen.getByRole('button', { name: /Ran 2 commands/ })
    fireEvent.click(group)
    expect(screen.getByRole('button', { name: "Hide this run's steps" })).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(group)
    expect(screen.getByRole('button', { name: "Hide this run's steps" })).toHaveAttribute('aria-expanded', 'true')
  })

  it('says an edit stopped part way was interrupted, as the desktop does', () => {
    const edit: ChatItem = { id: 'e1', role: 'tool', kind: 'tool', text: '', createdAt: at + 1000, status: 'done', tool: { name: 'Edit', title: '', summary: '', details: [], input: { file_path: '/r/src/relay.ts' }, interrupted: true } }
    render(<Timeline items={[items[0], edit]} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByTestId('tool-edit')).toHaveTextContent('Edit interrupted:relay.ts')
  })

  it('keeps the live row\'s open steps with their run: its group opens, and the next run starts closed', () => {
    const call = (id: string, command: string, createdAt: number, status: ChatItem['status'] = 'done'): ChatItem => ({
      id, role: 'tool', kind: 'tool', text: '', createdAt, status, tool: { name: 'Bash', title: '', summary: '', details: [], input: { command }, output: 'ok' },
    })
    const display: ThreadDisplayState = { questions: [], phase: 'tool_running', turnStartedAt: Date.now() - 5000 }
    const first = [items[0], call('r1', 'npm ci', at + 1000), call('r2', 'npm test', at + 1100, 'streaming')]
    const { rerender } = render(<Timeline items={first} display={display} active />)
    fireEvent.click(screen.getByRole('button', { name: "Show this run's steps" }))
    expect(screen.getAllByTestId('tool-bash')).toHaveLength(2)
    // Text closes the run; another command starts the next one.
    const next = [
      items[0],
      call('r1', 'npm ci', at + 1000),
      call('r2', 'npm test', at + 1100),
      { id: 'n1', role: 'assistant', kind: 'message', text: 'Tests pass. Building now.', createdAt: at + 1200, status: 'done' } as ChatItem,
      call('r3', 'npm run build', at + 1300, 'streaming'),
    ]
    rerender(<Timeline items={next} display={display} active />)
    expect(screen.getByRole('button', { name: "Show this run's steps" })).toHaveAttribute('aria-expanded', 'false')
    // The first run's group line kept its steps open: both its commands show, and the build's does not.
    expect(screen.getAllByTestId('tool-bash')).toHaveLength(2)
    expect(screen.queryByText('npm run build', { selector: '.m-tl-group *' })).not.toBeInTheDocument()
  })

  it('shows a command as one quiet row that opens to its output and exit line', () => {
    const failing = (id: string, createdAt: number, output: unknown): ChatItem => ({
      id,
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt,
      status: 'done',
      tool: { name: 'Bash', title: 'Run', summary: '', details: [], input: { command: "bash -lc 'npm test'" }, output },
    })
    const turn: ChatItem[] = [
      items[0],
      failing('c1', at + 1000, 'Exit code 1\n × reconnects\nTests 1 failed'),
      { id: 'c2', role: 'assistant', kind: 'message', text: 'Fixed it.', createdAt: at + 5000, status: 'done' },
    ]
    render(<Timeline items={turn} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    // The shell wrapper is gone from the row, and the failure the agent got past is quiet: no red label, no exit badge.
    const row = screen.getByRole('button', { name: /Failed npm test/ })
    expect(row.querySelector('.m-tl-row__label--error')).toBeNull()
    expect(row.querySelector('.m-tl-icon')).toHaveAttribute('data-state', 'recovered')
    expect(row).not.toHaveTextContent('exit 1')
    fireEvent.click(row)
    const body = screen.getByTestId('tool-bash')
    expect(body.querySelector('.m-tl-out__fail')).toHaveTextContent('× reconnects')
    expect(body.querySelector('.m-tl-out__exit')).toHaveTextContent('exit 1')
    expect(body).not.toHaveTextContent('Exit code 1')
    cleanup()
    // A failure that ended a failed turn stays loud, and in view when the work folds.
    render(<Timeline items={turn.slice(0, 2)} display={{ questions: [], phase: 'failed' }} active={false} />)
    const loud = screen.getByRole('button', { name: /Failed npm test/ })
    expect(loud.querySelector('.m-tl-row__label--error')).not.toBeNull()
    expect(loud).toHaveTextContent('exit 1')
  })

  it("joins Mousse's notices to the turn they arrived in, and folds the background work's own with the work", () => {
    const monitor = (id: string, title: string, kind: 'background' | 'keep_working', createdAt: number): ChatItem => ({
      id,
      role: 'user',
      kind: 'message',
      text: `<mousse_notice kind="monitor_event">${title}</mousse_notice>`,
      createdAt,
      status: 'done',
      notice: { subagent: [{ delegationId: id, childThreadId: 't', title, runStatus: 'monitor', fullyShown: true, event: 'monitor', monitor: { kind, lines: [], end: { reason: kind === 'background' ? 'exit' : 'stopped', code: 0 } as never } }] },
    })
    const result: ChatItem = {
      id: 'n-sub',
      role: 'user',
      kind: 'message',
      text: '<mousse_notice kind="subagent_result">done</mousse_notice>',
      createdAt: at + 40_000,
      status: 'done',
      steered: true,
      notice: { subagent: [{ delegationId: 'd1', childThreadId: 'c1', title: 'Review the fix', runStatus: 'completed', fullyShown: true }] },
    }
    const reply = (id: string, text: string, createdAt: number): ChatItem => ({ id, role: 'assistant', kind: 'message', text, createdAt, status: 'done' })
    const thread: ChatItem[] = [
      items[0],
      reply('r1', 'Pushed. Waiting for the checks.', at + 10_000),
      monitor('n-wait', 'Wait for checks to finish', 'keep_working', at + 30_000),
      result,
      monitor('n-bg', 'npm test', 'background', at + 45_000),
      // An older computer's notice comes as its text alone: it joins the turn too, steered or not.
      { id: 'n-text', role: 'user', kind: 'message', text: '<mousse_notice kind="thread_message">\nFrom the release thread: tagged v1.2.\n</mousse_notice>', createdAt: at + 47_000, status: 'done', steered: true },
      reply('r2', 'Checks passed and the review is in.', at + 50_000),
    ]
    render(<Timeline items={thread} display={idle} active={false} />)
    // One turn: the notices are no prompts of their own, so there is one Worked line.
    expect(screen.getAllByTestId('work-status')).toHaveLength(1)
    // The holds' and commands' ends fold with the work, as the bar above the message box already showed them; a
    // subagent's result stays in view, and is no steer.
    expect(screen.queryByText('Wait for checks to finish')).not.toBeInTheDocument()
    expect(screen.queryByText('npm test')).not.toBeInTheDocument()
    expect(screen.getByText('Review the fix')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Sent into the reply while it ran' })).not.toBeInTheDocument()
    expect(document.querySelector('.m-tl-steer')).toBeNull()
    expect(screen.getByText('Checks passed and the review is in.')).toBeInTheDocument()
    expect(screen.queryByText('Pushed. Waiting for the checks.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByText('Wait for checks to finish')).toBeInTheDocument()
    expect(screen.getByText('Pushed. Waiting for the checks.')).toBeInTheDocument()
  })

  it('shows subagent results as rows in one turn, each over the reply it woke the agent to write', async () => {
    const { noticeThreadItems } = await import('../../src/ui/dev/noticeThread')
    const { container } = render(<Timeline items={noticeThreadItems(at)} display={idle} active={false} />)
    // One turn: the results are no prompts. Each woke the agent, and the replies before the last are a row each.
    expect(container.querySelectorAll('.m-tl-turn')).toHaveLength(1)
    expect(screen.getAllByTestId('older-answer').map((row) => row.textContent!.slice(0, 24))).toEqual(['Three helpers are on it:', 'The Actions review is ba', 'Speech uses your compute'])
    openOlder()
    expect(screen.getAllByTestId('work-status').map((line) => line.textContent)).toEqual(['Worked for 1m', 'Continued for 1m', 'Continued for 30s', 'Continued for 3m'])
    const order = [...container.querySelectorAll('[data-role="notice"] .m-notice__name, .m-tl-assistant__text')].map((node) => node.textContent!.slice(0, 24))
    expect(order).toEqual([
      'Three helpers are on it:',
      'Actions reviewer',
      'The Actions review is ba',
      'Speech model fixer',
      'Speech uses your compute',
      'Scroll fixer',
      'Actions panel builder',
      'Subagent logo builder',
      'Scrolling is fixed (PR #',
    ])
  })

  it('sets results from separate messages 1px apart, like rows of one notice, and leaves other rows their gap', async () => {
    const { noticeThreadItems } = await import('../../src/ui/dev/noticeThread')
    const style = document.createElement('style')
    style.textContent = ['timeline.css', 'notices.css'].map((file) => readFileSync(resolve(process.cwd(), 'src/ui/theme', file), 'utf8')).join('\n')
    document.head.appendChild(style)
    try {
      // Without their runs, as an older computer sends them, the replies between the results fold.
      const thread = noticeThreadItems(at).map((item) => ({ ...item, turnId: undefined }))
      const { container } = render(<Timeline items={thread} display={idle} active={false} />)
      const blocks = () => [...container.querySelectorAll<HTMLElement>('.m-tl-answer > .m-tl-notice')]
      const tight = 'calc(1px - var(--m-tl-answer-gap, 10px))'
      // Folded, the four result messages follow one another: each block after the first starts 1px under the last,
      // and the rows of one block are 1px apart.
      expect(blocks()).toHaveLength(4)
      expect(blocks().map((block) => getComputedStyle(block).marginTop)).toEqual(['0px', tight, tight, tight])
      expect(getComputedStyle(blocks()[3]!).gap).toBe('1px')
      // Opened, a reply sits between most of them: a result after a reply keeps the column's gap.
      fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
      const margins = blocks().map((block) => [block.textContent!.split(' ')[0], getComputedStyle(block).marginTop])
      expect(margins).toEqual([['Actions', '0px'], ['Speech', '0px'], ['Scroll', '0px'], ['Actions', tight]])
    } finally {
      style.remove()
    }
  })

  it('keeps the column gap around other notices: only subagent results that follow one another sit 1px apart', () => {
    const style = document.createElement('style')
    style.textContent = ['timeline.css', 'notices.css'].map((file) => readFileSync(resolve(process.cwd(), 'src/ui/theme', file), 'utf8')).join('\n')
    document.head.appendChild(style)
    try {
      const notice = (id: string, minutes: number, notice: NonNullable<ChatItem['notice']>): ChatItem => ({
        id,
        role: 'user',
        kind: 'message',
        text: `<mousse_notice kind="notice">${id}</mousse_notice>`,
        createdAt: at + minutes * 60_000,
        status: 'done',
        notice,
      })
      const result = (id: string, minutes: number, title: string) =>
        notice(id, minutes, { subagent: [{ delegationId: `d-${id}`, childThreadId: `t-${id}`, title, runStatus: 'completed', fullyShown: true }] })
      const thread: ChatItem[] = [
        items[0],
        result('r1', 1, 'Scroll fixer'),
        notice('w1', 2, { subagent: [{ delegationId: 'wake-1', childThreadId: 't', title: 'Following up · acme/app#12 · checks', runStatus: 'wake', fullyShown: true, event: 'wake', wake: { brief: 'Check CI' } }] }),
        result('r2', 3, 'Speech model fixer'),
        result('r3', 4, 'Actions reviewer'),
        notice('n1', 5, { subagent: [{ delegationId: '', childThreadId: 'p', title: 'Port app', runStatus: 'note', fullyShown: true, event: 'note', note: { from: 'parent', text: 'Also check X' } }] }),
        notice('s1', 6, { settle: [{ watchId: 'w', threadId: 't9', title: 'Release', event: 'ended', status: 'completed' }] }),
        { id: 'a', role: 'assistant', kind: 'message', text: 'All done.', createdAt: at + 7 * 60_000, status: 'done' },
      ]
      const { container } = render(<Timeline items={thread} display={idle} active={false} />)
      const tight = 'calc(1px - var(--m-tl-answer-gap, 10px))'
      const margins = [...container.querySelectorAll<HTMLElement>('.m-tl-answer > .m-tl-notice')].map((block) => [block.dataset.itemId, getComputedStyle(block).marginTop])
      // The wake-up, the note and the watched thread keep the column's gap on both sides; the result after the wake-up
      // does too. Only the result that follows a result is pulled up.
      expect(margins).toEqual([['r1', '0px'], ['w1', '0px'], ['r2', '0px'], ['r3', tight], ['n1', '0px'], ['s1', '0px']])
    } finally {
      style.remove()
    }
  })

  it('keeps the answer last, and what needs the person in view, when a finished turn folds', () => {
    const tool = (id: string, name: string, input: Record<string, unknown>, createdAt: number): ChatItem => ({
      id,
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt,
      status: 'done',
      tool: { name, title: name, summary: '', details: [], input },
    })
    const turn: ChatItem[] = [
      items[0],
      { id: 'h', role: 'system', kind: 'handoff', text: '', createdAt: at + 500, status: 'done', handoff: { from: 'gpt', to: 'claude' } },
      { id: 'n1', role: 'assistant', kind: 'message', text: 'Looking at the relay first.', createdAt: at + 1000, status: 'done' },
      tool('r1', 'Read', { file_path: 'a.ts' }, at + 2000),
      tool('r2', 'Read', { file_path: 'b.ts' }, at + 3000),
      { id: 'ans', role: 'assistant', kind: 'message', text: 'All fixed.', createdAt: at + 4000, status: 'done' },
      tool('r3', 'Read', { file_path: 'a.ts' }, at + 5000),
    ]
    const { container } = render(<Timeline items={turn} display={idle} active={false} />)
    // The model switch marker and the answer stay; the narration and reads fold.
    expect(screen.getByText('gpt')).toBeInTheDocument()
    // The line says the fold hides a reply.
    expect(screen.getByRole('button', { name: /Worked for/ })).toHaveTextContent('1 reply inside')
    expect(screen.queryByText('Looking at the relay first.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByText('Looking at the relay first.')).toBeInTheDocument()
    // Work written after the answer moves above it, and reading a file twice counts once.
    const texts = [...container.querySelectorAll('.m-tl-answer > :not(.m-collapse), .m-tl-answer .m-collapse__inner > *')].map((node) => node.textContent)
    expect(texts[texts.length - 1]).toContain('All fixed.')
    expect(screen.getByRole('button', { name: /Read 2 files/ })).toBeInTheDocument()
  })

  describe('a turn a wake-up made go on', () => {
    const inRun = (turnId: string, item: ChatItem): ChatItem => ({ ...item, turnId })
    const reply = (id: string, second: number, text: string, more: Partial<ChatItem> = {}): ChatItem => ({ id, role: 'assistant', kind: 'message', text, createdAt: at + second * 1000, status: 'done', ...more })
    const bash = (id: string, second: number): ChatItem => ({ ...items[2], id, createdAt: at + second * 1000 })
    const result: ChatItem = {
      id: 'n', role: 'user', kind: 'message', text: '<mousse_notice kind="subagent_result">done</mousse_notice>', createdAt: at + 600_000, status: 'done',
      notice: { subagent: [{ delegationId: 'd1', childThreadId: 'c1', title: 'Review the fix', runStatus: 'completed', fullyShown: true }] },
    }
    const thread = [items[0], inRun('a', bash('b1', 2)), inRun('a', reply('r1', 5, 'Here is the plan.')), inRun('b', result), inRun('b', bash('b2', 602)), inRun('b', reply('r2', 604, 'The review is in.'))]
    const lines = () => screen.getAllByTestId('work-status').map((line) => line.textContent)

    const titles = () => screen.queryAllByTestId('older-answer').map((row) => row.textContent)
    const long = 'What the review found, and what was done about it since then.\n\n'.repeat(6)

    it('shows an older answer as a row with its title, which opens the answer and closes it again', () => {
      render(<Timeline items={thread} display={idle} active={false} />)
      expect(titles()).toEqual(['Here is the plan'])
      expect(lines()).toEqual(['Continued for 4s'])
      expect(screen.queryByText('Here is the plan.')).not.toBeInTheDocument()
      for (const close of ['Show less of this answer', 'Show less']) {
        openOlder()
        expect(screen.getByText('Here is the plan.')).toBeInTheDocument()
        expect(titles()).toEqual([])
        fireEvent.click(screen.getByRole('button', { name: close }))
        expect(titles()).toEqual(['Here is the plan'])
      }
    })

    it('puts the oldest answers behind one line, which shows their rows', () => {
      const runs = [1, 2, 3, 4, 5, 6].flatMap((n) => [inRun(`run-${n}`, bash(`b${n}`, n * 100)), inRun(`run-${n}`, reply(`r${n}`, n * 100 + 2, `Answer ${n} says what was done.`))])
      render(<Timeline items={[items[0], ...runs]} display={idle} active={false} />)
      const rows = (...numbers: number[]) => numbers.map((n) => `Answer ${n} says what was done`)
      expect(titles()).toEqual(rows(3, 4, 5))
      const line = screen.getByRole('button', { name: /2 replies inside/ })
      // From the prompt to the first answer, and the work of the second.
      expect(line).toHaveTextContent('Worked for 1m 44s')
      fireEvent.click(line)
      expect(titles()).toEqual(rows(1, 2, 3, 4, 5))
      fireEvent.click(line)
      expect(titles()).toEqual(rows(3, 4, 5))
    })

    it('has an old run that was cut off before it answered behind that line too, with a line of its own', () => {
      const end: ChatItem = { id: 'end', role: 'system', kind: 'message', text: '', createdAt: at + 90_000, status: 'done', turnId: 'cut', turnEnd: { cause: 'daemon_restart' } }
      const cut = [inRun('cut', reply('half', 80, 'Looking at the relay first.')), inRun('cut', bash('b0', 85)), end]
      const runs = [1, 2, 3, 4].flatMap((n) => [inRun(`run-${n}`, bash(`b${n}`, n * 100)), inRun(`run-${n}`, reply(`r${n}`, n * 100 + 2, `Answer ${n} says what was done.`))])
      const view = createRef<TurnWindow>()
      const { unmount } = render(<Timeline items={[items[0], ...cut, ...runs]} display={idle} active={false} windowRef={view} />)
      expect(titles()).toHaveLength(3)
      expect(lines()).toEqual(['Worked', 'Continued for 2s'])
      fireEvent.click(screen.getByRole('button', { name: 'Worked' }))
      const own = screen.getByRole('button', { name: /^Interrupted/ })
      expect(screen.queryByText('Looking at the relay first.')).not.toBeInTheDocument()
      fireEvent.click(own)
      expect(screen.getByText('Looking at the relay first.')).toBeInTheDocument()
      unmount()
      // A jump into it shows that line too, which folds it again: it has no title to be a row with.
      render(<Timeline items={[items[0], ...cut, ...runs]} display={idle} active={false} windowRef={view} />)
      act(() => { view.current!.showTurnOf('half', { openFold: true }) })
      expect(screen.getByText('Looking at the relay first.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Show less/ })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /^Interrupted/ }))
      expect(screen.queryByText('Looking at the relay first.')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /^Interrupted/ })).toBeInTheDocument()
    })

    it('shows small previews of the pictures of an older answer, and names its files and applets', () => {
      const shows = reply('r1', 5, 'Three layouts are ready to compare.\n\n![A](https://example.com/a.png) ![CI](https://example.com/badge.svg)\n\n![B](https://example.com/b.png)', { handedFiles: [{ id: 'f', name: 'plan.pdf', size: 1, type: 'pdf' }] })
      const { rerender } = render(<Timeline items={[...thread.slice(0, 2), inRun('a', shows), ...thread.slice(3)]} display={idle} active={false} />)
      // Only a short answer came after it: it is in full still.
      expect(titles()).toEqual([])
      rerender(<Timeline items={[...thread.slice(0, 2), inRun('a', shows), ...thread.slice(3, -1), inRun('b', reply('r2', 604, long))]} display={idle} active={false} />)
      const row = screen.getByTestId('older-answer')
      expect([...row.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual(['https://example.com/a.png', 'https://example.com/b.png'])
      expect(row).toHaveTextContent('Three layouts are ready to compareplan.pdf')
    })

    it('leaves what needs the person, and what they said, in view beside the row of an older answer', () => {
      const steer: ChatItem = { ...items[0], id: 's', text: 'Also the footer', createdAt: at + 3000, status: 'done', steered: true, files: undefined, references: undefined }
      const first = [inRun('a', reply('r0', 2, 'The header is done now, as asked.')), inRun('a', steer)]
      const { container } = render(<Timeline items={[items[0], ...first, ...thread.slice(1)]} display={idle} active={false} />)
      expect(titles()).toEqual(['The header is done now, as asked', 'Here is the plan'])
      expect(screen.getByText('Also the footer')).toBeInTheDocument()
      const text = container.textContent!
      expect(text.indexOf('The header')).toBeLessThan(text.indexOf('Also the footer'))
      expect(text.indexOf('Also the footer')).toBeLessThan(text.indexOf('Here is the plan'))
      // The result that woke the agent is with the answer it led to.
      expect(screen.getAllByText('Review the fix')).toHaveLength(1)
    })

    it('leaves the last answer in full while the agent works on, and until the next one is there', () => {
      const next = [inRun('c', { ...result, id: 'n2', createdAt: at + 899_000 }), reply('r3', 900, `Looking.\n\n${long}`)]
      const { rerender } = render(<Timeline items={[...thread, ...next]} display={{ ...idle, phase: 'thinking', turnStartedAt: at + 899_000, runId: 'c' }} active />)
      expect(titles()).toEqual(['Here is the plan'])
      expect(screen.getByText('The review is in.')).toBeInTheDocument()
      rerender(<Timeline items={[...thread, ...next.map((item) => inRun('c', item))]} display={idle} active={false} />)
      expect(titles()).toEqual(['Here is the plan', 'The review is in'])
    })

    it('puts each answer under a line with the time its own run worked', () => {
      const { container } = render(<Timeline items={thread} display={idle} active={false} />)
      openOlder()
      expect(lines()).toEqual(['Worked for 5s', 'Continued for 4s'])
      const text = container.textContent!
      const order = ['Worked for', 'Here is the plan.', 'Review the fix', 'Continued for', 'The review is in.'].map((part) => text.indexOf(part))
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(order[0]).toBeGreaterThan(-1)
      expect(screen.queryByText(/npm test/)).not.toBeInTheDocument()
      // Each line opens its own work.
      fireEvent.click(screen.getByRole('button', { name: /Continued for/ }))
      expect(screen.getAllByText(/npm test/)).toHaveLength(1)
      expect(screen.getByRole('button', { name: /Worked for/ })).toHaveAttribute('aria-expanded', 'false')
    })

    it('opens only the line a message it is sent to is behind', () => {
      const five = [items[0], ...[1, 2, 3, 4, 5].flatMap((n) => [inRun(`run-${n}`, reply(`s${n}`, n * 10 - 1, `Step ${n}.`)), inRun(`run-${n}`, bash(`b${n}`, n * 10)), inRun(`run-${n}`, reply(`r${n}`, n * 10 + 2, `Answer ${n}.`))])]
      const view = createRef<TurnWindow>()
      render(<Timeline items={five} display={idle} active={false} windowRef={view} />)
      expect(titles()).toEqual(['Answer 2', 'Answer 3', 'Answer 4'])
      act(() => { view.current!.showTurnOf('r1', { openFold: true }) })
      expect(screen.getByText('Answer 1.')).toBeInTheDocument()
      expect(screen.queryByText(/npm test/)).not.toBeInTheDocument()
      // What led to an answer opens with it.
      act(() => { view.current!.showTurnOf('s3', { openFold: true }) })
      expect(screen.getByText('Step 3.')).toBeInTheDocument()
      expect(screen.getAllByText(/npm test/)).toHaveLength(1)
      expect(titles()).toEqual(['Answer 2', 'Answer 4'])
      // Closed again, the oldest one has its row too, and the line does not open for the others.
      fireEvent.click(screen.getAllByRole('button', { name: 'Show less' })[0]!)
      expect(screen.queryByText('Answer 1.')).not.toBeInTheDocument()
      expect(titles()).toEqual(['Answer 1', 'Answer 2', 'Answer 4'])
    })

    it('opens the oldest answers of the turn it was tapped in only, when earlier messages come', () => {
      const six = (name: string, from: number) => [1, 2, 3, 4, 5, 6].map((n) => inRun(`${name}${n}`, reply(`${name}${n}`, from + n * 10, `Answer ${name}${n}.`)))
      const note: ChatItem = { id: 'local-earlier', role: 'system', text: '12 earlier messages', createdAt: at, status: 'done' }
      const { rerender } = render(<Timeline items={[note, ...six('b', 1000)]} display={idle} active={false} />)
      fireEvent.click(screen.getByRole('button', { name: /2 replies inside/ }))
      expect(titles()).toEqual(['Answer b1', 'Answer b2', 'Answer b3', 'Answer b4', 'Answer b5'])
      // The turn before it comes in part, and then whole.
      for (const first of [note, items[0]!]) {
        rerender(<Timeline items={[first, ...six('a', 0), { ...items[0], id: 'next', createdAt: at + 900_000 }, ...six('b', 1000)]} display={idle} active={false} />)
        expect(titles()).toEqual(['Answer a3', 'Answer a4', 'Answer a5', 'Answer b1', 'Answer b2', 'Answer b3', 'Answer b4', 'Answer b5'])
      }
    })

    it('says which answer a restart cut off, when a later run went on', () => {
      const restart: ChatItem = { id: 'end', role: 'system', kind: 'message', text: '', createdAt: at + 8000, status: 'done', turnId: 'a', turnEnd: { cause: 'daemon_restart' } }
      render(<Timeline items={[...thread.slice(0, 3), restart, ...thread.slice(3)]} display={idle} active={false} />)
      expect(titles()).toEqual(['Here is the planInterrupted'])
      openOlder()
      // The reply was saved without its end: nothing says how long that run worked.
      expect(lines()).toEqual([expect.stringMatching(/^Interrupted: /), 'Continued for 4s'])
      expect(screen.getByText('Here is the plan.')).toBeInTheDocument()
    })

    // As a computer sends it: the message that starts a run names it at once, the rest of the run once it ended.
    const wokenAgain = [...thread, inRun('c', { ...result, id: 'n2', createdAt: at + 899_000 }), reply('r3', 900, 'Looking at the last one.'), bash('b3', 901)]
    const working = { ...idle, phase: 'tool_running' as const, turnStartedAt: Date.now() - 5000 }

    it('leaves what the finished runs said as it was while the agent works on, and opens only the run at work', () => {
      render(<Timeline items={wokenAgain} display={working} active />)
      openOlder()
      expect(lines()).toEqual(['Worked for 5s', 'Continued for 4s', expect.stringMatching(/^Working/)])
      for (const text of ['Here is the plan.', 'The review is in.', 'Looking at the last one.']) expect(screen.getByText(text)).toBeInTheDocument()
      // The commands of the finished runs stay behind their lines; the live row says what the run at work did last.
      const live = screen.getByTestId('turn-live')
      const behind = () => screen.queryAllByText(/npm test/).filter((words) => !live.contains(words))
      expect(screen.getByTestId('turn-progress')).toHaveTextContent('Rannpm test')
      expect(behind()).toHaveLength(0)
      fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
      expect(behind()).toHaveLength(1)
    })

    it('folds a turn whose prompt is further up than the messages the phone has, and keeps what is open when it comes', () => {
      const note: ChatItem = { id: 'local-earlier', role: 'system', text: '12 earlier messages', createdAt: at, status: 'done' }
      const { rerender } = render(<Timeline items={[note, ...thread.slice(1)]} display={idle} active={false} />)
      openOlder()
      // Nothing says yet when the first one started.
      expect(lines()).toEqual(['Worked', 'Continued for 4s'])
      expect(screen.getByText('12 earlier messages')).toBeInTheDocument()
      expect(screen.getByText('Here is the plan.')).toBeInTheDocument()
      expect(screen.queryByText(/npm test/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /^Worked/ }))
      expect(screen.getAllByText(/npm test/)).toHaveLength(1)
      rerender(<Timeline items={thread} display={idle} active={false} />)
      expect(screen.getByRole('button', { name: /Worked for 5s/ })).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByRole('button', { name: /Continued for/ })).toHaveAttribute('aria-expanded', 'false')
    })

    it('opens nothing of the run before when the next one has started but wrote nothing yet', () => {
      render(<Timeline items={thread} display={{ ...working, runId: 'c' }} active />)
      openOlder()
      expect(lines()).toEqual(['Worked for 5s', 'Continued for 4s', expect.stringMatching(/^Working/)])
      expect(screen.queryByText(/npm test/)).not.toBeInTheDocument()
    })

    const cutOff = (turnId: string, second: number, cause: 'user' | 'daemon_restart' | 'crash'): ChatItem => ({ id: `end-${turnId}`, role: 'system', kind: 'message', text: '', createdAt: at + second * 1000, status: 'done', turnId, turnEnd: { cause } })

    // Each item saved with its end, as a computer does for all but what it was at when it was cut off.
    const saved = (chat: ChatItem[]) => chat.map((item) => (item.role === 'user' ? item : { ...item, endedAt: item.createdAt }))

    const later = thread.slice(1).map((item) => ({ ...item, createdAt: item.createdAt + 600_000 }))

    it.each<[string, ChatItem[], RegExp[]]>([
      // Mousse was off from the last message on.
      ['a restart, when a later run went on', [...thread.slice(0, 3), cutOff('a', 400, 'daemon_restart'), ...thread.slice(3)], [/^Interrupted after 5s/, /^Continued for 4s$/]],
      // The run worked until the Stop.
      ['a Stop, when a later run went on', [...thread.slice(0, 3), cutOff('a', 40, 'user'), ...thread.slice(3)], [/^Stopped after 40s/, /^Continued for 4s$/]],
      ['a restart whose line was written after the next prompt', [...thread, { ...items[0], id: 'next', createdAt: at + 700_000 }, inRun('c', reply('r3', 705, 'Now this.')), cutOff('b', 900, 'daemon_restart')], [/^Worked for 5s$/, /^Interrupted after 4s/, /^Worked for 5s$/]],
      ['a restart before the prompt had an answer', [inRun('z', items[0]), cutOff('z', 40, 'daemon_restart'), ...later], [/^Interrupted: /, /^Continued for 4s$/]],
      ['a crash, which saves what was written without its run', [inRun('z', items[0]), reply('r0', 5, 'Half of it.'), cutOff('z', 40, 'crash'), ...later.slice(2)], [/^Interrupted after 5s/, /^Continued for 4s$/]],
      ['a Stop whose line was written after later runs', [...thread.slice(0, 3), inRun('q', bash('b0', 300)), ...thread.slice(3), cutOff('a', 40, 'user')], [/^Stopped after 40s/, /^Continued for 4s$/]],
      ['a Stop of a run that wrote nothing', [...thread, cutOff('c', 640, 'user')], [/^Worked for 5s$/, /^Stopped after 4s/]],
      ['two Stops', [...thread.slice(0, 3), cutOff('a', 40, 'user'), ...thread.slice(3), cutOff('b', 640, 'user')], [/^Stopped after 40s/, /^Stopped after 40s/]],
    ])('says which answer was cut off, and how long it worked: %s', (_name, chat, expected) => {
      render(<Timeline items={saved(chat)} display={idle} active={false} />)
      openOlder()
      expect(lines()).toEqual(expected.map((line) => expect.stringMatching(line)))
    })

    it.each<[string, string]>([['an earlier', 'z'], ['a later', 'c']])('keeps a finished answer in view when %s run was cut off', (_which, run) => {
      render(<Timeline items={[inRun('z', items[0]), inRun('a', reply('r1', 604, 'All done.')), inRun('a', bash('b1', 605)), cutOff(run, 640, 'daemon_restart')]} display={idle} active={false} />)
      expect(screen.getByText('All done.')).toBeInTheDocument()
      expect(screen.queryByText(/npm test/)).not.toBeInTheDocument()
    })
  })

  it('keeps a reply that shows a picture, an applet or a file in view when the agent works on after it', () => {
    const reply = (id: string, second: number, text: string, more: Partial<ChatItem> = {}): ChatItem => ({ id, role: 'assistant', kind: 'message', text, createdAt: at + second * 1000, status: 'done', ...more })
    render(<Timeline items={[items[0], reply('p', 1, 'Now:\n\n![Now](https://example.com/now.png)'), reply('n', 2, 'Fixing it.'), items[2], reply('a', 6, 'Fixed.')]} display={idle} active={false} />)
    expect(screen.getByText('Now:')).toBeInTheDocument()
    expect(screen.queryByText('Fixing it.')).not.toBeInTheDocument()
    expect(screen.getByText('Fixed.')).toBeInTheDocument()
  })

  it('counts no time for a turn or its subagents while their computer is offline, and says only what is known', () => {
    const helper = (id: string): ChatItem => ({ id, role: 'tool', kind: 'tool', text: '', createdAt: Date.now() - 65_000, status: 'streaming', tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: `Helper ${id}` } } })
    const draw = (computer: string | undefined, live: ChatItem[], phase: string) => (
      <OfflineComputerContext.Provider value={computer}>
        <Timeline items={live} display={{ questions: [], phase: phase as never, turnStartedAt: Date.now() - 70_000 }} active />
      </OfflineComputerContext.Provider>
    )
    const working = [items[0], helper('s1'), helper('s2')]
    const { rerender } = render(draw(undefined, working, 'tool_running'))
    const group = screen.getByRole('group', { name: /^2 subagents/ })
    expect(group).toHaveTextContent('2 working')
    expect(group).toHaveTextContent('1m 5s')
    rerender(draw('Studio Mac', working, 'tool_running'))
    expect(screen.getByTestId('work-status')).toHaveTextContent('Was working when Studio Mac went offline')
    expect(group).toHaveTextContent('2 were working')
    expect(group).not.toHaveTextContent('1m 5s')
    // A turn that waited on the person, or a message still on its way, was not known to work.
    rerender(draw('Studio Mac', working, 'awaiting_input'))
    expect(screen.getByTestId('work-status')).toHaveTextContent(/^Studio Mac is offline$/)
    rerender(draw('Studio Mac', [items[0]], 'completed'))
    expect(screen.getByTestId('work-status')).toHaveTextContent(/^Studio Mac is offline$/)
  })

  it('stops saying Thinking above a steer that waits once the computer goes offline, and keeps the steer', () => {
    const waiting: ChatItem = { id: 'pending:steer:a', role: 'user', kind: 'message', text: 'Use the cache', createdAt: at + 5000, status: 'done', steered: true, steering: true, steerWait: { messageIds: ['a'], kind: 'turn_end', tools: [], since: Date.now() - 65_000, sendNow: { runId: 'run-1', waitRev: 1 } } }
    const reply: ChatItem = { id: 'n1', role: 'assistant', kind: 'message', text: 'Looking at it.', createdAt: at + 3000, status: 'done' }
    const draw = (computer: string | undefined) => (
      <OfflineComputerContext.Provider value={computer}>
        <Timeline items={[items[0], reply, waiting]} display={{ ...idle, phase: 'thinking', turnStartedAt: Date.now() - 70_000 }} active />
      </OfflineComputerContext.Provider>
    )
    const { container, rerender } = render(draw(undefined))
    expect(screen.getByTestId('work-status')).toHaveTextContent(/^Working · /)
    expect(screen.getByTestId('turn-live')).toHaveTextContent('Thinking…')
    expect(screen.getByTestId('turn-live').nextElementSibling).toHaveTextContent('Use the cache')

    rerender(draw('Studio Mac'))
    expect(screen.getByTestId('work-status')).toHaveTextContent(/^Was working when Studio Mac went offline$/)
    expect(container).not.toHaveTextContent('Thinking')
    expect(container.querySelector('.m-tl-answer')!.lastElementChild).toHaveTextContent('Use the cacheWaiting for turn to end')
  })

  it('shows a subagent as one compact row that opens on its whole report', () => {
    const task: ChatItem = {
      id: 'k1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: at + 1000,
      status: 'done',
      tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: 'Survey reconnect UX', subagent_type: 'researcher' }, output: '**Most** apps show a pill.\n\nSlack waits 10 s.' },
    }
    const failed: ChatItem = { ...task, id: 'k2', status: 'error', tool: { ...task.tool!, input: { description: 'Measure on Android' }, output: 'No device.' } }
    render(<Timeline items={[items[0], task, failed]} display={{ questions: [], phase: 'streaming' }} active />)
    const group = screen.getByRole('group', { name: '2 subagents · 1 failed · 1 done' })
    // Finished, the group is folded until opened.
    fireEvent.click(within(group).getByRole('button', { expanded: false }))
    const row = screen.getByRole('button', { name: 'Survey reconnect UX, Done' })
    expect(row).toHaveTextContent('Most apps show a pill. Slack waits 10 s.')
    fireEvent.click(row)
    expect(screen.getAllByTestId('tool-task')[0].querySelectorAll('.m-tl-sub__full p')).toHaveLength(2)
    // The state is the avatar's dot, read in the row's name; the row shows only what the subagent wrote.
    const failedRow = screen.getByRole('button', { name: 'Measure on Android, Failed' })
    expect(failedRow).toHaveTextContent('No device.')
    expect(failedRow).not.toHaveTextContent('Failed')
  })

  it('shows a runtime’s own subagents with the provider their turn ran on, and the generic mark where none is recorded', () => {
    const task: ChatItem = {
      id: 'k1',
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: at + 1000,
      status: 'done',
      tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: 'Survey reconnect UX' }, output: 'A pill.' },
    }
    const turn = [items[0], task, { ...task, id: 'k2' }]
    const marks = (container: HTMLElement) => [...container.querySelectorAll('.m-tl-sub__avatar [data-mark]')].map((mark) => mark.getAttribute('data-mark'))
    const { container, rerender } = render(
      <SubagentProvidersContext.Provider value={{}}>
        <Timeline items={turn} display={{ questions: [], phase: 'streaming' }} active />
      </SubagentProvidersContext.Provider>,
    )
    fireEvent.click(within(screen.getByRole('group', { name: /^2 subagents/ })).getByRole('button', { expanded: false }))
    // The group's stack and each row.
    expect(marks(container)).toEqual(['mousse', 'mousse', 'mousse', 'mousse'])
    // The thread runs on OpenAI now, but nothing says this turn did: still the generic mark.
    rerender(
      <SubagentProvidersContext.Provider value={{ inherited: 'openai' }}>
        <Timeline items={turn} display={{ questions: [], phase: 'streaming' }} active />
      </SubagentProvidersContext.Provider>,
    )
    expect(marks(container)).toEqual(['mousse', 'mousse', 'mousse', 'mousse'])
    // The computer recorded the turn's provider.
    rerender(
      <SubagentProvidersContext.Provider value={{ inherited: 'openai' }}>
        <Timeline items={[{ ...items[0], modelProvider: 'claude' }, task, { ...task, id: 'k2' }]} display={{ questions: [], phase: 'streaming' }} active />
      </SubagentProvidersContext.Provider>,
    )
    expect(marks(container)).toEqual(['claude', 'claude', 'claude', 'claude'])
  })

  it('gives a notice about a subagent that inherited its provider the one its start turn ran on, not the notice’s turn', () => {
    const start: ChatItem = {
      id: 'start', role: 'tool', kind: 'tool', text: '', createdAt: at + 1000, status: 'done', toolName: 'mcp__mousse__thread_create',
      tool: { name: 'Mcp', rawName: 'thread_create', server: 'mousse', title: 'thread_create', summary: '', details: [], input: { kind: 'subagent', title: 'Reviewer' }, output: { delegationId: 'd-rev', childThreadId: 'c-rev', title: 'Reviewer' } },
    }
    const notice: ChatItem = {
      id: 'n', role: 'user', kind: 'message', text: '', createdAt: at + 9000, status: 'done', modelProvider: 'codex',
      notice: { subagent: [
        { delegationId: 'd-rev', childThreadId: 'c-rev', title: 'Reviewer', runStatus: 'completed', fullyShown: true },
        { delegationId: 'd-old', childThreadId: 'c-old', title: 'Older one', runStatus: 'completed', fullyShown: true },
      ] },
    }
    const thread: ChatItem[] = [
      { ...items[0], id: 'q1', modelProvider: 'claude' }, start,
      { id: 'q2', role: 'user', kind: 'message', text: 'Switch', createdAt: at + 5000, status: 'done', modelProvider: 'codex' },
      { id: 'sw', role: 'system', kind: 'handoff', text: '', createdAt: at + 5001, status: 'done', handoff: { status: 'Model changed', to: 'GPT' }, modelProvider: 'codex', switchedFrom: 'claude' },
      notice,
    ]
    // Both inherited the thread's provider; the transcript shows the call that started only the first.
    const subagents = new Map([['c-rev', { childThreadId: 'c-rev' }], ['c-old', { childThreadId: 'c-old' }]])
    render(
      <SubagentProvidersContext.Provider value={{ inherited: 'codex', subagents }}>
        <Timeline items={thread} display={{ questions: [], phase: 'idle' }} active={false} />
      </SubagentProvidersContext.Provider>,
    )
    const markOf = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.m-notice__icon [data-mark]')?.getAttribute('data-mark') ?? 'robot'
    expect(markOf(/^Subagent, Reviewer/)).toBe('claude')
    expect(markOf(/^Subagent, Older one/)).toBe('robot')
  })

  it('shows the generic mark on an old turn before any record, not the thread’s provider now', () => {
    const task = (id: string, createdAt: number): ChatItem => ({
      id, role: 'tool', kind: 'tool', text: '', createdAt, status: 'done',
      tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: `Survey ${id}` }, output: 'A pill.' },
    })
    const user = (id: string, createdAt: number): ChatItem => ({ id, role: 'user', kind: 'message', text: 'Again', createdAt, status: 'done' })
    const marker = (id: string, createdAt: number, from: string, to: string, transfer?: 'merge_back'): ChatItem => ({
      id, role: 'system', kind: 'handoff', text: '', createdAt, status: 'done', handoff: { status: transfer ? 'Merged back' : 'Model changed', to, ...(transfer ? { transfer } : {}) }, modelProvider: to, switchedFrom: from,
    })
    // An older transcript: a merge back is its first record, and a later switch went from Claude to Codex.
    const old: ChatItem[] = [
      user('q1', at), task('k1', at + 1000),
      user('q2', at + 5000), marker('mb', at + 5001, 'antigravity', 'claude', 'merge_back'), task('k2', at + 6000),
      user('q3', at + 9000), marker('sw', at + 9001, 'claude', 'codex'), task('k3', at + 10_000),
    ]
    render(
      <SubagentProvidersContext.Provider value={{ inherited: 'codex' }}>
        <Timeline items={old} display={{ questions: [], phase: 'idle' }} active={false} />
      </SubagentProvidersContext.Provider>,
    )
    for (const fold of screen.queryAllByRole('button', { name: /Worked for/ })) fireEvent.click(fold)
    const markOf = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.m-tl-sub__avatar [data-mark]')?.getAttribute('data-mark')
    expect(markOf(/^Survey k1/)).toBe('mousse')
    expect(markOf(/^Survey k2/)).toBe('mousse')
    expect(markOf(/^Survey k3/)).toBe('openai')
  })

  it('keeps an earlier turn’s subagent rows on the provider that turn ran on after the thread switches', () => {
    const task = (id: string, createdAt: number): ChatItem => ({
      id, role: 'tool', kind: 'tool', text: '', createdAt, status: 'done',
      tool: { name: 'Task', title: 'Task', summary: '', details: [], input: { description: `Survey ${id}` }, output: 'A pill.' },
    })
    const turn: ChatItem[] = [
      { ...items[0], id: 'q1', modelProvider: 'claude' },
      task('k1', at + 1000),
      { id: 'q2', role: 'user', kind: 'message', text: 'Again', createdAt: at + 5000, status: 'done', modelProvider: 'codex' },
      { id: 'sw', role: 'system', kind: 'handoff', text: '', createdAt: at + 5001, status: 'done', handoff: { status: 'Model changed', from: 'Claude', to: 'GPT' }, modelProvider: 'codex', switchedFrom: 'claude' },
      task('k2', at + 6000),
    ]
    const { container } = render(
      <SubagentProvidersContext.Provider value={{ inherited: 'codex' }}>
        <Timeline items={turn} display={{ questions: [], phase: 'streaming' }} active />
      </SubagentProvidersContext.Provider>,
    )
    for (const fold of screen.queryAllByRole('button', { name: /Worked for/ })) fireEvent.click(fold)
    const markOf = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.m-tl-sub__avatar [data-mark]')?.getAttribute('data-mark')
    expect(markOf(/^Survey k1/)).toBe('claude')
    expect(markOf(/^Survey k2/)).toBe('openai')
    expect(container.querySelectorAll('.m-tl-sub__avatar')).toHaveLength(2)
  })

  it('shows backslashes and code as written, and wraps code until Wrap is turned off', () => {
    expect(keepLiteralBackslashes('a\\/b \\* `c\\` \\\\host')).toBe('a\\\\/b \\* `c\\` \\\\\\\\host')
    const { container } = render(<Markdown text={'At C:\\me\\.cache and /^a\\/b/ but \\*not italic\\*.\n\n```sh\nnpm test -- --run\n```'} />)
    expect(container.querySelector('p')).toHaveTextContent('At C:\\me\\.cache and /^a\\/b/ but *not italic*.')
    const block = container.querySelector('.m-code')!
    expect(block).not.toHaveAttribute('data-wrap')
    fireEvent.click(screen.getByRole('button', { name: "Don't wrap lines" }))
    expect(block).toHaveAttribute('data-wrap', 'off')
    expect(screen.getByRole('button', { name: 'Wrap lines' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('keeps a table’s short cells on one line and its long ones readable, and fades the side with more to see', () => {
    const long = 'A sentence long enough to need a readable width of its own in a narrow reply'
    const width = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('m-md-table-wrap') ? 700 : 0
    })
    const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('m-md-table-wrap') ? 350 : 0
    })
    try {
      const { container } = render(<Markdown text={`| Name | Status | Notes |\n| --- | --- | --- |\n| relay | done | ${long} |\n| a middling cell of some thirty chars | ok | x |`} />)
      const cells = [...container.querySelectorAll('td')]
      expect(cells.map((cell) => cell.className)).toEqual(['m-md-td-short', 'm-md-td-short', 'm-md-td-long', '', 'm-md-td-short', 'm-md-td-short'])
      // A link is measured by the words it shows, not its address.
      const linked = render(<Markdown text={'| Docs |\n| --- |\n| [API docs](https://example.com/a/very/long/path/to/the/documentation/page) |'} />)
      expect(linked.container.querySelector('td')).toHaveClass('m-md-td-short')
      const wrap = container.querySelector('.m-md-table-wrap')!
      // Wider than the reply: the right side fades until the table is scrolled to its end.
      expect(wrap).toHaveAttribute('data-more-right')
      expect(wrap).not.toHaveAttribute('data-more-left')
      wrap.scrollLeft = 350
      fireEvent.scroll(wrap)
      expect(wrap).toHaveAttribute('data-more-left')
      expect(wrap).not.toHaveAttribute('data-more-right')
    } finally {
      width.mockRestore()
      client.mockRestore()
    }
  })

  it('folds a long prompt until Show more is tapped, keeping the question under it in view', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('m-fold__inner') && this.closest('[data-role="user"]') ? 600 : 0
    })
    try {
      const { container } = render(<Timeline items={[{ ...items[0], text: `${'long line of a log\n'.repeat(40)}\nWhy does it fail?` }]} display={idle} active={false} />)
      const fold = container.querySelector('.m-tl-user__text .m-fold')!
      expect(fold).toHaveClass('m-fold--folded')
      expect(screen.getByTestId('fold-tail')).toHaveTextContent('Why does it fail?')
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
      expect(fold).not.toHaveClass('m-fold--folded')
      expect(screen.queryByTestId('fold-tail')).toBeNull()
      expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
    } finally {
      height.mockRestore()
    }
  })

  it('shows a very long reply in full, opened later too', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(3000)
    try {
      render(<Timeline items={[{ ...items[0], text: 'Why?' }, { id: 'old', role: 'assistant', kind: 'message', text: `${'A long paragraph. '.repeat(200)}\n\n`.repeat(4) + 'Shall I go on?', createdAt: at + 1000, status: 'done' }]} display={idle} active={false} />)
      const reply = document.querySelector<HTMLElement>('[data-item-id="old"]')!
      expect(reply.querySelector('.m-fold')).toBeNull()
      expect(within(reply).queryByRole('button', { name: /^Show/ })).toBeNull()
      expect(reply).toHaveTextContent('Shall I go on?')
    } finally {
      height.mockRestore()
    }
  })

  it('marks a turn a Stop or a restart cut off, and keeps the order it ran in', () => {
    const turn: ChatItem[] = [
      items[0],
      { id: 'w1', role: 'assistant', kind: 'message', text: 'Running the tests first.', createdAt: at + 1000, status: 'done' },
      { ...items[2], id: 'b9', createdAt: at + 2000, status: 'streaming' },
      { id: 'end', role: 'system', kind: 'message', text: 'Turn stopped.', createdAt: at + 3000, status: 'done', turnEnd: { cause: 'user' } },
      { id: 'u9', role: 'user', kind: 'message', text: 'Go on', createdAt: at + 10_000, status: 'done' },
      { id: 'end2', role: 'system', kind: 'message', text: '', createdAt: at + 12_000, status: 'done', turnEnd: { cause: 'daemon_restart' } },
    ]
    const { container } = render(<Timeline items={turn} display={idle} active={false} />)
    const [first, second] = screen.getAllByTestId('work-status')
    expect(first).toHaveTextContent('Stopped after 3s: You stopped this turn before it finished.')
    // Nothing says when a turn with only a restart's line stopped working.
    expect(second).toHaveTextContent('Interrupted: Mousse restarted during this turn.')
    // The marker line itself shows nothing.
    expect(screen.queryByText('Turn stopped.')).not.toBeInTheDocument()
    // The text written before the command stays above it, and the cut-off command reads Interrupted.
    fireEvent.click(within(first).getByRole('button'))
    const rows = [...container.querySelectorAll('.m-tl-turn')[0].querySelectorAll('.m-tl-answer > :not(.m-collapse), .m-tl-answer .m-collapse__inner > *')].map((node) => node.textContent)
    expect(rows[0]).toContain('Running the tests first.')
    expect(rows[1]).toContain('Interrupted')
  })

  it('shows a steered message inside its turn with a Steer mark, keeping each answer in view', () => {
    const steered = toChatItem({ id: 's1', role: 'user', content: 'Use three retries', timestamp: '2026-10-21T10:00:30Z', steered: true })
    expect(steered?.steered).toBe(true)
    expect(toChatItem({ id: 'p', role: 'user', content: 'Plain', timestamp: '2026-10-21T10:00:30Z' })?.steered).toBeUndefined()
    // The queue item a steered copy names: a steer sent from the phone knows its copy by it.
    expect(toChatItem({ id: 's9', role: 'user', content: 'Go on', timestamp: '2026-10-21T10:00:30Z', steered: true, steerItemId: 'q9' })?.steerItemId).toBe('q9')
    // The queued message a turn started from.
    expect(toChatItem({ id: 'p9', role: 'user', content: 'Go on', timestamp: '2026-10-21T10:00:30Z', queueItemId: 'q9' })?.queueItemId).toBe('q9')
    const turn: ChatItem[] = [
      items[0],
      { ...items[2], id: 'b1', createdAt: at + 2000 },
      { id: 'n1', role: 'assistant', kind: 'message', text: 'First pass done.', createdAt: at + 3000, status: 'done' },
      steered!,
      { ...items[2], id: 'b2', createdAt: at + 40_000 },
      { id: 'n2', role: 'assistant', kind: 'message', text: 'Now with three retries.', createdAt: at + 50_000, status: 'done' },
    ]
    const { container } = render(<Timeline items={turn} display={idle} active={false} />)
    // One turn: one Worked line, and the steered message sits in its answer with its mark.
    expect(screen.getAllByTestId('work-status')).toHaveLength(1)
    const message = container.querySelector('[data-steered]')!
    expect(message.closest('.m-tl-answer')).not.toBeNull()
    expect(within(message as HTMLElement).getByText(/^Steered/)).toBeInTheDocument()
    expect(within(message as HTMLElement).getByText('Use three retries')).toBeInTheDocument()
    // The answers on both sides stay in view; the commands fold.
    expect(screen.getByText('First pass done.')).toBeInTheDocument()
    expect(screen.getByText('Now with three retries.')).toBeInTheDocument()
    expect(screen.queryByText(/npm test/)).not.toBeInTheDocument()
  })

  it('groups steers sent one after another: one steer mark, one time and one row of actions, bubbles stacked tight', () => {
    const steer = (id: string, text: string, offset: number, extra: Partial<ChatItem> = {}): ChatItem =>
      ({ id, role: 'user', kind: 'message', text, createdAt: at + offset, status: 'done', steered: true, ...extra })
    const turn: ChatItem[] = [
      items[0],
      { id: 'n1', role: 'assistant', kind: 'message', text: 'Looking for a mail service.', createdAt: at + 3000, status: 'done' },
      steer('s1', 'U can use', 10_000),
      steer('s2', 'If so pls use that', 12_000),
    ]
    for (const active of [true, false]) {
      const { container, unmount } = render(<Timeline items={turn} display={idle} active={active} />)
      const group = screen.getByRole('group', { name: 'Steered messages' })
      expect(within(group).getByText('U can use')).toBeInTheDocument()
      expect(within(group).getByText('If so pls use that')).toBeInTheDocument()
      // One steer mark, one time and one Copy and Select for the two, under the last.
      expect(container.querySelectorAll('.m-tl-steer')).toHaveLength(1)
      expect(within(group).getAllByText(/^Steered/)).toHaveLength(1)
      expect(group.querySelectorAll('time')).toHaveLength(1)
      expect(group.querySelector('time')).toHaveAttribute('dateTime', new Date(at + 12_000).toISOString())
      expect(within(group).getAllByRole('button', { name: 'Copy' })).toHaveLength(1)
      expect(within(group).getAllByRole('button', { name: 'Select messages' })).toHaveLength(1)
      expect(group.lastElementChild).toHaveClass('m-tl-toolbar')
      // Each bubble stays its own message row, with no actions of its own.
      const rows = group.querySelectorAll('[data-item-id]')
      expect([...rows].map((row) => row.getAttribute('data-item-id'))).toEqual(['s1', 's2'])
      for (const row of rows) expect(row.querySelector('.m-tl-toolbar, .m-tl-steer')).toBeNull()
      unmount()
    }

    // Select picks both; a reply between two steers, or another sender, starts a block of its own.
    const { container } = render(<Timeline items={turn} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Select messages' }))
    expect(container.querySelectorAll('[data-item-id="s1"].is-selected, [data-item-id="s2"].is-selected')).toHaveLength(2)
    cleanup()
    render(<Timeline items={[
      ...turn.slice(0, 3),
      { id: 'n2', role: 'assistant', kind: 'message', text: 'Checking it.', createdAt: at + 11_000, status: 'done' },
      turn[3],
      steer('s3', 'From the release thread', 13_000, { agent: { threadId: 't-release', title: 'Release' } }),
    ]} display={idle} active={false} />)
    expect(screen.queryByRole('group', { name: 'Steered messages' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('group', { name: 'Steered message' })).toHaveLength(2)
    expect(screen.getByRole('note', { name: 'Message from an agent' })).toHaveTextContent('Agent “Release” From the release thread')
  })

  describe('what a waiting steer waits for', () => {
    const wait: SteerWait = { messageIds: ['q1'], kind: 'tool', tools: [{ name: 'Bash', detail: 'npm test' }], since: at, sendNow: { runId: 'run-1', waitRev: 7 } }
    const draw = (steerWait: SteerWait, onSendSteersNow?: (at: SteerWaitRef) => Promise<boolean>, computer?: string) => (
      <OfflineComputerContext.Provider value={computer}>
        <Timeline items={[items[0], { id: 'pending:steer:a', role: 'user', kind: 'message', text: 'Use the cache', createdAt: at + 5000, status: 'done', steered: true, steering: true, steerWait }]}
          display={{ ...idle, phase: 'tool_running' }} active {...(onSendSteersNow ? { onSendSteersNow } : {})} />
      </OfflineComputerContext.Provider>
    )
    const line = () => document.querySelector('.m-tl-steers .m-tl-toolbar')!.textContent
    afterEach(() => vi.useRealTimers())

    it('says what and for how long, in whole minutes from the first on', () => {
      vi.useFakeTimers({ now: at + 500 })
      const { rerender } = render(draw(wait))
      expect(line()).toBe('Waiting for Bash: npm test')
      act(() => vi.advanceTimersByTime(12_000))
      expect(line()).toBe('Waiting for Bash: npm test· 12s')
      act(() => vi.advanceTimersByTime(125_000))
      expect(line()).toBe('Waiting for Bash: npm test· 2m')
      // A computer whose clock is ahead, or that did not say since when: no time.
      rerender(draw({ ...wait, since: Date.now() + 60_000 }))
      expect(line()).toBe('Waiting for Bash: npm test')
      rerender(draw({ ...wait, since: undefined }))
      expect(line()).toBe('Waiting for Bash: npm test')
    })

    it('offers Send now only for a wait that can be cut short, while the computer is there', () => {
      const send = async () => true
      const button = () => screen.queryByRole('button', { name: 'Stop and send now' })
      const { rerender } = render(draw(wait, send))
      expect(button()).toBeEnabled()
      rerender(draw({ ...wait, sendNow: undefined }, send))
      expect(button()).toBeNull()
      rerender(draw(wait, send, 'Studio Mac'))
      expect(button()).toBeNull()
      expect(line()).toBe('Waiting for Bash: npm test')
    })

    it('sends the wait it was shown for once, and a new wait has a button of its own', async () => {
      let answer = (_sent: boolean) => {}
      const send = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve }))
      const { rerender } = render(draw(wait, send))
      fireEvent.click(screen.getByRole('button', { name: 'Stop and send now' }))
      expect(send.mock.calls).toEqual([[{ runId: 'run-1', waitRev: 7 }]])
      expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled()
      // Done: it says so until the computer shows the message as read.
      await act(async () => answer(true))
      expect(screen.getByRole('button', { name: 'Sending…' })).toBeDisabled()
      rerender(draw({ ...wait, sendNow: { runId: 'run-1', waitRev: 8 } }, send))
      const again = screen.getByRole('button', { name: 'Stop and send now' })
      fireEvent.click(again)
      // The tap came too late: nothing was stopped, and it can be tapped again.
      await act(async () => answer(false))
      expect(again).toBeEnabled()
      expect(again).toHaveTextContent('Stop and send now')
    })
  })

  it('stands what the agent does now below a steer it has, and above one that still waits', () => {
    const steer = (id: string, text: string, offset: number, extra: Partial<ChatItem> = {}): ChatItem =>
      ({ id, role: 'user', kind: 'message', text, createdAt: at + offset, status: 'done', steered: true, ...extra })
    const reply: ChatItem = { id: 'n1', role: 'assistant', kind: 'message', text: 'Looking at it.', createdAt: at + 3000, status: 'done' }
    const rows = (container: HTMLElement) => [...container.querySelector('.m-tl-answer')!.children].map((row) => row.textContent)
    const waiting = steer('pending:steer:b', 'And the docs', 12_000, { steering: true, steerWait: { messageIds: ['b'], kind: 'tool', tools: [{ name: 'Bash' }] } })
    const { container, rerender } = render(<Timeline items={[items[0], reply, steer('pending:steer:a', 'Use the cache', 10_000), waiting]} display={{ ...idle, phase: 'thinking' }} active />)
    const taken = screen.getByText('Use the cache').closest('.m-tl-steers')!
    expect(taken).not.toHaveAttribute('data-steering')
    expect(taken.querySelector('time')).not.toBeNull()
    expect(taken.nextElementSibling).toHaveTextContent('Thinking…')
    expect(taken.nextElementSibling!.nextElementSibling).toHaveTextContent('And the docsWaiting for Bash')
    expect(rows(container)).toHaveLength(4)

    // The command it waits for stays the live row, not a closed group, while the steer waits under it.
    const command: ChatItem = { ...items[2], status: 'streaming', tool: { ...items[2].tool!, output: undefined } }
    rerender(<Timeline items={[items[0], reply, command, waiting]} display={{ ...idle, phase: 'tool_running' }} active />)
    expect(screen.queryByTestId('tool-group')).not.toBeInTheDocument()
    expect(screen.getByTestId('turn-live').nextElementSibling).toHaveTextContent('And the docs')
  })

  it('says a compaction once: no Thinking beside it when a steer waits for it, and how it ended', () => {
    const compaction = (text: string, status: ChatItem['status']): ChatItem => ({ id: 'cc', role: 'system', kind: 'compaction', text, createdAt: at + 3000, status })
    const waiting: ChatItem = { id: 'pending:steer:a', role: 'user', kind: 'message', text: 'Use the cache', createdAt: at + 5000, status: 'done', steered: true, steering: true, steerWait: { messageIds: ['a'], kind: 'compaction', tools: [] } }
    const { container, rerender } = render(<Timeline items={[items[0], compaction('Compacting context…', 'streaming'), waiting]} display={{ ...idle, phase: 'thinking' }} active />)
    const answer = () => container.querySelector('.m-tl-answer')!
    expect(answer()).toHaveTextContent(/^Compacting context….*Use the cacheWaiting for compaction$/)
    expect(answer()).not.toHaveTextContent('Thinking')
    for (const end of ['Context compacted', 'Compaction failed · full history kept']) {
      rerender(<Timeline items={[items[0], compaction(end, 'done')]} display={idle} active={false} />)
      const worked = screen.getByRole('button', { name: /Worked/ })
      if (worked.getAttribute('aria-expanded') === 'false') fireEvent.click(worked)
      expect(container.querySelector('[data-role="system"]')!.textContent).toBe(end)
    }
  })

  it('folds a compaction the agent made by itself into the work, in the order it happened, and leaves the others in view', () => {
    const row = (id: string, second: number, more: Partial<ChatItem>): ChatItem => ({ id, role: 'assistant', kind: 'message', text: id, createdAt: at + second * 1000, status: 'done', ...more })
    const compaction = (id: string, second: number, more: Partial<ChatItem> = {}) => row(id, second, { role: 'system', kind: 'compaction', ...more })
    const show = (...replies: ChatItem[]) => {
      cleanup()
      const { container } = render(<Timeline items={[items[0], ...replies]} display={idle} active={false} />)
      return () => [...container.querySelectorAll('.m-tl-answer [data-testid="chat-item"]')].filter((element) => !element.closest('[inert], [hidden]')).map((element) => element.textContent)
    }
    const open = () => fireEvent.click(screen.getByRole('button', { name: /Worked for|Stopped/ }))
    // A steered turn: each part's compactions fold, and no reply is counted for them.
    let rows = show(row('Reading', 1, {}), compaction('Compacted one', 2), row('First answer', 3, {}), row('Also the tests', 4, { role: 'user', steered: true }), compaction('Full history kept', 5), row('Second answer', 6, {}))
    expect(rows().join('|')).toMatch(/^First answer.*Also the tests.*Second answer/)
    expect(rows().join('|')).not.toMatch(/Compacted one|Full history kept/)
    expect(screen.getByRole('button', { name: /Worked for/ })).toHaveTextContent('1 reply inside')
    open()
    expect(rows().join('|')).toMatch(/Reading.*Compacted one.*First answer.*Also the tests.*Full history kept.*Second answer/)
    // A turn whose only work is a compaction still has a line that opens it, a stopped one too.
    rows = show(compaction('Compacted one', 2), row('The answer', 3, {}))
    expect(rows().join('|')).not.toContain('Compacted one')
    open()
    expect(rows().join('|')).toMatch(/Compacted one.*The answer/)
    rows = show(compaction('Compacted one', 2), row('end', 3, { role: 'system', turnEnd: { cause: 'user' } }))
    expect(rows()).toEqual([])
    open()
    expect(rows()).toEqual(['Compacted one'])
    // One that runs, or that a person started, stays under the answer.
    rows = show(items[2], row('The answer', 3, {}), compaction('Compacted by me', 9000, { compactionManual: true }), compaction('Running', 9001, { status: 'streaming' }))
    expect(rows().join('|')).toMatch(/^The answer.*Compacted by me.*Compacting context…$/)
  })

  it('times a turn by its own work: the compactions the agent made count, one a person started later does not', () => {
    const compaction = (id: string, second: number, more: Partial<ChatItem> = {}): ChatItem => ({ id, role: 'system', kind: 'compaction', text: id, createdAt: at + second * 1000, status: 'done', ...more })
    const answer: ChatItem = { id: 'a', role: 'assistant', kind: 'message', text: 'The answer', createdAt: at + 7000, status: 'done' }
    const mine = compaction('Compacted by me', 67, { compactionManual: true })
    const { rerender } = render(<Timeline items={[items[0], items[1], answer]} display={idle} active={false} />)
    const worked = () => screen.getByTestId('work-status').textContent
    expect(worked()).toBe('Worked for 7s')
    // While it runs the thread is at work, but the turn is not: it stays as it was, folded.
    const running: ChatItem = { ...mine, status: 'streaming' }
    rerender(<Timeline items={[items[0], items[1], answer, running]} display={idle} active />)
    expect(worked()).toBe('Worked for 7s')
    expect(screen.getByRole('button', { name: /Worked for/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('Compacting context…')).toBeInTheDocument()
    rerender(<Timeline items={[items[0], items[1], answer, mine]} display={idle} active={false} />)
    expect(worked()).toBe('Worked for 7s')
    rerender(<Timeline items={[items[0], items[1], answer, compaction('Compacted by itself', 9), mine]} display={idle} active={false} />)
    expect(worked()).toBe('Worked for 9s')
    // A turn that waits on the person, or on a usage limit, is not over: it goes on when they answer, or at the reset.
    for (const display of [{ ...idle, phase: 'awaiting_input' }, { ...idle, pause: { until: at + 3_600_000 } }] as ThreadDisplayState[]) {
      rerender(<Timeline items={[items[0], items[1], running]} display={display} active />)
      expect(worked()).toMatch(/^Working/)
    }
  })

  it('times a turn to where its last reply ended, as the desktop does', () => {
    const iso = (second: number) => new Date(at + second * 1000).toISOString()
    // A reply that is only text starts at once and is written for 42 seconds.
    const reply = toChatItem({ id: 'a', role: 'assistant', content: 'A long answer', timestamp: iso(0.4), completedAt: iso(42) })!
    const cutShort = toChatItem({ id: 'a', role: 'assistant', content: 'A long ans', timestamp: iso(0.4), incomplete: true })!
    const stop: ChatItem = { id: 'end', role: 'system', kind: 'message', text: '', createdAt: at + 20_000, status: 'done', turnEnd: { cause: 'user' } }
    const mine: ChatItem = { id: 'c', role: 'system', kind: 'compaction', text: 'Compacted', createdAt: at + 9000_000, endedAt: at + 9060_000, status: 'done', compactionManual: true }
    const worked = (...replies: ChatItem[]) => {
      cleanup()
      render(<Timeline items={[items[0], ...replies]} display={idle} active={false} />)
      return screen.getByTestId('work-status').textContent
    }
    expect(worked(reply)).toBe('Worked for 42s')
    expect(worked(reply, mine)).toBe('Worked for 42s')
    expect(worked(cutShort, stop)).toMatch(/^Stopped after 20s/)
    // The line of a restart or a crash may be written only when Mousse starts again: the work ended before.
    const done = toChatItem({ id: 'a', role: 'assistant', content: 'A long ans', timestamp: iso(0.4), completedAt: iso(12), incomplete: true })!
    for (const cause of ['daemon_restart', 'crash'] as const)
      expect(worked(done, { ...stop, createdAt: at + 7200_000, turnEnd: { cause } })).toMatch(/^Interrupted after 12s/)
    // A crash leaves a reply without its end: nothing says how long the turn worked, so no time shows.
    expect(worked(cutShort, { ...stop, createdAt: at + 7200_000, turnEnd: { cause: 'crash' } })).toMatch(/^Interrupted: /)
    // A turn that goes on by itself afterwards counts what it worked before and after.
    const on = toChatItem({ id: 'b', role: 'assistant', content: 'Went on', timestamp: iso(7201), completedAt: iso(7203) })!
    expect(worked(done, { ...stop, createdAt: at + 7200_000, turnEnd: { cause: 'crash' } }, on)).toMatch(/^Interrupted after 15s/)
  })

  it('leaves the time a turn waited on the person out of its time, as the desktop does', () => {
    const iso = (second: number) => new Date(at + second * 1000).toISOString()
    const user: ChatItem = { ...items[0], createdAt: at }
    const answer = (id: string, asked: number, answered: number) =>
      toChatItem({ id, role: 'user', content: 'Q: Run it?\nA: Allow', timestamp: iso(answered), askedAt: iso(asked), questionAnswers: [{ prompt: 'Run it?', chosen: ['Allow'] }] })!
    const secret = toChatItem({
      id: 's', role: 'assistant', kind: 'mcp_tool_call', content: '', timestamp: iso(200), toolCall: { toolName: 'mcp__mousse__secret_request', status: 'complete' },
      activity: { kind: 'generic', status: 'completed', title: 'secret_request', startedAt: iso(200), endedAt: iso(260) },
    })!
    const reply = toChatItem({ id: 'r', role: 'assistant', content: 'Done', timestamp: iso(269), completedAt: iso(270) })!
    const worked = () => screen.getByTestId('work-status').textContent
    // Two asked together count once: 10 to 130. The secret took 60 more, of 270 in all.
    const { rerender } = render(<Timeline items={[user, answer('q1', 10, 100), answer('q2', 20, 130), secret, reply]} display={idle} active={false} />)
    expect(worked()).toBe('Worked for 1m 30s')

    // The live clock stands while the turn waits, and goes on from there.
    vi.useFakeTimers({ now: at + 3600_000 })
    try {
      const asks = (askedAt?: number): ThreadDisplayState => ({ ...idle, phase: 'awaiting_input', questions: [{ requestId: 'q', questions: [], ...(askedAt ? { askedAt } : {}) }] })
      rerender(<Timeline items={[user]} display={asks(at + 15_000)} active />)
      expect(worked()).toBe('Working · 15s')
      act(() => vi.advanceTimersByTime(5000))
      expect(worked()).toBe('Working · 15s')
      rerender(<Timeline items={[user, answer('q1', 15, 3605)]} display={{ ...idle, phase: 'thinking' }} active />)
      act(() => vi.advanceTimersByTime(5000))
      expect(worked()).toBe('Working · 20s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops the compaction row when the computer goes offline, and says it was compacting then', () => {
    const compaction: ChatItem = { id: 'cc', role: 'system', kind: 'compaction', text: 'Compacting context…', createdAt: at + 3000, status: 'streaming' }
    const draw = (computer: string | undefined, active: boolean) => (
      <OfflineComputerContext.Provider value={computer}>
        <Timeline items={[items[0], compaction]} display={{ ...idle, phase: active ? 'thinking' : 'completed' }} active={active} />
      </OfflineComputerContext.Provider>
    )
    const { container, rerender } = render(draw(undefined, true))
    const row = () => container.querySelector<HTMLElement>('[data-role="system"]')!
    const moves = () => row().hasAttribute('data-animating') || !!row().querySelector('.m-tl-spin, .m-tl-shimmer--active')
    expect(row()).toHaveTextContent(/^Compacting context…$/)
    expect(moves()).toBe(true)
    rerender(draw('Studio Mac', true))
    expect(row()).toHaveTextContent(/^Was compacting when Studio Mac went offline$/)
    expect(moves()).toBe(false)
    // One a person started runs with no turn, and moves all the same.
    rerender(draw(undefined, false))
    expect(row()).toHaveTextContent(/^Compacting context…$/)
    expect(moves()).toBe(true)
  })

  it("shows another agent's message as one closed line, not a bubble, that opens on the whole message", async () => {
    const sent: ChatItem = { id: 'u9', role: 'user', kind: 'message', text: 'Use the **new** port.\n\nThe old one closes on Friday.', createdAt: at, status: 'done', agent: { threadId: 't-release', title: 'Release' } }
    const { container } = render(<Timeline items={[sent]} display={idle} active={false} />)
    expect(container.querySelector('.m-tl-user__bubble')).toBeNull()
    const line = within(screen.getByRole('note', { name: 'Message from an agent' })).getByRole('button', { expanded: false })
    expect(line).toHaveTextContent('Agent “Release” Use the new port.')
    expect(container.querySelector('.m-notice__words')).toBeNull()
    fireEvent.click(line)
    expect(line).toHaveAttribute('aria-expanded', 'true')
    expect(container.querySelector('.m-notice__words strong')).toHaveTextContent('new')
    expect(container.querySelector('.m-notice__words')).toHaveTextContent('The old one closes on Friday.')
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
  })

  it("keeps agents' messages that joined the reply in a row behind one line", () => {
    const joined = (id: string, text: string, title: string, offset: number): ChatItem =>
      ({ id, role: 'user', kind: 'message', text, createdAt: at + offset, status: 'done', steered: true, agent: { threadId: `t-${title}`, title } })
    const { container } = render(<Timeline items={[items[0], joined('j1', 'First', 'Release', 1000), joined('j2', 'Second', 'Review', 2000), joined('j3', 'Third', 'Release', 3000)]} display={idle} active />)
    expect(container.querySelector('.m-tl-steer')).toBeNull()
    expect(screen.queryByRole('note', { name: 'Message from an agent' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '3 messages from 2 senders' }))
    expect(screen.getAllByRole('note', { name: 'Message from an agent' }).map((row) => row.textContent)).toEqual(['Agent “Release” First', 'Agent “Review” Second', 'Agent “Release” Third'])
  })

  it("shows Mousse's own tools with its logo and in words, and a web search's sites", () => {
    const call = (id: string, rawName: string, input: Record<string, unknown>, output?: unknown): ChatItem => ({
      id,
      role: 'tool',
      kind: 'tool',
      text: '',
      createdAt: at + 1000,
      status: 'done',
      tool: { name: 'Mcp', rawName, server: 'mousse', title: rawName, summary: '', details: [], input, ...(output ? { output } : {}) },
    })
    const turn: ChatItem[] = [{ ...items[0], files: undefined, references: undefined }, call('m1', 'web_search', { query: 'relay backoff' }, 'Title: Backoff\nURL: https://example.com/backoff')]
    const { container } = render(<Timeline items={turn} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: /Worked/ }))
    const row = screen.getByTestId('tool-mcp')
    expect(row).toHaveTextContent('Searched the web')
    expect(row).toHaveTextContent('relay backoff')
    expect(row.querySelector('[data-icon="mousse"]')).not.toBeNull()
    fireEvent.click(within(row).getByRole('button'))
    expect(within(row).getByRole('list', { name: 'Sites' })).toHaveTextContent('Backoffexample.com')
    expect(container.querySelector('.m-tl-work__rule')).toBeNull()
  })

  it('reads why a turn was cut off from the transcript line', () => {
    const stop = toChatItem({ id: 's', role: 'system', content: 'Turn stopped.', timestamp: '2026-11-13T10:00:00Z' })
    expect(stop?.turnEnd).toEqual({ cause: 'user' })
    const crash = toChatItem({ id: 'c', role: 'system', content: 'x', timestamp: '2026-11-13T10:00:00Z', turnEnd: { cause: 'crash', tools: ['Bash'] } })
    expect(crash?.turnEnd).toEqual({ cause: 'crash', tools: ['Bash'] })
    const failed = toChatItem({ id: 'e', role: 'assistant', content: '', timestamp: '2026-11-13T10:00:00Z', error: { message: 'Overloaded.', code: 'provider_overloaded', details: { supportId: 'ab-12' } } })
    expect(failed?.error).toEqual({ message: 'Overloaded. Reference: ab-12', code: 'provider_overloaded' })
  })

  it("shows a failed request with the provider's own title, message and reference", () => {
    const failed: ChatItem = { id: 'f', role: 'assistant', kind: 'message', text: '', createdAt: at + 1000, status: 'error', error: { message: '529 Overloaded: try again soon. Reference: ab-12', code: 'provider_overloaded' } }
    render(<Timeline items={[items[0], failed]} display={idle} active={false} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Provider error')
    expect(alert.querySelector('.m-tl-error__message')).toHaveTextContent(/^529 Overloaded: try again soon\.$/)
    expect(alert.querySelector('.m-tl-error__meta')).toHaveTextContent('Reference ab-12')
    cleanup()
    render(<Timeline items={[items[0], { ...failed, error: { message: 'Limit hit.', code: 'provider_usage_limit' } }]} display={idle} active={false} />)
    // A usage limit is a wait, not a failure: a calm line, never the red alert.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('usage-limit')).toHaveTextContent('Usage limit reached.')
  })

  it('keeps the tool name the runtime gave a row, and guesses only from a sentence', () => {
    const row = (toolCall: Record<string, unknown>, kind = 'tool_call') =>
      toChatItem({ id: 'x', role: 'assistant', content: '', kind, timestamp: '2026-11-13T10:00:00Z', toolCall: { summary: '', details: [], status: 'complete', ...toolCall } })?.tool
    expect(row({ title: 'x', toolName: 'mcp__mousse__thread_list' })).toMatchObject({ name: 'Mcp', server: 'mousse', rawName: 'thread_list' })
    expect(row({ title: 'ToolSearch', input: { query: 'select:mcp__mousse__thread_list,Read' } })).toMatchObject({ name: 'ToolSearch' })
    expect(row({ title: 'Searching the web' })?.name).toBe('Generic')
    expect(row({ title: 'Terminal' })?.name).toBe('Bash')
    expect(row({ title: 'TaskOutput', toolName: 'TaskOutput' }, 'mcp_tool_call')?.name).toBe('TaskOutput')
    expect(row({ title: 'Grep', toolName: 'Grep', summary: 'Grep' })?.input).toEqual({ pattern: '', query: '' })
    const search: ChatItem = { id: 'ts', role: 'tool', kind: 'tool', text: '', createdAt: at + 1, status: 'done', tool: row({ title: 'ToolSearch', input: { query: 'select:mcp__mousse__thread_list,Read' } })! }
    render(<Timeline items={[search]} display={idle} active={false} />)
    expect(screen.getByTestId('tool-generic')).toHaveTextContent('Loaded toolsthread_list, Read')
  })

  it('steps through every image the thread shows in the preview', () => {
    const thread: ChatItem[] = [
      { ...items[0], images: [{ name: 'trace.png', mimeType: 'image/png', data: 'AAAA' }] },
      { id: 'r', role: 'assistant', kind: 'message', text: '![One](https://example.com/1.png) and ![Two](https://example.com/2.png)', createdAt: at + 1000, status: 'done' },
    ]
    render(<Timeline items={thread} display={idle} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open image: One' }))
    const viewer = screen.getByRole('dialog', { name: 'One' })
    expect(viewer).toHaveTextContent('2 / 3')
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    expect(screen.getByRole('dialog', { name: 'Two' })).toHaveTextContent('3 / 3')
    expect(screen.queryByRole('button', { name: 'Next image' })).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByRole('dialog', { name: 'trace.png' }).querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,AAAA')
    expect(screen.queryByRole('button', { name: 'Previous image' })).not.toBeInTheDocument()
  })
})
