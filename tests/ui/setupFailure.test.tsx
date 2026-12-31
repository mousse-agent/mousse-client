import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { retrySetupMessage } from '../../src/connection/computerSession'
import { LinkDownError, type ChatItem, type ComputerSession, type SendOptions, type ThreadDisplayState, type ThreadSetupFailure } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { SetupFailureNotice } from '../../src/ui/components/SetupFailureNotice'
import { useThread } from '../../src/ui/hooks/useThread'
import { installMatchMedia, renderApp } from './helpers'

afterEach(cleanup)

const REASON = 'The folder /work/site isn’t answering.'
const failure = (extra: Partial<ThreadSetupFailure> = {}): ThreadSetupFailure => ({ reason: REASON, at: '2026-12-31T11:12:00.000Z', retryable: true, ...extra })
const notice = () => screen.getByTestId('setup-failure')

describe('SetupFailureNotice', () => {
  it('says why the agent could not start, that the message is kept, and sends it again on Retry', async () => {
    const onRetry = vi.fn(async () => undefined)
    render(<SetupFailureNotice failure={failure({ detail: 'Timed out after 10 seconds' })} threadId="t1" computerName="Studio" onRetry={onRetry} />)
    expect(notice()).toHaveTextContent('The agent couldn’t start')
    expect(notice()).toHaveTextContent(REASON)
    expect(notice()).toHaveTextContent('Timed out after 10 seconds')
    expect(notice()).toHaveTextContent('What you sent is kept on Studio. Retry sends it again.')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled())
  })

  it('says so when a Retry failed the same way, and starts clean for another reason', async () => {
    const onRetry = vi.fn(async () => undefined)
    const at = (minute: number, reason = REASON) => failure({ at: `2026-12-31T11:${minute}:00.000Z`, reason })
    const show = (value?: ThreadSetupFailure) => <SetupFailureNotice failure={value} threadId="t1" onRetry={onRetry} />
    const { rerender } = render(show(at(12)))
    const retry = async () => {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })) })
      // While it starts there is nothing to say.
      rerender(show())
      expect(screen.queryByTestId('setup-failure')).toBeNull()
    }
    await retry()
    rerender(show(at(13)))
    expect(notice()).toHaveTextContent('The agent still can’t start')
    await retry()
    rerender(show(at(14, 'The agent is not installed.')))
    expect(notice()).toHaveTextContent('The agent couldn’t start')
    // A message sent, not a Retry, that fails the same way is a new failure.
    rerender(show(at(15, 'The agent is not installed.')))
    expect(notice()).toHaveTextContent('The agent couldn’t start')
  })

  it('shows why Retry did not go through', async () => {
    render(<SetupFailureNotice failure={failure()} threadId="t1" onRetry={() => Promise.reject(new Error('This was already sent again.'))} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('This was already sent again.')).toBeInTheDocument()
  })

  it('offers no Retry when nothing is kept, or when this phone cannot ask', () => {
    const { rerender } = render(<SetupFailureNotice failure={failure({ retryable: false })} threadId="t1" onRetry={async () => undefined} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(notice()).toHaveTextContent('Once that is fixed, send a message to go on.')
    rerender(<SetupFailureNotice failure={failure({ passed: true })} threadId="t1" computerName="Studio" />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(notice()).toHaveTextContent('An earlier message didn’t start')
    expect(notice()).toHaveTextContent('Tap Retry there to send it again.')
  })

  it('words a refused Retry', () => {
    expect(retrySetupMessage(new NetError('nothing_to_retry', 'x'))).toBe('This was already sent again.')
    expect(retrySetupMessage(new NetError('forbidden', ''))).toContain('Tap Retry in Mousse on the computer.')
    expect(retrySetupMessage(new NetError('unknown_method', ''))).toBe('Update Mousse on the computer to send it again from this phone.')
    expect(retrySetupMessage(new Error('The computer is busy.\nat x'))).toBe('Could not send it again: The computer is busy.')
  })
})

describe('a message whose run fails before the agent writes anything', () => {
  function computer() {
    let show!: (items: ChatItem[], state?: ThreadDisplayState) => void
    let run = 0
    const retrySetup = vi.fn(async () => undefined)
    const session = {
      openThread: (_threadId: string, onItems: typeof show) => {
        show = onItems
        onItems([], { questions: [], phase: 'idle' })
        return () => undefined
      },
      isTurnActive: async () => false,
      send: vi.fn(async (_threadId: string, _text: string, options?: SendOptions) => options?.accepted?.({ runId: `r${++run}` })),
      retrySetup,
    } as unknown as ComputerSession
    return { session, retrySetup, state: (state: ThreadDisplayState) => act(() => show([], state)) }
  }

  it('no longer counts as a reply on its way, so the next message is sent and not queued', async () => {
    const { session, state } = computer()
    const { result } = renderHook(() => useThread(session, 't1'))
    await act(async () => { await result.current.send('Resume') })
    expect(result.current.replying).toBe(true)
    expect(result.current.sendsOnTheWay.map((row) => row.text)).toEqual(['Resume'])
    // How an earlier run ended says nothing of this one.
    state({ questions: [], phase: 'failed', turnError: REASON, failedRunId: 'r0' })
    expect(result.current.replying).toBe(true)
    state({ questions: [], phase: 'failed', turnError: REASON, failedRunId: 'r1' })
    expect(result.current.replying).toBe(false)
    expect(result.current.sendsOnTheWay).toEqual([])
    await act(async () => { await result.current.send('Resume') })
    expect(result.current.replying).toBe(true)
    state({ questions: [], phase: 'failed', turnError: REASON, failedRunId: 'r2' })
    expect(result.current.replying).toBe(false)
  })

  it('retries at the computer, and at once says so when the phone is not connected', async () => {
    const { session, retrySetup } = computer()
    const { result, rerender } = renderHook(({ connected }) => useThread(session, 't1', undefined, connected), { initialProps: { connected: true } })
    await act(() => result.current.retrySetup!())
    expect(retrySetup).toHaveBeenCalledWith('t1')
    rerender({ connected: false })
    await expect(result.current.retrySetup!()).rejects.toBeInstanceOf(LinkDownError)
    expect(retrySetup).toHaveBeenCalledTimes(1)
  })
})

describe('a thread whose folder does not answer, in the app', () => {
  beforeEach(() => installMatchMedia())

  it('says why at the end, takes another message, and goes on once a Retry gets through', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-blocked' }] })
    const composer = await screen.findByLabelText('Message')
    expect(await screen.findByTestId('setup-failure')).toHaveTextContent('The folder /Volumes/work/site on Studio Mac isn\'t answering.')
    // Said once: the notice says it, so the thread does not.
    expect(screen.queryByText('The run failed')).toBeNull()

    fireEvent.change(composer, { target: { value: 'Resume' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.queryByTestId('setup-failure')).toBeNull())
    expect(await screen.findByTestId('setup-failure')).toHaveTextContent('The agent couldn’t start')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByTestId('setup-failure')).toHaveTextContent('The agent still can’t start'))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    // What was kept goes together.
    await waitFor(() => expect(screen.queryByTestId('setup-failure')).toBeNull())
    expect(await screen.findByText('Go on.')).toBeInTheDocument()
    expect(screen.getByText('Resume')).toBeInTheDocument()
  })
})
