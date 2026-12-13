// An agent's `secret_request` answered from the phone: the card, its one key per answer, its calm lines, and that the
// typed value never shows anywhere but the box, and the screen is kept out of screenshots while the box is there.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import {
  SecretAnswerSender,
  type SecretAnswer,
  type SecretReply,
  type SecretRequestView,
  type SecretRequestsApi,
  type SecretTry,
} from '../../src/connection/secretRequests'
import type { ChatItem, ComputerSession } from '../../src/connection/types'
import { useSecretRequests } from '../../src/ui/hooks/useSecretRequests'
import { ThreadSecretRequests } from '../../src/ui/timeline/SecretRequestCard'
import { privateScreenForTests } from '../../src/ui/lib/privateScreen'

const VALUE = 're_dummy-value-123456'
const THREAD = 't-1'

const request = (overrides: Partial<SecretRequestView> = {}): SecretRequestView => ({
  requestId: 'r-1',
  threadId: THREAD,
  label: 'Resend API key',
  reason: 'To send the sign-up emails.',
  link: 'https://resend.com/api-keys',
  format: 'starts with re_',
  name: 'RESEND_API_KEY',
  savedExists: true,
  ...overrides,
})

const call: ChatItem = {
  id: 'c-1', role: 'tool', kind: 'tool', text: '', createdAt: 1, status: 'streaming', toolName: 'mcp__mousse__secret_request',
  tool: { name: 'Mcp', rawName: 'secret_request', server: 'mousse', title: 'secret_request', summary: '', details: [], input: { label: 'Resend API key' } },
}

function Harness({ session, sender, threadId = THREAD }: { session: ComputerSession; sender: SecretAnswerSender; threadId?: string }) {
  const state = useSecretRequests(session, threadId, [call], sender)
  return <ThreadSecretRequests {...state} computerName="studio" scope={`n:${threadId}`} threadId={threadId} onAnswer={(request, choice) => { void state.answer(request, choice) }} />
}

function setup(options: { send?: (answer: SecretAnswer, attempt: SecretTry) => Promise<SecretReply>; offered?: boolean; quietMs?: number; list?: (threadId: string) => SecretRequestView[]; support?: () => Promise<{ offered: boolean; useSaved: boolean } | undefined> } = {}) {
  const sends: Array<{ key: string; kind: string; threadId?: string; value?: string }> = []
  const api: SecretRequestsApi = {
    support: options.support ?? (async () => ({ offered: options.offered ?? true, useSaved: true })),
    list: vi.fn(async (threadId: string) => (options.list ? options.list(threadId) : [request()])),
    send: async (answer, attempt) => {
      sends.push({ key: attempt.key, kind: answer.choice.kind, ...(options.list ? { threadId: answer.threadId } : {}) })
      return options.send ? options.send(answer, attempt) : { ok: true, name: 'RESEND_API_KEY' }
    },
  }
  let keys = 0
  const sender = new SecretAnswerSender({ attempt: (answer, attempt) => api.send(answer, attempt), firstWaitMs: 5, maxWaitMs: 10, quietMs: options.quietMs ?? 45_000, newKey: () => `key-${++keys}` })
  const session = { nodeId: 'n', secretRequests: api } as unknown as ComputerSession
  const view = render(<Harness session={session} sender={sender} />)
  return { sends, sender, view, session }
}

const box = () => screen.getByPlaceholderText('Paste or type the secret') as HTMLInputElement

function typeAndSave(): void {
  fireEvent.change(box(), { target: { value: VALUE } })
  fireEvent.click(screen.getByRole('button', { name: 'Save securely' }))
}

afterEach(() => { cleanup(); privateScreenForTests(() => undefined) })

describe('secret request card', () => {
  it('shows what is asked, with a private box, and keeps 24 hours by default', async () => {
    setup()
    await screen.findByTestId('secret-request-card')
    expect(screen.getByText('To send the sign-up emails.')).toBeTruthy()
    expect(screen.getByText('Kept as RESEND_API_KEY')).toBeTruthy()
    expect(screen.getByText('Expected: starts with re_')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Create one/ }).getAttribute('href')).toBe('https://resend.com/api-keys')
    const input = box()
    expect(input.type).toBe('password')
    expect(input.getAttribute('autocomplete')).toBe('off')
    expect(input.getAttribute('autocorrect')).toBe('off')
    expect(input.getAttribute('autocapitalize')).toBe('off')
    expect(input.getAttribute('spellcheck')).toBe('false')
    expect(screen.getByRole('radio', { name: '24 hours' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('button', { name: 'Use saved RESEND_API_KEY' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show the secret' }))
    expect(box().type).toBe('text')
  })

  it('Save sends once with one key, empties the box, then says Saved', async () => {
    const { sends } = setup()
    await screen.findByTestId('secret-request-card')
    typeAndSave()
    expect(box().value).toBe('')
    expect(await screen.findByText('Saved. Kept out of the chat as RESEND_API_KEY.')).toBeTruthy()
    expect(sends).toEqual([{ key: 'key-1', kind: 'value' }])
    expect(document.body.textContent).not.toContain(VALUE)
  })

  it('while offline says so calmly, keeps trying under the same key, and is taken once', async () => {
    let tries = 0
    const { sends } = setup({
      quietMs: 20,
      send: async () => {
        tries += 1
        if (tries < 6) throw new NetError('peer_offline')
        return { ok: true, name: 'RESEND_API_KEY' }
      },
    })
    await screen.findByTestId('secret-request-card')
    typeAndSave()
    expect(screen.getByText('Sending…')).toBeTruthy()
    const calm = await screen.findByText('Not sent yet: studio is offline, Mousse keeps trying.')
    expect(calm.getAttribute('role')).toBe('status')
    await screen.findByText('Saved. Kept out of the chat as RESEND_API_KEY.')
    expect(new Set(sends.map((entry) => entry.key))).toEqual(new Set(['key-1']))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says "No longer waiting" when the computer answers not_found', async () => {
    setup({ send: async () => ({ ok: false, code: 'not_found', message: 'gone' }) })
    await screen.findByTestId('secret-request-card')
    typeAndSave()
    expect(await screen.findByText('No longer waiting.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Decline sends a decline without a value', async () => {
    const { sends } = setup()
    await screen.findByTestId('secret-request-card')
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    expect(await screen.findByText('Declined. Nothing was stored.')).toBeTruthy()
    expect(sends).toEqual([{ key: 'key-1', kind: 'decline' }])
  })

  it('a computer without the calls says to answer it there', async () => {
    setup({ offered: false })
    expect(await screen.findByText('Answer it on studio.')).toBeTruthy()
    expect(screen.queryByTestId('secret-request-card')).toBeNull()
  })

  it('never shows the value in a refusal, and only a real refusal is red', async () => {
    setup({ send: async () => ({ ok: false, code: 'invalid', message: `Bad key ${VALUE}` }) })
    await screen.findByTestId('secret-request-card')
    typeAndSave()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The secret could not be saved. Nothing was stored.')
    expect(document.body.textContent).not.toContain(VALUE)
  })

  it('never puts the value in a thrown error', async () => {
    setup({ send: async () => { throw new Error(`boom ${VALUE}`) } })
    await screen.findByTestId('secret-request-card')
    typeAndSave()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).not.toContain(VALUE)
    expect(document.body.innerHTML).not.toContain(VALUE)
  })

  it('marks the screen secure while a box is shown, once for two cards, and clears it after', async () => {
    const calls: boolean[] = []
    const counter = privateScreenForTests((secure) => calls.push(secure))
    const first = setup()
    const second = render(<Harness session={{ nodeId: 'n', secretRequests: { support: async () => ({ offered: true, useSaved: false }), list: async () => [request({ requestId: 'r-2' })], send: async () => ({ ok: true }) } } as unknown as ComputerSession} sender={first.sender} />)
    await waitFor(() => expect(screen.getAllByTestId('secret-request-card')).toHaveLength(2))
    expect(counter.holds()).toBe(2)
    expect(calls).toEqual([true])
    second.unmount()
    expect(calls).toEqual([true])
    act(() => { first.view.unmount() })
    expect(counter.holds()).toBe(0)
    expect(calls).toEqual([true, false])
  })

  it('keeps a pasted value exactly as copied, as a typed one', async () => {
    const readText = vi.fn(async () => '  re_dummy-with-spaces  ')
    Object.defineProperty(navigator, 'clipboard', { value: { readText }, configurable: true })
    setup()
    await screen.findByTestId('secret-request-card')
    fireEvent.click(screen.getByRole('button', { name: 'Paste' }))
    await waitFor(() => expect(box().value).toBe('  re_dummy-with-spaces  '))
  })

  it('drops a clipboard read that finishes after the app was left', async () => {
    let finish: (text: string) => void = () => undefined
    Object.defineProperty(navigator, 'clipboard', { value: { readText: () => new Promise<string>((resolve) => { finish = resolve }) }, configurable: true })
    setup()
    await screen.findByTestId('secret-request-card')
    fireEvent.click(screen.getByRole('button', { name: 'Paste' }))
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    await act(async () => { finish(VALUE) })
    expect(box().value).toBe('')
  })

  it('retires the box of a refused card once the computer no longer lists its request', async () => {
    let listed = [request()]
    setup({ list: () => listed, send: async () => ({ ok: false, code: 'invalid', message: 'Not accepted.' }) })
    await screen.findByTestId('secret-request-card')
    // Answered on another device meanwhile: the read after this refusal no longer lists it.
    listed = []
    typeAndSave()
    await screen.findByText('No longer waiting.')
    expect(screen.queryByPlaceholderText('Paste or type the secret')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save securely' })).toBeNull()
  })

  it('forgets what was typed when its box retires, so a request listed again starts empty', async () => {
    let listed = [request()]
    const { sender } = setup({ list: () => listed, send: async () => ({ ok: false, code: 'invalid', message: 'Not accepted.' }) })
    await screen.findByTestId('secret-request-card')
    // A refused answer keeps the card on screen; a replacement is typed.
    typeAndSave()
    await screen.findByRole('alert')
    fireEvent.change(box(), { target: { value: VALUE } })
    // The computer stops listing it (answered elsewhere): the box retires; then it is listed again.
    listed = []
    await act(async () => { await sender.send({ threadId: THREAD, requestId: 'other', choice: { kind: 'decline' } }) })
    await waitFor(() => expect(screen.queryByPlaceholderText('Paste or type the secret')).toBeNull())
    listed = [request()]
    await act(async () => { await sender.send({ threadId: THREAD, requestId: 'other-2', choice: { kind: 'decline' } }) })
    await waitFor(() => expect(box()).toBeInTheDocument())
    expect(box().value).toBe('')
  })

  it('keeps a card in its own thread: never shown in another, never answered with its thread id', async () => {
    const { sends, sender, session, view } = setup({ list: (threadId) => (threadId === THREAD ? [request()] : [request({ requestId: 'r-b', threadId: 't-2', label: 'GitHub token', name: 'GH_TOKEN' })]) })
    await screen.findByText('Resend API key', { selector: '.m-tl-question__title' })
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    await screen.findByText('Declined. Nothing was stored.')
    view.rerender(<Harness session={session} sender={sender} threadId="t-2" />)
    await screen.findByText('GitHub token', { selector: '.m-tl-question__title' })
    expect(screen.queryByText('Resend API key', { selector: '.m-tl-question__title' })).toBeNull()
    expect(screen.queryByText('Declined. Nothing was stored.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    await screen.findByText('Declined. Nothing was stored.')
    expect(sends.map((entry) => entry.threadId)).toEqual([THREAD, 't-2'])
  })

  it('shows a request whose agent stopped waiting', async () => {
    setup({ list: () => [request({ detached: true })] })
    expect(await screen.findByText('Waiting for your secret: Resend API key')).toBeTruthy()
  })

  describe('when support or the list cannot be read', () => {
    afterEach(() => { vi.useRealTimers() })

    it('asks for support again quietly and shows the card without reopening', async () => {
      vi.useFakeTimers()
      let asks = 0
      setup({ support: async () => (++asks === 1 ? undefined : { offered: true, useSaved: true }) })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(screen.queryByTestId('secret-request-card')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
      expect(screen.getByTestId('secret-request-card')).toBeTruthy()
      expect(asks).toBe(2)
    })

    it('reads the list again quietly after it failed', async () => {
      vi.useFakeTimers()
      let reads = 0
      setup({ list: () => { if (++reads === 1) throw new Error('timed out'); return [request()] } })
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(screen.queryByTestId('secret-request-card')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
      expect(screen.getByTestId('secret-request-card')).toBeTruthy()
    })

    it('stops after 4 quiet tries and leaves no timer after unmount', async () => {
      vi.useFakeTimers()
      let asks = 0
      const { view } = setup({ support: async () => { asks += 1; return undefined } })
      for (const wait of [0, 2_000, 5_000, 15_000, 30_000, 60_000]) await act(async () => { await vi.advanceTimersByTimeAsync(wait) })
      expect(asks).toBe(5)
      view.unmount()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('live changes from the computer', () => {
    function live() {
      let open: SecretRequestView[] = []
      const watchers = new Map<string, Set<() => void>>()
      const api: SecretRequestsApi = {
        support: async () => ({ offered: true, useSaved: false }),
        list: async (threadId) => open.filter((entry) => entry.threadId === threadId),
        send: async () => ({ ok: true }),
        watch: (threadId, listener) => {
          const set = watchers.get(threadId) ?? new Set()
          watchers.set(threadId, set.add(listener))
          return () => { set.delete(listener) }
        },
      }
      const sender = new SecretAnswerSender({ attempt: (answer, attempt) => api.send(answer, attempt) })
      render(<Harness session={{ nodeId: 'n', secretRequests: api } as unknown as ComputerSession} sender={sender} />)
      return {
        set(next: SecretRequestView[]) { open = next },
        change(threadId: string) { act(() => { for (const listener of watchers.get(threadId) ?? []) listener() }) },
      }
    }

    it('opens a card when the computer says a request opened, with no change in the transcript', async () => {
      const computer = live()
      await act(async () => { await Promise.resolve() })
      expect(screen.queryByTestId('secret-request-card')).toBeNull()
      computer.set([request({ detached: true })])
      computer.change(THREAD)
      expect(await screen.findByTestId('secret-request-card')).toBeTruthy()
    })

    it('removes the card once the request was answered on another device', async () => {
      const computer = live()
      computer.set([request()])
      computer.change(THREAD)
      await screen.findByTestId('secret-request-card')
      computer.set([])
      computer.change(THREAD)
      await waitFor(() => expect(screen.queryByTestId('secret-request-card')).toBeNull())
    })

    it('ignores a change in another thread', async () => {
      const computer = live()
      await act(async () => { await Promise.resolve() })
      computer.set([request()])
      computer.change('t-other')
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
      expect(screen.queryByTestId('secret-request-card')).toBeNull()
    })
  })
})
