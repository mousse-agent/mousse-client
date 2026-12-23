// A person's answers to a bot from the phone (issue #81): the calls each card makes, the `window: 'person'` mark that
// only person-only rows carry, each card's buttons and words, and the refusals said plainly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  BOT_FILE_ACCESS_STALE,
  openedServerUrl,
  parseBot,
  parseBotMessage,
  parseSandboxView,
  SessionBots,
  type BotAskCard,
  type ComputerBots,
} from '../../src/connection/bots'
import { parseFolderList, type FolderList } from '../../src/connection/folders'
import { fromWireError, NetError } from '../../src/net/errors'
import { BotAskReplies } from '../../src/ui/bots/BotAskReplies'
import { BotCards } from '../../src/ui/bots/BotCards'
import { BotChainHoldNotice } from '../../src/ui/bots/BotChainHoldNotice'
import { BotFileAskReplies } from '../../src/ui/bots/BotFileAskReplies'
import { BotServerAskReplies } from '../../src/ui/bots/BotServerAskReplies'
import { chainHoldWhat, fileAskScopes, fileAskTitle, serverAskHostPort } from '../../src/ui/bots/botAsks'
import { askAnsweredLine, chatRows } from '../../src/ui/bots/botChatShape'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { installMatchMedia, renderApp } from './helpers'

type Call = { method: string; params: Record<string, unknown>; idem?: string }

/** A computer that answers each method from `answers` (a value, or a function of the params), and records every call. */
function computer(answers: Record<string, unknown | ((params: Record<string, unknown>, calls: Call[]) => unknown)>) {
  const calls: Call[] = []
  const bots = new SessionBots(async (method, params, options) => {
    calls.push({ method, params, ...(options?.idem ? { idem: options.idem } : {}) })
    const answer = answers[method]
    if (answer === undefined) throw new NetError('not_found', 'not_found')
    return typeof answer === 'function' ? (answer as (p: Record<string, unknown>, c: Call[]) => unknown)(params, calls) : answer
  })
  return { bots, calls }
}

/** A sandbox as `bots.sandbox.get` answers it: on with the public web, its work's commands held. */
export const sandboxView = (overrides: Record<string, unknown> = {}) => ({
  setting: { sandbox: 'on', network: { kind: 'public' }, revision: 4 },
  computer: 'Studio Mac',
  provider: 'Claude Code',
  policy: { kind: 'held', network: { kind: 'public' } },
  launches: [],
  ...overrides,
})
const conflict = (reason?: string) => new NetError('conflict', 'conflict', reason ? { reason } : undefined)
const forbidden = (reason?: string) => new NetError('forbidden', 'forbidden', reason ? { reason } : undefined)
const ask = (overrides: Partial<BotAskCard> = {}): BotAskCard => ({ askId: 'ask_1', title: 'read /Volumes/Builds/logs', note: '', status: 'open', ...overrides })
/** The rows only a person answers (desktop methodTable, `BOT_PERSON_KEY`). */
const PERSON_ROWS = new Set(['bots.chainHold.answer', 'bots.sandbox.launch', 'bots.sandbox.forward', 'bots.fileAccess.set'])

describe('a person’s answers from the phone', () => {
  beforeEach(() => installMatchMedia())
  afterEach(() => vi.unstubAllGlobals())

  describe('the calls', () => {
    it('marks only the person-only rows with window: person, each with the keys the computer takes', async () => {
      const view = sandboxView({ launches: ['launch-1'] })
      const { bots, calls } = computer({
        'bots.asks.answer': { message: { seq: 1, id: 'm1', author: 'bot', kind: 'text', text: '', chips: [] } },
        'routed.folders.browse': { ok: true, result: { path: '/Users/sam', parent: null, folders: [{ name: 'Documents', path: '/Users/sam/Documents' }] } },
        'bots.memory.export': { files: ['memory/notes.md'] },
        'bots.fileAccess.get': { computer: 'Studio Mac', platform: 'posix', setting: { revision: 0, scope: { kind: 'folders', folders: [] } } },
        'bots.fileAccess.set': {},
        'bots.sandbox.get': view,
        'bots.sandbox.forward': { ...view, opened: { id: 'fwd_3f9a2c1b', port: 4173, hostPort: 49231, browser: true, revision: 4 } },
        'bots.sandbox.launch': { ...view, launches: [] },
        'bots.chainHold.answer': { ok: true },
      })
      await bots.answer('b1', 'ask_1', 'allow_once')
      expect(await bots.folders('/Users/sam')).toEqual({ path: '/Users/sam', parent: null, folders: [{ name: 'Documents', path: '/Users/sam/Documents' }] })
      await bots.folders()
      await bots.exportMemory('b1', '/Users/sam/Documents')
      expect(await bots.answerFileAsk('b1', 'ask_files', '/Volumes/Builds/logs', 'drive', 'readWrite')).toBeUndefined()
      expect(await bots.answerServerAsk('b1', 'ask_server', 4173, 'browser')).toEqual({ opened: { id: 'fwd_3f9a2c1b', hostPort: 49231, browser: true } })
      expect((await bots.sandbox('b1')).launches).toEqual(['launch-1'])
      expect((await bots.answerLaunch('b1', { id: 'launch-1', revision: 3, command: 'npm test' }, 'keep_allowing')).launches).toEqual([])
      await bots.answerChainHold('b1', 'hold-1', 'continue')

      const sent = calls.map(({ method, params }) => [method, params])
      expect(sent).toEqual([
        ['bots.asks.answer', { botId: 'b1', askId: 'ask_1', answer: 'allow_once' }],
        ['routed.folders.browse', { path: '/Users/sam' }],
        ['routed.folders.browse', {}],
        ['bots.memory.export', { botId: 'b1', dir: '/Users/sam/Documents' }],
        ['bots.fileAccess.get', { botId: 'b1' }],
        ['bots.fileAccess.set', { botId: 'b1', window: 'person', change: { add: { path: '/Volumes/Builds/logs', scope: 'drive', access: 'readWrite' } }, expectedRevision: 0, askId: 'ask_files' }],
        ['bots.sandbox.get', { botId: 'b1' }],
        ['bots.sandbox.forward', { botId: 'b1', window: 'person', change: { open: { port: 4173, to: 'browser' } }, expectedRevision: 4, askId: 'ask_server' }],
        ['bots.sandbox.get', { botId: 'b1' }],
        ['bots.sandbox.launch', { botId: 'b1', launchId: 'launch-1', answer: 'keep_allowing', expectedRevision: 3, window: 'person' }],
        ['bots.chainHold.answer', { botId: 'b1', holdId: 'hold-1', answer: 'continue', window: 'person' }],
      ])
      // The mark is on the person-only rows and nowhere else.
      for (const call of calls) expect('window' in call.params).toBe(PERSON_ROWS.has(call.method))
      // Every change carries a request id, so a retry is not applied twice; a read carries none.
      for (const call of calls) expect(Boolean(call.idem)).toBe(['bots.asks.answer', 'bots.memory.export', 'bots.fileAccess.set', 'bots.sandbox.forward', 'bots.sandbox.launch', 'bots.chainHold.answer'].includes(call.method))
    })

    it('a folder ask reads the revision again once when it was stale, and settles quietly when answered elsewhere', async () => {
      let revision = 2
      let sets = 0
      const { bots, calls } = computer({
        'bots.fileAccess.get': () => ({ setting: { revision } }),
        'bots.fileAccess.set': () => {
          sets += 1
          if (sets === 1) { revision = 3; throw conflict('stale') }
          return {}
        },
      })
      expect(await bots.answerFileAsk('b1', 'ask_1', '/data', 'folder', 'read')).toBeUndefined()
      expect(calls.filter((call) => call.method === 'bots.fileAccess.set').map((call) => call.params.expectedRevision)).toEqual([2, 3])

      const always = computer({ 'bots.fileAccess.get': { setting: { revision: 1 } }, 'bots.fileAccess.set': () => { throw conflict('stale') } })
      expect(await always.bots.answerFileAsk('b1', 'ask_1', '/data', 'folder', 'read')).toBe(BOT_FILE_ACCESS_STALE)
      expect(always.calls.filter((call) => call.method === 'bots.fileAccess.set')).toHaveLength(2)

      const answered = computer({ 'bots.fileAccess.get': { setting: { revision: 1 } }, 'bots.fileAccess.set': () => { throw conflict('ask_answered') } })
      expect(await answered.bots.answerFileAsk('b1', 'ask_1', '/data', 'folder', 'read')).toBeUndefined()
    })

    it('a memory export takes its ask with it where the computer does (version 2), and is answered apart elsewhere', async () => {
      const exports = (bots: unknown) => computer({ 'net.info': bots === undefined ? {} : { bots }, 'bots.memory.export': { files: ['memory/notes.md'] } })
      const current = exports({ 'bots.memory.export': 2, 'bots.chat.react': 1 })
      expect(await current.bots.exportMemory('b1', '/Users/sam/Documents', 'esc_1')).toBe(true)
      // One version probe serves every method.
      expect(await current.bots.canReact()).toBe(true)
      expect(current.calls.map(({ method, params }) => [method, params])).toEqual([
        ['net.info', {}],
        ['bots.memory.export', { botId: 'b1', dir: '/Users/sam/Documents', askId: 'esc_1' }],
      ])
      for (const older of [{ 'bots.memory.export': 1 }, { 'bots.chat.react': 1 }, undefined]) {
        const computerOf = exports(older)
        expect(await computerOf.bots.exportMemory('b1', '/Users/sam/Documents', 'esc_1')).toBe(false)
        expect(computerOf.calls.at(-1)).toMatchObject({ method: 'bots.memory.export', params: { botId: 'b1', dir: '/Users/sam/Documents' } })
        expect(computerOf.calls.at(-1)!.params).not.toHaveProperty('askId')
      }
      // A probe that fails sends nothing: only a computer that says it is older gets the export without its ask. The person
      // tries again, and the probe is asked again.
      let probes = 0
      const flaky = computer({ 'net.info': () => { probes += 1; if (probes === 1) throw new NetError('deadline_exceeded'); return { bots: { 'bots.memory.export': 2 } } }, 'bots.memory.export': { files: [] } })
      await expect(flaky.bots.exportMemory('b1', '/d', 'esc_1')).rejects.toThrow(/Try again/)
      expect(flaky.calls.map(({ method }) => method)).toEqual(['net.info'])
      expect(await flaky.bots.exportMemory('b1', '/d', 'esc_1')).toBe(true)
      expect(flaky.calls.at(-1)).toMatchObject({ method: 'bots.memory.export', params: { askId: 'esc_1' } })
      // Answered on the computer meanwhile (a Not now there first): nothing is written, and the phone says so.
      const answered = computer({ 'net.info': { bots: { 'bots.memory.export': 2 } }, 'bots.memory.export': () => { throw conflict('ask_answered') } })
      await expect(answered.bots.exportMemory('b1', '/d', 'esc_1')).rejects.toThrow('This was already answered.')
      // Another device's export is answering it now: nothing changed, and the phone says so.
      const busy = computer({ 'net.info': { bots: { 'bots.memory.export': 2 } }, 'bots.memory.export': () => { throw conflict('ask_busy') }, 'bots.asks.answer': () => { throw conflict('ask_busy') } })
      await expect(busy.bots.exportMemory('b1', '/d', 'esc_1')).rejects.toThrow('This is being answered on another device.')
      await expect(busy.bots.answer('b1', 'esc_1', 'not_now')).rejects.toThrow('This is being answered on another device.')
    })

    it('says each refusal of a folder, server, kept command, held chain and memory export in words', async () => {
      const refuse = (method: string, error: unknown, extra: Record<string, unknown> = {}) =>
        computer({ ...extra, [method]: () => { throw error } }).bots
      const access = { 'bots.fileAccess.get': { setting: { revision: 1 } } }
      const sandbox = { 'bots.sandbox.get': sandboxView({ launches: ['launch-1'] }) }
      expect(await refuse('bots.fileAccess.set', conflict('ask_changed'), access).answerFileAsk('b', 'a', '/d', 'folder', 'read'))
        .toBe("The folder leads somewhere else now. Choose Don't allow, then let the bot ask again.")
      // A phone at Use: the read of the revision is a Full row too.
      expect(await refuse('bots.fileAccess.get', forbidden('bots_full_needed')).answerFileAsk('b', 'a', '/d', 'folder', 'read'))
        .toBe('Give this phone Full control on the computer to change this.')
      expect(await refuse('bots.sandbox.forward', conflict('stale'), sandbox).answerServerAsk('b', 'a', 4173, 'browser'))
        .toEqual({ refused: 'This changed meanwhile. Look again, then answer.' })
      expect(await refuse('bots.sandbox.forward', conflict('port_in_use'), sandbox).answerServerAsk('b', 'a', 4173, 4173))
        .toEqual({ refused: 'Port 4173 is in use on its computer. Choose another.' })
      expect((await refuse('bots.sandbox.forward', conflict(), sandbox).answerServerAsk('b', 'a', 4173, 4173)).refused).toMatch(/couldn't be opened/)
      await expect(refuse('bots.sandbox.launch', conflict()).answerLaunch('b', { id: 'l', revision: 1, command: 'x' }, 'allow_once'))
        .rejects.toThrow('This command is no longer waiting: it ran, the setting changed, or Mousse restarted.')
      await expect(refuse('bots.sandbox.launch', forbidden('bots_full_needed')).answerLaunch('b', { id: 'l', revision: 1, command: 'x' }, 'allow_once'))
        .rejects.toThrow('Give this phone Full control on the computer to change this.')
      await expect(refuse('bots.chainHold.answer', conflict()).answerChainHold('b', 'h', 'stop'))
        .rejects.toThrow('These were already answered. The chat shows what waits now.')
      await expect(refuse('bots.memory.export', new NetError('bad_request', 'bad_request', { reason: 'save_folder_hidden' })).exportMemory('b', '/x'))
        .rejects.toThrow('Hidden folders cannot be used from another computer.')
      await expect(refuse('bots.memory.export', new NetError('bad_request')).exportMemory('b', '/x'))
        .rejects.toThrow('Its computer can’t save the memory in that folder. Pick another one.')
      await expect(refuse('bots.memory.export', forbidden('bots_full_needed')).exportMemory('b', '/x'))
        .rejects.toThrow('Give this phone Full control on the computer to change this.')
      // An older computer still refuses a let-alone or memory export ask from a phone; a Use phone is told it needs Full.
      await expect(refuse('bots.asks.answer', forbidden('answer_on_computer')).answer('b', 'a', 'allow')).rejects.toThrow('Answer this on the computer.')
      await expect(refuse('bots.asks.answer', forbidden('full_access_needed')).answer('b', 'a', 'allow')).rejects.toThrow('Allow this on the computer.')
      await expect(refuse('bots.asks.answer', forbidden('bots_full_needed')).answer('b', 'a', 'not_now')).rejects.toThrow('Give this phone Full control on the computer to change this.')
    })

    it('says why the folders of the computer can’t be read', async () => {
      const refusing = (reply: unknown) => computer({ 'routed.folders.browse': reply }).bots
      await expect(refusing({ ok: false, error: { code: 'forbidden', reason: 'work_off' } }).folders()).rejects.toThrow('This computer lets this phone view threads only. Pick the folder on the computer.')
      await expect(refusing({ ok: false, error: { code: 'not_found' } }).folders()).rejects.toThrow('Update Mousse on the computer to pick a folder there from your phone.')
      await expect(computer({}).bots.folders()).rejects.toThrow('Update Mousse on the computer to pick a folder there from your phone.')
      await expect(refusing({ ok: true, result: { nope: true } }).folders()).rejects.toThrow('unexpected answer to folders.browse')
      // Only names and full paths cross; anything else is left out.
      expect(parseFolderList({ path: null, parent: null, folders: [{ name: 'Home', path: '/Users/sam' }, { name: 'No path' }, 'x'], truncated: true }))
        .toEqual({ path: null, parent: null, folders: [{ name: 'Home', path: '/Users/sam' }], truncated: true })
    })

    it('reads a conflict’s application code from the wire', () => {
      const wire = fromWireError({ code: 'conflict', message: 'Conflict.', retryable: false, cause: [{ code: 'application.stale', message: 'Conflict.' }] })
      expect(wire.reason).toBe('stale')
      expect(fromWireError({ code: 'conflict', message: 'Conflict.', retryable: false, cause: [{ code: 'forbidden.capability', message: 'x' }] }).reason).toBeUndefined()
      expect(fromWireError({ code: 'bad_request', message: 'x', retryable: false, cause: [{ code: 'application.stale', message: 'x' }] }).reason).toBeUndefined()
    })
  })

  describe('the cards the phone reads', () => {
    it('keeps a folder ask, a server ask, Allow once, a kept command and a held chain, and tolerates their absence', () => {
      const message = parseBotMessage({
        seq: 1, id: 'm1', author: 'bot', kind: 'text', text: 'x', chips: [],
        ask: { askId: 'a', title: 't', note: '', status: 'open', once: true, files: { folder: 'F:\\Photos', access: 'readWrite', reason: 'Sort them.' }, server: { port: 80, hostPort: 8080, reason: 'See it.' } },
        cards: [{ type: 'sandbox', computer: 'Desktop', reason: 'start_failed', repair: 'none', provider: 'Mousse', entry: 'mousse', text: 'It failed.', detail: 'boom', launch: { id: 'l1', revision: 2, command: 'npm test' } }],
      })!
      expect(message.ask).toMatchObject({ once: true, files: { folder: 'F:\\Photos', access: 'readWrite', reason: 'Sort them.' }, server: { port: 80, hostPort: 8080, reason: 'See it.' } })
      expect(message.cards).toEqual([{ type: 'sandbox', computer: 'Desktop', reason: 'start_failed', repair: 'none', provider: 'Mousse', entry: 'mousse', text: 'It failed.', detail: 'boom', launch: { id: 'l1', revision: 2, command: 'npm test' } }])
      // From an older computer, or malformed: left out.
      const older = parseBotMessage({ seq: 1, id: 'm1', author: 'bot', kind: 'text', text: 'x', chips: [], ask: { askId: 'a', title: 't', status: 'open', files: { folder: '/x', access: 'all' }, server: { port: 0 } }, cards: [{ type: 'sandbox', text: 'x', launch: { id: 'l' }, reason: 'gone_wrong', repair: 'maybe' }] })!
      expect(older.ask).not.toHaveProperty('files')
      expect(older.ask).not.toHaveProperty('server')
      expect(older.cards).toEqual([{ type: 'sandbox', text: 'x' }])
      expect(parseBot({ id: 'b', name: 'Juno', chainHold: { holdId: 'h1', held: 3, to: ['Pip', 7], wakes: 1 } })?.chainHold).toEqual({ holdId: 'h1', held: 3, to: ['Pip'], wakes: 1 })
      expect(parseBot({ id: 'b', name: 'Juno', chainHold: { held: 3 } })).not.toHaveProperty('chainHold')
      expect(parseBot({ id: 'b', name: 'Juno' })).not.toHaveProperty('chainHold')
    })

    it('says a folder ask, its scopes and a server’s port as the desktop does', () => {
      expect(fileAskTitle(ask({ files: { folder: '/Volumes/Builds/logs', access: 'read' } }), 'Studio Mac')).toBe('Read /Volumes/Builds/logs on Studio Mac?')
      expect(fileAskTitle(ask({ files: { folder: 'F:', access: 'readWrite' } }))).toBe('Read and change F:\\?')
      expect(fileAskScopes('/Volumes/Builds/logs').map((option) => option.label)).toEqual(['/Volumes/Builds/logs', 'All of /Volumes/Builds', 'Whole computer'])
      expect(fileAskScopes('/Users/sam/Documents').map((option) => option.label)).toEqual(['/Users/sam/Documents', 'Whole computer'])
      expect(fileAskScopes('f:\\Photos').map((option) => option.label)).toEqual(['f:\\Photos', 'All of F:\\', 'Whole computer'])
      expect(serverAskHostPort({ port: 4173 })).toBe(4173)
      expect(serverAskHostPort({ port: 80 })).toBe(8080)
      expect(serverAskHostPort({ port: 80, hostPort: 3000 })).toBe(3000)
      expect(openedServerUrl({ id: '3F9a-2c1b-77', hostPort: 49231, browser: true })).toBe('http://f3f9a2c1b.localhost:49231/')
      expect(openedServerUrl({ id: 'x', hostPort: 3000, browser: false })).toBe('http://127.0.0.1:3000/')
      expect(chainHoldWhat({ holdId: 'h', held: 3, to: ['Pip'], wakes: 1 })).toBe('2 messages to Pip and a wake-up')
      expect(chainHoldWhat({ holdId: 'h', held: 1, to: ['Pip', 'Ledger', 'Scout', 'Nova'], wakes: 0 })).toBe('a message to Pip, Ledger and 2 more')
    })
  })

  describe('the cards', () => {
    it('a folder ask answers Read only or Read and write at the scope picked, and Don’t allow is Not now', async () => {
      const onAllow = vi.fn(async () => "The folder leads somewhere else now. Choose Don't allow, then let the bot ask again.")
      const onDecline = vi.fn()
      render(<BotFileAskReplies ask={{ ...ask(), files: { folder: '/Volumes/Builds/logs', access: 'read', reason: 'To compare test times.' } }} onAllow={onAllow} onDecline={onDecline} />)
      expect(screen.getByText('To compare test times.')).toBeInTheDocument()
      const scopes = screen.getByRole('radiogroup', { name: 'How far to allow' })
      expect(within(scopes).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['/Volumes/Builds/logs', 'All of /Volumes/Builds', 'Whole computer'])
      expect(within(scopes).getByRole('radio', { name: '/Volumes/Builds/logs' })).toHaveAttribute('aria-checked', 'true')
      const answers = screen.getByRole('group', { name: 'Answer: read /Volumes/Builds/logs' })
      expect(within(answers).getAllByRole('button').map((button) => button.textContent)).toEqual(['Read only', 'Read and write', "Don't allow"])
      // The access the bot asked for is the first choice.
      expect(within(answers).getByRole('button', { name: 'Read only' })).toHaveClass('is-primary')
      fireEvent.click(within(scopes).getByRole('radio', { name: 'All of /Volumes/Builds' }))
      fireEvent.click(within(answers).getByRole('button', { name: 'Read and write' }))
      expect(onAllow).toHaveBeenCalledWith('drive', 'readWrite')
      expect(await screen.findByRole('alert')).toHaveTextContent('The folder leads somewhere else now.')
      fireEvent.click(within(answers).getByRole('button', { name: "Don't allow" }))
      expect(onDecline).toHaveBeenCalled()
    })

    it('a server ask opens in the browser or on its port, and says why one was refused', async () => {
      const onOpen = vi.fn(async (to: 'browser' | number) => (to === 'browser' ? { opened: { id: '3f9a2c1b-0000', hostPort: 49231, browser: true } } : { refused: 'Port 8080 is in use on its computer. Choose another.' }))
      const onDecline = vi.fn()
      render(<BotServerAskReplies ask={{ ...ask({ title: 'open port 80' }), server: { port: 80, reason: 'So you can see the report.' } }} onOpen={onOpen} onDecline={onDecline} />)
      const answers = screen.getByRole('group', { name: 'Answer: open port 80' })
      expect(within(answers).getAllByRole('button').map((button) => button.textContent)).toEqual(['Open in browser', 'Open on port 8080', "Don't allow"])
      fireEvent.click(within(answers).getByRole('button', { name: 'Open in browser' }))
      await waitFor(() => expect(onOpen).toHaveBeenCalledWith('browser'))
      // The address is the chat's to keep (it outlives these replies), never this card's.
      expect(screen.queryByText(/localhost/)).not.toBeInTheDocument()
      fireEvent.click(within(answers).getByRole('button', { name: 'Open on port 8080' }))
      expect(onOpen).toHaveBeenLastCalledWith(8080)
      expect(await screen.findByRole('alert')).toHaveTextContent('Port 8080 is in use on its computer. Choose another.')
      fireEvent.click(within(answers).getByRole('button', { name: "Don't allow" }))
      expect(onDecline).toHaveBeenCalled()
    })

    it('one destructive command’s ask offers Allow once beside Allow Full commands', () => {
      const onAnswer = vi.fn()
      render(<BotAskReplies botName="Juno" ask={ask({ title: 'run rm -rf build', once: true })} onAnswer={onAnswer} />)
      const group = screen.getByRole('group', { name: 'Juno wants to run rm -rf build' })
      expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual(['Allow once', 'Allow Full commands', 'Not now'])
      fireEvent.click(within(group).getByRole('button', { name: 'Allow once' }))
      expect(onAnswer).toHaveBeenCalledWith('allow_once')
    })

    it('a memory export ask picks a folder the computer listed, saves there, and keeps a refusal in the sheet', async () => {
      const lists: Record<string, FolderList> = {
        '': { path: null, parent: null, folders: [{ name: 'Home', path: '/Users/sam' }] },
        '/Users/sam': { path: '/Users/sam', parent: null, folders: [{ name: '.ssh', path: '/Users/sam/.ssh' }, { name: 'Documents', path: '/Users/sam/Documents' }] },
        '/Users/sam/.ssh': { path: '/Users/sam/.ssh', parent: '/Users/sam', folders: [] },
        '/Users/sam/Documents': { path: '/Users/sam/Documents', parent: '/Users/sam', folders: [] },
      }
      const browse = vi.fn(async (path?: string) => lists[path ?? '']!)
      const save = vi.fn(async (dir: string) => (dir.includes('.ssh') ? 'That folder holds credentials or settings, or is inside or above one that does, so another computer cannot save there.' : undefined))
      const onAnswer = vi.fn()
      render(<BotAskReplies botName="Juno" ask={ask({ title: 'save its memory to a folder', kind: 'export_memory' })} onAnswer={onAnswer}
        exportTo={{ botName: 'Juno', computerName: 'Studio Mac', browse, save }} />)
      expect(screen.queryByText(/it needs a folder there/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
      const sheet = await screen.findByRole('dialog', { name: 'Save Juno’s memory on Studio Mac' })
      // Nothing is picked until a folder is open: the starting places are no folder to save in.
      expect(await within(sheet).findByText('Folders on Studio Mac')).toBeInTheDocument()
      expect(within(sheet).getByRole('button', { name: 'Save here' })).toBeDisabled()
      fireEvent.click(within(sheet).getByRole('button', { name: /Home/ }))
      await within(sheet).findByText('In /Users/sam')
      fireEvent.click(within(sheet).getByRole('button', { name: /\.ssh/ }))
      await within(sheet).findByText('In /Users/sam/.ssh')
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save here' }))
      expect(await within(sheet).findByRole('alert')).toHaveTextContent('That folder holds credentials or settings')
      fireEvent.click(within(sheet).getByRole('button', { name: /^\.\./ }))
      await within(sheet).findByText('In /Users/sam')
      fireEvent.click(within(sheet).getByRole('button', { name: /Documents/ }))
      await within(sheet).findByText('In /Users/sam/Documents')
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save here' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save Juno’s memory on Studio Mac' })).not.toBeInTheDocument())
      expect(save.mock.calls.map(([dir]) => dir)).toEqual(['/Users/sam/.ssh', '/Users/sam/Documents'])
      expect(browse.mock.calls.map(([path]) => path)).toEqual([undefined, '/Users/sam', '/Users/sam/.ssh', '/Users/sam', '/Users/sam/Documents'])
      // Allow goes to the computer only through the save; the ask itself is not answered here.
      expect(onAnswer).not.toHaveBeenCalled()
    })

    it('a memory export ask without a folder picker keeps Allow off', () => {
      render(<BotAskReplies botName="Juno" ask={ask({ title: 'save its memory to a folder', kind: 'export_memory' })} onAnswer={vi.fn()} />)
      expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled()
      expect(screen.getByRole('note')).toHaveTextContent('Answer this on the computer: it needs a folder there.')
    })

    it('a held chain shows what waits, with Continue and Stop, and an answer that failed', async () => {
      const onAnswer = vi.fn(async (answer: 'continue' | 'stop') => { if (answer === 'stop') throw new Error('These were already answered. The chat shows what waits now.') })
      render(<BotChainHoldNotice botName="Juno" hold={{ holdId: 'h1', held: 3, to: ['Pip'], wakes: 1 }} onAnswer={onAnswer} />)
      const notice = screen.getByRole('status', { name: 'Bot messages held' })
      expect(notice).toHaveTextContent('Bots paused · 3 waiting')
      expect(notice).toHaveTextContent('2 messages to Pip and a wake-up')
      fireEvent.click(within(notice).getByRole('button', { name: 'Continue' }))
      expect(onAnswer).toHaveBeenCalledWith('continue')
      fireEvent.click(await within(notice).findByRole('button', { name: 'Stop' }))
      expect(await screen.findByRole('alert', { name: 'Bot messages held' })).toHaveTextContent('These were already answered.')
    })

    it('a kept command offers Allow once and Keep allowing while the computer keeps it', async () => {
      const unavailable = { kind: 'unavailable', reason: 'start_failed', provider: 'Mousse', repair: 'none' }
      let kept = ['launch-1']
      const read = () => parseSandboxView(sandboxView({ policy: unavailable, launches: kept }))!
      const answerLaunch = vi.fn(async () => { kept = []; return read() })
      const bots = { sandbox: vi.fn(async () => read()), answerLaunch, setSandbox: vi.fn() } as unknown as ComputerBots
      const card = { type: 'sandbox' as const, computer: 'Studio Mac', text: 'Mousse couldn’t start the sandbox.', detail: 'sandbox-exec: not permitted', launch: { id: 'launch-1', revision: 3, command: 'npm run test' } }
      const view = render(<BotCards cards={[card]} bots={bots} botId="b1" messageId="m1" />)
      const buttons = await screen.findByRole('group', { name: 'Command sandbox' })
      expect(within(buttons).getAllByRole('button').map((button) => button.textContent)).toEqual(['Repair', 'Allow once', 'Keep allowing', 'Turn off this limit'])
      expect(screen.getByText('npm run test')).toBeInTheDocument()
      expect(screen.getByText('Details')).toBeInTheDocument()
      fireEvent.click(within(buttons).getByRole('button', { name: 'Allow once' }))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow once' })).not.toBeInTheDocument())
      expect(answerLaunch).toHaveBeenCalledWith('b1', card.launch, 'allow_once')
      expect(screen.queryByText('npm run test')).not.toBeInTheDocument()
      // One the computer no longer keeps (answered elsewhere, dropped) shows no Allow once.
      view.unmount()
      render(<BotCards cards={[card]} bots={bots} botId="b1" messageId="m1" />)
      await waitFor(() => expect(bots.sandbox).toHaveBeenCalledTimes(2))
      expect(within(await screen.findByRole('group', { name: 'Command sandbox' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['Repair', 'Turn off this limit'])
    })
  })

  describe('in a bot’s chat', () => {
    /** Allow on Juno's memory export ask, then Save here in Documents on Studio Mac. */
    async function saveMemory() {
      fireEvent.click(within(screen.getByRole('group', { name: 'Juno wants to save its memory to a folder' })).getByRole('button', { name: 'Allow' }))
      const sheet = await screen.findByRole('dialog', { name: 'Save Juno’s memory on Studio Mac' })
      fireEvent.click(await within(sheet).findByRole('button', { name: /Home/ }))
      fireEvent.click(await within(sheet).findByRole('button', { name: /Documents/ }))
      await within(sheet).findByText('In /Users/sam/Documents')
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save here' }))
    }

    it('answers a folder ask, a server ask, a memory export, a kept command and a held chain on the bot’s computer', async () => {
      const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
      await screen.findByPlaceholderText('Message Juno')
      const fake = () => (connection as FakeMousseConnection).lastSession!.bots

      // The folder ask's line is its question, on the bot's computer.
      expect(await screen.findByText('Read /Volumes/Builds/nightly-logs on Studio Mac?')).toBeInTheDocument()
      const folder = screen.getByRole('group', { name: 'Answer: read /Volumes/Builds/nightly-logs' })
      fireEvent.click(within(folder).getByRole('button', { name: 'Read only' }))
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Answer: read /Volumes/Builds/nightly-logs' })).not.toBeInTheDocument())

      const server = screen.getByRole('group', { name: 'Answer: open port 4173' })
      fireEvent.click(within(server).getByRole('button', { name: 'Open on port 4173' }))
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Answer: open port 4173' })).not.toBeInTheDocument())

      // A computer that takes the ask with the export answers it itself: no second call answers it from here.
      const answer = vi.spyOn(fake(), 'answer')
      await saveMemory()
      await waitFor(() => expect(fake().exports).toEqual([{ botId: 'bot-release', dir: '/Users/sam/Documents', askId: 'ask-export' }]))
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Juno wants to save its memory to a folder' })).not.toBeInTheDocument())
      expect(answer).not.toHaveBeenCalled()

      fireEvent.click(within(await screen.findByRole('group', { name: 'Command sandbox' })).getByRole('button', { name: 'Keep allowing' }))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Keep allowing' })).not.toBeInTheDocument())

      const hold = screen.getByRole('status', { name: 'Bot messages held' })
      expect(hold).toHaveTextContent('Bots paused · 3 waiting')
      fireEvent.click(within(hold).getByRole('button', { name: 'Continue' }))
      await waitFor(() => expect(screen.queryByRole('status', { name: 'Bot messages held' })).not.toBeInTheDocument())
    })

    it('an older computer is sent the export, then the ask’s Allow', async () => {
      const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
      await screen.findByPlaceholderText('Message Juno')
      const fake = (connection as FakeMousseConnection).lastSession!.bots
      fake.exportVersion = 1
      const answer = vi.spyOn(fake, 'answer')
      await saveMemory()
      await waitFor(() => expect(answer).toHaveBeenCalledWith('bot-release', 'ask-export', 'allow'))
      expect(fake.exports).toEqual([{ botId: 'bot-release', dir: '/Users/sam/Documents' }])
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Juno wants to save its memory to a folder' })).not.toBeInTheDocument())
    })

    it('keeps the address of a server opened in the browser after its card settled first', async () => {
      const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
      await screen.findByPlaceholderText('Message Juno')
      const fake = (connection as FakeMousseConnection).lastSession!.bots
      const opens = fake.answerServerAsk.bind(fake)
      let settledFirst = false
      // As the desktop does: the answered card reaches the chat before the call answers with the address.
      fake.answerServerAsk = async (...args) => {
        const result = await opens(...args)
        // The chat reads the answered card before the call answers: here because the bot's work ended meanwhile.
        await fake.stopWork('bot-release', 'act-9')
        // Polled by hand, inside the app's own call.
        for (let tries = 0; screen.queryByRole('group', { name: 'Answer: open port 4173' }); tries += 1) {
          if (tries > 100) throw new Error('The card never settled.')
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        settledFirst = true
        return result
      }
      Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
      fireEvent.click(within(await screen.findByRole('group', { name: 'Answer: open port 4173' })).getByRole('button', { name: 'Open in browser' }))
      const line = await screen.findByText('Open http://ffwd3f9a2.localhost:49231/ on its computer.')
      expect(settledFirst).toBe(true)
      expect(screen.getByText('You let Juno open port 4173')).toBeInTheDocument()
      fireEvent.click(within(line.closest('p')!).getByRole('button', { name: 'Copy address' }))
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('http://ffwd3f9a2.localhost:49231/')
    })

    it('says an ask allowed once as Allowed once, not as an Allow', () => {
      const answered = (allowedOnce?: true) => ({ seq: 1, id: 'm1', at: '2026-12-10T10:00:00.000Z', author: 'bot' as const, kind: 'text' as const, text: 'May I clean the build?', chips: [], ask: ask({ title: 'run rm -rf build', status: 'allowed', once: true, ...(allowedOnce ? { allowedOnce } : {}) }) })
      expect(askAnsweredLine('Juno', answered(true).ask)).toBe('Allowed once: run rm -rf build')
      expect(askAnsweredLine('Juno', answered().ask)).toBe('You let Juno run rm -rf build')
      expect(chatRows([answered(true)], 'Juno').rows.map((row) => (row.kind === 'system' ? row.text : row.message.id))).toEqual(['m1', 'Allowed once: run rm -rf build'])
    })
  })
})
