import { withRelease } from '../../src/connection/threadOpening'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadView } from '../../src/ui/screens/ThreadView'
import { RouterProvider } from '../../src/ui/state/router'
import { installMatchMedia, renderApp } from './helpers'
import { NetError } from '../../src/net/errors'
import { act, renderHook, waitFor, render, screen, fireEvent } from '@testing-library/react'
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
        return withRelease(Promise.resolve(() => undefined), () => undefined)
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
        return withRelease(Promise.resolve(() => undefined), () => undefined)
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
        // An older computer answers a read it could not do with "may have partly happened".
        if (opens === 1) return withRelease(Promise.reject(new NetError("outcome_uncertain")), () => undefined)
        onItems([answer], { questions: [] })
        return withRelease(Promise.resolve(() => undefined), () => undefined)
      }
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
      await act(async () => root!.render(<RouterProvider><ThreadView session={session} threadId="t-long" /></RouterProvider>))
      expect(host.textContent).toContain('Could not open this thread')
      expect(host.textContent).toContain('The computer could not read it.')
      expect(host.querySelector('.m-welcome-mark')).toBeNull()
      expect(host.textContent).not.toContain('may have partly happened')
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

describe('threadQueuePoll', () => {
  const waiting = (): QueuedMessage[] => [{ id: 'q1', content: 'Next', imageCount: 0, enqueuedAt: 1, intent: 'queue', state: 'pending' }]

  afterEach(() => vi.useRealTimers())

  describe('the queue poll while a reply runs', () => {
    it('renders again only when the queue changed', async () => {
      vi.useFakeTimers()
      let listed = waiting()
      const session = { nodeId: 'n1', listQueue: vi.fn(async () => listed.map((item) => ({ ...item }))) } as unknown as ComputerSession
      let renders = 0
      const { result } = renderHook(() => { renders++; return useThreadQueue(session, 't1', true) })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(result.current.items.map((item) => item.id)).toEqual(['q1'])
      const settled = renders
      const calls = vi.mocked(session.listQueue).mock.calls.length
      // Three polls read the same queue (new objects each time): nothing renders.
      await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
      expect(session.listQueue).toHaveBeenCalledTimes(calls + 3)
      expect(renders).toBe(settled)
      listed = [...waiting(), { ...waiting()[0], id: 'q2' }]
      await act(async () => { await vi.advanceTimersByTimeAsync(4_000) })
      expect(result.current.items.map((item) => item.id)).toEqual(['q1', 'q2'])
    })
  })
})

describe('threadAnswers', () => {
  function sessionWith(display: ThreadDisplayState) {
    const answerQuestions = vi.fn(async () => true)
    const session = {
      openThread: (_threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void) => {
        onItems([], display)
        return withRelease(Promise.resolve(() => undefined), () => undefined)
      },
      isTurnActive: async () => false,
      answerQuestions,
    } as unknown as ComputerSession
    return { session, answerQuestions }
  }

  describe('answering questions', () => {
    it('sends one answer per request and none to a request the computer no longer waits on', async () => {
      const { session, answerQuestions } = sessionWith({ questions: [{ requestId: 'r1', questions: [{ id: 'approval', prompt: 'Run?', options: [{ id: 'approve', label: 'Approve' }] }] }] })
      const { result } = renderHook(() => useThread(session, 't1'))
      await waitFor(() => expect(result.current.display.questions).toHaveLength(1))

      await act(() => result.current.answer!('gone', { approval: 'approve' }))
      expect(answerQuestions).not.toHaveBeenCalled()
      expect(result.current.error).toBe('These questions were already answered or expired.')

      await act(() => result.current.answer!('r1', { approval: 'approve' }))
      expect(answerQuestions).toHaveBeenCalledTimes(1)
      await act(() => result.current.answer!('r1', { approval: 'approve' }))
      expect(answerQuestions).toHaveBeenCalledTimes(1)
      expect(result.current.error).toMatch(/not sent again from here/)
    })

    it('says a failed answer is not sent again from the card', async () => {
      const { session, answerQuestions } = sessionWith({ questions: [{ requestId: 'r2', questions: [{ id: 'approval', prompt: 'Run?', options: [{ id: 'approve', label: 'Approve' }] }] }] })
      answerQuestions.mockRejectedValueOnce(new Error('The computer did not answer in time.'))
      const { result } = renderHook(() => useThread(session, 't1'))
      await waitFor(() => expect(result.current.display.questions).toHaveLength(1))
      await act(() => result.current.answer!('r2', { approval: 'approve' }))
      expect(result.current.error).toBe('The computer did not answer in time. The answer may already have reached the computer, so it is not sent again from here. Check it or answer on the computer.')
      await act(() => result.current.answer!('r2', { approval: 'approve' }))
      expect(answerQuestions).toHaveBeenCalledTimes(1)
    })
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

      expect(await screen.findByText('Add a voice picker')).toBeInTheDocument()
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
