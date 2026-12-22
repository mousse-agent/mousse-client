// A bot's system instructions, command sandbox and file access in About on the phone (issue #81): the calls and their
// `window: 'person'` mark, a change made from a revision another device moved past, a phone at Use, and each setting.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  BOT_CHANGE_UNCONFIRMED,
  BotStaleError,
  BotsFullNeededError,
  BOTS_FULL_NEEDED,
  isUncertainOutcome,
  parseBot,
  parseFileAccessView,
  parseSandboxView,
  parseSystemInstructions,
  SessionBots,
  type BotDetail,
  type ComputerBots,
  type ListBot,
} from '../../src/connection/bots'
import { NetError } from '../../src/net/errors'
import { BotPage } from '../../src/ui/bots/BotPage'
import { BotCards } from '../../src/ui/bots/BotCards'
import { BOT_SANDBOX_CHANGED } from '../../src/ui/bots/botSandbox'
import { SYSTEM_TEXT_CHANGED } from '../../src/ui/bots/BotSystemInstructions'
import { botSandboxReachLines, botSandboxState } from '../../src/ui/bots/botSandbox'
import { installMatchMedia, renderApp } from './helpers'

type Params = Record<string, unknown>
type Call = { method: string; params: Params; idem?: string }
type Answer = unknown | ((params: Record<string, unknown>, calls: Call[]) => unknown)

/** A computer that answers each method from `answers` (a value, or a function of the params), and records every call. */
function computer(answers: Record<string, Answer>) {
  const calls: Call[] = []
  const session = new SessionBots(async (method, params, options) => {
    calls.push({ method, params, ...(options?.idem ? { idem: options.idem } : {}) })
    const answer = answers[method]
    if (answer === undefined) throw new NetError('not_found', 'not_found')
    return typeof answer === 'function' ? (answer as (p: Record<string, unknown>, c: Call[]) => unknown)(params, calls) : answer
  })
  // The page's other reads, answered here: only the settings' calls reach the wire.
  const detail: BotDetail = {
    summary: bot,
    permissions: [{ id: 'p-shell', title: 'run commands', note: '', grantedAt: '2026-12-01T00:00:00.000Z', enabled: true }],
    runs: [],
  }
  const bots = Object.assign(Object.create(session) as SessionBots, {
    get: async () => detail,
    memory: async () => [],
    models: undefined,
    talkUsage: undefined,
  }) as ComputerBots
  return { bots, calls }
}

const bot: ListBot = { id: 'b1', name: 'Juno', description: 'Watches the nightly.', look: { colour: 'purple' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-12-01T00:00:00.000Z' } as ListBot

const conflict = (reason?: string) => new NetError('conflict', 'conflict', reason ? { reason } : undefined)
const fullNeeded = () => new NetError('forbidden', 'forbidden', { reason: 'bots_full_needed' })

/** A sandbox as `bots.sandbox.get` answers it. */
const sandboxView = (overrides: Record<string, unknown> = {}, setting: Record<string, unknown> = {}) => ({
  setting: { sandbox: 'on', network: { kind: 'public' }, servers: 'ask', revision: 4, allowances: [{ id: 'allow-1', access: 'outside', reason: 'start_failed', at: '2026-12-01T00:00:00.000Z' }], ...setting },
  computer: 'Studio Mac',
  provider: 'Claude Code',
  policy: { kind: 'held', revision: 4, network: { kind: 'public' } },
  launches: [],
  reach: { work: { reads: 0, servers: false } },
  servers: { hold: 'inside', forwards: [{ id: 'fwd-1', port: 3000, hostPort: 3000, browser: false, revision: 4 }] },
  ...overrides,
})

const fileView = (revision = 2, folders: Array<{ path: string; access: string; unavailable?: true }> = [{ path: '/Users/sam/Projects', access: 'read' }]) => ({
  computer: 'Studio Mac',
  platform: 'posix',
  setting: { revision, scope: { kind: 'folders', folders: [] } },
  entries: [{ kind: 'files', path: '/Users/sam/bots/files/b1', access: 'readWrite' }, ...folders.map((folder) => ({ kind: 'folder', ...folder }))],
  commandLines: ['Commands use the file access above.'],
})

const instructions = { text: 'You are a personal bot in Mousse.', edited: false, behind: false, maxBytes: 200 }

/** The rows only a person changes or reads (desktop methodTable, `BOT_PERSON_KEY`). */
const PERSON_ROWS = new Set(['bots.systemInstructions.get', 'bots.systemInstructions.set', 'bots.sandbox.set', 'bots.sandbox.install', 'bots.sandbox.forward', 'bots.fileAccess.set'])

const settingsPage = (bots: ComputerBots, overrides: Partial<ListBot> = {}) =>
  render(<BotPage bot={{ ...bot, ...overrides }} bots={bots} tab="settings" live onTab={vi.fn()} onClose={vi.fn()} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} />)

const openSandbox = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^Sandbox: / }))
  return screen.findByRole('dialog', { name: 'Sandbox' })
}

beforeEach(() => installMatchMedia())
afterEach(() => vi.unstubAllGlobals())

describe('a bot’s settings on the phone', () => {
  describe('the calls', () => {
    it('marks only the person-only rows with window: person, with the keys the computer takes', async () => {
      const { bots, calls } = computer({
        'bots.systemInstructions.get': instructions,
        'bots.systemInstructions.set': { ...instructions, edited: true },
        'bots.sandbox.get': sandboxView(),
        'bots.sandbox.set': sandboxView({}, { revision: 5 }),
        'bots.sandbox.install': { command: 'sudo apt-get install socat bubblewrap' },
        'bots.sandbox.forward': sandboxView({}, { revision: 5 }),
        'bots.fileAccess.get': fileView(),
        'bots.fileAccess.set': fileView(3),
      })
      await bots.systemInstructions!('b1')
      await bots.setSystemInstructions!('b1', 'Be brief.')
      await bots.setSystemInstructions!('b1', null)
      await bots.sandbox!('b1')
      await bots.sandbox!('b1', true)
      await bots.setSandbox!('b1', { network: { kind: 'direct' } }, 4)
      await bots.setSandbox!('b1', { sandbox: 'off' })
      await bots.setSandbox!('b1', { servers: 'inside' }, 4)
      await bots.setSandbox!('b1', { removeAllowance: 'allow-1' }, 4)
      expect(await bots.installSandbox!('b1', 'mousse')).toEqual({ command: 'sudo apt-get install socat bubblewrap' })
      await bots.installSandbox!('b1')
      await bots.closeServer!('b1', 'fwd-1', 4)
      await bots.fileAccess!('b1')
      await bots.setFileAccess!('b1', { add: { path: '/Users/sam/Documents', access: 'read' } }, 2)
      await bots.setFileAccess!('b1', { access: { path: '/Users/sam/Projects', access: 'readWrite' } }, 3)
      await bots.setFileAccess!('b1', { remove: 'wholeComputer' }, 4)

      expect(calls.map(({ method, params }) => [method, params])).toEqual([
        ['bots.systemInstructions.get', { botId: 'b1', window: 'person' }],
        ['bots.systemInstructions.set', { botId: 'b1', text: 'Be brief.', window: 'person' }],
        ['bots.systemInstructions.set', { botId: 'b1', text: null, window: 'person' }],
        ['bots.sandbox.get', { botId: 'b1' }],
        ['bots.sandbox.get', { botId: 'b1', recheck: true }],
        ['bots.sandbox.set', { botId: 'b1', window: 'person', network: { kind: 'direct' }, expectedRevision: 4 }],
        ['bots.sandbox.set', { botId: 'b1', window: 'person', sandbox: 'off' }],
        ['bots.sandbox.set', { botId: 'b1', window: 'person', servers: 'inside', expectedRevision: 4 }],
        ['bots.sandbox.set', { botId: 'b1', window: 'person', removeAllowance: 'allow-1', expectedRevision: 4 }],
        ['bots.sandbox.install', { botId: 'b1', window: 'person', entry: 'mousse' }],
        ['bots.sandbox.install', { botId: 'b1', window: 'person' }],
        ['bots.sandbox.forward', { botId: 'b1', window: 'person', change: { close: 'fwd-1' }, expectedRevision: 4 }],
        ['bots.fileAccess.get', { botId: 'b1' }],
        ['bots.fileAccess.set', { botId: 'b1', window: 'person', change: { add: { path: '/Users/sam/Documents', access: 'read' } }, expectedRevision: 2 }],
        ['bots.fileAccess.set', { botId: 'b1', window: 'person', change: { access: { path: '/Users/sam/Projects', access: 'readWrite' } }, expectedRevision: 3 }],
        ['bots.fileAccess.set', { botId: 'b1', window: 'person', change: { remove: 'wholeComputer' }, expectedRevision: 4 }],
      ])
      // The mark is on the person-only rows and nowhere else, and only a change that is kept carries a request id.
      for (const call of calls) expect('window' in call.params).toBe(PERSON_ROWS.has(call.method))
      for (const call of calls) expect(Boolean(call.idem)).toBe(['bots.systemInstructions.set', 'bots.sandbox.set', 'bots.sandbox.forward', 'bots.fileAccess.set'].includes(call.method))
    })

    it('sends the revision a read gave, whatever net.info says, and none after a read that gave none', async () => {
      // The version probe fails: the revision the read gave is still sent, and the save never waits on the probe.
      const newer = computer({
        'net.info': () => { throw new NetError('deadline_exceeded') },
        'bots.systemInstructions.get': { ...instructions, revision: 'r1' },
        'bots.systemInstructions.set': { ...instructions, revision: 'r2' },
      })
      const read = await newer.bots.systemInstructions!('b1')
      expect(read.revision).toBe('r1')
      expect((await newer.bots.setSystemInstructions!('b1', 'Be brief.', read.revision)).revision).toBe('r2')
      await newer.bots.setSystemInstructions!('b1', null, 'r2')
      expect(newer.calls.filter((call) => call.method === 'bots.systemInstructions.set').map((call) => call.params)).toEqual([
        { botId: 'b1', text: 'Be brief.', window: 'person', expectedRevision: 'r1' },
        { botId: 'b1', text: null, window: 'person', expectedRevision: 'r2' },
      ])
      expect(newer.calls.some((call) => call.method === 'net.info')).toBe(false)
      // A computer whose read gives no revision gets none: it would refuse a key it doesn't know.
      const older = computer({ 'bots.systemInstructions.get': instructions, 'bots.systemInstructions.set': instructions })
      const old = await older.bots.systemInstructions!('b1')
      expect(old).not.toHaveProperty('revision')
      await older.bots.setSystemInstructions!('b1', 'Be brief.', old.revision)
      expect(older.calls.find((call) => call.method === 'bots.systemInstructions.set')?.params).toEqual({ botId: 'b1', text: 'Be brief.', window: 'person' })
      // Changed since: refused, and said as stale.
      const stale = computer({ 'bots.systemInstructions.set': () => { throw conflict('stale') }, 'bots.sandbox.install': () => { throw conflict('stale') } })
      await expect(stale.bots.setSystemInstructions!('b1', 'x', 'r1')).rejects.toBeInstanceOf(BotStaleError)
      await expect(stale.bots.installSandbox!('b1')).rejects.toBeInstanceOf(BotStaleError)
      // An answer lost on the way is uncertain; a refusal is not.
      expect(isUncertainOutcome(new NetError('outcome_uncertain'))).toBe(true)
      expect(isUncertainOutcome(new NetError('deadline_exceeded'))).toBe(true)
      expect(isUncertainOutcome(conflict('stale'))).toBe(false)
      expect(isUncertainOutcome(new BotStaleError())).toBe(false)
      expect(parseSystemInstructions({ ...instructions, revision: 'r7' })?.revision).toBe('r7')
    })

    it('tells a phone at Use it needs Full access, and a change from an old revision that it is stale', async () => {
      const use = computer({
        'bots.systemInstructions.get': () => { throw fullNeeded() },
        'bots.sandbox.get': () => { throw fullNeeded() },
        'bots.fileAccess.get': () => { throw fullNeeded() },
      }).bots
      await expect(use.systemInstructions!('b1')).rejects.toBeInstanceOf(BotsFullNeededError)
      await expect(use.sandbox!('b1')).rejects.toThrow(BOTS_FULL_NEEDED)
      await expect(use.fileAccess!('b1')).rejects.toBeInstanceOf(BotsFullNeededError)
      const stale = computer({ 'bots.sandbox.set': () => { throw conflict('stale') }, 'bots.fileAccess.set': () => { throw conflict('stale') } }).bots
      await expect(stale.setSandbox!('b1', { sandbox: 'off' }, 3)).rejects.toBeInstanceOf(BotStaleError)
      await expect(stale.setFileAccess!('b1', { remove: '/x' }, 3)).rejects.toThrow('Changed on another device. This is how it is now.')
      await expect(computer({ 'bots.sandbox.get': { setting: { revision: 4 } } }).bots.sandbox!('b1')).rejects.toThrow('unexpected answer to bots.sandbox.get')
    })
  })

  describe('what the phone reads', () => {
    it('reads a sandbox, its file access and its system instructions, leaving out what it can’t read', () => {
      const view = parseSandboxView(sandboxView({
        runner: { kind: 'unavailable', reason: 'missing_packages', provider: 'Mousse', missing: ['bubblewrap', 'socat'], repair: 'install' },
        entries: { mousse: { kind: 'unavailable', reason: 'missing_packages', provider: 'Mousse', repair: 'install' }, broken: { kind: 'held' } },
        runnerLifetime: 'pid_namespace',
      }))!
      expect(view.setting).toEqual({ sandbox: 'on', network: { kind: 'public' }, servers: 'ask', revision: 4, allowances: [{ id: 'allow-1', access: 'outside', reason: 'start_failed' }] })
      expect(view.runner).toEqual({ kind: 'unavailable', reason: 'missing_packages', provider: 'Mousse', missing: ['bubblewrap', 'socat'], repair: 'install' })
      expect(Object.keys(view.entries!)).toEqual(['mousse'])
      expect(view.servers).toEqual({ hold: 'inside', forwards: [{ id: 'fwd-1', port: 3000, hostPort: 3000, browser: false }] })
      expect(botSandboxState(view)).toEqual({ text: "On · Can't start", warn: true })
      expect(botSandboxReachLines(view).map((line) => [line.label, line.text])).toEqual([
        ['Background commands', "Can't start"], ['Files', 'Its folders only'], ['Network', 'Public web'], ['Local servers', 'Inside only'], ['Stopping', 'Ends all it started'],
      ])
      expect(botSandboxState(parseSandboxView(sandboxView({}, { sandbox: 'off' }))!)).toEqual({ text: 'Off', warn: false })
      expect(parseSandboxView(sandboxView({ policy: { kind: 'unknown' } }))).toBeUndefined()
      expect(parseFileAccessView(fileView(2, [{ path: '/Volumes/Archive', access: 'read', unavailable: true }, { path: '/x', access: 'all' }]))).toEqual({
        computer: 'Studio Mac', revision: 2, wholeComputer: false, platform: 'posix', commandLines: ['Commands use the file access above.'],
        entries: [{ kind: 'files', path: '/Users/sam/bots/files/b1', access: 'readWrite' }, { kind: 'folder', path: '/Volumes/Archive', access: 'read', unavailable: true }],
      })
      expect(parseSystemInstructions(instructions)).toEqual(instructions)
      expect(parseSystemInstructions({ text: 'x' })).toBeUndefined()
      expect(parseBot({ id: 'b', name: 'Juno', systemEdited: 'behind' })?.systemEdited).toBe('behind')
      expect(parseBot({ id: 'b', name: 'Juno', systemEdited: 'yes' })).not.toHaveProperty('systemEdited')
    })
  })

  describe('About on a phone at Full', () => {
    it('edits the system instructions, saves them and resets them to Mousse’s text', async () => {
      let saved: string | null = null
      const { bots, calls } = computer({
        'bots.sandbox.get': sandboxView(),
        'bots.systemInstructions.get': () => ({ ...instructions, ...(saved ? { text: saved, edited: true } : {}) }),
        'bots.systemInstructions.set': (params: Params) => {
          saved = params.text as string | null
          return saved === null ? instructions : { ...instructions, text: saved, edited: true }
        },
      })
      settingsPage(bots, { systemEdited: true })
      const entry = await screen.findByRole('button', { name: /System instructions/ })
      expect(within(entry).getByText('Edited')).toBeInTheDocument()
      fireEvent.click(entry)
      const sheet = await screen.findByRole('dialog', { name: 'System instructions' })
      const field = within(sheet).getByRole('textbox', { name: "Juno's system instructions" })
      expect(field).toHaveValue('You are a personal bot in Mousse.')
      expect(within(sheet).getByText('Changing these can break how the bot works.')).toBeInTheDocument()
      // Unchanged, empty or too long can't be saved.
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled()
      fireEvent.change(field, { target: { value: 'x'.repeat(300) } })
      expect(within(sheet).getByRole('alert')).toHaveTextContent('Too long to save: shorten it.')
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled()
      fireEvent.change(field, { target: { value: 'Be brief.' } })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'System instructions' })).not.toBeInTheDocument())

      fireEvent.click(screen.getByRole('button', { name: /System instructions/ }))
      const again = await screen.findByRole('dialog', { name: 'System instructions' })
      expect(within(again).getByRole('textbox')).toHaveValue('Be brief.')
      fireEvent.click(within(again).getByRole('button', { name: 'Reset to default' }))
      await waitFor(() => expect(within(again).getByRole('textbox')).toHaveValue('You are a personal bot in Mousse.'))
      expect(within(again).getByRole('button', { name: 'Reset to default' })).toBeDisabled()
      expect(calls.filter((call) => call.method === 'bots.systemInstructions.set').map((call) => call.params.text)).toEqual(['Be brief.', null])
      // Its reads gave no revision, so none is sent back.
      for (const call of calls.filter((entry) => entry.method === 'bots.systemInstructions.set')) expect(call.params).not.toHaveProperty('expectedRevision')
    })

    it('keeps the focus in the text box while typing', async () => {
      const { bots } = computer({ 'bots.sandbox.get': sandboxView(), 'bots.systemInstructions.get': instructions })
      settingsPage(bots)
      fireEvent.click(await screen.findByRole('button', { name: /System instructions/ }))
      const sheet = await screen.findByRole('dialog', { name: 'System instructions' })
      const field = within(sheet).getByRole('textbox')
      field.focus()
      for (const text of ['Y', 'Yo', 'You', 'You are']) {
        fireEvent.change(field, { target: { value: text } })
        expect(field).toHaveValue(text)
        expect(document.activeElement).toBe(field)
      }
    })

    it('a save or reset made on text another device changed since keeps the draft and offers the current text', async () => {
      let there = { ...instructions, revision: 'r1' }
      const { bots, calls } = computer({
        // The version probe fails: the revision the read gave is sent all the same.
        'net.info': () => { throw new NetError('deadline_exceeded') },
        'bots.sandbox.get': sandboxView(),
        'bots.systemInstructions.get': () => there,
        'bots.systemInstructions.set': (params: Params) => {
          if (params.expectedRevision !== there.revision) throw conflict('stale')
          there = { ...there, text: params.text as string, edited: true, revision: 'r3' }
          return there
        },
      })
      settingsPage(bots)
      fireEvent.click(await screen.findByRole('button', { name: /System instructions/ }))
      const sheet = await screen.findByRole('dialog', { name: 'System instructions' })
      // Meanwhile the desktop saved an edit of its own.
      there = { ...instructions, text: 'The desktop’s edit.', edited: true, revision: 'r2' }
      fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: 'Mine.' } })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
      expect(await within(sheet).findByText(SYSTEM_TEXT_CHANGED)).toBeInTheDocument()
      // Nothing overwritten: the draft stays, and Save and Reset wait until the current text is seen.
      expect(there.text).toBe('The desktop’s edit.')
      expect(within(sheet).getByRole('textbox')).toHaveValue('Mine.')
      expect(within(sheet).getByRole('button', { name: 'Save' })).toBeDisabled()
      expect(within(sheet).getByRole('button', { name: 'Reset to default' })).toBeDisabled()
      fireEvent.click(within(sheet).getByRole('button', { name: 'See the current text' }))
      await waitFor(() => expect(within(sheet).getByRole('textbox')).toHaveValue('The desktop’s edit.'))
      expect(within(sheet).queryByText(SYSTEM_TEXT_CHANGED)).not.toBeInTheDocument()
      fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: 'The desktop’s edit, and mine.' } })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'System instructions' })).not.toBeInTheDocument())
      expect(calls.filter((call) => call.method === 'bots.systemInstructions.set').map((call) => [call.params.text, call.params.expectedRevision])).toEqual([
        ['Mine.', 'r1'],
        ['The desktop’s edit, and mine.', 'r2'],
      ])
    })

    it('shows the Sandbox under Run commands and changes its switch, network, servers, allowances and opened servers', async () => {
      let revision = 4
      const { bots, calls } = computer({
        'bots.sandbox.get': () => sandboxView({}, { revision }),
        'bots.sandbox.set': (params: Params) => {
          revision += 1
          return sandboxView({}, {
            revision,
            ...(params.sandbox ? { sandbox: params.sandbox } : {}),
            ...(params.network ? { network: params.network } : {}),
            ...(params.servers ? { servers: params.servers } : {}),
            ...(params.removeAllowance ? { allowances: [] } : {}),
          })
        },
        'bots.sandbox.forward': () => sandboxView({ servers: { hold: 'inside', forwards: [] } }, { revision }),
        'bots.fileAccess.get': fileView(),
      })
      settingsPage(bots)
      const row = await screen.findByRole('button', { name: 'Sandbox: On · Public web' })
      // Under Run commands, as on the desktop.
      expect(screen.getAllByTestId('bot-about-permission')[0]!.nextElementSibling).toBe(row)
      const sheet = await openSandbox()
      expect(within(sheet).getByText('On Studio Mac')).toBeInTheDocument()

      fireEvent.click(within(sheet).getByRole('tab', { name: 'Direct' }))
      await waitFor(() => expect(within(sheet).getByRole('tab', { name: 'Direct' })).toHaveAttribute('aria-selected', 'true'))
      fireEvent.click(within(sheet).getByRole('tab', { name: 'Inside only' }))
      await waitFor(() => expect(within(sheet).getByRole('tab', { name: 'Inside only' })).toHaveAttribute('aria-selected', 'true'))
      fireEvent.click(within(sheet).getByRole('button', { name: 'Stop allowing: Outside the sandbox' }))
      await waitFor(() => expect(within(sheet).queryByTestId('bot-sandbox-allowance')).not.toBeInTheDocument())
      fireEvent.click(within(sheet).getByRole('button', { name: 'Close port 3000' }))
      await waitFor(() => expect(within(sheet).queryByTestId('bot-sandbox-forward')).not.toBeInTheDocument())
      fireEvent.click(within(sheet).getByRole('switch', { name: 'Limit commands' }))
      await waitFor(() => expect(within(sheet).getByRole('switch', { name: 'Limit commands' })).toHaveAttribute('aria-checked', 'false'))
      expect(screen.getByRole('button', { name: 'Sandbox: Off' })).toBeInTheDocument()
      // Network applies only with the sandbox on.
      expect(within(sheet).getByRole('tab', { name: 'Blocked' })).toBeDisabled()

      // Each change is sent under the revision shown.
      expect(calls.filter((call) => call.method === 'bots.sandbox.set' || call.method === 'bots.sandbox.forward').map((call) => {
        const { botId: _botId, window: _window, ...rest } = call.params
        return rest
      })).toEqual([
        { network: { kind: 'direct' }, expectedRevision: 4 },
        { servers: 'inside', expectedRevision: 5 },
        { removeAllowance: 'allow-1', expectedRevision: 6 },
        { change: { close: 'fwd-1' }, expectedRevision: 7 },
        { sandbox: 'off', expectedRevision: 7 },
      ])
    })

    it('a change from a revision another device moved past shows what holds there now, with no error', async () => {
      let there = sandboxView({}, { revision: 4 })
      const { bots, calls } = computer({
        'bots.sandbox.get': () => there,
        'bots.sandbox.set': () => { throw conflict('stale') },
        'bots.fileAccess.get': fileView(),
      })
      settingsPage(bots)
      const sheet = await openSandbox()
      // Meanwhile another device chose Blocked.
      there = sandboxView({}, { revision: 5, network: { kind: 'blocked' } })
      fireEvent.click(within(sheet).getByRole('tab', { name: 'Direct' }))
      await waitFor(() => expect(within(sheet).getByRole('tab', { name: 'Blocked' })).toHaveAttribute('aria-selected', 'true'))
      expect(within(sheet).queryByRole('alert')).not.toBeInTheDocument()
      expect(calls.filter((call) => call.method === 'bots.sandbox.set').map((call) => call.params.expectedRevision)).toEqual([4])
      expect(screen.getByRole('button', { name: 'Sandbox: On · Blocked' })).toBeInTheDocument()
    })

    it('lists the bot’s folders and adds, changes and removes them; a stale change says so and shows what holds now', async () => {
      let revision = 2
      let folders: Array<{ path: string; access: string; unavailable?: true }> = [{ path: '/Users/sam/Projects', access: 'read' }, { path: '/Volumes/Archive', access: 'read', unavailable: true }]
      let staleOnce = false
      const { bots, calls } = computer({
        'bots.sandbox.get': sandboxView(),
        'bots.fileAccess.get': () => fileView(revision, folders),
        'bots.fileAccess.set': (params: Params) => {
          if (staleOnce) { staleOnce = false; revision += 1; folders = [...folders, { path: '/elsewhere', access: 'read' }]; throw conflict('stale') }
          const change = params.change as Record<string, Record<string, string> | string>
          if (change.add) folders = [...folders, { path: (change.add as Record<string, string>).path!, access: 'read' }]
          if (change.access) folders = folders.map((folder) => (folder.path === (change.access as Record<string, string>).path ? { ...folder, access: (change.access as Record<string, string>).access! } : folder))
          if (change.remove) folders = folders.filter((folder) => folder.path !== change.remove)
          revision += 1
          return fileView(revision, folders)
        },
        'routed.folders.browse': (params: Params) => ({ ok: true, result: params.path ? { path: params.path, parent: null, folders: [] } : { path: null, parent: null, folders: [{ name: 'Documents', path: '/Users/sam/Documents' }] } }),
      })
      settingsPage(bots)
      const sheet = await openSandbox()
      const files = await within(sheet).findByTestId('bot-file-access')
      const rows = within(files).getAllByTestId('bot-file-access-row')
      expect(rows.map((row) => row.getAttribute('data-kind'))).toEqual(['files', 'folder', 'folder'])
      expect(within(rows[0]!).getByText('Read and write')).toBeInTheDocument()
      expect(within(rows[2]!).getByText('Unavailable')).toBeInTheDocument()

      fireEvent.click(within(within(rows[1]!).getByRole('tablist', { name: '/Users/sam/Projects: access' })).getByRole('tab', { name: 'Read and write' }))
      await waitFor(() => expect(within(within(files).getAllByTestId('bot-file-access-row')[1]!).getByRole('tab', { name: 'Read and write' })).toHaveAttribute('aria-selected', 'true'))
      fireEvent.click(within(files).getByRole('button', { name: 'Remove /Volumes/Archive' }))
      await waitFor(() => expect(within(files).getAllByTestId('bot-file-access-row')).toHaveLength(2))

      // Add folder… picks a folder the computer listed: no path is typed.
      fireEvent.click(within(files).getByRole('button', { name: 'Add folder…' }))
      const picker = await screen.findByRole('dialog', { name: 'Choose a folder on Studio Mac' })
      fireEvent.click(await within(picker).findByRole('button', { name: /Documents/ }))
      await within(picker).findByText('In /Users/sam/Documents')
      fireEvent.click(within(picker).getByRole('button', { name: 'Choose' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Choose a folder on Studio Mac' })).not.toBeInTheDocument())
      expect(within(files).getByText('/Users/sam/Documents')).toBeInTheDocument()

      // Changed on another device meanwhile: one line says so, and what holds there now shows.
      staleOnce = true
      fireEvent.click(within(files).getByRole('button', { name: 'Remove /Users/sam/Documents' }))
      expect(await within(files).findByRole('status')).toHaveTextContent('Changed on another device. This is how it is now.')
      await waitFor(() => expect(within(files).getByText('/elsewhere')).toBeInTheDocument())

      expect(calls.filter((call) => call.method === 'bots.fileAccess.set').map((call) => [call.params.change, call.params.expectedRevision, 'askId' in call.params])).toEqual([
        [{ access: { path: '/Users/sam/Projects', access: 'readWrite' } }, 2, false],
        [{ remove: '/Volumes/Archive' }, 3, false],
        [{ add: { path: '/Users/sam/Documents', access: 'read' } }, 4, false],
        [{ remove: '/Users/sam/Documents' }, 5, false],
      ])
    })

    it('Repair shows the install command to run on the computer and checks again; Turn off this limit turns it off', async () => {
      const missing = { kind: 'unavailable', reason: 'missing_packages', provider: 'Mousse', missing: ['socat'], repair: 'install' }
      let installed = false
      let off = false
      const view = () => sandboxView({ runner: installed ? { kind: 'held', network: { kind: 'public' } } : missing, entries: { mousse: installed ? { kind: 'held', network: { kind: 'public' } } : missing } }, off ? { sandbox: 'off' } : {})
      const { bots, calls } = computer({
        'bots.sandbox.get': (params: Params) => { if (params.recheck) installed = true; return view() },
        'bots.sandbox.install': { command: 'sudo apt-get install socat' },
        'bots.sandbox.set': (params: Params) => { off = params.sandbox === 'off'; return view() },
        'bots.fileAccess.get': fileView(),
      })
      const card = { type: 'sandbox' as const, computer: 'Studio Mac', text: 'Mousse needs socat to start sandboxed commands.', reason: 'missing_packages' as const, repair: 'install' as const, provider: 'Mousse', entry: 'mousse' }
      render(<BotCards cards={[card]} bots={bots} botId="b1" messageId="m1" />)
      const actions = await screen.findByRole('group', { name: 'Command sandbox' })
      expect(within(actions).getAllByRole('button').map((button) => button.textContent)).toEqual(['Repair', 'Turn off this limit'])
      expect(screen.getByText("This bot's work is waiting. Mousse checks again on the next turn.")).toBeInTheDocument()
      fireEvent.click(within(actions).getByRole('button', { name: 'Repair' }))
      expect(await screen.findByText('sudo apt-get install socat')).toBeInTheDocument()
      expect(screen.getByText('Run this in a terminal on Studio Mac, then check again.')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
      expect(await screen.findByText('The sandbox starts now.')).toBeInTheDocument()
      expect(screen.queryByRole('group', { name: 'Command sandbox' })).not.toBeInTheDocument()
      expect(calls.filter((call) => call.method.startsWith('bots.sandbox.')).map((call) => [call.method, call.params])).toEqual([
        ['bots.sandbox.get', { botId: 'b1' }],
        ['bots.sandbox.install', { botId: 'b1', window: 'person', entry: 'mousse' }],
        ['bots.sandbox.get', { botId: 'b1', recheck: true }],
      ])

      // Another card, still waiting, turns it off under the revision it shows.
      installed = false
      const second = computer({ 'bots.sandbox.get': () => view(), 'bots.sandbox.set': (params: Params) => { off = params.sandbox === 'off'; return view() } })
      render(<BotCards cards={[card]} bots={second.bots} botId="b1" messageId="m2" />)
      const waiting = await screen.findByRole('group', { name: 'Command sandbox' })
      fireEvent.click(within(waiting).getByRole('button', { name: 'Turn off this limit' }))
      expect(await screen.findByText('The sandbox is off now. Commands run like your own threads.')).toBeInTheDocument()
      expect(second.calls.find((call) => call.method === 'bots.sandbox.set')?.params).toEqual({ botId: 'b1', window: 'person', sandbox: 'off', expectedRevision: 4 })
    })

    it('Turn off this limit changed on another device meanwhile writes nothing, shows what holds now and asks again', async () => {
      const missing = { kind: 'unavailable', reason: 'start_failed', provider: 'Mousse', repair: 'none' }
      // Another device tightened the network after the card was drawn: revision 5 there.
      let there = sandboxView({ runner: missing, entries: { mousse: missing } }, { revision: 4 })
      const { bots, calls } = computer({
        'bots.sandbox.get': () => there,
        'bots.sandbox.set': (params: Params) => {
          if (params.expectedRevision !== there.setting.revision) throw conflict('stale')
          there = sandboxView({}, { revision: 6, sandbox: params.sandbox })
          return there
        },
      })
      const card = { type: 'sandbox' as const, text: 'x', reason: 'start_failed' as const, repair: 'none' as const, provider: 'Mousse', entry: 'mousse' }
      render(<BotCards cards={[card]} bots={bots} botId="b1" messageId="m1" />)
      const actions = await screen.findByRole('group', { name: 'Command sandbox' })
      there = sandboxView({ runner: missing, entries: { mousse: missing } }, { revision: 5, network: { kind: 'blocked' } })
      fireEvent.click(within(actions).getByRole('button', { name: 'Turn off this limit' }))
      expect(await screen.findByText(BOT_SANDBOX_CHANGED)).toBeInTheDocument()
      // Read again, and nothing written: the card still asks.
      await waitFor(() => expect(calls.filter((call) => call.method === 'bots.sandbox.get')).toHaveLength(2))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      fireEvent.click(within(screen.getByRole('group', { name: 'Command sandbox' })).getByRole('button', { name: 'Turn off this limit' }))
      expect(await screen.findByText('The sandbox is off now. Commands run like your own threads.')).toBeInTheDocument()
      expect(calls.filter((call) => call.method === 'bots.sandbox.set').map((call) => call.params.expectedRevision)).toEqual([4, 5])
    })

    it('a change the computer didn’t confirm reads the setting again, so the next one goes under its revision there', async () => {
      let revision = 4
      let failNext = true
      const { bots, calls } = computer({
        'bots.sandbox.get': () => sandboxView({}, { revision }),
        'bots.sandbox.set': (params: Params) => {
          // An older computer fails a stale change inside it: the phone isn't told which.
          if (failNext) { failNext = false; revision = 5; throw new NetError('outcome_uncertain') }
          if (params.expectedRevision !== revision) throw conflict('stale')
          revision += 1
          return sandboxView({}, { revision, network: params.network })
        },
        'bots.fileAccess.get': () => fileView(revision),
        'bots.fileAccess.set': (params: Params) => {
          if (params.expectedRevision !== revision) { revision += 1; throw new NetError('outcome_uncertain') }
          revision += 1
          return fileView(revision, [])
        },
      })
      settingsPage(bots)
      const sheet = await openSandbox()
      fireEvent.click(within(sheet).getByRole('tab', { name: 'Direct' }))
      expect(await within(sheet).findByRole('alert')).toHaveTextContent(BOT_CHANGE_UNCONFIRMED)
      await waitFor(() => expect(calls.filter((call) => call.method === 'bots.sandbox.get').length).toBeGreaterThanOrEqual(3))
      fireEvent.click(within(sheet).getByRole('tab', { name: 'Blocked' }))
      await waitFor(() => expect(within(sheet).getByRole('tab', { name: 'Blocked' })).toHaveAttribute('aria-selected', 'true'))
      expect(within(sheet).queryByRole('alert')).not.toBeInTheDocument()
      expect(calls.filter((call) => call.method === 'bots.sandbox.set').map((call) => call.params.expectedRevision)).toEqual([4, 5])

      // The same for file access.
      const files = await within(sheet).findByTestId('bot-file-access')
      revision = 9
      fireEvent.click(within(files).getByRole('button', { name: 'Remove /Users/sam/Projects' }))
      expect(await within(files).findByRole('status')).toHaveTextContent(BOT_CHANGE_UNCONFIRMED)
      await waitFor(() => expect(calls.filter((call) => call.method === 'bots.fileAccess.get')).toHaveLength(2))
      fireEvent.click(within(files).getByRole('button', { name: 'Remove /Users/sam/Projects' }))
      await waitFor(() => expect(within(files).queryByText('/Users/sam/Projects')).not.toBeInTheDocument())
      // The first went under the revision shown when the settings opened; the second under the one read after it.
      expect(calls.filter((call) => call.method === 'bots.fileAccess.set').map((call) => call.params.expectedRevision)).toEqual([4, 10])
    })

    it('Repair with nothing to install stops offering it on that card', async () => {
      const missing = { kind: 'unavailable', reason: 'unsupported_os', provider: 'Mousse', repair: 'install' }
      const { bots } = computer({ 'bots.sandbox.get': sandboxView({ runner: missing, entries: { mousse: missing } }), 'bots.sandbox.install': {} })
      const card = { type: 'sandbox' as const, text: 'x', reason: 'unsupported_os' as const, repair: 'install' as const, provider: 'Mousse', entry: 'mousse' }
      render(<BotCards cards={[card]} bots={bots} botId="b1" messageId="m1" />)
      fireEvent.click(within(await screen.findByRole('group', { name: 'Command sandbox' })).getByRole('button', { name: 'Repair' }))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Repair' })).not.toBeInTheDocument())
      expect(screen.getByRole('button', { name: 'Turn off this limit' })).toBeInTheDocument()
    })
  })

  describe('a phone at Use', () => {
    it('shows the settings without changing them, and says Full access is needed', async () => {
      const { bots, calls } = computer({
        'bots.sandbox.get': () => { throw fullNeeded() },
        'bots.systemInstructions.get': () => { throw fullNeeded() },
        'bots.fileAccess.get': () => { throw fullNeeded() },
      })
      settingsPage(bots)
      const sandbox = await screen.findByTestId('bot-sandbox')
      await waitFor(() => expect(sandbox).toHaveTextContent(BOTS_FULL_NEEDED))
      expect(screen.queryByRole('button', { name: /^Sandbox: / })).not.toBeInTheDocument()
      const entry = await screen.findByRole('button', { name: `System instructions: ${BOTS_FULL_NEEDED}` })
      expect(entry).toBeDisabled()
      // Nothing that changes a setting was sent.
      expect(calls.every((call) => !call.idem)).toBe(true)

      // The card in the chat says so instead of its buttons.
      render(<BotCards cards={[{ type: 'sandbox', text: 'x', reason: 'start_failed', repair: 'none' }]} bots={bots} botId="b1" messageId="m1" />)
      expect(await screen.findByRole('note')).toHaveTextContent(BOTS_FULL_NEEDED)
      expect(screen.queryByRole('button', { name: 'Turn off this limit' })).not.toBeInTheDocument()
    })
  })

  describe('in the dev build', () => {
    it('shows Juno’s system instructions, sandbox and folders, and Pip’s need for Full control', async () => {
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
      await screen.findByPlaceholderText('Message Juno')
      // The card in the chat offers what Studio Mac can do.
      const card = (await screen.findAllByTestId('bot-sandbox-card'))[0]!
      expect(within(await within(card).findByRole('group', { name: 'Command sandbox' })).getAllByRole('button').map((button) => button.textContent))
        .toEqual(['Repair', 'Allow once', 'Keep allowing', 'Turn off this limit'])
    })
  })
})
