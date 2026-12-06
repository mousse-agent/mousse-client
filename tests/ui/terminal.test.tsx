import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { TerminalText } from '../../src/ui/terminal/terminalText'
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

describe('the terminal screen', () => {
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

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
  })
})
