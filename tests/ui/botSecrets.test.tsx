// `/secform` for a bot from the phone (#81): the command, the calls (each marked `window: 'person'`), the chips with
// Revoke, and that a typed value is never logged, saved, shown after sending or put into an error.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import {
  BotsNotSharedError,
  BotsUnsupportedError,
  parseBotMessage,
  SessionBots,
  type BotChatMessage,
  type BotDetail,
  type ComputerBots,
  type ListBot,
} from '../../src/connection/bots'
import { SECRETS_NOT_SHARED, withoutValues, type BotSecretShare, type SecretShareView } from '../../src/connection/botSecrets'
import { botChatCache } from '../../src/connection/botChatCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { BotChat } from '../../src/ui/bots/BotChat'
import { chatRows } from '../../src/ui/bots/botChatShape'
import { parseBotCommand } from '../../src/ui/bots/botCommands'
import { parseSecform, secretShareStatus, secretValueProblem, timeLeft } from '../../src/ui/bots/secform'

const VALUE = 'hunter2-very-secret'
const EMAIL = 'me@example.com'

function stubBot(overrides: Partial<ListBot> = {}): ListBot {
  return {
    id: 'bot-1',
    name: 'Pip',
    description: 'Sorts your inbox.',
    look: { kind: 'blob', colour: 'amber', eyes: 'round', accessory: 'none' },
    state: 'idle',
    stateText: '',
    unread: 0,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  }
}

function stubMessage(overrides: Partial<BotChatMessage> = {}): BotChatMessage {
  return { seq: 1, id: 'm1', at: '2026-12-10T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello', chips: [], ...overrides }
}

const detail = (): BotDetail => ({ summary: stubBot(), permissions: [], runs: [], reminders: [] })

function stubBots(overrides: Partial<ComputerBots> = {}): ComputerBots {
  return {
    chat: vi.fn(async () => ({ messages: [stubMessage()] })),
    send: vi.fn(async (_botId, text) => stubMessage({ seq: 99, id: 'sent-1', author: 'owner', text })),
    stop: vi.fn(async () => undefined),
    stopWork: vi.fn(async () => undefined),
    markRead: vi.fn(async () => undefined),
    answer: vi.fn(async () => stubMessage()),
    get: vi.fn(async () => detail()),
    cancelReminder: vi.fn(async () => detail()),
    memory: vi.fn(async () => []),
    forgetMemory: vi.fn(async () => undefined),
    attachment: vi.fn(async () => ({ mimeType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) })),
    removeSchedule: vi.fn(async () => detail()),
    revokePermission: vi.fn(async () => detail()),
    pause: vi.fn(async () => stubBot()),
    resume: vi.fn(async () => stubBot()),
    create: vi.fn(async () => stubBot()),
    ...overrides,
  }
}

const SHARE: SecretShareView = {
  shareId: 'sh-1',
  names: ['EMAIL', 'PASSWORD'],
  createdAt: '2026-12-10T10:00:00.000Z',
  expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000).toISOString(),
  state: 'saved',
}

/** The line the computer posts for a share: the words the bot reads, and the share id the chip shows. */
const shareLine = (shareId = 'sh-1', seq = 2): BotChatMessage => stubMessage({
  seq,
  id: `bm_secform_${shareId}`,
  kind: 'notice',
  systemLine: true,
  secretShare: { shareId },
  text: 'The user shared 2 secrets with you. Names: `EMAIL`, `PASSWORD`.',
})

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

let storage: Storage
beforeEach(() => {
  storage = memoryStorage()
  vi.stubGlobal('localStorage', storage)
  installMatchMedia()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('/secform command', () => {
  it('reads one field, a count, or named fields; plain words show as typed, the rest masked', () => {
    expect(parseBotCommand('/secform')).toEqual({ kind: 'secform', fields: [{ label: '', name: '', masked: true }] })
    expect(parseBotCommand('/secform 3')).toEqual({ kind: 'secform', fields: Array.from({ length: 3 }, () => ({ label: '', name: '', masked: true })) })
    expect(parseBotCommand('/secform for email, password and openrouterkey')).toEqual({
      kind: 'secform',
      fields: [
        { label: 'Email', name: 'EMAIL', masked: false },
        { label: 'Password', name: 'PASSWORD', masked: true },
        { label: 'Openrouter API key', name: 'OPENROUTER_API_KEY', masked: true },
      ],
    })
    expect(parseSecform('/secform 3 fields for github token')).toEqual([
      { label: 'Github token', name: 'GITHUB_TOKEN', masked: true },
      { label: '', name: '', masked: true },
      { label: '', name: '', masked: true },
    ])
    expect(parseSecform('/SECFORM with username & ssh key.')).toEqual([
      { label: 'Username', name: 'USERNAME', masked: false },
      { label: 'Ssh key', name: 'SSH_KEY', masked: true },
    ])
    expect(parseSecform('/secform for token, token')?.map((field) => field.name)).toEqual(['TOKEN', 'TOKEN_2'])
    expect(parseSecform('/secform DB_PASS')).toEqual([{ label: 'DB_PASS', name: 'DB_PASS', masked: true }])
    // At most 20 fields.
    expect(parseSecform('/secform 50')).toHaveLength(20)
    // Another word is no `/secform`.
    expect(parseBotCommand('/secforms')).toEqual({ kind: 'unknown', name: 'secforms' })
    expect(parseSecform('please /secform')).toBeNull()
  })

  it('checks a value in words that never repeat it, and words the chip as the desktop does', () => {
    expect(secretValueProblem('')).toBe('Enter the secret.')
    expect(secretValueProblem('abc')).toBe('A secret is at least 4 characters.')
    expect(secretValueProblem('ab\u0000cd')).toBe('A secret cannot hold a NUL character.')
    expect(secretValueProblem('x'.repeat(16 * 1024 + 1))).toBe('A secret holds at most 16 KB.')
    expect(secretValueProblem(VALUE)).toBeUndefined()
    const now = Date.parse('2026-12-10T10:00:00.000Z')
    expect(secretShareStatus({ state: 'saved', expiresAt: '2026-12-11T10:00:00.000Z' }, now)).toBe('expires in 1 day')
    expect(secretShareStatus({ state: 'saved', singleUse: true }, now)).toBe('no expiry · single use')
    expect(secretShareStatus({ state: 'revoked' }, now)).toBe('revoked')
    expect(timeLeft(40 * 60_000)).toBe('40 minutes')
  })
})

describe('bots.secrets calls', () => {
  it('sends the names and values apart, marked as the person, and reads and revokes shares', async () => {
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'bots.secrets.share') return { share: { ...SHARE, threadId: 'th-1', botId: params.botId } }
      if (method === 'bots.secrets.list') return { shares: [SHARE, { shareId: 'broken' }, { ...SHARE, shareId: 'sh-2', state: 'revoked', singleUse: true }] }
      if (method === 'bots.secrets.revoke') return { share: { ...SHARE, state: 'revoked' } }
      return {}
    })
    const api = new SessionBots(request)
    const share: BotSecretShare = {
      fields: [{ name: 'EMAIL', label: 'Email', value: EMAIL }, { name: 'PASSWORD', value: VALUE }],
      expiry: '7d',
      singleUse: true,
    }
    expect(await api.shareSecrets('bot-1', share)).toEqual(SHARE)
    expect(request).toHaveBeenLastCalledWith(
      'bots.secrets.share',
      { botId: 'bot-1', fields: [{ name: 'EMAIL', label: 'Email' }, { name: 'PASSWORD' }], values: [EMAIL, VALUE], expiry: '7d', singleUse: true, window: 'person' },
      { idem: expect.any(String) },
    )
    await api.shareSecrets('bot-1', { ...share, singleUse: false, expiry: 'never' })
    expect(request.mock.lastCall?.[1]).not.toHaveProperty('singleUse')
    expect(request.mock.lastCall?.[1]).toMatchObject({ expiry: 'never', window: 'person' })

    const shares = await api.secretShares('bot-1')
    expect(request).toHaveBeenLastCalledWith('bots.secrets.list', { botId: 'bot-1', window: 'person' }, undefined)
    expect(shares.map((entry) => [entry.shareId, entry.state, entry.singleUse])).toEqual([['sh-1', 'saved', undefined], ['sh-2', 'revoked', true]])

    expect((await api.revokeSecretShare('bot-1', 'sh-1')).state).toBe('revoked')
    expect(request).toHaveBeenLastCalledWith('bots.secrets.revoke', { botId: 'bot-1', shareId: 'sh-1', window: 'person' }, { idem: expect.any(String) })
  })

  it('marks no other bot call as the person', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'bots.chat.list') return { messages: [] }
      if (method === 'bots.chat.send' || method === 'bots.asks.answer') return { message: stubMessage() }
      return {}
    })
    const api = new SessionBots(request)
    await api.chat('bot-1')
    await api.send('bot-1', 'hi')
    await api.stop('bot-1')
    await api.answer('bot-1', 'ask-1', 'allow')
    await api.markRead('bot-1', 3)
    for (const [method, params] of request.mock.calls as unknown as Array<[string, Record<string, unknown>]>) {
      expect(method.startsWith('bots.secrets.')).toBe(false)
      expect(params).not.toHaveProperty('window')
    }
  })

  it('says a refusal in plain words, and never repeats a value in an error', async () => {
    const refusing = (error: unknown) => new SessionBots(vi.fn(async () => { throw error }))
    const share: BotSecretShare = { fields: [{ name: 'PASSWORD', value: VALUE }], expiry: '1d', singleUse: false }
    await expect(refusing({ code: 'forbidden', reason: 'person_only' }).shareSecrets('bot-1', share)).rejects.toThrow('This phone may not do this on the computer.')
    await expect(refusing({ code: 'forbidden' }).shareSecrets('bot-1', share)).rejects.toBeInstanceOf(BotsUnsupportedError)
    await expect(refusing({ code: 'forbidden', reason: 'bots_off' }).secretShares('bot-1')).rejects.toBeInstanceOf(BotsNotSharedError)
    await expect(refusing({ code: 'conflict' }).revokeSecretShare('bot-1', 'sh-1')).rejects.toThrow('The computer couldn’t do this now.')

    // The computer's own words, should they hold a value, never reach the screen.
    const echoed = await refusing(new Error(`Refused ${VALUE}`)).shareSecrets('bot-1', share).catch((error: unknown) => error)
    expect(echoed).toBeInstanceOf(Error)
    expect((echoed as Error).message).toBe(SECRETS_NOT_SHARED)
    expect(JSON.stringify(echoed) + String((echoed as Error).stack)).not.toContain(VALUE)
    const answered = new SessionBots(vi.fn(async () => ({ ok: false, error: `bad ${VALUE}` })))
    await expect(answered.shareSecrets('bot-1', share)).rejects.toThrow(SECRETS_NOT_SHARED)
    expect(withoutValues(new Error('fine'), [VALUE])).toEqual(new Error('fine'))
  })

  it('reads a share line and shows it as its chip', () => {
    const message = parseBotMessage({ ...shareLine(), secretShare: { shareId: 'sh-1' } })
    expect(message?.secretShare).toEqual({ shareId: 'sh-1' })
    expect(parseBotMessage({ ...shareLine(), secretShare: { shareId: 7 } })?.secretShare).toBeUndefined()
    const rows = chatRows([message!], 'Pip').rows
    expect(rows).toEqual([expect.objectContaining({ kind: 'system', secretShare: 'sh-1' })])
  })
})

/** Types `text` in the bot composer and sends it. */
function sendInComposer(text: string): void {
  fireEvent.change(screen.getByPlaceholderText('Message Pip'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}

/** Every place a value could be kept or logged: the saved chat copy, the phone's storage and the console. */
function everythingKept(backend: ReturnType<typeof memoryThreadCacheBackend>, logs: ReturnType<typeof vi.spyOn>[]): string {
  const stored = Array.from({ length: storage.length }, (_, index) => `${storage.key(index)}=${storage.getItem(storage.key(index)!)}`)
  return [...backend.data.values(), JSON.stringify([...backend.index.values()]), ...stored, JSON.stringify(logs.map((spy) => spy.mock.calls))].join('\n')
}

describe('/secform in a bot chat', () => {
  it('opens the form, shares the values once, shows the chip with Revoke, and keeps no value anywhere', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level))
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    const saved = cache.scope('acct', 'studio')
    let messages: BotChatMessage[] = [stubMessage()]
    let shares: SecretShareView[] = []
    const shareSecrets = vi.fn(async (_botId: string, share: BotSecretShare) => {
      shares = [{ ...SHARE, names: share.fields.map((field) => field.name) }]
      messages = [stubMessage(), shareLine()]
      return shares[0]!
    })
    const revokeSecretShare = vi.fn(async () => ({ ...SHARE, state: 'revoked' as const }))
    const bots = { ...stubBots({ chat: vi.fn(async () => ({ messages })), shareSecrets, secretShares: vi.fn(async () => shares), revokeSecretShare }), saved }
    const { container } = render(<BotChat bot={stubBot()} bots={bots} computerName="Studio Mac" />)
    expect(await screen.findByText('Hello')).toBeInTheDocument()

    sendInComposer('/secform for email, password')
    const form = await screen.findByTestId('secform-card')
    expect(within(form).getByRole('heading', { name: 'Share secrets' })).toBeInTheDocument()
    expect(within(form).getByText('Stored on Studio Mac')).toBeInTheDocument()
    expect(within(form).getByText('Pip only')).toBeInTheDocument()
    // The command never reached the bot.
    expect(bots.send).not.toHaveBeenCalled()
    const email = within(form).getByLabelText('Email') as HTMLInputElement
    const password = within(form).getByLabelText('Password') as HTMLInputElement
    expect(email.type).toBe('text')
    expect(password.type).toBe('password')
    expect(password).toHaveAttribute('autocomplete', 'off')
    fireEvent.change(email, { target: { value: EMAIL } })
    fireEvent.change(password, { target: { value: VALUE } })
    fireEvent.click(within(form).getByRole('button', { name: 'Show the secret' }))
    expect(password.type).toBe('text')
    fireEvent.click(within(form).getByRole('tab', { name: '7 days' }))
    fireEvent.click(within(form).getByRole('switch', { name: 'Single use' }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))

    await waitFor(() => expect(screen.queryByTestId('secform-card')).toBeNull())
    expect(shareSecrets).toHaveBeenCalledTimes(1)
    expect(shareSecrets).toHaveBeenCalledWith('bot-1', {
      fields: [{ name: 'EMAIL', label: 'Email', value: EMAIL }, { name: 'PASSWORD', label: 'Password', value: VALUE }],
      expiry: '7d',
      singleUse: true,
    })
    // The chat reads the line the computer posted and shows it as the chip: names only, with Revoke.
    const chip = await screen.findByTestId('secret-share-chip')
    expect(chip).toHaveTextContent('Shared 2 secrets: EMAIL, PASSWORD')
    expect(chip).toHaveTextContent('expires in 7 days')
    expect(screen.queryByText(/The user shared 2 secrets/)).toBeNull()

    // Nothing on screen holds a value: no box, no words.
    expect(container.querySelectorAll('input[data-private]')).toHaveLength(0)
    expect(document.body.innerHTML).not.toContain(VALUE)
    expect(document.body.innerHTML).not.toContain(EMAIL)

    // The saved chat copy is written, and holds the line's names only; storage and logs hold no value either.
    await waitFor(() => expect(saved.peek('bot-1')?.messages.map((message) => message.id)).toEqual(['m1', 'bm_secform_sh-1']), { timeout: 3000 })
    await cache.settle()
    const kept = everythingKept(backend, logs)
    expect(kept).toContain('bm_secform_sh-1')
    expect(kept).not.toContain(VALUE)
    expect(kept).not.toContain(EMAIL)

    fireEvent.click(within(chip).getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(screen.getByTestId('secret-share-chip')).toHaveAttribute('data-state', 'revoked'))
    expect(revokeSecretShare).toHaveBeenCalledWith('bot-1', 'sh-1')
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull()
  })

  it('clears the values on Cancel and opens blank again', async () => {
    const bots = stubBots({ shareSecrets: vi.fn(), secretShares: vi.fn(async () => []) })
    render(<BotChat bot={stubBot()} bots={bots} />)
    await screen.findByText('Hello')
    sendInComposer('/secform')
    const form = await screen.findByTestId('secform-card')
    expect(within(form).getByRole('heading', { name: 'Share a secret' })).toBeInTheDocument()
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'github token' } })
    fireEvent.blur(within(form).getByLabelText('Name'))
    expect(within(form).getByLabelText('Name')).toHaveValue('GITHUB_TOKEN')
    fireEvent.change(within(form).getByLabelText('GITHUB_TOKEN'), { target: { value: VALUE } })
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('secform-card')).toBeNull()
    expect(document.body.innerHTML).not.toContain(VALUE)
    expect(bots.shareSecrets).not.toHaveBeenCalled()

    sendInComposer('/secform 2')
    const again = await screen.findByTestId('secform-card')
    const boxes = again.querySelectorAll<HTMLInputElement>('input[data-private]')
    expect(boxes).toHaveLength(2)
    for (const box of boxes) expect(box.value).toBe('')
    // Another `/secform` while a form is open opens a fresh one: what was typed in the first is gone.
    fireEvent.change(boxes[0]!, { target: { value: VALUE } })
    sendInComposer('/secform 3')
    await waitFor(() => expect(screen.getByTestId('secform-card').querySelectorAll('input[data-private]')).toHaveLength(3))
    for (const box of screen.getByTestId('secform-card').querySelectorAll<HTMLInputElement>('input[data-private]')) expect(box.value).toBe('')
    // The composer's draft holds the command only, never what was typed into the form.
    expect(JSON.stringify(Object.fromEntries(Array.from({ length: storage.length }, (_, index) => [storage.key(index), storage.getItem(storage.key(index)!)])))).not.toContain(VALUE)
  })

  it('checks names and values before sending, and shows a refusal without the value', async () => {
    const shareSecrets = vi.fn(async (): Promise<SecretShareView> => { throw new Error(`The computer refused ${VALUE}`) })
    const bots = stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })
    render(<BotChat bot={stubBot()} bots={bots} />)
    await screen.findByText('Hello')
    sendInComposer('/secform for api key, password')
    const form = await screen.findByTestId('secform-card')
    // "api key" alone is no service's key: its name is API_KEY.
    fireEvent.change(within(form).getByLabelText('Api key'), { target: { value: 'abc' } })
    fireEvent.change(within(form).getByLabelText('Password'), { target: { value: VALUE } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    expect(within(form).getByRole('alert')).toHaveTextContent('API_KEY: A secret is at least 4 characters.')
    expect(shareSecrets).not.toHaveBeenCalled()

    fireEvent.change(within(form).getByLabelText('Api key'), { target: { value: 'abcd-1234' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    await waitFor(() => expect(within(form).getByRole('alert')).toHaveTextContent(SECRETS_NOT_SHARED))
    expect(shareSecrets).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).not.toContain(VALUE)
    // The form stays open with what was typed, to send again.
    expect(within(form).getByLabelText('Password')).toHaveValue(VALUE)
  })

  it('says to update the computer when it has no /secform for phones', async () => {
    const shareSecrets = vi.fn(async (): Promise<SecretShareView> => { throw new BotsUnsupportedError() })
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })} />)
    await screen.findByText('Hello')
    sendInComposer('/secform')
    const form = await screen.findByTestId('secform-card')
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'TOKEN' } })
    fireEvent.change(within(form).getByLabelText('TOKEN'), { target: { value: VALUE } })
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save securely' })) })
    expect(await within(form).findByRole('alert')).toHaveTextContent('Update Mousse on the computer to share secrets from this phone.')

    // A phone whose computer offers no secrets calls at all says so at once, without a form.
    const { unmount } = render(<BotChat bot={stubBot({ id: 'bot-2', name: 'Juno' })} bots={stubBots()} />)
    fireEvent.change(screen.getByPlaceholderText('Message Juno'), { target: { value: '/secform' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Send' }).at(-1)!)
    expect(await screen.findByText('Update Mousse on the computer to share secrets from this phone.', { selector: '.bot-system-line span' })).toBeInTheDocument()
    unmount()
  })

  it('shows nothing for a share line until its form is read, and reads it once the chat has one', async () => {
    const secretShares = vi.fn(async () => [SHARE])
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [stubMessage(), shareLine()] })), shareSecrets: vi.fn(), secretShares })
    render(<BotChat bot={stubBot()} bots={bots} />)
    expect(await screen.findByTestId('secret-share-chip')).toHaveTextContent('Shared 2 secrets: EMAIL, PASSWORD')
    expect(secretShares).toHaveBeenCalledWith('bot-1')

    // A chat with no share line asks for none.
    const quiet = vi.fn(async () => [])
    render(<BotChat bot={stubBot({ id: 'bot-2', name: 'Juno' })} bots={stubBots({ shareSecrets: vi.fn(), secretShares: quiet })} />)
    await screen.findAllByText('Hello')
    expect(quiet).not.toHaveBeenCalled()
  })
})
