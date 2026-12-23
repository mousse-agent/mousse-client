import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { terminalTitle, type TerminalEvent } from '../../src/connection/terminals'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeTerminals } from '../../src/ui/dev/fakeTerminals'
import { loadCommands, rememberCommand } from '../../src/ui/terminal/commandHistory'
import { keyBytes, typedBytes } from '../../src/ui/terminal/keys'
import { PhoneTerminal } from '../../src/ui/terminal/phoneTerminal'
import { closeTopLayer } from '../../src/ui/state/backLayers'
import { TERMINALS_POLL_MS } from '../../src/ui/screens/TerminalPanel'
import type { Route } from '../../src/ui/state/router'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => {
  vi.restoreAllMocks()
  installMatchMedia()
  // jsdom draws nothing: xterm then uses page elements.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

describe('the bytes of a key', () => {
  it.each([
    ['escape', {}, '\x1b'],
    ['backtab', {}, '\x1b[Z'],
    ['up', {}, '\x1b[A'],
    ['up', { application: true }, '\x1bOA'],
    ['left', { modifier: 'ctrl', application: true }, '\x1b[1;5D'],
    ['left', { modifier: 'alt' }, '\x1b[1;3D'],
    ['pagedown', {}, '\x1b[6~'],
    ['delete', { modifier: 'ctrl' }, '\x1b[3;5~'],
    ['f1', {}, '\x1bOP'],
    ['f12', {}, '\x1b[24~'],
    ['enter', { modifier: 'alt' }, '\x1b\r'],
  ] as const)('%s with %o', (name, held, bytes) => {
    expect(keyBytes(name, held)).toBe(bytes)
  })

  it.each([
    ['c', 'ctrl', '\x03'],
    ['C', 'ctrl', '\x03'],
    ['[', 'ctrl', '\x1b'],
    [' ', 'ctrl', '\x00'],
    ['é', 'ctrl', 'é'],
    ['b', 'alt', '\x1bb'],
    ['c', undefined, 'c'],
  ] as const)('%j typed with %s held', (text, modifier, bytes) => {
    expect(typedBytes(text, modifier)).toBe(bytes)
  })
})

describe('the commands kept for a computer', () => {
  it('keeps the last 100, each once, the newest first, and none that starts with a space', () => {
    for (const command of ['npm test', 'git status', ' export TOKEN=x', 'npm test  ']) rememberCommand('a', command)
    rememberCommand('b', 'ls -la')
    expect(loadCommands('a')).toEqual(['npm test', 'git status'])
    expect(loadCommands('b')).toEqual(['ls -la'])
    for (let i = 0; i < 100; i += 1) rememberCommand('a', `echo ${i}`)
    expect(loadCommands('a')).toHaveLength(100)
    expect(loadCommands('a')[0]).toBe('echo 99')
  })
})

describe('a terminal’s title', () => {
  it.each([
    ['sam@studio: ~/work/website', 'website'],
    ['/srv/app', 'app'],
    ['C:\\work\\website', 'website'],
    ['keys.ts (~/work) - VIM', 'keys.ts (~/work) - VIM'],
    [undefined, ''],
  ])('%j shows as %j', (title, shown) => expect(terminalTitle(title)).toBe(shown))
})

describe('what goes to the shell', () => {
  const opened: PhoneTerminal[] = []
  afterEach(() => { for (const terminal of opened.splice(0)) terminal.dispose() })

  /** A terminal whose program takes several lines as one paste, unless `plain`; `type` is one edit of the keyboard. */
  async function open({ plain = false } = {}) {
    const host = document.body.appendChild(document.createElement('div'))
    const sent: string[] = []
    const asked: Array<{ text: string; paste(): void }> = []
    const ran: string[] = []
    const none = () => undefined
    const terminal = new PhoneTerminal(host, {
      fontSize: 12, send: (data) => sent.push(data), asksToPaste: (text, paste) => asked.push({ text, paste }),
      resized: none, title: none, selected: none, modifierUsed: none, ran: (command) => ran.push(command), settled: none, shows: none, openLink: none, slide: none, slid: none, fontSizeChosen: none,
    })
    opened.push(terminal)
    const field = host.querySelector('textarea')!
    const type = async (text: string) => {
      field.value = `${field.value.slice(0, 1)}${text}`
      fireEvent.input(field)
      await Promise.resolve()
    }
    const drawn = () => new Promise((resolve) => { setTimeout(resolve, 20) })
    terminal.output(plain ? '$ ' : '\x1b[?2004h$ ', true, true)
    await drawn()
    return { terminal, host, sent, asked, ran, field, type, drawn }
  }
  const paste = (text: string) => `\x1b[200~${text}\x1b[201~`

  it.each<[string, (terminal: PhoneTerminal) => void, string[]]>([
    ['pasted text', (terminal) => terminal.paste('XYZ'), [paste('XYZ')]],
    ['a completed word', (terminal) => terminal.key('tab'), ['\t']],
    ['another terminal', (terminal) => terminal.clear(), []],
    ['another connection', (terminal) => terminal.forgetTyped(), []],
  ])('no longer corrects a word once %s came after it', async (_name, next, bytes) => {
    const { terminal, sent, type } = await open()
    await type('gti')
    next(terminal)
    await type('q')
    expect(sent).toEqual(['gti', ...bytes, 'q'])
  })

  it('gives a held Ctrl to the next letter alone', async () => {
    const { terminal, sent, field, type, drawn } = await open()
    await type('gti')
    terminal.holdModifier('ctrl')
    await type('c')
    await drawn()
    expect(field.value).toHaveLength(1)
    await type('git')
    expect(sent).toEqual(['gti', '\x03', 'git'])
  })

  it('runs a line the keyboard ended, and takes several lines as a paste', async () => {
    const { sent, type, drawn } = await open()
    await type('pwd\n')
    await drawn()
    await type('cd src\nls\n')
    expect(sent.splice(0)).toEqual(['pwd', '\r', paste('cd src\rls\r')])
    // Also when they take the place of what was typed.
    await type('gti')
    await type('git\nls\n')
    expect(sent).toEqual(['gti', `\x7f\x7f${paste('it\rls\r')}`])
  })

  it('runs and deletes nothing for several lines of the keyboard before the person says so', async () => {
    const { sent, asked, type } = await open({ plain: true })
    await type('gti')
    await type('git\nls\n')
    expect(sent).toEqual(['gti'])
    asked[0]!.paste()
    expect(sent.splice(0)).toEqual(['gti', '\x7f\x7fit\rls'])
    // One line and an empty one run nothing either.
    await type('pwd\n\n')
    expect(sent).toEqual(['pwd'])
  })

  it('ends a word the keyboard is composing before another terminal shows', async () => {
    const { terminal, sent, field, type } = await open()
    terminal.focus()
    fireEvent.compositionStart(field)
    await type('に')
    // The phone's keyboard then starts anew: it would go on with the word in the next terminal.
    const left = vi.fn()
    field.addEventListener('blur', left)
    terminal.clear()
    expect(left).toHaveBeenCalledOnce()
    expect(terminal.focused).toBe(true)
    await type('日')
    expect(sent).toEqual(['に', '日'])
    terminal.clear()
    expect(left).toHaveBeenCalledOnce()
  })

  it('pastes as one text only what was copied, whatever is in it', async () => {
    const { terminal, sent } = await open()
    terminal.paste('ls\x1b[201~\r\n\trm -r src\n')
    expect(sent).toEqual([paste('ls[201~\r\trm -r src\r')])
  })

  it('runs nothing by pasting into a program that takes each line at once, before the person says so', async () => {
    const { terminal, sent, asked } = await open({ plain: true })
    // Ctrl O runs a line as Enter does.
    terminal.paste('npm\x0f\x9b test\n')
    expect(sent.splice(0)).toEqual(['npm test'])
    terminal.paste('cd src\rls\r\n')
    expect(sent).toEqual([])
    expect(asked.map(({ text }) => text)).toEqual(['cd src\nls\n'])
    asked[0]!.paste()
    expect(sent).toEqual(['cd src\rls'])
  })

  it('has what is typed while old output is drawn, and the answer to what a program asked just before', async () => {
    const { terminal, sent, type, drawn } = await open()
    terminal.output('\x1b[6n', false, false)
    terminal.output('old\x1b[6n', true, true)
    terminal.output('missed\x1b[6n', false, true)
    await type('x')
    await drawn()
    expect(sent).toEqual(['x', '\x1b[1;3R'])
  })

  it('answers what a program asked while this was the screen in use, and leaves the rest to the other one', async () => {
    const { terminal, sent, type, drawn } = await open()
    const asks = '\r\x1b[6n', answer = '\x1b[1;1R'
    terminal.output(asks, false, false)
    terminal.used(false)
    terminal.output(asks, false, false)
    await drawn()
    await type('x')
    expect(sent).toEqual([answer, 'x'])
    terminal.used(true)
    terminal.output(asks, false, false)
    terminal.used(false)
    await drawn()
    expect(sent).toEqual([answer, 'x', answer])
  })

  it('shows all of the screen in use, at its size, in smaller text where it must, until this one is used', async () => {
    // A character is 0.6 of the text size wide and 1.2 of it high.
    const font = (element: HTMLElement) => parseFloat(element.style.fontSize)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.textContent!.length * font(this) * 0.6 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return font(this) * 1.2 })
    const room = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const { terminal, host } = await open()
    const { size } = terminal
    const rows = () => [...host.querySelector('.xterm-rows')!.children].map((row) => row.textContent!.trimEnd())
    const pixels = () => { const { width, height } = host.querySelector<HTMLElement>('.xterm-screen')!.style; return [parseFloat(width), parseFloat(height)] as const }
    const usual = pixels()
    expect(size.cols).toBe(50)
    expect(usual[0]).toBe(360)

    const long = 'd'.repeat(110)
    terminal.used(false, { cols: 110, rows: 60 })
    terminal.output(`\r${long}\r\n`, false, false)
    await vi.waitFor(() => expect(rows()[0]).toBe(long))
    expect(rows()).toHaveLength(60)
    expect(pixels()[0]).toBeLessThanOrEqual(360)
    expect(pixels()[1]).toBeLessThanOrEqual(600)
    // Not much smaller than it must be.
    expect(pixels()[0]).toBeGreaterThan(300)
    // It still knows what fits here, and shows that again with its own text size.
    expect(terminal.size).toEqual(size)
    terminal.used(true, size)
    terminal.output('e'.repeat(60), false, false)
    await vi.waitFor(() => expect(rows().filter((row) => row)).toEqual(['d'.repeat(50), 'd'.repeat(50), 'd'.repeat(10), 'e'.repeat(50), 'e'.repeat(10)]))
    expect(pixels()).toEqual(usual)
    // Its own size is not news: measured again after each answer, it could go back and forth between two.
    room.mockReturnValue(352)
    terminal.used(true, size)
    terminal.output('f', false, false)
    await vi.waitFor(() => expect(rows()).toContain(`${'e'.repeat(10)}f`))
    expect(pixels()).toEqual(usual)
    room.mockReturnValue(360)

    // Opened here, it turns to its own size once what was printed for the other one is drawn: a shell goes to the next
    // line with a space at the end of a full one.
    terminal.output(`${long} \r!\r\n`, true, true, { cols: 110, rows: 60 })
    terminal.used(false)
    await vi.waitFor(() => expect(rows().filter((row) => row)).toEqual(['d'.repeat(50), 'd'.repeat(50), `${'d'.repeat(10)}!`]))
    expect(pixels()).toEqual(usual)
  })

  it.each([
    ['at a shell’s prompt', '\x1b[?2004h~/site ', ['ls']],
    ['at the prompt of a shell that takes no paste as one text', 'PS C:\\site> ', ['ls']],
    ['as the answer to a question', 'Token: ', []],
    ['as the answer to one that ends like a prompt', 'Token > ', []],
    ['as the answer to one in a shell that marks its prompt', '\x1b[?2004h$ \x1b[?2004l\r\nToken $ ', []],
    ['as the answer to one asked the way a prompt is shown', '\x1b[?2004hToken: ', []],
    ['ahead of the prompt', '', []],
  ])('keeps as a command only what is typed at a prompt: %s', async (_where, prompt, commands) => {
    const { terminal, ran, type, drawn } = await open({ plain: true })
    terminal.output(prompt, true, true)
    await drawn()
    await type('l')
    terminal.output(prompt ? 'l' : 'l\r\n$ l', false, false)
    await drawn()
    await type('ls\n')
    terminal.output('s\r\nsrc\r\n$ ', false, false)
    await drawn()
    expect(ran).toEqual(commands)
  })
})

const PANEL: Route[] = [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign', panel: 'terminal' }]
const terminalsOf = (connection: unknown) => (connection as FakeMousseConnection).sessions.get('node-studio')!.terminals as FakeTerminals
const title = (name: RegExp | string) => screen.findByRole('button', { name: typeof name === 'string' ? `Open terminals: ${name}` : name })
const openList = () => {
  fireEvent.click(screen.getByRole('button', { name: /^Open terminals: / }))
  return screen.getByRole('list', { name: 'Open terminals' })
}
/** The terminal, once its shell takes what is typed. */
async function typing(name = 'Terminal 1') {
  await title(name)
  const field = await screen.findByLabelText<HTMLTextAreaElement>('Type into the terminal')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Escape' })).toBeEnabled())
  return {
    field,
    /** One edit of the phone's keyboard: the text box then holds `text` after what the keyboard keeps there. */
    type: async (text: string) => {
      field.value = `${field.value.slice(0, 1)}${text}`
      await act(async () => { fireEvent.input(field) })
    },
  }
}
/** What the shells of the open terminals got, and what of it was only the answer to a program. */
function sent() {
  const data: string[] = []
  const attach = FakeTerminals.prototype.attach
  vi.spyOn(FakeTerminals.prototype, 'attach').mockImplementation(function (this: FakeTerminals, ...args) {
    const attachment = attach.apply(this, args)
    return { ...attachment, write: (generation, text, typed) => attachment.write(generation, text, typed) && data.push(typed ? text : `answer ${text}`) > 0 }
  })
  return data
}
/** Tells the terminal shown last what its computer would. */
function teller() {
  const events: Array<(event: TerminalEvent) => void> = []
  const attach = FakeTerminals.prototype.attach
  vi.spyOn(FakeTerminals.prototype, 'attach').mockImplementation(function (this: FakeTerminals, threadId, id, onEvent) {
    events.push(onEvent)
    return attach.call(this, threadId, id, onEvent)
  })
  return (event: TerminalEvent) => act(async () => events.at(-1)!(event))
}

describe('the terminal screen', () => {
  it('opens from the thread and goes back to it', async () => {
    renderApp({ signedIn: true, routes: PANEL.slice(0, 2) })
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal' }))
    await title('Terminal 1')
    fireEvent.click(screen.getByRole('button', { name: 'Back to panels' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to thread' }))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
  })

  it('shows what the terminal says, runs a command typed into it and keeps that command to run again', async () => {
    renderApp({ signedIn: true, routes: PANEL })
    const { type } = await typing()
    const output = screen.getByRole('log', { name: 'Terminal 1 output' })
    await waitFor(() => expect(output.textContent).toContain('Tests  551 passed'))

    await type('pw')
    await type('pwd')
    await type('pwd\n')
    await waitFor(() => expect(output.textContent).toContain('/home/mousse/project'), { timeout: 3_000 })
    fireEvent.click(screen.getByRole('button', { name: 'More keys' }))
    fireEvent.click(screen.getByRole('tab', { name: 'History' }))
    expect(screen.getByRole('button', { name: 'Run pwd' })).toBeInTheDocument()
  })

  it('keeps nothing of what a running program was told', async () => {
    vi.spyOn(FakeTerminals.prototype, 'list').mockResolvedValue([{ id: 'pty-1', label: 'Terminal 1', program: 'npm login', busy: true, detail: 'website' }])
    renderApp({ signedIn: true, routes: PANEL })
    const { type } = await typing('npm login, website')
    await type('pwd')
    await type('pwd\n')
    await waitFor(() => expect(screen.getByRole('log').textContent).toContain('/home/mousse/project'), { timeout: 3_000 })
    fireEvent.click(screen.getByRole('button', { name: 'More keys' }))
    fireEvent.click(screen.getByRole('tab', { name: 'History' }))
    expect(screen.getByText('Commands you run from this phone show here.')).toBeInTheDocument()
  })

  it('asks before it pastes lines that would each run at once', async () => {
    const data = sent()
    const tell = teller()
    renderApp({ signedIn: true, routes: PANEL })
    const { type } = await typing()
    await type('pwd\nls\n')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(data).toEqual([])
    // Another program may run once the terminal is reached again.
    await type('pwd\nls\n')
    await tell({ type: 'connecting' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await tell({ type: 'ready', generation: 1 })
    await type('pwd\nls\n')
    act(() => void closeTopLayer())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    // Nor is it for a line that changed since.
    await type('pwd\nls\n')
    await type('x')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(data.splice(0)).toEqual(['x'])
    await type('xpwd\nls\n')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Paste 2 lines?')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Paste' }))
    expect(data).toEqual(['pwd\rls'])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  /** Holds a finger on the terminal and taps Paste; the clipboard then `answer`s. */
  async function tapPaste() {
    let answer!: (text: string) => void
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: () => new Promise<string>((resolve) => { answer = resolve }) } })
    // jsdom lays nothing out, so the terminal is given a size.
    const element = document.querySelector<HTMLElement>('.xterm-screen')!
    Object.assign(element.style, { width: '800px', height: '480px' })
    // The touch is the terminal's from its start: a web view that selects text itself closes the keyboard.
    expect(fireEvent.touchStart(element, { touches: [{ clientX: 1, clientY: 1 }] })).toBe(false)
    await act(() => new Promise((resolve) => { setTimeout(resolve, 450) }))
    fireEvent.touchEnd(element, { touches: [] })
    fireEvent.click(await screen.findByRole('button', { name: 'Paste' }))
    return (text: string) => act(async () => answer(text))
  }

  it('pastes what the phone’s clipboard holds', async () => {
    const data = sent()
    renderApp({ signedIn: true, routes: PANEL })
    await typing()
    await (await tapPaste())('ls')
    expect(data).toEqual(['ls'])
  })

  it('pastes nothing into a terminal that was reached while the clipboard was read', async () => {
    const data = sent()
    vi.spyOn(FakeTerminals.prototype, 'list').mockResolvedValue([{ id: 'pty-1', label: 'Terminal 1' }, { id: 'pty-2', label: 'Terminal 2' }])
    const { connection } = renderApp({ signedIn: true, routes: PANEL })
    await typing()
    await terminalsOf(connection).create('t-redesign')
    const answer = await tapPaste()
    fireEvent.click(within(openList()).getByRole('button', { name: 'Terminal 2' }))
    await typing('Terminal 2')
    fireEvent.click(within(openList()).getByRole('button', { name: 'Terminal 1' }))
    await typing()
    await answer('rm -r build')
    expect(data).toEqual([])
  })

  it('opens another terminal, closes them both and opens a first one again', async () => {
    renderApp({ signedIn: true, routes: PANEL })
    await title('Terminal 1')
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await title('Terminal 2')
    fireEvent.click(within(openList()).getByRole('button', { name: 'Close Terminal 2' }))
    await title('Terminal 1')
    fireEvent.click(screen.getByRole('button', { name: 'Close Terminal 1' }))
    const empty = (await screen.findByText('No terminals open')).parentElement!
    fireEvent.click(within(empty).getByRole('button', { name: 'New terminal' }))
    await title('Terminal 1')
    expect(screen.queryByRole('list', { name: 'Open terminals' })).toBeNull()
  })

  it('sends each letter as it is typed, and holds Ctrl for the next one', async () => {
    const data = sent()
    renderApp({ signedIn: true, routes: PANEL })
    const { type } = await typing()
    // A phone's keyboard changes a word it is composing.
    await type('gti')
    await type('git')
    expect(data).toEqual(['gti', '\x7f\x7f', 'it'].flatMap((part) => (part.startsWith('\x7f') ? [...part] : [part])))

    data.length = 0
    const control = screen.getByRole('button', { name: 'Control' })
    fireEvent.click(control)
    expect(control).toHaveAttribute('aria-pressed', 'true')
    await type('c')
    expect(data).toEqual(['\x03'])
    expect(control).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(control)
    fireEvent.click(screen.getByRole('button', { name: 'Control D, End' }))
    fireEvent.click(screen.getByRole('button', { name: 'Up arrow' }))
    fireEvent.click(screen.getByRole('button', { name: 'Tab' }))
    expect(data).toEqual(['\x03', '\x04', '\x1b[A', '\t'])
  })

  it('sends what was typed while the terminal is being reached once it is there, unless that took long or it shows something else', async () => {
    const data = sent()
    const tell = teller()
    renderApp({ signedIn: true, routes: PANEL })
    const { field, type } = await typing()
    await type('l')
    await tell({ type: 'connecting' })
    await type('lz')
    await type('ls')
    expect(data).toEqual(['l'])
    await tell({ type: 'ready', generation: 1 })
    expect(data).toEqual(['l', 'z\x7fs'])
    // The word goes on where it was.
    await type('lsof')
    expect(data).toEqual(['l', 'z\x7fs', 'of'])

    data.length = 0
    await tell({ type: 'connecting' })
    await type('lsof x')
    const { now } = performance
    vi.spyOn(performance, 'now').mockImplementation(() => now.call(performance) + 11_000)
    await tell({ type: 'ready', generation: 1 })
    expect(await screen.findByText('Not typed: the terminal wasn’t ready. Type it again.')).toBeInTheDocument()
    expect(field.value).toBe('\u200b')

    // It asks something else than when this was typed.
    await tell({ type: 'connecting' })
    await type('y')
    await tell({ type: 'output', text: '\r\nDelete it all? ', reset: false, past: true })
    await type('yes\n')
    await tell({ type: 'ready', generation: 1 })
    expect(field.value).toBe('\u200b')

    // Also what was typed while the computer was offline for a moment.
    expect(data).toEqual([])
    await tell({ type: 'connecting' })
    await type('a')
    await tell({ type: 'paused', message: 'The computer is offline.', final: false })
    await type('ab')
    await tell({ type: 'connecting' })
    await tell({ type: 'ready', generation: 1 })
    expect(data).toEqual(['ab'])
    expect(field.value).toBe('\u200bab')
  })

  const unsent = (text: string, shown = '') => ({ text, shown, since: performance.now() })

  it('sends the rest of what was typed as the connection went, when nothing but its echo came since', async () => {
    const data = sent()
    const tell = teller()
    renderApp({ signedIn: true, routes: PANEL })
    const { field, type } = await typing()
    await type('echo o')
    expect(data.splice(0)).toEqual(['echo o'])
    await tell({ type: 'connecting', unsent: unsent('ho o') })
    await type('echo ok')
    await tell({ type: 'output', text: 'h', reset: false, past: true })
    await tell({ type: 'ready', generation: 1, had: 1 })
    expect(data.splice(0)).toEqual(['o ok'])
    expect(field.value).toBe('\u200becho ok')

    // All of it had arrived.
    await tell({ type: 'connecting', unsent: unsent('k', 'k') })
    await tell({ type: 'ready', generation: 1, had: 1 })
    expect(screen.queryByText(/^Not typed/)).toBeNull()
    // Another program asks something now: it says that this was not typed.
    await type('\n')
    data.length = 0
    await tell({ type: 'connecting', unsent: unsent('\r') })
    await tell({ type: 'output', text: '\r\nSure? ', reset: false, past: true })
    await tell({ type: 'ready', generation: 1 })
    expect(await screen.findByText(/^Not typed/)).toBeInTheDocument()
    expect(data).toEqual([])
    // An answer that failed may be heard of before the connection is known to be gone.
    await tell({ type: 'paused', message: 'The computer didn’t answer.', final: false, unsent: unsent('n') })
    await tell({ type: 'connecting' })
    await tell({ type: 'ready', generation: 1 })
    expect(data.splice(0)).toEqual(['n'])
    // It asked in the moment before the connection went; and nobody knows whether this one arrived.
    for (const typed of [unsent('y', '\r\nDelete it all? '), { ...unsent('y'), since: -Infinity }]) {
      await type(`${field.value}y`)
      data.length = 0
      await tell({ type: 'connecting', unsent: typed })
      await tell({ type: 'ready', generation: 1 })
      expect(data).toEqual([])
      expect(field.value).toBe('\u200b')
    }
  })

  it('answers what a program asks the terminal now, and not what one asked before it was opened', async () => {
    const data = sent()
    const { attach } = FakeTerminals.prototype
    vi.spyOn(FakeTerminals.prototype, 'attach').mockImplementation(function (this: FakeTerminals, threadId, id, onEvent) {
      return attach.call(this, threadId, id, (event) => onEvent(event.type === 'output' && event.reset ? { ...event, text: `${event.text}\x1b[6n` } : event))
    })
    const tell = teller()
    renderApp({ signedIn: true, routes: PANEL })
    await typing()
    await waitFor(() => expect(screen.getByRole('log').textContent).toContain('551 passed'))
    expect(data).toEqual([])
    await tell({ type: 'output', text: '\x1b[6n', reset: false, past: false })
    await waitFor(() => expect(data).toEqual([expect.stringMatching(/^answer \x1b\[\d+;\d+R$/)]))
    // The computer is used now: it answers, and what is printed is for its size.
    const [used, output] = [vi.spyOn(PhoneTerminal.prototype, 'used'), vi.spyOn(PhoneTerminal.prototype, 'output')]
    const size = { cols: 110, rows: 30 }
    await tell({ type: 'used', here: false, size })
    expect(used).toHaveBeenLastCalledWith(false, size)
    await tell({ type: 'output', text: '$ ', reset: true, past: true, size })
    expect(output).toHaveBeenLastCalledWith('$ ', true, true, size)
    await tell({ type: 'output', text: '\x1b[6n', reset: false, past: false })
    await act(() => new Promise((resolve) => { setTimeout(resolve, 30) }))
    expect(data).toHaveLength(1)
  })

  it('answers what the shell of a new terminal asked as it started, once', async () => {
    const data = sent()
    vi.spyOn(FakeTerminals.prototype, 'create').mockImplementation(async function (this: FakeTerminals) { return 'pty-1' })
    const { attach } = FakeTerminals.prototype
    vi.spyOn(FakeTerminals.prototype, 'attach').mockImplementation(function (this: FakeTerminals, threadId, id, onEvent) {
      return attach.call(this, threadId, id, (event) => onEvent(event.type === 'output' && event.reset ? { ...event, text: '\x1b[6n$ ' } : event))
    })
    const list = vi.spyOn(FakeTerminals.prototype, 'list').mockResolvedValue([])
    const tell = teller()
    renderApp({ signedIn: true, routes: PANEL })
    await screen.findByText('No terminals open')
    list.mockResolvedValue([{ id: 'pty-1', label: 'Terminal 1' }])
    fireEvent.click(screen.getAllByRole('button', { name: 'New terminal' }).at(-1)!)
    await typing()
    await waitFor(() => expect(data).toEqual(['answer \x1b[1;1R']))
    await tell({ type: 'connecting' })
    await tell({ type: 'output', text: '\x1b[6n', reset: true, past: true })
    await tell({ type: 'ready', generation: 1 })
    await act(() => new Promise((resolve) => { setTimeout(resolve, 30) }))
    expect(data).toEqual(['answer \x1b[1;1R'])
  })

  it('still answers a new terminal’s shell that was left before it was open', async () => {
    const got: string[] = []
    let open = false
    const { attach } = FakeTerminals.prototype
    vi.spyOn(FakeTerminals.prototype, 'attach').mockImplementation(function (this: FakeTerminals, threadId, id, onEvent) {
      if (id !== 'pty-2') return attach.call(this, threadId, id, onEvent)
      onEvent({ type: 'output', text: '\x1b[6n', reset: true, past: true })
      if (open) onEvent({ type: 'ready', generation: 1 })
      return { write: (_generation, text) => got.push(text) > 0, resize: () => true, use: () => undefined, stop: () => undefined }
    })
    vi.spyOn(FakeTerminals.prototype, 'create').mockResolvedValue('pty-2')
    const list = vi.spyOn(FakeTerminals.prototype, 'list').mockResolvedValue([{ id: 'pty-1', label: 'Terminal 1' }])
    renderApp({ signedIn: true, routes: PANEL })
    await typing()
    list.mockResolvedValue([{ id: 'pty-1', label: 'Terminal 1' }, { id: 'pty-2', label: 'Terminal 2' }])
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await title('Terminal 2')
    fireEvent.click(within(openList()).getByRole('button', { name: 'Terminal 1' }))
    await typing()
    open = true
    fireEvent.click(within(openList()).getByRole('button', { name: 'Terminal 2' }))
    await typing('Terminal 2')
    await waitFor(() => expect(got).toEqual(['\x1b[1;1R']))
  })

  it('shows each terminal by its program and folder, and goes to one picked from the list', async () => {
    vi.spyOn(FakeTerminals.prototype, 'list').mockResolvedValue([
      { id: 'pty-1', label: 'Terminal 1', program: 'zsh', busy: false, detail: 'website' },
      { id: 'pty-2', label: 'Dev server', program: 'npm run dev', busy: true, detail: 'Dev server' },
    ])
    renderApp({ signedIn: true, routes: PANEL })
    expect(await title('zsh, website')).toHaveTextContent('1 of 2')
    fireEvent.click(within(openList()).getByRole('button', { name: 'npm run dev, Dev server' }))
    expect(await title('npm run dev, Dev server')).toHaveTextContent('2 of 2')
    expect(screen.queryByRole('list', { name: 'Open terminals' })).toBeNull()
  })

  it('stays on the terminal shown while the computer is out of reach and after', async () => {
    const list = vi.spyOn(FakeTerminals.prototype, 'list').mockResolvedValue([{ id: 'pty-1', label: 'Terminal 1' }, { id: 'pty-2', label: 'Terminal 2' }])
    const connection = renderApp({ signedIn: true, routes: PANEL }).connection as FakeMousseConnection
    const { field } = await typing()
    fireEvent.click(within(openList()).getByRole('button', { name: 'Terminal 2' }))
    await title('Terminal 2')
    const reads = list.mock.calls.length
    act(() => connection.goOffline('node-studio'))
    expect(await title('Terminal 2')).toBeInTheDocument()
    connection.comeBack('node-studio')
    // The list is read anew from the computer.
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(reads), { timeout: 4_000 })
    expect(await title('Terminal 2')).toBeInTheDocument()
    expect(screen.getByLabelText('Type into the terminal')).toBe(field)
  })

  it('tells each terminal its size when it is shown, also one that is ready at once, and that it is used when touched or come back to', async () => {
    const resized: Array<[string, number, number]> = []
    const use = vi.fn()
    vi.spyOn(FakeTerminals.prototype, 'attach').mockImplementation((_threadId, id, onEvent) => {
      queueMicrotask(() => onEvent({ type: 'ready', generation: 1 }))
      return { write: () => true, resize: (_generation, cols, rows) => { resized.push([id, cols, rows]); return true }, use, stop: () => undefined }
    })
    vi.spyOn(FakeTerminals.prototype, 'list').mockResolvedValue([{ id: 'a', label: 'Terminal 1' }, { id: 'b', label: 'Terminal 2' }])
    renderApp({ signedIn: true, routes: PANEL })
    await typing()
    await waitFor(() => expect(resized).toEqual([['a', 80, 24]]))
    fireEvent.click(within(openList()).getByRole('button', { name: 'Terminal 2' }))
    await waitFor(() => expect(resized).toEqual([['a', 80, 24], ['b', 80, 24]]))
    use.mockClear()
    fireEvent.pointerDown(screen.getByRole('log'))
    expect(use.mock.calls).toEqual([[]])
    fireEvent(document, new Event('visibilitychange'))
    expect(use.mock.calls).toEqual([[], [true]])
  })

  it('types nothing into a terminal that is closing', async () => {
    const data = sent()
    vi.spyOn(FakeTerminals.prototype, 'kill').mockReturnValue(new Promise(() => undefined))
    const tell = teller()
    renderApp({ signedIn: true, routes: PANEL })
    const { type } = await typing()
    // Nor what was typed before it closed, and waited.
    await tell({ type: 'connecting' })
    await type('exit\n')
    fireEvent.click(within(openList()).getByRole('button', { name: 'Close Terminal 1' }))
    await tell({ type: 'ready', generation: 1 })
    await type('ls\n')
    expect(data).toEqual([])
  })

  it('shows one pending close and removes the terminal on confirmation without another list request', async () => {
    const { connection } = renderApp({ signedIn: true, routes: PANEL })
    await typing()
    const terminals = terminalsOf(connection)
    const list = vi.spyOn(terminals, 'list')
    let confirm!: () => void
    const kill = vi.spyOn(terminals, 'kill').mockImplementation(() => new Promise<void>((resolve) => { confirm = resolve }))

    const close = within(openList()).getByRole('button', { name: 'Close Terminal 1' })
    fireEvent.click(close)
    expect(close).toBeDisabled()
    expect(close).toHaveAccessibleName('Closing Terminal 1')
    expect(screen.getByRole('button', { name: 'Escape' })).toBeDisabled()
    fireEvent.click(close)
    expect(kill).toHaveBeenCalledTimes(1)
    confirm()
    expect(await screen.findByText('No terminals open')).toBeInTheDocument()
    expect(list).not.toHaveBeenCalled()
  })

  it('keeps the terminal shown when an earlier list arrives after closing another', async () => {
    const { connection } = renderApp({ signedIn: true, routes: PANEL })
    await title('Terminal 1')
    const terminals = terminalsOf(connection)
    const previous = await terminals.list('t-redesign')
    let finishList!: () => void
    vi.spyOn(terminals, 'list').mockImplementationOnce(() => new Promise((resolve) => { finishList = () => resolve(previous) }))
    const add = screen.getByRole('button', { name: 'New terminal' })
    fireEvent.click(add)
    await title('Terminal 2')
    const list = openList()
    fireEvent.click(within(list).getByRole('button', { name: 'Close Terminal 1' }))
    await waitFor(() => expect(within(list).queryByRole('button', { name: 'Terminal 1' })).toBeNull())
    finishList()
    await waitFor(() => expect(add).toBeEnabled())
    expect(within(list).queryByRole('button', { name: 'Terminal 1' })).toBeNull()
    await title('Terminal 2')
  })

  it('reconciles a lost close reply even if another terminal closes during the list request', async () => {
    const { connection } = renderApp({ signedIn: true, routes: PANEL })
    await title('Terminal 1')
    const add = screen.getByRole('button', { name: 'New terminal' })
    fireEvent.click(add)
    await title('Terminal 2')
    await waitFor(() => expect(add).toBeEnabled())
    const terminals = terminalsOf(connection)
    const rows = await terminals.list('t-redesign')
    let confirmSecond!: () => void
    vi.spyOn(terminals, 'kill')
      .mockRejectedValueOnce(new Error('Lost reply'))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { confirmSecond = resolve }))
    let finishList!: () => void
    const list = vi.spyOn(terminals, 'list').mockImplementationOnce(() => new Promise((resolve) => {
      finishList = () => resolve(rows.slice(1))
    }))

    const open = openList()
    fireEvent.click(within(open).getByRole('button', { name: 'Close Terminal 1' }))
    fireEvent.click(within(open).getByRole('button', { name: 'Close Terminal 2' }))
    await waitFor(() => expect(list).toHaveBeenCalledOnce())
    confirmSecond()
    await waitFor(() => expect(within(open).queryByRole('button', { name: 'Terminal 2' })).toBeNull())
    finishList()
    // None is left: the reason stays, with a way on.
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Open terminals: / })).toBeNull())
    expect(screen.getByText('Lost reply')).toBeInTheDocument()
  })

  it('keeps the reason a close was refused on screen', async () => {
    const { connection } = renderApp({ signedIn: true, routes: PANEL })
    await title('Terminal 1')
    vi.spyOn(terminalsOf(connection), 'kill').mockRejectedValue(new Error('The computer refused to close it.'))
    const list = openList()
    fireEvent.click(within(list).getByRole('button', { name: 'Close Terminal 1' }))
    expect(await screen.findByText('The computer refused to close it.')).toBeInTheDocument()
    await waitFor(() => expect(within(list).getByRole('button', { name: 'Close Terminal 1' })).toBeEnabled())
    expect(screen.getByText('The computer refused to close it.')).toBeInTheDocument()
  })

  it('keeps a new terminal on screen when reading the list again fails', async () => {
    const { connection } = renderApp({ signedIn: true, routes: PANEL })
    await title('Terminal 1')
    vi.spyOn(terminalsOf(connection), 'list').mockRejectedValueOnce(new Error('The computer didn’t answer.'))
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await title('Terminal 2')
    expect(screen.getByText('The computer didn’t answer.')).toBeInTheDocument()
  })

  describe('with terminals the computer opens and closes itself', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }) })
    afterEach(() => { vi.useRealTimers() })
    const later = () => act(async () => { vi.advanceTimersByTime(TERMINALS_POLL_MS) })
    const appIs = (state: DocumentVisibilityState) => act(async () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
      document.dispatchEvent(new Event('visibilitychange'))
    })

    it('shows the first one opened there, and each other one until it is closed there', async () => {
      const { connection } = renderApp({ signedIn: true, routes: PANEL })
      await title('Terminal 1')
      fireEvent.click(within(openList()).getByRole('button', { name: 'Close Terminal 1' }))
      await screen.findByText('No terminals open')
      const terminals = terminalsOf(connection)
      await terminals.create('t-redesign')
      await later()
      await title('Terminal 1')
      const other = await terminals.create('t-redesign')
      await later()
      const list = openList()
      expect(await within(list).findByRole('button', { name: 'Terminal 2' })).toBeInTheDocument()
      await terminals.kill('t-redesign', other)
      await later()
      await waitFor(() => expect(within(list).queryByRole('button', { name: 'Terminal 2' })).toBeNull())
      expect(within(list).getByRole('button', { name: 'Terminal 1' })).toHaveAttribute('aria-current')
    })

    it('reads nothing while the app is in the background, and at once when it is back', async () => {
      const { connection } = renderApp({ signedIn: true, routes: PANEL })
      await typing()
      const list = vi.spyOn(terminalsOf(connection), 'list')
      await appIs('hidden')
      await later()
      expect(list).not.toHaveBeenCalled()
      await appIs('visible')
      expect(list).toHaveBeenCalledTimes(1)
    })

    it('waits for a list that takes long', async () => {
      const { connection } = renderApp({ signedIn: true, routes: PANEL })
      await typing()
      let answer!: () => void
      const list = vi.spyOn(terminalsOf(connection), 'list').mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve([{ id: 'pty-1', label: 'Terminal 1' }, { id: 'pty-2', label: 'Terminal 2' }]) }))
      await later()
      await later()
      expect(list).toHaveBeenCalledTimes(1)
      await act(async () => answer())
      expect(within(openList()).getByRole('button', { name: 'Terminal 2' })).toBeInTheDocument()
    })
  })
})
