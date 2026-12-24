// `/secform` for a bot from the phone (#81): the command, the calls (each marked `window: 'person'`), the chips with
// Revoke, and that a typed value is never logged, saved, shown after sending or put into an error.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Capacitor } from '@capacitor/core'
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
import {
  SECRET_SHARE_TOO_LARGE,
  SECRETS_NOT_SHARED,
  SecretShareUncertainError,
  secretShareFits,
  withoutValues,
  type BotSecretShare,
  type SecretShareView,
} from '../../src/connection/botSecrets'
import { NetError } from '../../src/net/errors'
import { LiveViews } from '../../src/connection/liveViews'
import { fakeFollow, refreshChats } from '../../src/ui/dev/fakeFollow'
import { BotSecretsSection } from '../../src/ui/bots/BotSecretsSection'
import { privateScreenForTests } from '../../src/ui/lib/privateScreen'
import { botChatCache } from '../../src/connection/botChatCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { SecretAnswerSender, type SecretAnswer } from '../../src/connection/secretRequests'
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
    ...fakeFollow,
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
    setSchedulePaused: vi.fn(async () => detail()),
    restoreReminder: vi.fn(async () => detail()),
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
      { id: expect.stringMatching(/^rpc_/), idem: expect.stringMatching(/^rpc_/), replay: false },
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
    const echoed = await refusing(new NetError('too_large', `Refused ${VALUE}`)).shareSecrets('bot-1', share).catch((error: unknown) => error)
    expect(echoed).toBeInstanceOf(Error)
    expect((echoed as Error).message).toBe(SECRETS_NOT_SHARED)
    expect(JSON.stringify(echoed) + String((echoed as Error).stack)).not.toContain(VALUE)
    // A failure that is no refusal says only that it may have been kept.
    const lost = await refusing(new Error(`Lost ${VALUE}`)).shareSecrets('bot-1', share).catch((error: unknown) => error)
    expect(lost).toBeInstanceOf(SecretShareUncertainError)
    expect(String((lost as Error).message) + String((lost as Error).stack)).not.toContain(VALUE)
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
    }, expect.any(String))
    // The chat brings the line the computer posted and shows it as the chip: names only, with Revoke.
    await act(refreshChats)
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
    // Refused: nothing was kept, and nothing typed stays on screen. The names stay, to type the values again.
    for (const box of form.querySelectorAll<HTMLInputElement>('input[data-private]')) expect(box.value).toBe('')
    expect(within(form).getAllByLabelText('Name').map((box) => (box as HTMLInputElement).value)).toEqual(['API_KEY', 'PASSWORD'])
    expect(within(form).queryByRole('button', { name: 'Send again' })).toBeNull()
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

/** Opens `/secform` with one TOKEN field in Pip's chat and types `value` into it; answers the form. */
async function openTokenForm(value = VALUE): Promise<HTMLElement> {
  await screen.findByText('Hello')
  sendInComposer('/secform for token')
  const form = await screen.findByTestId('secform-card')
  fireEvent.change(within(form).getByLabelText('Token'), { target: { value } })
  return form
}

/** Every value box of the form, and whether any shows or holds what was typed. */
const boxesOf = (form: HTMLElement) => [...form.querySelectorAll<HTMLInputElement>('input[data-private]')]

/** The page leaves the screen, as when the phone goes to the home screen or the app switcher. */
function hidePage(): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
}

describe('/secform sends once, and leaves nothing to read', () => {
  it('empties and masks the boxes as soon as Save securely is pressed, while the send stalls', async () => {
    const shareSecrets = vi.fn(() => new Promise<SecretShareView>(() => undefined))
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Show the secret' }))
    expect(boxesOf(form)[0]!.type).toBe('text')
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    expect(shareSecrets).toHaveBeenCalledWith('bot-1', { fields: [{ name: 'TOKEN', label: 'Token', value: VALUE }], expiry: '1d', singleUse: false }, expect.any(String))
    const [box] = boxesOf(form)
    expect(box!.value).toBe('')
    expect(box!.type).toBe('password')
    expect(box).toBeDisabled()
    expect(document.body.innerHTML).not.toContain(VALUE)
  })

  it('hides the app from screenshots and the app switcher while the form is open', async () => {
    const secure = vi.fn()
    const screenHolds = privateScreenForTests(secure)
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets: vi.fn(), secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    expect(secure).toHaveBeenLastCalledWith(true)
    expect(screenHolds.holds()).toBe(1)
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(secure).toHaveBeenLastCalledWith(false)
    expect(screenHolds.holds()).toBe(0)
  })

  it('empties the form when the app leaves the screen', async () => {
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets: vi.fn(), secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Show the secret' }))
    hidePage()
    expect(boxesOf(form)[0]!.value).toBe('')
    expect(boxesOf(form)[0]!.type).toBe('password')
    expect(within(form).getByRole('alert')).toHaveTextContent('Cleared when you left Mousse. Type the secrets again.')
    expect(document.body.innerHTML).not.toContain(VALUE)
  })

  it('sends a submission again with the same request id after a lost answer, and shares it once', async () => {
    const ids: string[] = []
    const sent: BotSecretShare[] = []
    const shareSecrets = vi.fn(async (_botId: string, share: BotSecretShare, requestId?: string): Promise<SecretShareView> => {
      ids.push(requestId!)
      sent.push(share)
      if (ids.length === 1) throw new SecretShareUncertainError()
      return { ...SHARE, names: ['TOKEN'] }
    })
    // The computer can't account for the first send yet.
    const secretShareResult = vi.fn(async (): Promise<SecretShareView> => { throw new SecretShareUncertainError() })
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShareResult, secretShares: vi.fn(async () => []) })} computerName="Studio Mac" />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('This may not have reached Studio Mac. Send again: it is shared only once.')
    expect(secretShareResult).toHaveBeenCalledWith(ids[0])
    expect(boxesOf(form)[0]!.value).toBe('')
    expect(document.body.innerHTML).not.toContain(VALUE)

    fireEvent.click(within(form).getByRole('button', { name: 'Send again' }))
    await waitFor(() => expect(screen.queryByTestId('secform-card')).toBeNull())
    expect(ids).toHaveLength(2)
    expect(ids[1]).toBe(ids[0])
    expect(ids[0]).toMatch(/^rpc_/)
    expect(sent[1]).toEqual(sent[0])
    expect(sent[1]!.fields[0]!.value).toBe(VALUE)
  })

  it('asks for a lost answer by its request id, never by names, and sends nothing again', async () => {
    let id: string | undefined
    const shareSecrets = vi.fn(async (_botId: string, _share: BotSecretShare, requestId?: string): Promise<SecretShareView> => {
      id = requestId
      throw new SecretShareUncertainError()
    })
    const secretShareResult = vi.fn(async (requestId: string): Promise<SecretShareView> => {
      if (requestId !== id) throw new SecretShareUncertainError()
      return { ...SHARE, shareId: 'sh-9', names: ['TOKEN_2'] }
    })
    // An older TOKEN share in the list is never taken for this one.
    const secretShares = vi.fn(async () => [{ ...SHARE, shareId: 'sh-old', names: ['TOKEN'], createdAt: new Date().toISOString() }])
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShareResult, secretShares })} />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    await waitFor(() => expect(screen.queryByTestId('secform-card')).toBeNull())
    expect(shareSecrets).toHaveBeenCalledTimes(1)
    expect(secretShareResult).toHaveBeenCalledWith(id)
    expect(secretShares).not.toHaveBeenCalled()
  })

  it('keeps a lost answer uncertain while the computer cannot account for it, whatever the list holds', async () => {
    const shareSecrets = vi.fn(async (): Promise<SecretShareView> => { throw new SecretShareUncertainError() })
    const secretShareResult = vi.fn(async (): Promise<SecretShareView> => { throw new SecretShareUncertainError() })
    const secretShares = vi.fn(async () => [{ ...SHARE, shareId: 'sh-old', names: ['TOKEN'], createdAt: new Date().toISOString() }])
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShareResult, secretShares })} computerName="Studio Mac" />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    await within(form).findByRole('button', { name: 'Send again' })
    hidePage()
    fireEvent.click(within(form).getByRole('button', { name: 'Check again' }))
    expect(await within(form).findByText("Studio Mac can't tell yet whether it was shared. Check again in a moment.")).toBeInTheDocument()
    expect(screen.getByTestId('secform-card')).toBeInTheDocument()
    expect(within(form).getByRole('button', { name: 'Check again' })).toBeInTheDocument()
  })

  it('after a lost answer and leaving the app, asks for its answer before letting the secrets be typed again', async () => {
    let answer: 'refused' | 'kept' = 'refused'
    const shareSecrets = vi.fn(async (): Promise<SecretShareView> => { throw new SecretShareUncertainError() })
    const secretShareResult = vi.fn(async (): Promise<SecretShareView> => {
      if (answer === 'kept') return { ...SHARE, shareId: 'sh-5', names: ['TOKEN'] }
      throw new Error('The computer didn’t accept this request.')
    })
    // The first lookup, right after the lost answer, can't say yet.
    secretShareResult.mockRejectedValueOnce(new SecretShareUncertainError())
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShareResult, secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    await within(form).findByRole('button', { name: 'Send again' })
    // Leaving the app drops what a Send again would send: only its answer can say what happened now.
    hidePage()
    expect(within(form).queryByRole('button', { name: 'Send again' })).toBeNull()
    fireEvent.click(within(form).getByRole('button', { name: 'Check again' }))
    expect(await within(form).findByRole('alert')).toHaveTextContent('It was not shared. Type the secrets again.')
    expect(boxesOf(form)[0]).toBeEnabled()
    expect(shareSecrets).toHaveBeenCalledTimes(1)

    // Typed again (a new submission) and lost again; this time the computer kept it.
    secretShareResult.mockRejectedValueOnce(new SecretShareUncertainError())
    fireEvent.change(within(form).getByLabelText('Token'), { target: { value: VALUE } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    await within(form).findByRole('button', { name: 'Send again' })
    hidePage()
    answer = 'kept'
    fireEvent.click(within(form).getByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(screen.queryByTestId('secform-card')).toBeNull())
    expect(shareSecrets).toHaveBeenCalledTimes(2)
    // Each submission its own id; each lookup by the id of the submission it checks.
    const [first, second] = shareSecrets.mock.calls.map((call) => (call as unknown as [string, BotSecretShare, string])[2])
    expect(first).not.toBe(second)
    expect(secretShareResult.mock.calls.map((call) => (call as unknown as [string])[0])).toEqual([first, first, second, second])
    expect(document.body.innerHTML).not.toContain(VALUE)
  })

  it('sends a share as one request that never goes out again by itself, and asks for its answer by that id', async () => {
    const options: Array<{ id?: string; idem?: string; replay?: boolean } | undefined> = []
    let fail: unknown
    const request = vi.fn(async (_method: string, _params: Record<string, unknown>, given?: { id?: string; idem?: string; replay?: boolean }): Promise<unknown> => {
      options.push(given)
      if (fail) throw fail
      return { share: SHARE }
    })
    let answer: unknown = { share: SHARE }
    const results = vi.fn(async (): Promise<unknown> => {
      if (answer instanceof Error) throw answer
      return answer
    })
    const api = new SessionBots(request, undefined, undefined, results)
    const share: BotSecretShare = { fields: [{ name: 'TOKEN', value: VALUE }], expiry: '1d', singleUse: false }
    await api.shareSecrets('bot-1', share, 'rpc_one')
    await api.shareSecrets('bot-1', share, 'rpc_one')
    expect(options).toEqual([{ id: 'rpc_one', idem: 'rpc_one', replay: false }, { id: 'rpc_one', idem: 'rpc_one', replay: false }])
    // Without one, each call gets its own.
    await api.shareSecrets('bot-1', share)
    expect(options[2]!.id).toMatch(/^rpc_/)
    expect(options[2]!.id).not.toBe('rpc_one')

    // A stalled link, a lost answer or a computer that can't say: it may have been kept.
    for (const error of [new NetError('deadline_exceeded'), new NetError('peer_offline'), new NetError('outcome_uncertain'), new Error('socket closed')]) {
      fail = error
      await expect(api.shareSecrets('bot-1', share, 'rpc_two')).rejects.toBeInstanceOf(SecretShareUncertainError)
    }
    // An answer that is not a share: it may have been kept too.
    fail = undefined
    request.mockResolvedValueOnce({ nothing: true })
    await expect(api.shareSecrets('bot-1', share, 'rpc_three')).rejects.toBeInstanceOf(SecretShareUncertainError)
    // A refusal says nothing was kept.
    fail = new NetError('bad_request')
    await expect(api.shareSecrets('bot-1', share, 'rpc_four')).rejects.toThrow('The computer didn’t accept this request.')

    // Its answer by id: the share, a refusal, or still uncertain; never its values.
    expect(await api.secretShareResult('rpc_one')).toEqual(SHARE)
    expect(results).toHaveBeenLastCalledWith('rpc_one', 'bots.secrets.share')
    answer = new NetError('outcome_uncertain')
    await expect(api.secretShareResult('rpc_two')).rejects.toBeInstanceOf(SecretShareUncertainError)
    answer = new NetError('forbidden', 'nope', { reason: 'person_only' })
    await expect(api.secretShareResult('rpc_two')).rejects.toThrow('This phone may not do this on the computer.')
    await expect(new SessionBots(request).secretShareResult('rpc_two')).rejects.toBeInstanceOf(SecretShareUncertainError)
  })

  it('refuses a form too large for one request, before sending, without its values', async () => {
    const big = 'x'.repeat(16 * 1024)
    const share: BotSecretShare = { fields: ['A', 'B', 'C', 'D'].map((name) => ({ name, value: big })), expiry: '1d', singleUse: false }
    expect(secretShareFits(share)).toBe(false)
    expect(secretShareFits({ ...share, fields: share.fields.slice(0, 3) })).toBe(true)
    const request = vi.fn(async () => ({ share: SHARE }))
    await expect(new SessionBots(request).shareSecrets('bot-1', share)).rejects.toThrow(SECRET_SHARE_TOO_LARGE)
    expect(request).not.toHaveBeenCalled()

    const shareSecrets = vi.fn()
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })} />)
    await screen.findByText('Hello')
    sendInComposer('/secform for a, b, c, d')
    const form = await screen.findByTestId('secform-card')
    for (const box of boxesOf(form)) fireEvent.change(box, { target: { value: big } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    expect(within(form).getByRole('alert')).toHaveTextContent(SECRET_SHARE_TOO_LARGE)
    expect(within(form).getByRole('alert').textContent).not.toContain('xxxx')
    expect(shareSecrets).not.toHaveBeenCalled()
  })

  it('closes only the form that sent a share, not one opened since', async () => {
    let answer!: (share: SecretShareView) => void
    const shareSecrets = vi.fn(() => new Promise<SecretShareView>((resolve) => (answer = resolve)))
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    sendInComposer('/secform 2')
    await waitFor(() => expect(boxesOf(screen.getByTestId('secform-card'))).toHaveLength(2))
    await act(async () => { answer({ ...SHARE, names: ['TOKEN'] }) })
    expect(screen.getByTestId('secform-card')).toBeInTheDocument()
    expect(boxesOf(screen.getByTestId('secform-card'))).toHaveLength(2)
  })
})

describe('shared secrets on the bot page', () => {
  it('lists what is still kept, with Revoke, when the chat has no line for it (a cleared chat)', async () => {
    const kept: SecretShareView = { ...SHARE, shareId: 'sh-1', names: ['GITHUB_TOKEN'], expiresAt: undefined }
    const ended: SecretShareView = { ...SHARE, shareId: 'sh-2', names: ['OLD'], state: 'revoked' }
    let shares = [kept, ended]
    const secretShares = vi.fn(async () => shares)
    const revokeSecretShare = vi.fn(async () => {
      shares = [{ ...kept, state: 'revoked' as const }, ended]
      return shares[0]!
    })
    const onError = vi.fn()
    // The chat was cleared: no share line, so the chat itself reads nothing.
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [stubMessage()] })), shareSecrets: vi.fn(), secretShares, revokeSecretShare })
    render(<><BotChat bot={stubBot()} bots={bots} /><BotSecretsSection bot={stubBot()} bots={bots} onError={onError} /></>)
    const section = await screen.findByRole('region', { name: 'Secrets' }).catch(() => screen.getByLabelText('Secrets'))
    const row = await within(section).findByTestId('bot-about-secret')
    expect(row).toHaveTextContent('GITHUB_TOKEN')
    expect(row).toHaveTextContent('no expiry')
    expect(within(section).queryByText('OLD')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Revoke GITHUB_TOKEN' }))
    await waitFor(() => expect(within(section).queryByTestId('bot-about-secret')).toBeNull())
    expect(revokeSecretShare).toHaveBeenCalledWith('bot-1', 'sh-1')
    expect(within(section).getByText('None kept. Type /secform in the chat to share one.')).toBeInTheDocument()
    expect(onError).not.toHaveBeenCalled()
  })

  it('tells the chat a share was revoked here, so its chip reads it again', async () => {
    let shares: SecretShareView[] = [SHARE]
    const secretShares = vi.fn(async () => shares)
    const revokeSecretShare = vi.fn(async () => {
      shares = [{ ...SHARE, state: 'revoked' as const }]
      return shares[0]!
    })
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [stubMessage(), shareLine()] })), shareSecrets: vi.fn(), secretShares, revokeSecretShare })
    render(<><BotChat bot={stubBot()} bots={bots} /><BotSecretsSection bot={stubBot()} bots={bots} onError={vi.fn()} /></>)
    expect(await screen.findByTestId('secret-share-chip')).toHaveAttribute('data-state', 'saved')
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke EMAIL, PASSWORD' }))
    await waitFor(() => expect(screen.getByTestId('secret-share-chip')).toHaveAttribute('data-state', 'revoked'))
  })

  it('shows nothing on a computer without secrets for phones', async () => {
    const { container } = render(<BotSecretsSection bot={stubBot()} bots={stubBots()} onError={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
    const unsupported = stubBots({ secretShares: vi.fn(async () => { throw new BotsUnsupportedError() }) })
    const { container: older } = render(<BotSecretsSection bot={stubBot()} bots={unsupported} onError={vi.fn()} />)
    await waitFor(() => expect(older).toBeEmptyDOMElement())
  })
})

describe('/secform while a send is on its way', () => {
  it('leaving the app drops what a Send again would send; a lost answer then offers Check again only', async () => {
    let fail!: () => void
    const shareSecrets = vi.fn(() => new Promise<SecretShareView>((_resolve, reject) => (fail = () => reject(new SecretShareUncertainError()))))
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    hidePage()
    expect(within(form).queryByRole('alert')).toBeNull()
    await act(async () => { fail() })
    expect(await within(form).findByRole('button', { name: 'Check again' })).toBeInTheDocument()
    expect(within(form).queryByRole('button', { name: 'Send again' })).toBeNull()
    expect(within(form).getByRole('alert')).toHaveTextContent('Check again before you type the secrets again.')
  })
})

describe('/secform on iOS, a clock ahead, and late answers', () => {
  it('never offers Show on iOS, which can’t keep a screenshot out', async () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios')
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets: vi.fn(), secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    expect(within(form).queryByRole('button', { name: 'Show the secret' })).toBeNull()
    expect(boxesOf(form)[0]!.type).toBe('password')
  })

  it('offers Revoke for every share the computer still keeps, whatever the phone’s clock says', async () => {
    // The phone's clock is ahead: by it, this share ended an hour ago, but the computer still keeps it.
    const ahead: SecretShareView = { ...SHARE, expiresAt: new Date(Date.now() - 3_600_000).toISOString(), state: 'saved' }
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [stubMessage(), shareLine()] })), shareSecrets: vi.fn(), secretShares: vi.fn(async () => [ahead]), revokeSecretShare: vi.fn(async () => ({ ...ahead, state: 'revoked' as const })) })
    render(<><BotChat bot={stubBot()} bots={bots} /><BotSecretsSection bot={stubBot()} bots={bots} onError={vi.fn()} /></>)
    const chip = await screen.findByTestId('secret-share-chip')
    expect(chip).toHaveAttribute('data-state', 'saved')
    expect(within(chip).getByRole('button', { name: 'Revoke' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Revoke EMAIL, PASSWORD' })).toBeInTheDocument()
  })

  it('a late answer never closes a form opened after the one that sent it, even after a cancel', async () => {
    let answer!: (share: SecretShareView) => void
    const shareSecrets = vi.fn(() => new Promise<SecretShareView>((resolve) => (answer = resolve)))
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })} />)
    const form = await openTokenForm()
    fireEvent.click(within(form).getByRole('button', { name: 'Save securely' }))
    // A second form replaces the first, is cancelled, and a third opens.
    sendInComposer('/secform 2')
    await waitFor(() => expect(boxesOf(screen.getByTestId('secform-card'))).toHaveLength(2))
    fireEvent.click(within(screen.getByTestId('secform-card')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('secform-card')).toBeNull()
    sendInComposer('/secform 3')
    await waitFor(() => expect(boxesOf(screen.getByTestId('secform-card'))).toHaveLength(3))
    await act(async () => { answer({ ...SHARE, names: ['TOKEN'] }) })
    expect(boxesOf(screen.getByTestId('secform-card'))).toHaveLength(3)
  })
})

describe('key hint in a bot chat', () => {
  const KEY = `ghp_${'B'.repeat(36)}`

  it('saves a pasted key through the bot share path and puts "the secret NAME" in its place', async () => {
    const shareSecrets = vi.fn(async (): Promise<SecretShareView> => ({ ...SHARE, shareId: 'sh-key', names: ['GITHUB_TOKEN'] }))
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, offersSecretShare: async () => true, secretShares: vi.fn(async () => []) })} nodeId="node-studio" />)
    await screen.findByText('Hello')
    const box = screen.getByPlaceholderText('Message Pip')
    fireEvent.change(box, { target: { value: `token ${KEY}` } })
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Save as secret' })) })
    expect(shareSecrets).toHaveBeenCalledTimes(1)
    const [botId, share, requestId] = shareSecrets.mock.calls[0] as unknown as [string, BotSecretShare, string]
    expect(botId).toBe('bot-1')
    expect(share.fields).toEqual([{ name: 'GITHUB_TOKEN', value: KEY }])
    expect(requestId).toMatch(/^rpc_/)
    await waitFor(() => expect(box).toHaveValue('token the secret GITHUB_TOKEN'))
    expect(screen.queryByTestId('key-hint')).toBeNull()
  })

  it('offers Send as is only when the computer has no bot secrets', async () => {
    render(<BotChat bot={stubBot()} bots={stubBots()} nodeId="node-studio" />)
    await screen.findByText('Hello')
    fireEvent.change(screen.getByPlaceholderText('Message Pip'), { target: { value: KEY } })
    const hint = screen.getByTestId('key-hint')
    expect(within(hint).queryByRole('button', { name: 'Save as secret' })).toBeNull()
    expect(within(hint).getByRole('button', { name: 'Send as is' })).toBeInTheDocument()
  })
})

describe('key hint in a bot chat, kept by the computer', () => {
  const KEY = `ghp_${'C'.repeat(36)}`

  it('uses secrets.keepPasted with the bot id where the computer offers it, not the bot share', async () => {
    const attempt = vi.fn(async () => ({ ok: true as const, name: 'GITHUB_TOKEN' }))
    const secrets = new SecretAnswerSender({ attempt })
    const shareSecrets = vi.fn(async (): Promise<SecretShareView> => SHARE)
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShares: vi.fn(async () => []) })} nodeId="node-studio" pastedKeys={{ secrets, offered: async () => true }} />)
    await screen.findByText('Hello')
    const box = screen.getByPlaceholderText('Message Pip')
    fireEvent.change(box, { target: { value: `token ${KEY}` } })
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Save as secret' })) })
    await waitFor(() => expect(box).toHaveValue('token the secret GITHUB_TOKEN'))
    expect(attempt).toHaveBeenCalledTimes(1)
    expect((attempt.mock.calls[0] as unknown as [SecretAnswer])[0].choice).toEqual({ kind: 'pasted', value: KEY, keep: 'day', botId: 'bot-1' })
    expect(shareSecrets).not.toHaveBeenCalled()
  })
})

it('asks again for a bot key share whose answer was lost under the same request id', async () => {
  const KEY = `ghp_${'D'.repeat(36)}`
  const shareSecrets = vi.fn(async (): Promise<SecretShareView> => { throw new SecretShareUncertainError() })
  const secretShareResult = vi.fn(async (): Promise<SecretShareView> => { throw new SecretShareUncertainError() })
  render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, secretShareResult, offersSecretShare: async () => true, secretShares: vi.fn(async () => []) })} nodeId="node-studio" />)
  await screen.findByText('Hello')
  fireEvent.change(screen.getByPlaceholderText('Message Pip'), { target: { value: KEY } })
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Save as secret' })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save as secret' })) })
  const ids = (shareSecrets.mock.calls as unknown as Array<[string, BotSecretShare, string]>).map((call) => call[2])
  expect(ids).toHaveLength(2)
  expect(ids[0]).toBe(ids[1])
})

describe('key hint save route in a bot chat', () => {
  const KEY = `ghp_${'E'.repeat(36)}`

  it('asks again when the share probe failed, once the link is back, and Send works meanwhile', async () => {
    const offersSecretShare = vi.fn(async (): Promise<boolean | undefined> => undefined)
    const bots = stubBots({ shareSecrets: vi.fn(async () => SHARE), offersSecretShare, secretShares: vi.fn(async () => []) })
    const { rerender } = render(<BotChat bot={stubBot()} bots={bots} nodeId="node-studio" />)
    await screen.findByText('Hello')
    fireEvent.change(screen.getByPlaceholderText('Message Pip'), { target: { value: KEY } })
    await waitFor(() => expect(offersSecretShare).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Save as secret' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Send' }).at(-1)).toBeEnabled()
    offersSecretShare.mockResolvedValue(true)
    rerender(<BotChat bot={stubBot()} bots={bots} nodeId="node-studio" live={false} />)
    rerender(<BotChat bot={stubBot()} bots={bots} nodeId="node-studio" live />)
    expect(await screen.findByRole('button', { name: 'Save as secret' })).toBeInTheDocument()
  })

  it('takes only a saved share as saved: an ended one leaves the draft as it was', async () => {
    const shareSecrets = vi.fn(async (): Promise<SecretShareView> => ({ ...SHARE, names: ['GITHUB_TOKEN'], state: 'expired' }))
    render(<BotChat bot={stubBot()} bots={stubBots({ shareSecrets, offersSecretShare: async () => true, secretShares: vi.fn(async () => []) })} nodeId="node-studio" />)
    await screen.findByText('Hello')
    const box = screen.getByPlaceholderText('Message Pip')
    fireEvent.change(box, { target: { value: KEY } })
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Save as secret' })) })
    await waitFor(() => expect(screen.getByTestId('key-hint')).toHaveTextContent('That share has already ended.'))
    expect(box).toHaveValue(KEY)
  })

  it('offers Save only when net.info lists bots.secrets.share, with a real SessionBots', async () => {
    const chatWith = (versions: Record<string, number>) => {
      const rpc = vi.fn(async (method: string) => {
        if (method === 'net.info') return { bots: versions }
        return {}
      })
      return new SessionBots(rpc as never, undefined, new LiveViews())
    }
    const without = render(<BotChat bot={stubBot()} bots={chatWith({ 'bots.chat.send': 2 })} nodeId="node-studio" />)
    fireEvent.change(screen.getByPlaceholderText('Message Pip'), { target: { value: KEY } })
    expect(await screen.findByTestId('key-hint')).toBeInTheDocument()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(screen.queryByRole('button', { name: 'Save as secret' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send as is' })).toBeInTheDocument()
    without.unmount()
    render(<BotChat bot={stubBot()} bots={chatWith({ 'bots.chat.send': 2, 'bots.secrets.share': 1 })} nodeId="node-studio" />)
    fireEvent.change(screen.getByPlaceholderText('Message Pip'), { target: { value: KEY } })
    expect(await screen.findByRole('button', { name: 'Save as secret' })).toBeInTheDocument()
  })
})
