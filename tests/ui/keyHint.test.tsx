// "Looks like a key." under the composer (the desktop's key plan): shown for a key, never blocking Send, remembered
// per chat once sent as is, and Save as secret in a thread through `secrets.keepPasted` without the value ever shown.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia, renderApp } from './helpers'
import { Composer } from '../../src/ui/components/Composer'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { threadKeyChat } from '../../src/ui/lib/keyHint'

const KEY = `sk-${'A'.repeat(48)}`

beforeEach(() => {
  localStorage.clear()
  installMatchMedia()
})
afterEach(() => vi.restoreAllMocks())

function type(text: string, label = 'Message') {
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } })
}

function renderComposer(chat: string, onSend = vi.fn(async () => true as const)) {
  const view = render(<Composer active={false} onSend={onSend} onStop={() => undefined} keyHint={{ chat }} draftKey={`test:${chat}`} />)
  return { onSend, ...view }
}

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
