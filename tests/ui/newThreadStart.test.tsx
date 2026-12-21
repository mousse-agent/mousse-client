import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { newThreadReport, resetNewThreadTraces } from '../../src/perf/newThread'
import { resetOutgoing } from '../../src/ui/lib/outgoingMessages'
import { installMatchMedia, renderApp } from './helpers'

/** A working localStorage: Node's own global hides jsdom's when it has no storage file. */
function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  installMatchMedia()
  resetNewThreadTraces()
  resetOutgoing()
})
afterEach(() => vi.unstubAllGlobals())

const NEW = [{ name: 'home' as const }, { name: 'new' as const, nodeId: 'node-studio', projectId: 'p-mousse' }]

async function write(text: string): Promise<void> {
  const field = await screen.findByLabelText('Message')
  await waitFor(() => expect(field).not.toBeDisabled())
  fireEvent.change(field, { target: { value: text } })
}

/** The thread shows the message as the computer's copy, not only as it goes. */
const shownInThread = (text: string) => waitFor(() => expect(screen.getAllByTestId('chat-item').some((row) => row.textContent?.includes(text))).toBe(true), { timeout: 4000 })

describe('starting a new thread', () => {
  it('shows the message at once, opens the thread once it is made, and says what the computer is setting up until it shows the message', async () => {
    const { connection } = renderApp({ signedIn: true, latencyMs: 150, startMs: 1500, routes: NEW })
    await write('Fix the flaky upload test')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    // At once, before the computer has made the thread: the message where the thread will show it, and "Starting…".
    const sending = screen.getByTestId('outgoing-message')
    expect(sending).toHaveTextContent('Fix the flaky upload test')
    expect(screen.getByTestId('thread-starting')).toHaveTextContent('Starting…')
    expect(screen.queryByRole('group', { name: 'New thread settings' })).not.toBeInTheDocument()
    const session = (connection as FakeMousseConnection).sessions.get('node-studio')!
    expect(session.created).toEqual([])

    // The thread opens as soon as it is made, with the message still on its way among its rows, and its turn's live
    // line under it: "Starting…", then the computer's setup step.
    await waitFor(() => expect(screen.getByText('mousse · Studio Mac')).toBeInTheDocument())
    expect(session.created).toHaveLength(1)
    const timeline = screen.getByTestId('timeline')
    expect(within(timeline).getByTestId('outgoing-message')).toHaveTextContent('Fix the flaky upload test')
    expect(within(timeline).getByTestId('turn-progress')).toHaveTextContent('Starting…')
    await waitFor(() => expect(screen.getByTestId('turn-progress')).toHaveTextContent('Creating worktree…'), { timeout: 3000 })
    const order = screen.getByTestId('outgoing-message').compareDocumentPosition(screen.getByTestId('turn-progress'))
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByTestId('chat-item')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /^Good / })).not.toBeInTheDocument()

    // The computer's copy takes its place: the message shows once, and the live line says what the reply does.
    await shownInThread('Fix the flaky upload test')
    expect(screen.queryByTestId('outgoing-message')).not.toBeInTheDocument()
    expect(screen.queryByText('Creating worktree…')).not.toBeInTheDocument()
    expect(screen.queryByText('Starting…')).not.toBeInTheDocument()
    expect(screen.getAllByText('Fix the flaky upload test')).toHaveLength(1)

    // The speed log says where the time went, the computer's setup included.
    await waitFor(() => expect(newThreadReport()[0]).toMatch(/reply=\d+ms/))
    const [line] = newThreadReport()
    expect(line).toMatch(/^js thread\.new t-new-\d+ /)
    const steps = Object.fromEntries([...line!.matchAll(/(\w+)=(\d+)ms/g)].map((match) => [match[1], Number(match[2])]))
    expect(Object.keys(steps)).toEqual(expect.arrayContaining(['created', 'opened', 'sent', 'shown', 'reply']))
    expect(steps.opened).toBeLessThan(steps.sent!)
    expect(steps.shown! - steps.sent!).toBeGreaterThanOrEqual(1200)
  })

  it('sets the picked model and access before the message goes, without holding the thread back', async () => {
    const { connection } = renderApp({ signedIn: true, latencyMs: 120, routes: NEW })
    fireEvent.click(await screen.findByRole('button', { name: 'Model, Opus 4.8' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Access, Auto-accept edits' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Access' })).getByRole('menuitemradio', { name: /^Full access/ }))
    const session = (connection as FakeMousseConnection).sessions.get('node-studio')!
    const order: string[] = []
    const setModel = session.setThreadModel.bind(session)
    const setAccess = session.setThreadPermissionMode.bind(session)
    const send = session.send.bind(session)
    vi.spyOn(session, 'setThreadModel').mockImplementation(async (...args) => { order.push('model'); await setModel(...args); order.push('model done') })
    vi.spyOn(session, 'setThreadPermissionMode').mockImplementation(async (...args) => { order.push('access'); await setAccess(...args); order.push('access done') })
    vi.spyOn(session, 'send').mockImplementation(async (...args) => { order.push('send'); await send(...args) })

    await write('Use the picked model')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    // The thread is open while the model and access are still being set.
    await waitFor(() => expect(screen.getByText('mousse · Studio Mac')).toBeInTheDocument())
    expect(order).not.toContain('send')
    await shownInThread('Use the picked model')
    // Both are asked for together, and the message goes once both are set.
    expect(order.slice(0, 2).sort()).toEqual(['access', 'model'])
    expect(order.indexOf('send')).toBeGreaterThan(Math.max(order.indexOf('model done'), order.indexOf('access done')))
    expect(await session.getThread(session.sent[0]!.threadId)).toMatchObject({ model: { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' }, permissionMode: 'full' })
  })

  it('keeps a first message the computer did not take in the thread, with why and Retry, and sends it again with the same key', async () => {
    const { connection } = renderApp({ signedIn: true, routes: NEW })
    await write('Try this again')
    const session = (connection as FakeMousseConnection).sessions.get('node-studio')!
    const send = vi.spyOn(session, 'send').mockRejectedValueOnce(new Error('The computer is busy right now.'))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    const failed = await screen.findByText(/^Not sent: The computer is busy right now/)
    const row = failed.closest('[data-testid="outgoing-message"]') as HTMLElement
    expect(row).toHaveAttribute('data-state', 'failed')
    expect(screen.queryByText('Starting…')).not.toBeInTheDocument()
    // The composer is free for something else: the message waits in the thread, not over what is being written.
    expect(screen.getByLabelText('Message')).toHaveValue('')

    fireEvent.click(within(row).getByRole('button', { name: 'Retry' }))
    await shownInThread('Try this again')
    expect(send).toHaveBeenCalledTimes(2)
    const keys = send.mock.calls.map((call) => call[2]?.clientRequestId)
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toBe(keys[0])
    expect(session.sent.filter((entry) => entry.kind === 'send')).toHaveLength(1)
    expect(screen.queryByTestId('outgoing-message')).not.toBeInTheDocument()
  })

  it('gives the message back to the composer, with why, when the computer could not make the thread', async () => {
    const { connection } = renderApp({ signedIn: true, routes: NEW })
    await write('Start somewhere')
    const session = (connection as FakeMousseConnection).sessions.get('node-studio')!
    vi.spyOn(session, 'createThread').mockRejectedValueOnce(new Error('Studio Mac could not make the thread.'))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(await screen.findByText('Studio Mac could not make the thread.')).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveValue('Start somewhere')
    expect(screen.queryByTestId('outgoing-message')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'New thread settings' })).toBeInTheDocument()
    expect(session.sent).toEqual([])
  })
})
