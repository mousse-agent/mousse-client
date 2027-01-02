// "Looks like a key." under the composer (the desktop's key plan): shown for a key, never blocking Send, remembered
// per chat once sent as is, and Save as secret in a thread or a bot's chat over the phone's real link without the value ever shown.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia, renderApp } from './helpers'
import { Composer, type SendResult } from '../../src/ui/components/Composer'
import { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { threadKeyChat } from '../../src/ui/lib/keyHint'
import { SessionSecretRequests } from '../../src/connection/secretRequests'
import type { EngineClient } from '../../src/net/engine/client'
import { NetError } from '../../src/net/errors'
import { RoutedSessionLink } from '../../src/net/engine/routedSession'
import { FULL } from '../access'

const KEY = `sk-${'A'.repeat(48)}`

beforeEach(() => {
  localStorage.clear()
  installMatchMedia()
})
afterEach(() => vi.restoreAllMocks())

function type(text: string, label = 'Message') {
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } })
}

function renderComposer(chat: string, onSend = vi.fn<() => Promise<SendResult>>(async () => true)) {
  const view = render(<Composer active={false} onSend={onSend} onStop={() => undefined} keyHint={{ chat }} draftKey={`test:${chat}`} />)
  return { onSend, ...view }
}

type Call = { method: string; params: Record<string, unknown>; idem?: string }

/**
 * The app over the phone's real link to a computer that answers as the desktop does: `net.info` lists
 * `secrets.keepPasted` for the older link, but over this one it only takes `routed.secrets.share`, and answers a
 * repeat of a request with its first share. `answer` stands in for the first answers.
 */
function renderOverRealLink(route: { name: 'thread'; threadId: string } | { name: 'bot'; botId: string }, answer: (share: number) => unknown = () => undefined) {
  const calls: Call[] = []
  const shares = new Map<string, unknown>()
  const rpc = async (method: string, params: Record<string, unknown>, options: { idem?: string } = {}) => {
    calls.push({ method, params, ...(options.idem ? { idem: options.idem } : {}) })
    if (method === 'net.info') return { remote: ['secrets.keepPasted'], routed: { 'secrets.share': 1 } }
    if (method !== 'routed.secrets.share') throw new NetError('forbidden')
    const names = (params.fields as Array<{ name: string }>).map((field) => `${field.name}_2`)
    if (!shares.has(options.idem!)) shares.set(options.idem!, { shareId: `s${shares.size}`, threadId: params.threadId, names, createdAt: '2026-12-25T10:00:00.000Z', state: 'saved' })
    return answer(calls.filter((call) => call.method === method).length) ?? { ok: true, result: { share: shares.get(options.idem!) } }
  }
  const link = new RoutedSessionLink({ state: () => 'open', onClosed: () => undefined, rpc } as unknown as EngineClient, FULL)
  const open = FakeMousseConnection.prototype.openComputer
  vi.spyOn(FakeMousseConnection.prototype, 'openComputer').mockImplementation(async function (this: FakeMousseConnection, nodeId) {
    const session = await open.call(this, nodeId)
    Object.defineProperty(session, 'secretRequests', { value: new SessionSecretRequests((method, params, options) => link.rpc(method, params, options), (id, method) => link.rpcResult(id, method)) })
    return session
  })
  renderApp({ signedIn: true, routes: [{ name: 'home' }, { nodeId: 'node-studio', ...route }] })
  return { shares, sent: () => calls.filter((call) => /secrets\./.test(call.method)) }
}

async function pressSave() {
  const save = await screen.findByRole('button', { name: 'Save as secret' })
  await act(async () => { fireEvent.click(save) })
}

describe('Save as secret over the phone’s link', () => {
  const AWS_ID = `AKIA${'Q'.repeat(16)}`
  const AWS_SECRET = 'aB3/'.repeat(10)

  it.each([
    ['a key', KEY, 'OPENAI_API_KEY', KEY, 'the secret OPENAI_API_KEY_2'],
    ['an AWS pair, of which only the secret goes', `${AWS_ID} ${AWS_SECRET}`, 'AWS_SECRET_ACCESS_KEY', AWS_SECRET, `${AWS_ID} the secret AWS_SECRET_ACCESS_KEY_2`],
  ])('shares %s with the thread for a day, and the draft names it as the computer does', async (_, pasted, name, value, words) => {
    const { sent } = renderOverRealLink({ name: 'thread', threadId: 't-voices' })
    await screen.findByLabelText('Message')
    type(`use ${pasted} now`)
    await pressSave()
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(`use ${words} now`))
    expect(sent()).toEqual([{ method: 'routed.secrets.share', params: { threadId: 't-voices', fields: [{ name }], values: [value], expiry: '1d' }, idem: expect.stringMatching(/^rpc_/) }])
  })

  it('asks under the same request when the answer was lost, so the key is kept once', async () => {
    const { sent, shares } = renderOverRealLink({ name: 'thread', threadId: 't-voices' }, (share) => { if (share === 1) throw new NetError('outcome_uncertain') })
    await screen.findByLabelText('Message')
    type(KEY)
    await pressSave()
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('the secret OPENAI_API_KEY_2'), { timeout: 3000 })
    expect(sent()).toHaveLength(2)
    expect(shares.size).toBe(1)
  })

  it('never shows a refusal that repeats the key, and leaves the draft', async () => {
    renderOverRealLink({ name: 'thread', threadId: 't-voices' }, () => ({ ok: false, error: { code: 'invalid_params', message: `Not ${KEY}` } }))
    await screen.findByLabelText('Message')
    type(KEY)
    await pressSave()
    await waitFor(() => expect(screen.getByTestId('key-hint')).toHaveTextContent('The secret could not be saved. Nothing was stored.'))
    expect(screen.getByLabelText('Message')).toHaveValue(KEY)
  })

  it('shares a key pasted in a bot’s chat with the bot', async () => {
    const share = vi.spyOn(FakeBots.prototype, 'shareSecrets')
    const { sent } = renderOverRealLink({ name: 'bot', botId: 'bot-inbox' })
    const box = await screen.findByPlaceholderText(/^Message /)
    fireEvent.change(box, { target: { value: `use ${KEY}` } })
    await pressSave()
    await waitFor(() => expect(box).toHaveValue('use the secret OPENAI_API_KEY'))
    expect(share).toHaveBeenCalledWith('bot-inbox', { fields: [{ name: 'OPENAI_API_KEY', value: KEY }], expiry: '1d', singleUse: false }, expect.stringMatching(/^rpc_/))
    expect(sent()).toEqual([])
  })
})

describe('key hint', () => {
  it('shows for a key and not for prose, a UUID or a hash', () => {
    renderComposer('node-a:thread:t1')
    for (const text of ['Please check the release', '4fad019e-422c-4a1b-8f54-284951a51f37', 'a'.repeat(40)]) {
      type(text)
      expect(screen.queryByTestId('key-hint')).toBeNull()
    }
    type(`use ${KEY} please`)
    const hint = screen.getByTestId('key-hint')
    expect(hint).toHaveTextContent('Looks like a key.')
    // Without Save as secret on offer, Send as is is the only choice.
    expect(within(hint).getByRole('button', { name: 'Send as is' })).toBeInTheDocument()
    expect(within(hint).queryByRole('button', { name: 'Save as secret' })).toBeNull()
  })

  it('never blocks Send: the text goes unchanged and Send as is is remembered for that chat only', async () => {
    const { onSend, unmount } = renderComposer('node-a:thread:t1')
    type(`use ${KEY}`)
    expect(screen.getByTestId('key-hint')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
    expect(onSend).toHaveBeenCalledWith(`use ${KEY}`, expect.anything())
    type(`again ${KEY}`)
    expect(screen.queryByTestId('key-hint')).toBeNull()
    unmount()

    // Opened again, the same chat stays quiet; another chat still gets the hint.
    const again = renderComposer('node-a:thread:t1')
    type(KEY)
    expect(screen.queryByTestId('key-hint')).toBeNull()
    again.unmount()
    const other = renderComposer('node-a:thread:t2')
    type(KEY)
    expect(screen.getByTestId('key-hint')).toBeInTheDocument()
    // Send as is sends the message as it is, as on the desktop.
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send as is' })) })
    expect(screen.queryByTestId('key-hint')).toBeNull()
    expect(screen.getByLabelText('Message')).toHaveValue('')
    expect(other.onSend).toHaveBeenCalledWith(KEY, expect.anything())
  })

  it('warns again while the message did not go: nothing was sent as is yet', async () => {
    const onSend = vi.fn<() => Promise<SendResult>>(async () => false)
    renderComposer('node-a:thread:t1', onSend)
    for (const button of ['Send as is', 'Send']) {
      type(KEY)
      fireEvent.click(screen.getByRole('button', { name: button }))
      expect(screen.getByLabelText('Message')).toHaveValue('')
      await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(KEY))
      expect(screen.getByTestId('key-hint')).toBeInTheDocument()
    }
    expect(onSend).toHaveBeenCalledTimes(2)
    onSend.mockResolvedValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Send as is' }))
    type(KEY)
    await waitFor(() => expect(screen.queryByTestId('key-hint')).toBeNull())
  })

  it('waits for the answer of a message with a file too', async () => {
    let answer!: (result: SendResult) => void
    const onSend = vi.fn(() => new Promise<SendResult>((resolve) => { answer = resolve }))
    render(<Composer active={false} onSend={onSend} onStop={() => undefined} keyHint={{ chat: 'node-a:thread:t1' }} draftKey="test:files" threadFiles={{ support: { videos: true, maxFileBytes: 1e6, maxFiles: 5 } as never }} />)
    const attach = async () => act(async () => { fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' })] } }) })
    const sendIt = () => fireEvent.click(screen.getByRole('button', { name: 'Send as is' }))
    await attach()
    type(KEY)
    sendIt()
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce())
    await act(async () => answer(false))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(KEY))
    expect(screen.getByTestId('key-hint')).toBeInTheDocument()
    sendIt()
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2))
    await act(async () => answer(true))
    type(KEY)
    await waitFor(() => expect(screen.queryByTestId('key-hint')).toBeNull())
  })

  it('has nothing to send as is while nothing can go', () => {
    const onSend = vi.fn(async () => true as const)
    render(<Composer active={false} disabled onSend={onSend} onStop={() => undefined} keyHint={{ chat: 'node-a:thread:t1' }} initialText={KEY} />)
    expect(screen.getByRole('button', { name: 'Send as is' })).toBeDisabled()
  })

  it('saves a key in a thread with one call and one key, and puts "the secret NAME" in its place', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const session = (connection as FakeMousseConnection).lastSession!
    type(`deploy with ${KEY} now`)
    const save = await screen.findByRole('button', { name: 'Save as secret' })
    await act(async () => { fireEvent.click(save) })
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('deploy with the secret OPENAI_API_KEY now'))
    expect([...session.secretRequests.kept.values()]).toEqual([{ threadId: 't-voices', name: 'OPENAI_API_KEY' }])
    expect(screen.queryByTestId('key-hint')).toBeNull()
    expect(document.body.textContent).not.toContain(KEY)
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(localStorage.getItem(`mousse.keyHint.sendAsIs.${threadKeyChat('node-studio', 't-voices')}`)).toBeNull()
  })

  it('shows a refusal calmly in the hint and leaves the draft as it was', async () => {
    const save = vi.fn(async () => ({ ok: false as const, message: `Rejected ${KEY}` }))
    render(<Composer active={false} onSend={async () => true} onStop={() => undefined} keyHint={{ chat: 'n:thread:t', save }} />)
    type(`use ${KEY}`)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as secret' })) })
    expect(save).toHaveBeenCalledWith(KEY, 'OPENAI_API_KEY')
    expect(screen.getByTestId('key-hint')).toHaveTextContent('The secret could not be saved. Nothing was stored.')
    // The draft still holds it; nothing else on screen does.
    expect(screen.getByTestId('key-hint').textContent).not.toContain(KEY)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByLabelText('Message')).toHaveValue(`use ${KEY}`)
  })
})

it('leaves a key edited while it was being saved as it is', async () => {
  let finish: (result: { ok: true; name: string }) => void = () => undefined
  const save = vi.fn(() => new Promise<{ ok: true; name: string }>((resolve) => { finish = resolve }))
  render(<Composer active={false} onSend={async () => true} onStop={() => undefined} keyHint={{ chat: 'n:thread:e', save }} />)
  type(`use ${KEY}`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as secret' })) })
  type(`use ${KEY}x`)
  await act(async () => { finish({ ok: true, name: 'OPENAI_API_KEY' }) })
  expect(screen.getByLabelText('Message')).toHaveValue(`use ${KEY}x`)
})

it('keeps both buttons together in one group after the words, so they wrap as one', () => {
  render(<Composer active={false} onSend={async () => true} onStop={() => undefined} keyHint={{ chat: 'n:thread:w', save: async () => ({ ok: true, name: 'X' }) }} />)
  type(KEY)
  const hint = screen.getByTestId('key-hint')
  const words = within(hint).getByText('Looks like a key.')
  const group = words.nextElementSibling as HTMLElement
  expect(group).toHaveClass('m-composer__key-hint-actions')
  expect([...group.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Save as secret', 'Send as is'])
})

it('replaces the saved key where it now stands, even after another key was typed before it', async () => {
  const OTHER = `ghp_${'F'.repeat(36)}`
  let finish: (result: { ok: true; name: string }) => void = () => undefined
  const save = vi.fn(() => new Promise<{ ok: true; name: string }>((resolve) => { finish = resolve }))
  render(<Composer active={false} onSend={async () => true} onStop={() => undefined} keyHint={{ chat: 'n:thread:m', save }} />)
  type(`use ${KEY}`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as secret' })) })
  type(`${OTHER} and use ${KEY}`)
  await act(async () => { finish({ ok: true, name: 'OPENAI_API_KEY' }) })
  expect(screen.getByLabelText('Message')).toHaveValue(`${OTHER} and use the secret OPENAI_API_KEY`)
})

it('leaves a key typed against at its front while it was being saved as it is', async () => {
  let finish: (result: { ok: true; name: string }) => void = () => undefined
  const save = vi.fn(() => new Promise<{ ok: true; name: string }>((resolve) => { finish = resolve }))
  render(<Composer active={false} onSend={async () => true} onStop={() => undefined} keyHint={{ chat: 'n:thread:f', save }} />)
  type(`use ${KEY}`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as secret' })) })
  type(`use X${KEY}`)
  await act(async () => { finish({ ok: true, name: 'OPENAI_API_KEY' }) })
  expect(screen.getByLabelText('Message')).toHaveValue(`use X${KEY}`)
})

it('still replaces the saved key when words were added around it while it was being saved', async () => {
  let finish: (result: { ok: true; name: string }) => void = () => undefined
  const save = vi.fn(() => new Promise<{ ok: true; name: string }>((resolve) => { finish = resolve }))
  render(<Composer active={false} onSend={async () => true} onStop={() => undefined} keyHint={{ chat: 'n:thread:p', save }} />)
  type(`use ${KEY}`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as secret' })) })
  type(`use ${KEY} please`)
  await act(async () => { finish({ ok: true, name: 'OPENAI_API_KEY' }) })
  expect(screen.getByLabelText('Message')).toHaveValue('use the secret OPENAI_API_KEY please')
})
