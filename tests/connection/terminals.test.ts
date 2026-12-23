// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import type { LiveBatch, LiveChange, LivePosition } from '../../src/net/live'
import type { SessionLink } from '../../src/net/session'
import { LiveViews } from '../../src/connection/liveViews'
import { INPUT_LIMIT, needsComputerGrant, PROJECT_SHELL_AGENT_ID, SessionTerminals, splitInput, terminalMessage, type TerminalEvent, type TerminalSize } from '../../src/connection/terminals'

const PTY = 'pty-1'
const ROWS = { 'pty.list': 1, 'pty.create': 3, 'pty.kill': 1, 'pty.lookup': 1, 'pty.write': 1, 'pty.resize': 1 }

type Handler = (params: Record<string, unknown>) => unknown
interface Opened {
  subject: unknown
  after?: LivePosition
  batch(batch: LiveBatch): void
  ended(error: NetError): void
  closed?: boolean
}

function fakeLink(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; params: Record<string, unknown>; options?: { signal?: AbortSignal } }> = []
  const opened: Opened[] = []
  const closers = new Set<() => void>()
  const link = {
    state: 'open',
    onClose: (listener: () => void) => {
      closers.add(listener)
      return () => closers.delete(listener)
    },
    rpc: vi.fn(async (method: string, params: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
      calls.push({ method, params, options })
      const handler = handlers[method]
      if (!handler) throw new NetError('forbidden')
      return handler(params)
    }),
    view: (subject: unknown, view: { after(): LivePosition | undefined; batch(batch: LiveBatch): void; ended(error: NetError): void }) => {
      const open: Opened = { subject, after: view.after(), batch: view.batch, ended: view.ended }
      opened.push(open)
      return { close: () => void (open.closed = true) }
    },
  }
  return {
    link: link as unknown as SessionLink,
    calls,
    opened,
    writes: () => calls.filter((call) => call.method === 'routed.pty.write'),
    /** The link goes away, with its views. */
    lose() {
      link.state = 'closed'
      for (const close of [...closers]) close()
      for (const view of opened) if (!view.closed) view.ended(new NetError('peer_offline'))
    },
  }
}

const ok = (result: unknown) => ({ ok: true, result })
const attachHandlers = (overrides: Record<string, Handler> = {}): Record<string, Handler> => ({
  'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq: 4 }),
  'routed.pty.write': () => ok({}),
  'routed.pty.resize': () => ok({}),
  ...overrides,
})
const pending = () => new Promise<never>(() => undefined)
const full = (seq: number, scrollback: string, alive = true, run = 'r1'): LiveBatch => ({ at: { run, seq }, full: { ptyId: PTY, alive, sequence: seq, scrollback } })
const output = (seq: number, ...texts: string[]): LiveBatch => ({ at: { run: 'r1', seq }, changes: texts.map((data): LiveChange => ({ type: 'pty.data', data: { ptyId: PTY, sequence: seq, data } })) })

/** A terminal attached over a link of its own; `views` stay when the link goes. */
function attach(overrides: Record<string, Handler> = {}) {
  const views = new LiveViews()
  const computer = fakeLink(attachHandlers(overrides))
  views.attach(computer.link)
  const events: TerminalEvent[] = []
  /** What was printed, and in between whether this phone is the screen in use, each with the size it is for when one is told. */
  const uses: unknown[] = []
  const terminals = new SessionTerminals(computer.link, views)
  const terminal = terminals.attach('t1', PTY, (event) => {
    const { size } = event as { size?: TerminalSize }
    const seen = (what: unknown) => uses.push(size ? [what, size.cols] : what)
    if (event.type === 'used') return void seen(event.here)
    if (event.type === 'output') seen(event.text)
    events.push(event)
  })
  return { ...computer, views, terminals, terminal, events, uses, view: () => vi.waitFor(() => expect(computer.opened.length).toBeGreaterThan(0)).then(() => computer.opened.at(-1)!) }
}

/** The same, once it takes input. */
async function ready(overrides: Record<string, Handler> = {}, scrollback = '$ ') {
  const made = attach(overrides)
  const view = await made.view()
  view.batch(full(0, scrollback))
  await vi.waitFor(() => expect(made.events.at(-1)?.type).toBe('ready'))
  return { ...made, view, generation: (made.events.at(-1) as { generation: number }).generation }
}
const shown = (events: TerminalEvent[]) => events.reduce((text, event) => (event.type === 'output' ? (event.reset ? '' : text) + event.text : text), '')

afterEach(() => vi.useRealTimers())

describe('a thread’s terminals', () => {
  it('lists, opens and closes terminals with the desktop’s routed rows', async () => {
    const { link, calls } = fakeLink({
      'net.info': () => ({ routed: ROWS }),
      'routed.pty.list': () => ok({ ptys: [
        { ptyId: 'a', agentId: PROJECT_SHELL_AGENT_ID },
        { ptyId: 'b', label: ' dev server ', program: 'npm run dev', busy: true, title: 'sam@studio: ~/work/website', cwd: '/home/sam/work/website' },
        { ptyId: 'c', program: 'zsh', busy: false, title: 'sam@studio: ~/work/api', cwd: '/home/sam/work' },
        { ptyId: 'd', program: 'bash', cwd: '/home/sam/work' },
        { nope: true },
      ] }),
      'routed.pty.create': () => ok({ ptyId: 'c' }),
      'routed.pty.kill': () => ok({}),
    })
    const terminals = new SessionTerminals(link, new LiveViews())
    expect(await terminals.supported('t1')).toBe(true)
    expect(await terminals.list('t1')).toEqual([
      { id: 'a', label: 'Terminal 1' },
      { id: 'b', label: 'dev server', program: 'npm run dev', busy: true, detail: 'dev server' },
      { id: 'c', label: 'Terminal 3', program: 'zsh', busy: false, detail: 'api' },
      { id: 'd', label: 'Terminal 4', program: 'bash', busy: false, detail: 'work' },
    ])
    expect(await terminals.create('t1')).toBe('c')
    await terminals.kill('t1', 'c')
    expect(calls.map((call) => call.method)).toEqual(['net.info', 'routed.pty.list', 'routed.pty.list', 'routed.pty.create', 'routed.pty.kill'])
    expect(calls[3].params).toEqual({ threadId: 't1', agentId: PROJECT_SHELL_AGENT_ID })
    expect(calls[4].params).toEqual({ threadId: 't1', ptyId: 'c' })
  })

  it('is not offered to a phone without the computer grant, which every routed row needs', async () => {
    // The desktop advertises the rows in `net.info`, then refuses a phone's call: forbidden, reason `capability`.
    const refusing = (error: NetError) => new SessionTerminals(fakeLink({ 'net.info': () => ({ routed: ROWS }), 'routed.pty.list': () => { throw error } }).link, new LiveViews())
    const terminals = refusing(new NetError('forbidden', 'forbidden', { reason: 'capability' }))
    expect(await terminals.supported('t1')).toBe(false)
    const refusal = await terminals.list('t1').catch((error: unknown) => error)
    expect(needsComputerGrant(refusal)).toBe(true)
    expect(terminalMessage(refusal)).toMatch(/Phones don’t have it/)
    // Any other refusal is still reported, not taken as "no terminals".
    await expect(refusing(new NetError('deadline_exceeded')).supported('t1')).rejects.toMatchObject({ code: 'deadline_exceeded' })
  })

  it('is not offered by a computer without terminal rows, and reports refusals', async () => {
    const { link } = fakeLink({
      'net.info': () => ({ routed: { 'threads.list': 1 } }),
      'routed.pty.list': () => ({ ok: false, error: { code: 'forbidden', message: 'Terminal is off for this device.' } }),
    })
    const terminals = new SessionTerminals(link, new LiveViews())
    expect(await terminals.supported('t1')).toBe(false)
    await expect(terminals.list('t1')).rejects.toMatchObject({ code: 'forbidden', message: 'Terminal is off for this device.' })
  })
})

describe('an attached terminal', () => {
  it('shows the scrollback and what is written since, and numbers input from the computer’s last', async () => {
    const { opened, events, terminal, calls, view } = attach()
    const live = await view()
    expect(opened).toHaveLength(1)
    expect(live.subject).toEqual({ kind: 'terminal', threadId: 't1', ptyId: PTY })
    expect(events).toEqual([{ type: 'connecting' }])
    // Not ready until its state is here: input is refused.
    expect(terminal.write(1, 'x')).toBe(false)
    live.batch(full(7, '$ '))
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('ready'))
    live.batch(output(9, 'ls', '\r\n'))
    expect(events.filter((event) => event.type === 'output')).toEqual([
      { type: 'output', text: '$ ', reset: true, past: true },
      { type: 'output', text: 'ls', reset: false, past: false },
      { type: 'output', text: '\r\n', reset: false, past: false },
    ])

    const { generation } = events.find((event) => event.type === 'ready') as { generation: number }
    expect(terminal.write(generation, 'pwd\r')).toBe(true)
    expect(terminal.resize(generation, 1000, 1)).toBe(true)
    await vi.waitFor(() => expect(calls.some((call) => call.method === 'routed.pty.resize')).toBe(true))
    expect(calls.slice(-2).map((call) => call.params)).toEqual([
      { threadId: 't1', ptyId: PTY, seq: 5, data: 'pwd\r' },
      { threadId: 't1', ptyId: PTY, seq: 6, cols: 512, rows: 2 },
    ])
    terminal.stop()
    await vi.waitFor(() => expect(live.closed).toBe(true))
    expect(terminal.write(generation, 'late')).toBe(false)
  })

  it('stays on screen through a dropped link, goes on from there, and takes input again', async () => {
    const { views, lose, events, terminal, generation } = await ready()
    lose()
    expect(events.at(-1)).toEqual({ type: 'connecting' })
    expect(terminal.write(generation, 'x')).toBe(false)
    const next = fakeLink(attachHandlers())
    views.attach(next.link)
    await vi.waitFor(() => expect(next.opened).toHaveLength(1))
    expect(next.opened[0].after).toEqual({ run: 'r1', seq: 0 })
    next.opened[0].batch(output(2, 'make', ' done'))
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe('ready'))
    expect(shown(events)).toBe('$ make done')
    expect(events.some((event) => event.type === 'paused')).toBe(false)
    // Its input goes over the new link.
    const again = (events.at(-1) as { generation: number }).generation
    expect(again).not.toBe(generation)
    expect(terminal.write(again, 'ls\r')).toBe(true)
    await vi.waitFor(() => expect(next.writes()).toHaveLength(1))
    // What was printed meanwhile is told from what is printed now.
    next.opened[0].batch(output(3, '!'))
    expect(events.flatMap((event) => (event.type === 'output' ? [[event.text, event.past]] : []))).toEqual([['$ ', true], ['make', true], [' done', true], ['!', false]])
    terminal.stop()
  })

  it('is drawn anew when the computer started again', async () => {
    const { view, events, terminal } = await ready({}, 'old')
    view.batch(full(1, 'new', true, 'r2'))
    expect(shown(events)).toBe('new')
    terminal.stop()
  })

  it.each([
    ['nothing of it', 5, undefined],
    ['its first part, which was on its way', 6, 2],
  ])('hands back what got no answer when the link goes, and says once ready that the computer had %s', async (_what, lastSeq, had) => {
    let cancelled!: (error: Error) => void
    let answer!: (reply: unknown) => void
    const { views, view, lose, terminal, events, generation, writes } = await ready({ 'routed.pty.write': () => new Promise((resolve, reject) => { [answer, cancelled] = [resolve, reject] }) })
    terminal.write(generation, 'ls\r')
    terminal.write(generation, 'ec')
    view.batch(output(1, 'ls\r\n'))
    terminal.write(generation, 'ho ok')
    answer(ok({}))
    await vi.waitFor(() => expect(writes()).toHaveLength(2))
    view.batch(output(2, 'README\r\n$ ', 'ec'))
    terminal.write(generation, '\r')
    lose()
    cancelled(new NetError('peer_offline'))
    // With what came out since the first of it was typed.
    expect(events.at(-1)).toEqual({ type: 'connecting', unsent: { text: 'echo ok\r', shown: 'ls\r\nREADME\r\n$ ec', since: expect.any(Number) } })
    const next = fakeLink(attachHandlers({ 'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq }) }))
    views.attach(next.link)
    await vi.waitFor(() => expect(next.opened).toHaveLength(1))
    next.opened[0].batch(output(3))
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'ready', generation: expect.any(Number), ...(had ? { had } : {}) }))
    // It is not sent again by itself, and its number is free for what is.
    expect(writes()).toHaveLength(2)
    expect(next.writes()).toHaveLength(0)
    terminal.write((events.at(-1) as { generation: number }).generation, 'x')
    await vi.waitFor(() => expect(next.writes()[0]?.params.seq).toBe(lastSeq + 1))
    terminal.stop()
  })

  it('does not hand back the answer to what a program asked, nor count it as typed', async () => {
    const { views, lose, terminal, events, generation, writes } = await ready({ 'routed.pty.write': pending })
    terminal.write(generation, '\x1b[1;1R', false)
    terminal.write(generation, 'ls')
    await vi.waitFor(() => expect(writes()).toHaveLength(1))
    lose()
    expect(events.at(-1)).toMatchObject({ type: 'connecting', unsent: { text: 'ls' } })
    const next = fakeLink(attachHandlers({ 'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq: 5 }) }))
    views.attach(next.link)
    await vi.waitFor(() => expect(next.opened).toHaveLength(1))
    next.opened[0].batch(output(2))
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'ready', generation: expect.any(Number), had: 0 }))
    terminal.stop()
  })

  describe('with another screen', () => {
    /** The computer says whether this phone is the screen in use; nothing when none is. */
    const use = (here?: boolean): LiveChange => ({ type: 'pty.used', data: { ptyId: PTY, here } })
    const used = (seq: number, here?: boolean): LiveBatch => ({ at: { run: 'r1', seq }, changes: [use(here)] })
    /** The same, with the size that screen gives it. */
    const size = (cols: number) => ({ cols, rows: 40 })
    const sized = (seq: number, here: boolean, ...cols: number[]): LiveBatch =>
      ({ at: { run: 'r1', seq }, changes: cols.map((wide) => ({ type: 'pty.used', data: { ptyId: PTY, here, size: size(wide) } })) })
    type Calls = Array<{ method: string; params: Record<string, unknown> }>
    /** What the computer was sent: a size, `!` after one that takes the terminal, and what was typed. */
    const sent = (calls: Calls) =>
      calls.flatMap(({ method, params }) => (method === 'routed.pty.resize' ? [`${params.cols}${params.use ? '!' : ''}`] : method === 'routed.pty.write' ? [params.data] : []))
    const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

    /** The terminal opened here at 55 columns while the computer uses it, on a link that can be lost and come back. */
    async function opened(handlers = {}) {
      const at = await ready(handlers)
      at.view.batch(used(1, false))
      at.terminal.resize(at.generation, 55, 40)
      await vi.waitFor(() => expect(sent(at.calls)).toEqual(['55!']))
      const back = async (batch: LiveBatch, lastSeq = 5) => {
        const next = fakeLink(attachHandlers({ 'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq }) }))
        at.views.attach(next.link)
        await vi.waitFor(() => expect(next.opened).toHaveLength(1))
        next.opened[0].batch(batch)
        await vi.waitFor(() => expect(at.events.at(-1)?.type).toBe('ready'))
        const { generation } = at.events.at(-1) as { generation: number }
        at.terminal.resize(generation, 55, 40)
        await settled()
        return { generation, calls: next.calls }
      }
      return { ...at, back }
    }

    it('takes the terminal when it is used here, and else only tells its size', async () => {
      const { view, terminal, generation, calls } = await opened()
      view.batch(used(2, true))
      terminal.use()
      terminal.resize(generation, 60, 40)
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55!', '60']))
      calls.length = 0
      view.batch(used(3, false))
      terminal.resize(generation, 65, 40)
      await vi.waitFor(() => expect(sent(calls)).toEqual(['65']))
      calls.length = 0
      terminal.write(generation, 'ls')
      terminal.use()
      await vi.waitFor(() => expect(sent(calls)).toEqual(['65!', 'ls', '65!']))
      // The computer forgot this screen, as after a long absence.
      view.batch(used(4))
      await vi.waitFor(() => expect(sent(calls)).toEqual(['65!', 'ls', '65!', '65']))
      terminal.stop()
    })

    it('says in its place in the output whether this phone is the screen in use', async () => {
      const { view, terminal, uses } = await ready()
      uses.length = 0
      const print = (sequence: number, data: string): LiveChange => ({ type: 'pty.data', data: { ptyId: PTY, sequence, data } })
      view.batch({ at: { run: 'r1', seq: 3 }, changes: [print(1, 'a'), use(false), print(2, 'b')] })
      expect(uses).toEqual(['a', false, 'b'])
      uses.length = 0
      view.batch({ at: { run: 'r1', seq: 9 }, full: { ptyId: PTY, alive: true, sequence: 9, scrollback: 'all', here: true } })
      expect(uses).toEqual(['all', true])
      terminal.stop()
    })

    it('says what size the output is for, but not another screen’s while this phone takes the terminal', async () => {
      const answers: Array<(reply: unknown) => void> = []
      const { view, terminal, terminals, uses, calls, generation } = await ready({ 'routed.pty.resize': () => new Promise((resolve) => answers.push(resolve)) })
      uses.length = 0
      // Opened here while the computer uses it: its lines are as long as they are there.
      view.batch({ at: { run: 'r1', seq: 1 }, full: { ptyId: PTY, alive: true, sequence: 1, scrollback: 'all', here: false, size: size(110) } })
      terminal.resize(generation, 55, 40)
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55!']))
      view.batch(sized(2, false, 100))
      expect(uses.splice(0)).toEqual([['all', 110], false, false])
      answers[0](ok({}))
      // The computer never says that this phone has it: another screen took it since, and has another size.
      await vi.waitFor(() => expect(uses.splice(0)).toEqual([[false, 100]]))
      terminal.use()
      view.batch(sized(3, false, 100))
      view.batch(sized(4, true, 55))
      expect(uses.splice(0)).toEqual([false, [true, 55]])
      view.batch(sized(5, false, 110, 90))
      expect(uses).toEqual([[false, 110], [false, 90]])
      // The computer knows what fits here: it is not told again with each size there.
      await settled()
      expect(sent(calls)).toEqual(['55!', '55!'])
      // Opened a second time, what is kept of it is for the size it has now.
      const again: TerminalEvent[] = []
      terminal.stop()
      const second = terminals.attach('t1', PTY, (event) => again.push(event))
      expect(again).toMatchObject([{ type: 'output', text: 'all', size: size(90) }, { type: 'used', here: false }])
      second.stop()
    })

    it.each([
      ['had it', 5, []],
      ['did not', 4, ['55!']],
    ])('takes it once, whatever becomes of the answer: the computer %s', async (_what, lastSeq, again) => {
      let cancelled!: (error: Error) => void
      const { lose, terminal, back } = await opened({ 'routed.pty.resize': () => new Promise((_, reject) => { cancelled = reject }) })
      lose()
      cancelled(new NetError('peer_offline'))
      const { calls } = await back(used(2, false), lastSeq)
      // Its size is told again: the computer may have forgotten this screen.
      expect(sent(calls)).toEqual(again.length ? again : ['55'])
      terminal.stop()
    })

    it('takes it again when the computer refused it as too much, though it took its number', async () => {
      let lastSeq = 4
      const { terminal, events, generation, calls } = await opened({
        'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq }),
        'routed.pty.resize': () => { if (++lastSeq > 5) return ok({}); throw new NetError('rate_limited') },
      })
      await vi.waitFor(() => expect((events.at(-1) as { generation?: number }).generation).toBeGreaterThan(generation), 2_000)
      terminal.resize((events.at(-1) as { generation: number }).generation, 55, 40)
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55!', '55!']))
      terminal.stop()
    })

    it('shows the other screen while the computer keeps refusing, and one that takes a terminal nobody used', async () => {
      const refused = await opened({ 'routed.pty.resize': () => { throw new NetError('rate_limited') } })
      refused.view.batch(sized(2, false, 110))
      await vi.waitFor(() => expect(refused.uses.at(-1)).toEqual([false, 110]))
      refused.terminal.stop()

      const { view, terminal, generation, calls, uses } = await ready()
      terminal.resize(generation, 55, 40)
      view.batch(sized(1, false, 110))
      await vi.waitFor(() => expect(sent(calls)).toHaveLength(1))
      view.batch(sized(2, false, 100))
      expect(uses.at(-1)).toEqual([false, 100])
      terminal.stop()
    })

    it('takes it once more when it is used here again before the first answer', async () => {
      const answers: Array<(reply: unknown) => void> = []
      const { view, terminal, calls } = await opened({ 'routed.pty.resize': () => new Promise((resolve) => answers.push(resolve)) })
      view.batch(used(2, true))
      view.batch(used(3, false))
      terminal.use()
      answers[0](ok({}))
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55!', '55!']))
      terminal.stop()
    })

    it('takes it before what was typed goes in, at the size that was typed at', async () => {
      const answers: Array<(reply: unknown) => void> = []
      const { terminal, generation, calls } = await opened({ 'routed.pty.resize': () => new Promise((resolve) => answers.push(resolve)) })
      terminal.resize(generation, 60, 40)
      terminal.write(generation, 'x')
      terminal.resize(generation, 65, 40)
      terminal.resize(generation, 70, 40)
      for (let at = 0; at < 3; at += 1) {
        await vi.waitFor(() => expect(answers).toHaveLength(at + 1))
        answers[at](ok({}))
      }
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55!', '60!', 'x', '70']))
      terminal.stop()
    })

    it('takes nothing when only the connection comes back', async () => {
      const { lose, terminal, back } = await opened()
      lose()
      const { generation, calls } = await back(used(2, false))
      expect(sent(calls)).toEqual(['55'])
      terminal.write(generation, 'x')
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55', '55!', 'x']))
      terminal.stop()
    })

    it('takes it when the person comes back to the app, also over a connection that went meanwhile', async () => {
      const { view, lose, terminal, calls, back } = await opened()
      view.batch(used(2, true))
      terminal.use(true)
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55!', '55!']))
      lose()
      terminal.use(true)
      expect(sent((await back(used(3, false))).calls)).toEqual(['55!'])
      terminal.stop()
    })

    it('tells a computer that does not say which screen is in use only sizes', async () => {
      const { terminal, generation, calls } = await ready()
      terminal.resize(generation, 55, 40)
      terminal.use(true)
      await vi.waitFor(() => expect(sent(calls)).toEqual(['55', '55']))
      terminal.stop()
    })
  })

  it('says the computer is offline only when its status does', async () => {
    const { views, lose, events, terminal } = await ready()
    lose()
    expect(events.some((event) => event.type === 'paused')).toBe(false)
    views.setOnline(false)
    expect(events.at(-1)).toEqual({ type: 'paused', message: 'The computer is offline.', final: false })
    terminal.stop()
  })

  it('says what happened and no advice to try again while it tries again itself', async () => {
    const line = async (error: NetError) => {
      const { view, events, terminal } = attach({ 'routed.pty.lookup': () => { throw error } })
      ;(await view()).batch(full(0, '$ '))
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false }))
      terminal.stop()
      return (events.at(-1) as { message: string }).message
    }
    expect(await line(new NetError('rate_limited', 'rate_limited'))).toBe('The terminal was interrupted.')
    expect(await line(new NetError('internal'))).toBe('The terminal was interrupted.')
    expect(await line(new NetError('deadline_exceeded'))).toBe('The computer didn’t answer.')
    expect(await line(new NetError('conflict', 'The terminal is busy.'))).toBe('The terminal is busy.')
  })

  it('stops for good, with that reason, when the computer refuses for the grant', async () => {
    const { view, events } = attach({ 'routed.pty.lookup': () => { throw new NetError('forbidden', 'forbidden', { reason: 'capability' }) } })
    ;(await view()).batch(full(0, '$ '))
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'paused', final: true, message: expect.stringMatching(/Phones don’t have it/) }))
    const refused = attach()
    ;(await refused.view()).ended(new NetError('forbidden'))
    expect(refused.events.at(-1)).toMatchObject({ type: 'paused', final: true })
  })

  it('reports the end of the shell, and a terminal that is gone', async () => {
    const { view, events } = await ready()
    view.batch({ at: { run: 'r1', seq: 1 }, changes: [{ type: 'pty.exit', data: { ptyId: PTY } }] })
    expect(events.at(-1)).toEqual({ type: 'exited' })

    const ended = attach()
    ;(await ended.view()).batch(full(3, 'bye', false))
    expect(ended.events.slice(-2)).toEqual([{ type: 'output', text: 'bye', reset: true, past: true }, { type: 'exited' }])
    const gone = attach()
    ;(await gone.view()).ended(new NetError('stream_unknown'))
    expect(gone.events.at(-1)).toEqual({ type: 'exited' })
  })

  it('draws what it showed at once when it is opened again, and goes on from there', async () => {
    const { terminals, terminal, opened, events, view } = await ready()
    view.batch(output(1, 'ls'))
    terminal.stop()
    await vi.waitFor(() => expect(view.closed).toBe(true))
    const again: TerminalEvent[] = []
    const second = terminals.attach('t1', PTY, (event) => again.push(event))
    expect(again[0]).toEqual({ type: 'output', text: '$ ls', reset: true, past: true })
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    expect(opened[1].after).toEqual({ run: 'r1', seq: 1 })
    expect(shown(events)).toBe('$ ls')
    second.stop()
  })

  it('starts a new generation after a failure, and input typed for the old one is never sent', async () => {
    let failWrite = true
    const { writes, events, terminal, generation } = await ready({
      'routed.pty.write': () => {
        if (failWrite) throw new NetError('deadline_exceeded')
        return ok({})
      },
    })
    vi.useFakeTimers()
    expect(terminal.write(generation, 'first')).toBe(true)
    expect(terminal.write(generation, 'queued')).toBe(true)
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false }))
    expect(terminal.write(generation, 'after')).toBe(false)
    failWrite = false
    await vi.advanceTimersByTimeAsync(1_000)
    const { type, generation: next } = events.at(-1) as { type: string; generation: number }
    expect(type).toBe('ready')
    expect(terminal.write(generation, 'old')).toBe(false)
    expect(terminal.write(next, 'new')).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(writes().map((call) => call.params.data)).toEqual(['first', 'new'])
    terminal.stop()
  })

  it('stops sending when the computer already had an input number, says so, and numbers again from the computer', async () => {
    let lookups = 0
    const { writes, events, terminal, generation } = await ready({
      'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq: lookups++ === 0 ? 4 : 9 }),
      'routed.pty.write': (params) => ok(params.data === 'c' ? {} : { duplicate: true }),
    })
    vi.useFakeTimers()
    terminal.write(generation, 'a')
    terminal.write(generation, 'b')
    // Nobody knows whether `a` arrived, so it never counts as something to send again.
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false, message: expect.stringContaining('may not have reached'), unsent: { text: 'ab', since: -Infinity } }))
    // `b` was dropped with the generation, not sent after the uncertain one.
    expect(writes()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(events.at(-1)).toEqual({ type: 'ready', generation: expect.any(Number) })
    expect(terminal.write((events.at(-1) as { generation: number }).generation, 'c')).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(writes()[1].params).toMatchObject({ seq: 10, data: 'c' })
    terminal.stop()
  })

  it('cancels input still on its way once the screen lets go', async () => {
    const { writes, terminal, generation } = await ready({ 'routed.pty.write': pending })
    expect(terminal.write(generation, 'rm -rf build\r')).toBe(true)
    await vi.waitFor(() => expect(writes()).toHaveLength(1))
    terminal.stop()
    expect(writes()[0].options?.signal?.aborted).toBe(true)
  })

  it('hands back what the computer refused as too much, though it took its number', async () => {
    let lastSeq = 4
    const { events, terminal, generation } = await ready({
      'routed.pty.lookup': () => ok({ alive: true, ptyId: PTY, threadId: 't1', lastSeq }),
      'routed.pty.write': () => { lastSeq = 5; throw new NetError('rate_limited') },
    })
    vi.useFakeTimers()
    terminal.write(generation, 'a')
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false, unsent: { text: 'a', since: expect.any(Number) } }))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(events.at(-1)).toEqual({ type: 'ready', generation: expect.any(Number) })
    terminal.stop()
  })

  it('hands back what is typed on a connection that just closed', async () => {
    const { terminal, link, events, generation } = await ready({ 'routed.pty.write': () => { throw new NetError('peer_offline') } })
    ;(link as unknown as { state: string }).state = 'closed'
    expect(terminal.write(generation, 'b')).toBe(true)
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'paused', final: false, unsent: { text: 'b' } }))
    expect(terminal.resize(generation, 80, 24)).toBe(false)
    terminal.stop()
  })

  it('holds at most INPUT_LIMIT bytes of input waiting to be sent', async () => {
    const { terminal, generation } = await ready({ 'routed.pty.write': pending })
    expect(terminal.write(generation, 'é'.repeat(INPUT_LIMIT / 2 + 1))).toBe(false)
    expect(terminal.write(generation, 'x'.repeat(INPUT_LIMIT - 10))).toBe(true)
    expect(terminal.write(generation, '€€€€')).toBe(false)
    expect(terminal.write(generation, 'y'.repeat(9))).toBe(true)
    terminal.stop()
  })

  it('splits long input without cutting a character in two', () => {
    expect(splitInput('abcdef', 4)).toEqual(['abcd', 'ef'])
    expect(splitInput('abc😀d', 4)).toEqual(['abc', '😀d'])
    expect(splitInput('')).toEqual([])
  })
})
