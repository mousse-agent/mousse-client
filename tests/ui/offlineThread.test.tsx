import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { ChatItem, QueuedMessage } from '../../src/connection/types'
import { setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp, savedOnPhone } from './helpers'

beforeEach(() => {
  installMatchMedia()
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  setSendModeWhileReplying('queue')
  vi.useRealTimers()
})

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const workLine = () => screen.getAllByTestId('work-status').at(-1)!

describe('a thread that works when its computer goes offline', () => {
  it('stops saying Working and counting once the phone gives up on the computer, and goes on when it is back', async () => {
    // Its words come slowly: while they are written, they say themselves that the agent works.
    const { connection, container } = renderApp({ signedIn: true, tickMs: 600_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
    const fake = connection as FakeMousseConnection
    await screen.findByTestId('turn-progress')
    const title = () => within(container.querySelector<HTMLElement>('.m-topbar')!)
    expect(workLine()).toHaveTextContent(/^Working · /)
    expect(title().getByTitle('Working')).toBeInTheDocument()

    act(() => fake.goOffline('node-studio'))
    // A short drop heals by itself: nothing is said of it.
    await wait(QUIET_RECONNECT_MS / 2)
    expect(workLine()).toHaveTextContent(/^Working · /)

    await wait(QUIET_RECONNECT_MS)
    expect(screen.getByText('Studio Mac is offline.')).toBeInTheDocument()
    expect(workLine()).toHaveTextContent(/^Was working when Studio Mac went offline$/)
    expect(screen.queryByTestId('turn-progress')).not.toBeInTheDocument()
    expect(title().queryByTitle('Working')).not.toBeInTheDocument()
    // Nothing on the screen counts up, the work in the background included.
    const before = container.textContent
    await wait(5_000)
    expect(container.textContent).toBe(before)

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(workLine()).toHaveTextContent(/^Working · /)
    expect(screen.getByTestId('turn-progress')).toBeInTheDocument()
  })

  it('does not say that its work in the background still runs, in the bar or as a bubble', async () => {
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
    const fake = connection as FakeMousseConnection
    const work = () => screen.queryByRole('group', { name: 'Background work' })?.querySelector('button')
    await screen.findByRole('group', { name: 'Background work' })
    act(() => fake.sessions.get('node-studio')!.background.set('t-redesign', { subagents: [], work: { providerWork: false, items: [{ id: 'build', kind: 'background', description: 'npm run build', startedAt: new Date().toISOString(), until: new Date(Date.now() + 3_600_000).toISOString() }] } }))
    await wait(100)
    expect(work()).toHaveAccessibleName(/^Command: npm run build, running, \d+s$/)

    act(() => fake.goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(work()).toHaveAccessibleName('Command: npm run build, computer offline')
    fireEvent.click(screen.getByRole('button', { name: 'Shrink to a bubble' }))
    const bubble = screen.getByRole('button', { name: 'Show background work: npm run build, computer offline' })
    expect(bubble.querySelector('.m-bg-ring')).not.toHaveAttribute('data-turning')
    fireEvent.click(bubble)
  })

  it('leaves the room of what it was doing, so the text above it stays where it is', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.className === 'm-tl-live__lines' ? 28 : 0 })
    const { connection, container } = renderApp({ signedIn: true, tickMs: 600_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
    const fake = connection as FakeMousseConnection
    await screen.findByTestId('turn-progress')
    const live = () => container.querySelector<HTMLElement>('.m-tl-live')!

    act(() => fake.goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(live()).toBeEmptyDOMElement()
    expect(live().style.height).toBe('28px')

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(live()).toHaveTextContent(/\w/)
    expect(live().style.height).toBe('')
    height.mockRestore()
  })

  it('keeps the message box as it is while a message waits for the computer: nothing runs that Stop could end', async () => {
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    const fake = connection as FakeMousseConnection
    const box = await screen.findByLabelText('Message')
    await wait(1000)
    expect(box).toHaveAttribute('placeholder', 'Message')
    act(() => fake.goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    const send = async (text: string) => {
      fireEvent.change(box, { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await wait(1000)
      expect(box).toHaveValue('')
    }
    await send('Add a voice picker')
    expect(screen.getByText('Add a voice picker')).toBeInTheDocument()
    expect(box).toHaveAttribute('placeholder', 'Message')
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    // One written after it still goes after it.
    await send('Then test it')
    const first = screen.getByText('Add a voice picker')
    expect(first.compareDocumentPosition(screen.getByText('Then test it')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Once the computer has it and works, the box says so.
    fake.comeBack('node-studio')
    await wait(120_000)
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument()
    expect(box).toHaveAttribute('placeholder', 'Queue a message')
  })

  it('says the queue is held by a compaction only when a person started it, and not once offline', async () => {
    const threadId = 't-redesign'
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId }] })
    const fake = connection as FakeMousseConnection
    await screen.findByTestId('turn-progress')
    // What the computer sends for the thread.
    const desk = fake.lastSession! as unknown as { itemsFor(id: string): ChatItem[]; emit(id: string): void; setQueue(id: string, queue: QueuedMessage[]): void }
    const compacting = (extra: Partial<ChatItem> = {}) => act(() => {
      const items = desk.itemsFor(threadId)
      if (items.at(-1)?.id === 'cc') items.pop()
      items.push({ id: 'cc', role: 'system', kind: 'compaction', text: 'Compacting context…', createdAt: Date.now(), status: 'streaming', ...extra })
      desk.emit(threadId)
    })
    act(() => desk.setQueue(threadId, [{ id: 'q1', content: 'Then the docs', enqueuedAt: Date.now(), intent: 'queue', state: 'pending' }]))
    compacting()
    const queue = within(await screen.findByRole('region', { name: 'Queued messages' }))
    expect(queue.getByRole('img', { name: 'Queued' })).toBeInTheDocument()
    expect(queue.getByRole('button', { name: 'Send now' })).toBeInTheDocument()

    compacting({ compactionManual: true })
    expect(queue.getByRole('img', { name: 'Queued until compacting ends' })).toBeInTheDocument()

    act(() => fake.goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(screen.getByText('Was compacting when Studio Mac went offline')).toBeInTheDocument()
    expect(queue.getByRole('img', { name: 'Queued' })).toBeInTheDocument()
  })

  it('is not in the Working section of the list any more', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }] })
    await screen.findByRole('button', { name: /^Working · / })
    act(() => (connection as FakeMousseConnection).goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(screen.queryByRole('button', { name: /^Working · / })).not.toBeInTheDocument()
    const card = screen.getByText('Phone app redesign').closest('button')!
    expect(within(card).queryByLabelText('Working')).not.toBeInTheDocument()
    expect(within(card).getByLabelText('Offline')).toBeInTheDocument()
  })

  it('keeps messages waiting for as long as the computer is away, each with Delete, and sends the rest once, in order', async () => {
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-relay' }] })
    const fake = connection as FakeMousseConnection
    const field = await screen.findByRole('textbox')
    act(() => fake.goOffline('node-studio'))
    await wait(1_000)
    for (const words of ['First words', 'Second words', 'Third words']) {
      fireEvent.change(field, { target: { value: words } })
      fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message)$/ }))
      await wait(100)
    }
    await wait(3 * 60_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(3)
    expect(screen.queryByText(/Not sent/)).toBeNull()
    // The thread was idle: what waits here started no reply there.
    expect(screen.queryByText(/^Was working/)).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!)
    await wait(0)
    // Gone for good: not back in the message box either.
    expect(screen.queryByText('Second words')).toBeNull()
    expect(savedOnPhone()).not.toContain('Second words')

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(screen.queryByText('Waiting to send')).toBeNull()
    const { sent } = fake.lastSession! as unknown as { sent: Array<{ text: string }> }
    expect(sent.map((message) => message.text)).toEqual(['First words', 'Third words'])
  })

  it('still shows a waiting message, with Delete, in a thread left and opened again while the computer is away', async () => {
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-relay' }] })
    const fake = connection as FakeMousseConnection
    const field = await screen.findByRole('textbox')
    const title = document.querySelector('.m-topbar h1')!.textContent!
    act(() => fake.goOffline('node-studio'))
    for (const words of ['Goes later', 'Never mind']) {
      fireEvent.change(field, { target: { value: words } })
      fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message)$/ }))
      await wait(100)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await wait(60_000)
    fireEvent.click(await screen.findByText(title))
    await wait(4_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!)
    await wait(0)
    expect(screen.queryByText('Never mind')).toBeNull()
    expect(screen.getByText('Goes later')).toBeInTheDocument()

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(screen.queryByText('Waiting to send')).toBeNull()
    const { sent } = fake.lastSession! as unknown as { sent: Array<{ text: string }> }
    expect(sent.map((message) => message.text)).toEqual(['Goes later'])
    expect(screen.getByRole('textbox')).toHaveValue('')
  })
})

describe('one line for a thread’s messages while its computer is out of reach', () => {
  const THREAD = { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-relay' }
  /** What this phone sent, without the turns the computer started from its queue. */
  const sentFrom = (fake: FakeMousseConnection) => (fake.lastSession! as unknown as { sent: Array<{ text: string; options?: { clientRequestId?: string } }> }).sent
    .filter((message) => message.options?.clientRequestId)
  const open = async (threadId = THREAD.threadId, tickMs = 200) => {
    const { connection } = renderApp({ signedIn: true, tickMs, routes: [{ name: 'home' }, { ...THREAD, threadId }] })
    const fake = connection as FakeMousseConnection
    await screen.findByRole('button', { name: /^Thread settings: / })
    return { fake, sent: () => sentFrom(fake) }
  }
  const write = async (words: string, file?: string) => {
    if (file) {
      fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], file, { type: 'application/pdf' })] } })
      await screen.findByRole('group', { name: file })
    }
    fireEvent.change(screen.getByRole('textbox'), { target: { value: words } })
    fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message|Steer message)$/ }))
    await wait(100)
  }
  const order = (...words: string[]) => {
    const at = words.map((text) => screen.getByText(text))
    return at.slice(1).every((row, index) => !!(at[index]!.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING))
  }

  it.each([
    ['a file first', [['With the file', 'plan.pdf'], ['Then plain'], ['And one more']]],
    ['a file in the middle', [['Plain first'], ['With the file', 'plan.pdf'], ['Then plain']]],
    ['a file last', [['Plain first'], ['Plain again'], ['With the file', 'plan.pdf']]],
  ] as Array<[string, Array<[string, string?]>]>)('shows and sends them as they were written, once each: %s', async (_what, messages) => {
    const { fake, sent } = await open()
    const words = messages.map(([text]) => text)
    act(() => fake.goOffline('node-studio'))
    for (const message of messages) await write(...message)
    await wait(60_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(3)
    expect(screen.getAllByRole('button', { name: 'Delete' })).toHaveLength(3)
    expect(order(...words)).toBe(true)

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(sent().map((message) => message.text)).toEqual(words)
    expect(new Set(sent().map((message) => message.options?.clientRequestId)).size).toBe(3)
    expect(screen.queryByText(/Not sent|already running|Waiting to send/)).toBeNull()
  })

  it('takes back the message with the file; the ones around it still go', async () => {
    const { fake, sent } = await open()
    act(() => fake.goOffline('node-studio'))
    await write('Plain first')
    await write('With the file', 'plan.pdf')
    await write('Then plain')
    await wait(4_000)
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!)
    await wait(100)
    expect(screen.queryByText('With the file')).toBeNull()
    fake.comeBack('node-studio')
    await wait(120_000)
    expect(sent().map((message) => message.text)).toEqual(['Plain first', 'Then plain'])
    expect(screen.getByRole('textbox')).toHaveValue('')
  })

  it('makes them wait the same way when Steer is picked: nothing is refused, and no notice stays', async () => {
    setSendModeWhileReplying('steer')
    const { fake, sent } = await open()
    act(() => fake.goOffline('node-studio'))
    for (const words of ['First words', 'Second words', 'Third words']) await write(words)
    await wait(60_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(3)
    expect(screen.queryByText('The computer is not connected.')).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue('')
    fake.comeBack('node-studio')
    await wait(120_000)
    expect(sent().map((message) => message.text)).toEqual(['First words', 'Second words', 'Third words'])
    expect(screen.queryByText(/Not sent|Waiting to send/)).toBeNull()
  })

  it('keeps a steer that waits for its running reply, with its words on the phone until it goes, and lets it be taken back', async () => {
    setSendModeWhileReplying('steer')
    const { fake, sent } = await open('t-redesign', 60_000)
    act(() => fake.goOffline('node-studio'))
    await write('Keep it narrow')
    await write('Never mind')
    await wait(4_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(2)
    // An app closed now finds them in the message box again.
    expect(savedOnPhone()).toContain('Keep it narrow')
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!)
    await wait(100)
    expect(savedOnPhone()).not.toContain('Never mind')
    fake.comeBack('node-studio')
    await wait(60_000)
    expect(sent().map((message) => message.text)).toEqual(['Keep it narrow'])
    expect(savedOnPhone()).not.toContain('Keep it narrow')
  })

  it('has a message box in a thread opened while the computer is out of reach, and what is written there waits', async () => {
    const { connection } = renderApp({ signedIn: true, tickMs: 200, routes: [{ name: 'home' }] })
    const fake = connection as FakeMousseConnection
    const row = await screen.findByText('Fetch extra Kokoro voices on first use')
    act(() => fake.goOffline('node-studio'))
    await wait(10_000)
    fireEvent.click(row)
    await wait(1_000)
    await write('Written while away')
    await write('And another')
    await wait(4_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(2)
    expect(order('Written while away', 'And another')).toBe(true)
    fake.comeBack('node-studio')
    await wait(120_000)
    expect(sentFrom(fake).map((message) => message.text)).toEqual(['Written while away', 'And another'])
    expect(screen.queryByText(/Not sent|Waiting to send/)).toBeNull()
  })
})
