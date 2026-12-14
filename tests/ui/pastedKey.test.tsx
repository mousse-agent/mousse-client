// A pasted key or token is never changed: not in the box, a saved draft, the send, the sent bubble or its Copy.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { escapeKeyRuns, PersonMarkdown } from '../../src/ui/timeline/PersonText'

const unit = `sk-live_9xA--b...c"d'e+f/g=h~i*j_k`
const KEY = unit.repeat(Math.ceil(200 / unit.length))
const JWT = `${'a'.repeat(100)}.${'b'.repeat(99)}.${'c'.repeat(99)}`
const KEYS = [KEY, JWT, `a\\*b&amp;[x](y)${'z_'.repeat(12)}`]

beforeEach(() => installMatchMedia())
afterEach(() => cleanup())

const threadRoutes = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }]
const botRoutes = [{ name: 'home' as const }, { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }]

/** Pastes `text` into the box as a browser does: the paste event, then the new value. */
function paste(box: HTMLTextAreaElement, text: string) {
  const data = { files: [] as File[], items: [], types: ['text/plain'], getData: () => text }
  const kept = fireEvent.paste(box, { clipboardData: data })
  expect(kept).toBe(true)
  fireEvent.change(box, { target: { value: text } })
}

async function openThread() {
  const app = renderApp({ signedIn: true, routes: threadRoutes })
  const box = await screen.findByLabelText('Message') as HTMLTextAreaElement
  await screen.findByRole('button', { name: /^Thread settings: / })
  return { ...app, box, session: () => (app.connection as FakeMousseConnection).lastSession! }
}

async function openBot() {
  const app = renderApp({ signedIn: true, routes: botRoutes })
  const box = await screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5000 }) as HTMLTextAreaElement
  return { ...app, box, session: () => (app.connection as FakeMousseConnection).lastSession! }
}

describe('a pasted key', () => {
  it('goes to a thread exactly as pasted', async () => {
    const { box, session } = await openThread()
    paste(box, KEY)
    expect(box.value).toBe(KEY)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.at(-1)?.text).toBe(KEY))
  })

  it('goes to a bot exactly as pasted, and its bubble shows it exactly', async () => {
    const { box, session, container } = await openBot()
    paste(box, KEY)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().bots.sent.at(-1)?.text).toBe(KEY))
    await waitFor(() => expect([...container.querySelectorAll('.bot-you-bubble')].map((node) => node.textContent)).toContain(KEY))
  })

  it('stays the same through a saved draft and back', async () => {
    const first = await openThread()
    paste(first.box, JWT)
    first.unmount()
    const { box, session } = await openThread()
    expect(box.value).toBe(JWT)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.at(-1)?.text).toBe(JWT))
  })

  it.each(KEYS)('shows in the sent bubble and copies exactly: %s', async (key) => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const item: ChatItem = { id: 'u1', role: 'user', kind: 'message', text: key, createdAt: Date.now(), status: 'done' }
    const display: ThreadDisplayState = { questions: [] }
    const { container } = render(<Timeline items={[item]} display={display} active={false} />)
    const text = container.querySelector('[data-role="user"] .m-tl-user__text')!
    expect(text.textContent).toBe(key)
    expect(text.querySelector('em, strong, del, a')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(key))
  })

  it('leaves prose styling, code and links alone', () => {
    expect(escapeKeyRuns('some *words* and **bold** here')).toBe('some *words* and **bold** here')
    expect(escapeKeyRuns('`a_b_c_d_e_f_g_h_i_j_k`')).toBe('`a_b_c_d_e_f_g_h_i_j_k`')
    expect(escapeKeyRuns('```\nx_y_z_x_y_z_x_y_z_x_y_z\n```')).toBe('```\nx_y_z_x_y_z_x_y_z_x_y_z\n```')
    expect(escapeKeyRuns('https://example.com/a_b_c_d_e_f')).toBe('https://example.com/a_b_c_d_e_f')
    expect(escapeKeyRuns('**a-very-important-word**')).toBe('**a-very-important-word**')
  })

  it.each(['abc\\defghijklmnopqrstuv', 'C:\\Users\\name\\project\\file.txt', 'xx\\/yyyyyyyyyyyyyyyyyyyyyy'])('keeps a backslash before a letter or a slash as one: %s', (typed) => {
    const { container } = render(<PersonMarkdown text={typed} />)
    expect(container.textContent).toBe(typed)
  })

  it('keeps a Markdown link with no :// a link', () => {
    const { container } = render(<PersonMarkdown text="see [email](mailto:some_long_address@example.com) ok" />)
    const link = container.querySelector('a')
    expect(link?.textContent).toBe('email')
    expect(link?.getAttribute('href')).toBe('mailto:some_long_address@example.com')
  })

  it('keeps a link-shaped part inside a key as part of the key, and a link wrapped in emphasis a link', () => {
    const key = 'prefix_prefix_prefix_[x](y)_suffix'
    const { container } = render(<PersonMarkdown text={key} />)
    expect(container.textContent).toBe(key)
    expect(container.querySelector('a')).toBeNull()
    const wrapped = render(<PersonMarkdown text="see *[docs](mailto:some_long_address@example.com)* ok" />)
    expect(wrapped.container.querySelector('a')?.getAttribute('href')).toBe('mailto:some_long_address@example.com')
    const struck = render(<PersonMarkdown text="see ~~**[docs](mailto:some_long_address@example.com)**~~ ok" />)
    expect(struck.container.querySelector('a')?.getAttribute('href')).toBe('mailto:some_long_address@example.com')
  })

  it('reads a four-backtick block with a three-backtick line in it as one code block, untouched', () => {
    const typed = '````\n```\nab_cd_ef_gh_ij_kl_mn_op\n````'
    expect(escapeKeyRuns(typed)).toBe(typed)
    const { container } = render(<PersonMarkdown text={typed} />)
    expect(container.querySelector('pre')?.textContent).toContain('```\nab_cd_ef_gh_ij_kl_mn_op')
  })
})
