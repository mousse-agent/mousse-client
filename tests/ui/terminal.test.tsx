import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { MAX_LINE_CHARS, MAX_TEXT_CHARS, TerminalText } from '../../src/ui/terminal/terminalText'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())

describe('terminal text', () => {
  it('follows carriage returns, backspaces and line erases, and drops colors', () => {
    const text = new TerminalText()
    text.write('\x1b[32mok\x1b[0m\r\nab\bc\r\n')
    text.write('progress 10%\rprogress 100%\r\n')
    text.write('typo\b\x1b[K\x1b[Kx')
    expect(text.toString()).toBe('ok\nac\nprogress 100%\ntypx')
  })

  it('keeps an escape sequence cut between chunks, and a title sequence out of the text', () => {
    const text = new TerminalText()
    text.write('a\x1b[3')
    text.write('1mb\x1b]0;title\x07c')
    expect(text.toString()).toBe('abc')
    text.write('\x1b[2J$ ')
    expect(text.toString()).toBe('$ ')
  })
})

describe('terminal text bounds', () => {
  it('survives a huge cursor column from a snapshot, and keeps the cursor and lines bounded', () => {
    const text = new TerminalText()
    expect(() => text.write('\x1b[999999999Gx\x1b[999999999Cy')).not.toThrow()
    for (const line of text.toString().split('\n')) expect(line.length).toBeLessThanOrEqual(MAX_LINE_CHARS)
  })

  it('wraps a line longer than the width and keeps at most MAX_TEXT_CHARS characters in all', () => {
    const text = new TerminalText()
    text.write('a'.repeat(MAX_LINE_CHARS * 3 + 5))
    const lines = text.toString().split('\n')
    expect(lines.map((line) => line.length)).toEqual([MAX_LINE_CHARS, MAX_LINE_CHARS, MAX_LINE_CHARS, 5])
    for (let i = 0; i < 40; i += 1) text.write(`${String(i).padStart(2, '0')}${'b'.repeat(MAX_TEXT_CHARS / 20)}\r\n`)
    expect(text.toString().length).toBeLessThanOrEqual(MAX_TEXT_CHARS)
    expect(text.toString()).toContain('39b')
    expect(text.toString()).not.toContain('00b')
  })

  it('wraps a character of two UTF-16 units whole at the line limit', () => {
    const text = new TerminalText()
    text.write(`${'a'.repeat(MAX_LINE_CHARS - 1)}😀b`)
    expect(text.toString().split('\n')).toEqual(['a'.repeat(MAX_LINE_CHARS - 1), '😀b'])
  })

  it('consumes a long title split across chunks, through its terminator, and a long control sequence', () => {
    const text = new TerminalText()
    text.write('a\x1b]0;')
    text.write('t'.repeat(10_000))
    text.write('more title\x1b')
    text.write('\\b\x1b[')
    text.write('1;'.repeat(5_000))
    text.write('mc\x1bP device string \x1b\\d')
    expect(text.toString()).toBe('abcd')
  })
})

describe('the terminal screen', () => {
  it('shows one pending close and removes the tab on confirmation without another list request', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'thread', nodeId: 'node-studio', threadId: 't-redesign', panel: 'terminal' }] })
    const close = await screen.findByRole('button', { name: 'Close Terminal 1' })
    const { terminals } = (connection as FakeMousseConnection).sessions.get('node-studio')!
    const list = vi.spyOn(terminals, 'list')
    let confirm!: () => void
    const kill = vi.spyOn(terminals, 'kill').mockImplementation(() => new Promise<void>((resolve) => { confirm = resolve }))

    fireEvent.click(close)
    expect(close).toBeDisabled()
    expect(close).toHaveAccessibleName('Closing Terminal 1')
    expect(screen.getByLabelText('Type into Terminal 1')).toBeDisabled()
    fireEvent.click(close)
    expect(kill).toHaveBeenCalledTimes(1)
    confirm()
    expect(await screen.findByText('No terminals open')).toBeInTheDocument()
    expect(list).not.toHaveBeenCalled()
  })

  it('keeps the selected terminal when an earlier list arrives after closing another tab', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'thread', nodeId: 'node-studio', threadId: 't-redesign', panel: 'terminal' }] })
    await screen.findByRole('tab', { name: 'Terminal 1' })
    const { terminals } = (connection as FakeMousseConnection).sessions.get('node-studio')!
    const previous = await terminals.list('t-redesign')
    let finishList!: () => void
    vi.spyOn(terminals, 'list').mockImplementationOnce(() => new Promise((resolve) => { finishList = () => resolve(previous) }))
    const add = screen.getByRole('button', { name: 'New terminal' })
    fireEvent.click(add)
    await screen.findByRole('tab', { name: 'Terminal 2', selected: true })
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Terminal 1' })).toBeNull())
    finishList()
    await waitFor(() => expect(add).toBeEnabled())
    expect(screen.queryByRole('tab', { name: 'Terminal 1' })).toBeNull()
    expect(screen.getByRole('tab', { name: 'Terminal 2', selected: true })).toBeInTheDocument()
  })

  it('reconciles a lost close reply even if another tab closes during the list request', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'thread', nodeId: 'node-studio', threadId: 't-redesign', panel: 'terminal' }] })
    await screen.findByRole('tab', { name: 'Terminal 1' })
    const add = screen.getByRole('button', { name: 'New terminal' })
    fireEvent.click(add)
    await screen.findByRole('tab', { name: 'Terminal 2' })
    await waitFor(() => expect(add).toBeEnabled())
    const { terminals } = (connection as FakeMousseConnection).sessions.get('node-studio')!
    const rows = await terminals.list('t-redesign')
    let confirmSecond!: () => void
    vi.spyOn(terminals, 'kill')
      .mockRejectedValueOnce(new Error('Lost reply'))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { confirmSecond = resolve }))
    let finishList!: () => void
    const list = vi.spyOn(terminals, 'list').mockImplementationOnce(() => new Promise((resolve) => {
      finishList = () => resolve(rows.slice(1))
    }))

    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 2' }))
    await waitFor(() => expect(list).toHaveBeenCalledOnce())
    confirmSecond()
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Terminal 2' })).toBeNull())
    finishList()
    await waitFor(() => expect(screen.queryAllByRole('tab')).toHaveLength(0))
    expect(screen.getByText('Lost reply')).toBeInTheDocument()
  })

  it('keeps the reason a close was refused on screen', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign', panel: 'terminal' }] })
    await screen.findByRole('tab', { name: 'Terminal 1' })
    const session = (connection as FakeMousseConnection).sessions.get('node-studio')!
    vi.spyOn(session.terminals, 'kill').mockRejectedValue(new Error('The computer refused to close it.'))
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }))
    expect(await screen.findByText('The computer refused to close it.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeEnabled())
    expect(screen.getByText('The computer refused to close it.')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Terminal 1' })).toBeInTheDocument()
  })

  it('opens from the thread, shows the terminal, types into it and opens and closes terminals', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal' }))
    expect(await screen.findByRole('tab', { name: 'Terminal 1', selected: true })).toBeInTheDocument()
    const output = screen.getByRole('log', { name: 'Terminal 1 output' })
    await waitFor(() => expect(output.textContent).toContain('Tests  551 passed'))

    const input = screen.getByLabelText('Type into Terminal 1')
    await waitFor(() => expect(input).toBeEnabled())
    fireEvent.change(input, { target: { value: 'pwd' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(output.textContent).toContain('/home/mousse/project'))
    expect(input).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Control C' }))
    await waitFor(() => expect(output.textContent).toContain('^C'))

    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    expect(await screen.findByRole('tab', { name: 'Terminal 2', selected: true })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 2' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Terminal 2' })).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }))
    expect(await screen.findByText('No terminals open')).toBeInTheDocument()
    const empty = screen.getByText('No terminals open').parentElement!
    fireEvent.click(within(empty).getByRole('button', { name: 'New terminal' }))
    expect(await screen.findByRole('tab', { name: 'Terminal 1', selected: true })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Back to panels' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to thread' }))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
  })
})

describe('opening a terminal', () => {
  it('keeps a new terminal on screen when reading the list again fails', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign', panel: 'terminal' }] })
    await screen.findByRole('tab', { name: 'Terminal 1' })
    const session = (connection as FakeMousseConnection).sessions.get('node-studio')!
    vi.spyOn(session.terminals, 'list').mockRejectedValueOnce(new Error('The computer didn’t answer.'))
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    expect(await screen.findByRole('tab', { name: 'Terminal 2', selected: true })).toBeInTheDocument()
    expect(screen.getByText('The computer didn’t answer.')).toBeInTheDocument()
  })
})
