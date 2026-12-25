// An agent's `secret_request` answered from the phone: the card, its one key per answer, its calm lines, and that the
// typed value never shows anywhere but the box, and the screen is kept out of screenshots while the box is there.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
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
// jsdom has no PointerEvent: a swipe needs its position and id.
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number
  readonly isPrimary: boolean
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 0
    this.isPrimary = init.isPrimary ?? false
  }
}
beforeAll(() => { vi.stubGlobal('PointerEvent', TestPointerEvent) })
afterAll(() => { vi.unstubAllGlobals() })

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

const box = () => screen.getByLabelText('Resend API key', { selector: 'input' }) as HTMLInputElement

async function openSheet(): Promise<void> {
  fireEvent.click(await screen.findByTestId('secret-request-card'))
  await screen.findByTestId('secret-request-sheet')
}

async function typeAndSave(): Promise<void> {
  await openSheet()
  fireEvent.change(box(), { target: { value: VALUE } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
}

/** Everything the value could leak into: the page, the console, and toasts (rendered in the page). */
function spyConsole(): () => string {
  const logged: string[] = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
  return () => logged.join('\n')
}

afterEach(() => { cleanup(); privateScreenForTests(() => undefined); vi.restoreAllMocks(); vi.useRealTimers() })

describe('secret request row and sheet', () => {
  it('shows a slim row: the label, a muted line, and Enter', async () => {
    setup()
    const row = await screen.findByTestId('secret-request-card')
    expect(row.querySelector('.m-secret-row__label')?.textContent).toBe('Resend API key')
    expect(row.querySelector('.m-secret-row__sub')?.textContent).toBe('The agent is waiting for it')
    expect(row.querySelector('.m-secret-row__enter')?.textContent).toBe('Enter')
    // The long text and the field are in the sheet, not in the chat.
    expect(screen.queryByText('To send the sign-up emails.')).toBeNull()
    expect(document.querySelector('input')).toBeNull()
  })

  it('opens a sheet on a tap: the full reason, the expected format as placeholder, and where it stays', async () => {
    setup({ list: () => [request({ reason: 'A long reason. '.repeat(20).trim() })] })
    await openSheet()
    expect(screen.getByText('A long reason. '.repeat(20).trim())).toBeTruthy()
    const input = box()
    expect(input.getAttribute('placeholder')).toBe('starts with re_')
    expect(screen.queryByText(/Expected:/)).toBeNull()
    expect(input.type).toBe('password')
    expect(input.getAttribute('autocomplete')).toBe('off')
    expect(input.getAttribute('autocorrect')).toBe('off')
    expect(input.getAttribute('autocapitalize')).toBe('off')
    expect(input.getAttribute('spellcheck')).toBe('false')
    expect(screen.getByTestId('secret-request-sheet').textContent).toContain('Kept on studio for 24 hours as RESEND_API_KEY. The agent never sees it.')
    fireEvent.click(screen.getByRole('button', { name: 'Show the secret' }))
    expect(box().type).toBe('text')
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy()
  })

  it('Save sends once with one key, empties the box, and collapses to "<label> saved"', async () => {
    const logs = spyConsole()
    const { sends } = setup()
    await typeAndSave()
    expect(screen.queryByTestId('secret-request-sheet')).toBeNull()
    const done = await screen.findByTestId('secret-request-done')
    expect(done.textContent).toBe('Resend API key saved')
    expect(done.querySelector('.m-secret-row__check')).toBeTruthy()
    expect(sends).toEqual([{ key: 'key-1', kind: 'value' }])
    expect(document.body.innerHTML).not.toContain(VALUE)
    expect(logs()).not.toContain(VALUE)
  })

  it('Decline goes at once, without a value, and collapses to "<label> · declined"', async () => {
    const { sends } = setup()
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    await waitFor(() => expect(sends).toEqual([{ key: 'key-1', kind: 'decline' }]))
    await waitFor(() => expect(screen.getByTestId('secret-request-done').textContent).toBe('Resend API key · declined'))
  })

  it('a Decline still goes when the chat is left right after the tap', async () => {
    const { sends } = setup()
    await openSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    cleanup()
    await waitFor(() => expect(sends).toEqual([{ key: 'key-1', kind: 'decline' }]))
  })

  it('collapses when the request was answered elsewhere or expired (no longer listed)', async () => {
    let open = true
    let changed: () => void = () => undefined
    const api: SecretRequestsApi = {
      support: async () => ({ offered: true, useSaved: false }),
      list: async () => (open ? [request()] : []),
      send: async () => ({ ok: true }),
      watch: (_threadId, listener) => { changed = listener; return () => undefined },
    }
    render(<Harness session={{ nodeId: 'n', secretRequests: api } as unknown as ComputerSession} sender={new SecretAnswerSender({ attempt: (answer, attempt) => api.send(answer, attempt) })} />)
    await screen.findByTestId('secret-request-card')
    open = false
    act(() => changed())
    expect((await screen.findByTestId('secret-request-done')).textContent).toBe('Resend API key · no longer waiting')
    expect(screen.queryByTestId('secret-request-card')).toBeNull()
  })

  it('collapses to "no longer waiting" when the computer answers not_found', async () => {
    setup({ send: async () => ({ ok: false, code: 'not_found', message: 'gone' }) })
    await typeAndSave()
    expect((await screen.findByTestId('secret-request-done')).textContent).toBe('Resend API key · no longer waiting')
  })

  it('while offline says so calmly in the row, keeps the same key, and is taken once', async () => {
    let tries = 0
    const { sends } = setup({
      quietMs: 20,
      send: async () => {
        tries += 1
        if (tries < 6) throw new NetError('peer_offline')
        return { ok: true, name: 'RESEND_API_KEY' }
      },
    })
    await typeAndSave()
    await screen.findByText('Not sent yet: studio is offline, Mousse keeps trying.')
    await screen.findByText('Resend API key saved')
    expect(new Set(sends.map((entry) => entry.key))).toEqual(new Set(['key-1']))
  })

  it('a computer without the calls says to answer it there', async () => {
    setup({ offered: false })
    expect((await screen.findByTestId('secret-request-elsewhere')).textContent).toContain('Answer it on studio.')
  })

  it('never shows the value in a refusal, the console or a thrown error', async () => {
    const logs = spyConsole()
    setup({ send: async () => ({ ok: false, code: 'invalid', message: `Bad key ${VALUE}` }) })
    await typeAndSave()
    await waitFor(() => expect(screen.getByTestId('secret-request-card').textContent).toContain('The secret could not be saved. Nothing was stored.'))
    expect(document.body.innerHTML).not.toContain(VALUE)
    cleanup()
    setup({ send: async () => { throw new Error(`boom ${VALUE}`) } })
    await typeAndSave()
    await waitFor(() => expect(screen.getByTestId('secret-request-card').querySelector('.m-secret-row__sub--alert')).toBeTruthy())
    expect(document.body.innerHTML).not.toContain(VALUE)
    expect(logs()).not.toContain(VALUE)
  })

  it.each([
    ['Save', () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))],
    ['Decline', () => fireEvent.click(screen.getByRole('button', { name: 'Decline' }))],
    ['Close', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['Back', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['a swipe', () => {
      const header = screen.getByTestId('sheet-swipe')
      fireEvent.pointerDown(header, { pointerId: 1, isPrimary: true, clientY: 0 })
      fireEvent.pointerMove(header, { pointerId: 1, isPrimary: true, clientY: 200 })
      fireEvent.pointerUp(header, { pointerId: 1, isPrimary: true, clientY: 200 })
    }],
  ])('closed by %s: the box is empty and masked as the sheet slides away, and the screen stays secure until it is gone', async (_how, closeIt) => {
    let away = () => undefined as void
    const slid = new Promise<void>((resolve) => { away = resolve })
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: () => ({ finished: slid, cancel: () => undefined }) })
    try {
      const counter = privateScreenForTests(() => undefined)
      // The computer does not answer meanwhile: only the slide ends the sheet.
      setup({ send: () => new Promise(() => undefined) })
      await openSheet()
      fireEvent.change(box(), { target: { value: VALUE } })
      fireEvent.click(screen.getByRole('button', { name: 'Show the secret' }))
      closeIt()
      expect(screen.getByRole('dialog', { hidden: true })).toBeTruthy()
      expect(box()).toHaveValue('')
      expect(box().type).toBe('password')
      expect(counter.holds()).toBe(1)
      away()
      await waitFor(() => expect(screen.queryByTestId('secret-request-sheet')).toBeNull())
      expect(counter.holds()).toBe(0)
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate
    }
  })

  it('leaving the chat with the sheet open lets the screen go, once the sheet is out of the page', async () => {
    const secure: string[] = []
    const counter = privateScreenForTests((on) => secure.push(`${on} ${!!document.querySelector('[data-testid="secret-request-sheet"]')}`))
    const { view } = setup()
    await openSheet()
    fireEvent.change(box(), { target: { value: VALUE } })
    view.unmount()
    expect(secure).toEqual(['true true', 'false false'])
    expect(counter.holds()).toBe(0)
  })

  it('marks the screen secure only while the sheet’s box is shown', async () => {
    const calls: boolean[] = []
    const counter = privateScreenForTests((secure) => calls.push(secure))
    setup()
    await screen.findByTestId('secret-request-card')
    expect(calls).toEqual([])
    await openSheet()
    expect(counter.holds()).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    await waitFor(() => expect(counter.holds()).toBe(0))
    expect(calls).toEqual([true, false])
  })

  it('keeps a card in its own thread and answers with its own thread id', async () => {
    const { sends, sender, session, view } = setup({ list: (threadId) => (threadId === THREAD ? [request()] : [request({ requestId: 'r-b', threadId: 't-2', label: 'GitHub token', name: 'GH_TOKEN' })]) })
    await typeAndSave()
    await screen.findByText('Resend API key saved')
    view.rerender(<Harness session={session} sender={sender} threadId="t-2" />)
    await screen.findByText('GitHub token')
    expect(screen.queryByText('Resend API key saved')).toBeNull()
    expect(sends.map((entry) => entry.threadId)).toEqual([THREAD])
  })
})

describe('secret request reads', () => {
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

    it('stops saying the agent waits once it went on, and keeps the open sheet and what was typed', async () => {
      const computer = live()
      computer.set([request()])
      computer.change(THREAD)
      await openSheet()
      fireEvent.change(box(), { target: { value: VALUE } })
      computer.set([request({ detached: true })])
      computer.change(THREAD)
      await waitFor(() => expect(screen.getByTestId('secret-request-card').textContent).toContain('You can still enter it'))
      expect(screen.getByTestId('secret-request-card').textContent).not.toContain('waiting')
      expect(box().value).toBe(VALUE)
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
