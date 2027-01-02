import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { createFakeConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { ThreadView } from '../../src/ui/screens/ThreadView'
import { RouterProvider } from '../../src/ui/state/router'
import { installMatchMedia, renderApp } from './helpers'
import { act, renderHook, waitFor, render, screen, fireEvent, within } from '@testing-library/react'
import { useThreadQueue } from '../../src/ui/hooks/useThreadQueue'
import { useThread } from '../../src/ui/hooks/useThread'
import { ThreadWelcome } from '../../src/ui/components/ThreadWelcome'
import { SavedThreadPreview, useSavedThread } from '../../src/ui/screens/SavedThreadPreview'
import type { ChatItem, ThreadDisplayState, ComputerSession, QueuedMessage, MousseConnection } from '../../src/connection/types'

describe('threadCache', () => {
  const SAVED: ChatItem[] = [
    { id: 'm1', role: 'user', text: 'Saved question', createdAt: 1, kind: 'message', status: 'done' },
    { id: 'm2', role: 'assistant', text: 'Saved answer', createdAt: 2, kind: 'message', status: 'done' },
  ]

  let root: Root | undefined
  let host: HTMLElement | undefined
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }

  beforeEach(() => installMatchMedia())
  afterEach(async () => {
    await act(async () => root?.unmount())
    host?.remove()
    root = undefined
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = undefined
  })

  describe('opening a saved thread', () => {
    it('draws the saved thread in the first commit, with no spinner', async () => {
      const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
      const session = await connection.openComputer('node-studio')
      // A session that holds the thread in memory answers before openThread returns.
      session.openThread = (_threadId, onItems) => {
        onItems(SAVED, { questions: [] })
        return () => undefined
      }
      host = document.body.appendChild(document.createElement('div'))
      // Outside act, so the DOM shows what the first commit drew, before passive effects run.
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = false
      root = createRoot(host)
      flushSync(() => root!.render(<RouterProvider><ThreadView session={session} threadId="t-saved" /></RouterProvider>))
      expect(host.textContent).toContain('Saved answer')
      expect(host.querySelector('[aria-label="Loading thread"]')).toBeNull()
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
    })
  })
})

describe('threadEarlier', () => {
  const item = (n: number): ChatItem => ({ id: `m${n}`, role: 'assistant', text: `Reply ${n}`, createdAt: n, kind: 'message', status: 'done' })

  let root: Root | undefined
  let host: HTMLElement | undefined
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }

  beforeEach(() => {
    installMatchMedia()
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    host?.remove()
    root = undefined
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = undefined
  })

  describe('a long thread on the phone', () => {
    it('reads the older messages from the computer when the reader reaches the top, until none are left', async () => {
      const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
      const session = await connection.openComputer('node-studio')
      // The computer holds m0..m9; the phone was given m8 and m9, and each read brings the four before.
      let shown = [8, 9]
      let notify: ((items: ChatItem[], state?: ThreadDisplayState) => void) | undefined
      const publish = () => {
        const earlier = shown[0]!
        const items = shown.map(item)
        notify?.(earlier ? [{ id: 'local-earlier', role: 'system', text: `${earlier} earlier messages`, createdAt: 0 }, ...items] : items, {
          questions: [],
          ...(earlier ? { earlier: { count: earlier, loadable: true } } : {}),
        })
      }
      const reads: number[] = []
      session.openThread = (_threadId, onItems) => {
        notify = onItems
        publish()
        return () => undefined
      }
      session.loadEarlier = async () => {
        reads.push(shown[0]!)
        const start = Math.max(0, shown[0]! - 4)
        shown = [...Array.from({ length: shown[0]! - start }, (_, n) => start + n), ...shown]
        publish()
      }
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId="t-long" /></RouterProvider>))
      const scroller = host.querySelector('.m-thread__scroll') as HTMLElement
      // A reader scrolled to the top of what is shown: the page before it is read, and the next one when it is shown.
      for (let step = 0; step < 4 && shown[0]; step++)
        await act(async () => {
          scroller.scrollTop = 0
          scroller.dispatchEvent(new Event('scroll'))
        })
      expect(reads).toEqual([8, 4])
      expect(host.textContent).toContain('Reply 0')
      expect(host.textContent).not.toContain('earlier messages')
    })
  })
})

describe('threadOpenFailed', () => {
  let root: Root | undefined
  let host: HTMLElement | undefined
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }

  beforeEach(() => {
    installMatchMedia()
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    host?.remove()
    root = undefined
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = undefined
  })

  describe('a thread the computer could not open', () => {
    it('says so with the reason and a way to try again, not as an empty new thread', async () => {
      const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
      const session = await connection.openComputer('node-studio')
      const answer: ChatItem = { id: 'm1', role: 'assistant', text: 'All of the thread', createdAt: 1, kind: 'message', status: 'done' }
      let opens = 0
      session.isTurnActive = () => Promise.resolve(false)
      session.openThread = (_threadId, onItems) => {
        opens++
        if (opens === 1) onItems([], { questions: [], live: 'loading', problem: 'The computer could not read it.' })
        else onItems([answer], { questions: [] })
        return () => undefined
      }
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId="t-long" /></RouterProvider>))
      expect(host.textContent).toContain('Could not open this thread')
      expect(host.textContent).toContain('The computer could not read it.')
      expect(host.querySelector('.m-welcome-mark')).toBeNull()
      // Nothing runs: the composer offers no Stop.
      expect(host.querySelector('[aria-label="Stop"]')).toBeNull()

      const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again')!
      await act(async () => retry.click())
      expect(opens).toBe(2)
      expect(host.textContent).toContain('All of the thread')
      expect(host.textContent).not.toContain('Could not open this thread')
    })
  })
})

describe('the queue of an open thread', () => {
  const message = (id: string, content = 'Next'): QueuedMessage => ({ id, content, enqueuedAt: 1, intent: 'queue', state: 'pending' })
  const viewing = (...queue: QueuedMessage[]) => ({ items: [], takesSteer: false, queue })

  it('discards an enqueue completion after switching the session or thread', async () => {
    const oldQueue = vi.fn(async () => [message('q1')])
    const studio = { nodeId: 'studio', listQueue: oldQueue } as unknown as ComputerSession
    const attic = { nodeId: 'attic', listQueue: vi.fn(async () => []) } as unknown as ComputerSession
    let finish!: () => void
    const send = new Promise<void>((resolve) => { finish = resolve })
    const { result, rerender } = renderHook(({ session, threadId, thread }) => useThreadQueue(session, threadId, false, null, thread), {
      initialProps: { session: studio, threadId: 't1', thread: viewing(message('q1')) },
    })
    expect(result.current.items.map((item) => item.id)).toEqual(['q1'])
    act(() => { void result.current.enqueue('Old submission', () => send) })
    rerender({ session: attic, threadId: 't2', thread: viewing(message('q2', 'Another thread')) })
    await act(async () => finish())
    expect(oldQueue).not.toHaveBeenCalled()
    expect(result.current.items.map((item) => item.id)).toEqual(['q2'])
  })

  it('follows the thread’s live view, and drops a read asked for before the view moved on', async () => {
    const answers: Array<(items: QueuedMessage[]) => void> = []
    const session = { nodeId: 'n1', listQueue: () => new Promise<QueuedMessage[]>((resolve) => answers.push(resolve)) } as unknown as ComputerSession
    const { result, rerender } = renderHook(({ thread }) => useThreadQueue(session, 't1', true, null, thread), {
      initialProps: { thread: viewing(message('q1')) },
    })
    expect(result.current.items.map((item) => item.id)).toEqual(['q1'])
    act(() => result.current.refresh())
    rerender({ thread: viewing(message('q1'), message('q2')) })
    expect(result.current.items.map((item) => item.id)).toEqual(['q1', 'q2'])
    await act(async () => answers[0]!([message('q1')]))
    expect(result.current.items.map((item) => item.id)).toEqual(['q1', 'q2'])
    // Asked for since, it says what the computer has now.
    act(() => result.current.refresh())
    await act(async () => answers[1]!([message('q2')]))
    expect(result.current.items.map((item) => item.id)).toEqual(['q2'])
  })
})

describe('threadWelcome', () => {
  afterEach(() => vi.useRealTimers())

  describe('ThreadWelcome mark', () => {
    it('draws itself in, then fills with the draft', () => {
      vi.useFakeTimers()
      installMatchMedia(() => false)
      const { container, rerender } = render(<ThreadWelcome seed="s" draftLength={0} />)
      const mark = container.querySelector<HTMLElement>('.m-welcome-mark')!
      expect(mark).not.toHaveAttribute('data-drawn')
      expect(container.querySelectorAll('.m-welcome-mark__path').length).toBe(7)
      act(() => { vi.advanceTimersByTime(700) })
      expect(mark).toHaveAttribute('data-drawn')
      rerender(<ThreadWelcome seed="s" draftLength={100} />)
      expect(mark.style.getPropertyValue('--mark-fill')).toBe('0.5')
      expect(container.querySelector('.m-welcome-mark__liquid')).toHaveAttribute('data-filled')
    })

    it('is drawn at once with reduced motion', () => {
      installMatchMedia((query) => query.includes('reduce'))
      const { container } = render(<ThreadWelcome seed="s" draftLength={0} />)
      expect(container.querySelector('.m-welcome-mark')).toHaveAttribute('data-drawn')
    })
  })
})

describe('savedThreadPreview', () => {
  const items: ChatItem[] = [
    { id: 'm1', role: 'user', text: 'Saved question', createdAt: 1 },
    { id: 'm2', role: 'assistant', text: 'Saved answer', createdAt: 2 },
  ] as ChatItem[]

  function Host({ connection }: { connection: MousseConnection }) {
    const saved = useSavedThread(connection, 'studio', 't1', true)
    return saved ? <SavedThreadPreview threadId="t1" items={saved} computerName="Studio" /> : <p>Connecting</p>
  }

  describe('saved thread preview', () => {
    it('draws a copy held in memory on the first render, with the computer still connecting', () => {
      const connection = { savedThread: () => items } as unknown as MousseConnection
      render(<Host connection={connection} />)
      expect(screen.getByText('Saved answer')).toBeTruthy()
      expect(screen.getByText('Connecting to Studio…')).toBeTruthy()
    })

    it('draws a copy read from storage once it is read', async () => {
      const connection = { savedThread: () => Promise.resolve(items) } as unknown as MousseConnection
      render(<Host connection={connection} />)
      expect(screen.getByText('Connecting')).toBeTruthy()
      expect(await screen.findByText('Saved question')).toBeTruthy()
    })
  })
})

describe('chat', () => {
  beforeEach(() => installMatchMedia())

  const thread = (threadId: string) => [
    { name: 'home' as const },
    { name: 'thread' as const, nodeId: 'node-studio', threadId }
  ]

  async function sendMessage(text: string) {
    const field = await screen.findByLabelText('Message')
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
    fireEvent.change(field, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  }

  describe('thread chat', () => {
    it('sends a message and streams the reply', async () => {
      renderApp({ signedIn: true, routes: thread('t-voices') })
      await sendMessage('Add a voice picker')

      // The message shows at once; the computer's copy takes its place.
      await waitFor(() => expect(document.querySelector('[data-role="user"]:not([data-item-id^="pending:"])')).toBeTruthy())
      expect(screen.getByText('Add a voice picker')).toBeInTheDocument()
      // While the reply streams, the send button turns into Stop.
      expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument()
      // A small fixed gap keeps the newest text just above the composer while the reply is in progress.
      expect(document.querySelector('[data-reply-gap]')).toBeInTheDocument()
      // The tool call is collapsed until tapped.
      const tool = await screen.findByRole('button', { name: /search_files/ })
      expect(tool).toHaveAttribute('aria-expanded', 'false')
      fireEvent.click(tool)
      expect(tool).toHaveAttribute('aria-expanded', 'true')

      await waitFor(() => expect(screen.getByText(/Here is the plan for "Add a voice picker"/)).toBeInTheDocument(), { timeout: 3000 })
      await waitFor(() => {
        const replies = screen.getAllByTestId('chat-item').filter((item) => item.dataset.role === 'assistant')
        expect(replies[replies.length - 1]).toHaveAttribute('data-status', 'done')
      }, { timeout: 3000 })
      // Back to idle: as on the desktop, an empty composer offers the microphone.
      expect(await screen.findByRole('button', { name: 'Voice input' })).toBeInTheDocument()
      // The finished reply's toolbar takes the gap's place.
      expect(document.querySelector('[data-reply-gap]')).not.toBeInTheDocument()
    })

    it('shows a sent message at once, and says the agent works, under it, only once the computer has taken it', async () => {
      const real = FakeSession.prototype.send
      let take: () => void = () => undefined
      let run: () => void = () => undefined
      const sent = vi.spyOn(FakeSession.prototype, 'send').mockImplementationOnce(function (this: FakeSession, threadId, text, options) {
        take = () => options?.accepted?.({})
        return new Promise<void>((resolve) => { run = () => resolve(real.call(this, threadId, text, options)) })
      })
      try {
        const { container } = renderApp({ signedIn: true, tickMs: 60_000, routes: thread('t-voices') })
        await sendMessage('Add a voice picker')
        const row = (await screen.findByText('Add a voice picker')).closest('[data-role="user"]')!
        expect(row.getAttribute('data-item-id')).toMatch(/^pending:send:/)
        const working = () => [screen.queryByTestId('turn-live'), screen.queryByText(/^Working · /), container.querySelector('[aria-busy="true"]')].filter(Boolean)
        // The computer may be out of reach without the phone knowing yet: nothing says that the agent works.
        await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
        expect(working()).toEqual([])
        // Taken: the live row shows at once under the message, in its turn, not under the reply before it.
        act(() => take())
        expect(working()).toHaveLength(3)
        const live = screen.getByTestId('turn-live')
        expect(live).toHaveTextContent('Starting…')
        expect(row.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(live.closest('.m-tl-turn')).toBe(row.closest('.m-tl-turn'))
        const turns = document.querySelectorAll('.m-tl-turn')
        expect(turns[turns.length - 1]).toBe(row.closest('.m-tl-turn'))
        // Its copy stands in its place, once.
        await act(async () => run())
        await waitFor(() => expect(document.querySelector('[data-item-id^="pending:send:"]')).toBeNull())
        expect(screen.getAllByText('Add a voice picker')).toHaveLength(1)
        const copy = screen.getByText('Add a voice picker').closest('[data-role="user"]')!
        expect(copy.compareDocumentPosition(screen.getByTestId('turn-live')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      } finally {
        sent.mockRestore()
      }
    })

    it('shows a small clock by the time of a message on its way, with no words, gone once the computer has it', async () => {
      let take: () => void = () => undefined
      const taken = vi.spyOn(FakeSession.prototype, 'send').mockImplementationOnce(() => new Promise<void>((resolve) => { take = resolve }))
      try {
        renderApp({ signedIn: true, routes: thread('t-voices') })
        await sendMessage('Add a voice picker')
        const row = (await screen.findByText('Add a voice picker')).closest<HTMLElement>('[data-role="user"]')!
        expect(row.getAttribute('data-item-id')).toMatch(/^pending:send:/)
        const clock = within(row).getByRole('img', { name: 'Sending' })
        expect(clock).toHaveAttribute('width', '10')
        expect(clock.closest('.m-tl-toolbar')?.querySelector('time')).toBeTruthy()
        expect(within(row).queryByText(/Sending/)).toBeNull()
        // The computer took it; its copy has not arrived yet. The row stays, at full strength, without the clock.
        await act(async () => take())
        await waitFor(() => expect(within(row).queryByRole('img', { name: 'Sending' })).toBeNull())
        expect(row.getAttribute('data-item-id')).toMatch(/^pending:send:/)
      } finally {
        taken.mockRestore()
      }
    })

    it('takes a message that did not send out of the thread, and gives its words back', async () => {
      const refused = vi.spyOn(FakeSession.prototype, 'send').mockRejectedValueOnce(new Error('The computer refused it.'))
      try {
        renderApp({ signedIn: true, routes: thread('t-voices') })
        await sendMessage('Add a voice picker')
        expect(await screen.findByText('The computer refused it.')).toBeInTheDocument()
        expect(document.querySelector('[data-item-id^="pending:send:"]')).toBeNull()
        expect(screen.getByLabelText('Message')).toHaveValue('Add a voice picker')
      } finally {
        refused.mockRestore()
      }
    })

    it('stops a running turn', async () => {
      renderApp({ signedIn: true, tickMs: 200, routes: thread('t-voices') })
      await sendMessage('Refactor the relay')
      const stop = await screen.findByRole('button', { name: 'Stop' })
      fireEvent.click(stop)

      expect(await screen.findByText('Stopped')).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: 'Voice input' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    })
  })
})
