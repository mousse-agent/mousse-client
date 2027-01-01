import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { fireEvent, screen, waitFor, within, act, render, renderHook } from '@testing-library/react'
import { isBotsUnsupported, parseAttachmentPart, plainBotError, parseBot, parseBotMessage, parseDetail, parseLook, parseMemory, SessionBots } from '../../src/connection/bots'
import { parseLists } from '../../src/connection/lists'
import { uploadProgress, type UploadProgress } from '../../src/connection/uploadProgress'
import { fromWireError } from '../../src/net/errors'
import { upsertMessages } from '../../src/connection/botChatCache'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { mergeLists } from '../../src/ui/sidebar/model'
import { botMessageTime, pinnedOf, quoteOf, workElapsed, BotChat } from '../../src/ui/bots/BotChat'
import { botMessageLabel, placeMessages } from '../../src/ui/bots/messageGroups'
import { botImageSource } from '../../src/ui/bots/BotImages'
import { installMatchMedia, renderApp } from './helpers'
import { botFindCount, findBotMatches, findRanges, useBotChatFind } from '../../src/ui/bots/useBotChatFind'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import type { BotChatRow } from '../../src/ui/bots/botChatShape'

describe('bots', () => {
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

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    installMatchMedia()
  })
  afterEach(() => vi.unstubAllGlobals())

  describe('bots in the lists', () => {
    it('reads bots from a lists snapshot and treats a missing field as none', () => {
      const lists = parseLists({
        kind: 'mousse.lists', version: 1, projects: [], threads: [], chats: [], status: {},
        bots: [
          { id: 'b1', name: 'Pip', description: 'Sorts mail', look: { colour: 'teal', accessory: 'headphones' }, state: 'needs_you', stateText: 'Wants Gmail', unread: 2, createdAt: '2026-11-01T00:00:00Z', activity: { icon: 'web', text: 'Reading', highlight: 'github.com' } },
          { name: 'No id' },
        ],
      })
      expect(lists?.bots.map((bot) => bot.name)).toEqual(['Pip'])
      expect(lists?.bots[0].activity).toMatchObject({ icon: 'web', highlight: 'github.com' })
      expect(parseLists({ kind: 'mousse.lists', version: 1, projects: [], threads: [], chats: [], status: {} })?.bots).toEqual([])
    })

    it('keeps unknown values safe: an unknown state is idle, an unknown look the default', () => {
      expect(parseBot({ id: 'x', name: 'X', state: 'dancing', look: 7, unread: -3, createdAt: 'now' })).toMatchObject({ state: 'idle', unread: 0 })
      expect(parseLook({ colour: 'teal', accessory: 'cape', kind: 'robot' })).toMatchObject({ colour: 'teal' })
      expect(parseBotMessage({ seq: 1, id: 'm', at: 'now', author: 'bot', kind: 'text', text: 'hi', chips: [{ icon: 'nope', text: 'x' }] })?.chips[0]?.icon).toBeDefined()
    })

    it('gives each merged bot its computer key', () => {
      const lists = parseLists({ kind: 'mousse.lists', version: 1, projects: [], threads: [], chats: [], status: {}, bots: [{ id: 'b1', name: 'Pip', look: {}, state: 'idle', unread: 0, createdAt: 'now' }] })!
      const merged = mergeLists([{ nodeId: 'node-a', lists }])
      expect(merged.bots[0].id).not.toBe('b1')
      expect(merged.bots[0].id).toContain('b1')
    })
  })

  describe('the bot methods', () => {
    it('names the methods and params the desktop offers phones', async () => {
      const calls: Array<{ method: string; params: Record<string, unknown>; idem: boolean }> = []
      const bots = new SessionBots(async (method, params, options) => {
        calls.push({ method, params, idem: !!options?.idem })
        if (method === 'bots.chat.send') return { message: { seq: 4, id: 'm4', at: 'now', author: 'owner', kind: 'text', text: 'hi', chips: [] } }
        if (method === 'bots.create') return { bot: { id: 'b9', name: 'Nova', look: {}, state: 'idle', unread: 0, createdAt: 'now' } }
        return {}
      })
      await bots.send('b1', '  hi  ', 'm2')
      await bots.markRead('b1', 4)
      await bots.create({ look: { colour: 'teal', accessory: 'none' }, description: ' Watch the nightly ', name: ' ' })
      expect(calls.map((call) => call.method)).toEqual(['bots.chat.send', 'bots.chat.markRead', 'bots.create'])
      expect(calls[0].params).toMatchObject({ botId: 'b1', text: 'hi', replyTo: 'm2' })
      expect(calls[0].params).not.toHaveProperty('attachments')
      expect(calls[2].params).toMatchObject({ description: 'Watch the nightly' })
      expect(calls[2].params).not.toHaveProperty('name')
      expect(calls.every((call) => call.idem)).toBe(true)
    })

    it('sends files ahead of the message in parts, then names them in bots.chat.send', async () => {
      const calls: Array<{ method: string; params: Record<string, unknown>; idem?: string }> = []
      let received = 0
      const bots = new SessionBots(async (method, params, options) => {
        calls.push({ method, params, idem: options?.idem })
        if (method === 'bots.stage') {
          received = (params.offset as number) + atob(params.dataB64 as string).length
          return { stage: 'bst_' + 'a'.repeat(32), received, size: 32 * 1024 + 5 }
        }
        if (method === 'bots.chat.send') return { message: { seq: 5, id: 'm5', at: 'now', author: 'owner', kind: 'text', text: '', chips: [], attachments: [{ name: 'notes.pdf' }] } }
        return {}
      })
      // One part of 32 KiB, then the last 5 bytes.
      const pdf = new File([new Uint8Array(32 * 1024 + 5).fill(7)], 'notes.pdf', { type: 'application/pdf' })
      const sent = await bots.send('b1', '  ', undefined, 'req-9', [pdf])
      expect(sent.attachments).toEqual([{ name: 'notes.pdf' }])
      expect(calls.map((call) => call.method)).toEqual(['bots.stage', 'bots.stage', 'bots.chat.send'])
      expect(calls[0].params).toMatchObject({ botId: 'b1', offset: 0, name: 'notes.pdf', size: 32 * 1024 + 5 })
      expect(calls[0].params).not.toHaveProperty('stage')
      expect(calls[1].params).toMatchObject({ botId: 'b1', offset: 32 * 1024, stage: 'bst_' + 'a'.repeat(32) })
      expect(calls[1].params).not.toHaveProperty('name')
      expect(atob(calls[1].params.dataB64 as string)).toHaveLength(5)
      // Each part's request id is its idempotency key, so a part sent again is written once.
      expect(calls[0].idem).toBe(calls[0].params.clientRequestId)
      expect(calls[0].params.clientRequestId).not.toBe(calls[1].params.clientRequestId)
      // Files alone are a message: the text goes empty.
      expect(calls[2].params).toMatchObject({ botId: 'b1', text: '', clientRequestId: 'req-9', staged: ['bst_' + 'a'.repeat(32)] })
    })

    it('says how far a message’s files have gone up, by its key, until the send ends', async () => {
      const seen: Array<UploadProgress | undefined> = []
      const bots = new SessionBots(async (method, params) => {
        seen.push(uploadProgress('req-7'))
        if (method === 'bots.stage') return { stage: 'bst_' + 'b'.repeat(32), received: (params.offset as number) + atob(params.dataB64 as string).length }
        return { message: { seq: 6, id: 'm6', at: 'now', author: 'owner', kind: 'text', text: '', chips: [] } }
      })
      const big = new File([new Uint8Array(32 * 1024 + 8)], 'a.png', { type: 'image/png' })
      const small = new File([new Uint8Array(8)], 'b.png', { type: 'image/png' })
      await bots.send('b1', '', undefined, 'req-7', [big, small])
      const total = 32 * 1024 + 16
      // Before each call: nothing yet, the first part of the first file, the whole first file, then both.
      expect(seen).toEqual([{ sent: 0, total }, { sent: 32 * 1024, total }, { sent: 32 * 1024 + 8, total }, { sent: total, total }])
      expect(uploadProgress('req-7')).toBeUndefined()
    })

    it('refuses files the computer would refuse before sending anything, and says a refused part plainly', async () => {
      const rpc = vi.fn(async (method: string) => {
        if (method === 'bots.stage') throw Object.assign(new Error('Not permitted.'), { code: 'conflict' })
        return {}
      })
      const bots = new SessionBots(rpc)
      const file = (name: string, size: number) => new File([new Uint8Array(size)], name)
      await expect(bots.send('b1', 'hi', undefined, 'r', [file('empty.txt', 0)])).rejects.toThrow('empty.txt is empty.')
      await expect(bots.send('b1', 'hi', undefined, 'r', Array.from({ length: 11 }, (_, n) => file(`${n}.txt`, 1)))).rejects.toThrow('Attach at most 10 files.')
      await expect(bots.send('b1', '', undefined, 'r')).rejects.toThrow('Write a message first.')
      expect(rpc).not.toHaveBeenCalled()
      await expect(bots.send('b1', 'hi', undefined, 'r', [file('a.txt', 3)])).rejects.toThrow('The computer couldn’t take this file now.')
      // An SVG goes to the computer like any file; one on an older Mousse refuses it, and the phone names why.
      await expect(bots.send('b1', 'hi', undefined, 'r', [file('logo.svg', 3)])).rejects.toThrow('Update Mousse on the computer to send SVG files from this phone.')
      expect(rpc.mock.calls.map(([method]) => method)).toEqual(['bots.stage', 'bots.stage'])
    })

    it('says to update Mousse when the computer does not offer bots to phones', async () => {
      const bots = new SessionBots(async () => { throw Object.assign(new Error('forbidden'), { code: 'forbidden' }) })
      await expect(bots.chat('b1')).rejects.toThrow('Update Mousse on this computer')
    })

    it('sends with the caller’s request id, and reads the reminders, memory and images of newer computers', async () => {
      const calls: Array<{ method: string; params: Record<string, unknown> }> = []
      const bots = new SessionBots(async (method, params) => {
        calls.push({ method, params })
        if (method === 'bots.chat.send') return { message: { seq: 4, id: 'm4', at: 'now', author: 'owner', kind: 'text', text: 'hi', chips: [], clientRequestId: params.clientRequestId } }
        if (method === 'bots.reminders.cancel') return { summary: { id: 'b1', name: 'Pip' }, permissions: [], runs: [], reminders: [] }
        if (method === 'bots.memory.list') return { entries: [{ id: 'm1', text: 'No em dashes', kind: 'owner', status: 'active' }, { id: 'm2', text: null, status: 'forgotten' }], gauge: '' }
        // A 6-byte image in two parts.
        if (method === 'bots.chat.attachment') return params.offset ? { name: 'p.png', mime: 'image/png', size: 6, offset: 3, dataB64: btoa('def') } : { name: 'p.png', mime: 'image/png', size: 6, offset: 0, dataB64: btoa('abc') }
        return {}
      })
      expect((await bots.send('b1', 'hi', undefined, 'req-1')).clientRequestId).toBe('req-1')
      expect(calls[0].params.clientRequestId).toBe('req-1')
      expect((await bots.cancelReminder('b1', 'rem_1')).reminders).toEqual([])
      expect(await bots.memory('b1')).toEqual([{ id: 'm1', text: 'No em dashes', kind: 'owner' }])
      await bots.forgetMemory('b1', 'm1')
      const image = await bots.attachment('b1', 'm4', 1)
      expect(image.mimeType).toBe('image/png')
      expect(new TextDecoder().decode(image.bytes)).toBe('abcdef')
      expect(calls.map((call) => call.method)).toEqual(['bots.chat.send', 'bots.reminders.cancel', 'bots.memory.list', 'bots.memory.forget', 'bots.chat.attachment', 'bots.chat.attachment'])
      expect(calls[1].params).toEqual({ botId: 'b1', reminderId: 'rem_1' })
      expect(calls[4].params).toEqual({ botId: 'b1', messageId: 'm4', index: 1 })
      expect(calls[5].params).toEqual({ botId: 'b1', messageId: 'm4', index: 1, offset: 3 })
    })

    it('says each refusal plainly: the computer sends only its code', async () => {
      // The computer's words never cross the wire: a refusal arrives as "Not permitted." with a code, and maybe a reason.
      const refusal = (code: string, reason?: string) => Object.assign(new Error('Not permitted.'), { code, ...(reason ? { reason } : {}) })
      const failure = await new SessionBots(async () => { throw refusal('forbidden') }).memory('b1').catch((error: unknown) => error)
      expect(isBotsUnsupported(failure)).toBe(true)
      expect(String(plainBotError('bots.chat.list', refusal('forbidden', 'setting_off')))).toContain('doesn’t let this phone use its bots')
      expect(isBotsUnsupported(plainBotError('bots.chat.list', refusal('forbidden', 'setting_off')))).toBe(false)
      // Only a computer that still answers this ask itself says so; Allow on a full-access grant and a phone at Use keep their words.
      expect((plainBotError('bots.asks.answer', refusal('forbidden', 'answer_on_computer')) as Error).message).toBe('Answer this on the computer.')
      expect((plainBotError('bots.asks.answer', refusal('forbidden', 'full_access_needed')) as Error).message).toBe('Allow this on the computer.')
      expect(isBotsUnsupported(plainBotError('bots.asks.answer', refusal('forbidden')))).toBe(true)
      expect((plainBotError('bots.reminders.cancel', refusal('stream_unknown')) as Error).message).toBe('This reminder is gone.')
      expect((plainBotError('bots.get', refusal('stream_unknown')) as Error).message).toBe('This bot is gone.')
      // The sync session carries the reason in the cause chain.
      const wire = fromWireError({ code: 'forbidden', message: 'Not permitted.', retryable: false, cause: [{ code: 'forbidden.setting_off', message: 'Not permitted.' }] })
      expect(wire.reason).toBe('setting_off')
      expect(fromWireError({ code: 'forbidden', message: 'Not permitted.', retryable: false }).reason).toBeUndefined()
      const offline = Object.assign(new Error('The computer is offline.'), { code: 'route_unreachable' })
      expect(plainBotError('bots.get', offline)).toBe(offline)
    })

    it('reads an older computer’s detail without reminders, and only raster images', () => {
      expect(parseDetail({ summary: { id: 'b1' }, permissions: [], runs: [] })).not.toHaveProperty('reminders')
      expect(parseDetail({ summary: { id: 'b1' }, permissions: [], runs: [], reminders: [{ id: 'r', dueAt: 'x', text: 'Pay', work: true }, { id: 'bad' }] })?.reminders).toEqual([{ id: 'r', dueAt: 'x', text: 'Pay', work: true }])
      expect(parseMemory({})).toBeUndefined()
      expect(parseAttachmentPart({ mime: 'image/svg+xml', size: 5, offset: 0, dataB64: 'PHN2Zz4=' })).toBeUndefined()
      expect(parseAttachmentPart({ mime: 'image/png', size: 5, offset: 0, dataB64: '<script>' })).toBeUndefined()
      expect(parseAttachmentPart({ mime: 'image/png', size: 2, offset: 0, dataB64: btoa('abc') })).toBeUndefined()
      expect(parseBotMessage({ seq: 1, id: 'm', author: 'owner', text: '', attachments: [{ name: 'a.png', mime: 'image/png', image: true }, { name: 'b.pdf' }] })?.attachments).toEqual([{ name: 'a.png', mime: 'image/png', image: true }, { name: 'b.pdf' }])
      expect(parseBotMessage({ seq: 1, id: 'm', author: 'owner', text: 'x', clientRequestId: 'r1' })?.clientRequestId).toBe('r1')
    })
  })

  describe('bot chat helpers', () => {
    it('quotes the first line of a message', () => {
      expect(quoteOf({ seq: 1, id: 'm', at: 'now', author: 'bot', kind: 'text', text: '\n  First line\nSecond', chips: [] })).toEqual({ id: 'm', author: 'bot', text: 'First line' })
    })
    it('says times and elapsed work plainly', () => {
      const now = new Date('2026-11-11T12:00:00')
      expect(botMessageTime('2026-11-10T09:00:00', now)).toBe('Yesterday')
      expect(workElapsed(new Date(now.getTime() - 30_000).toISOString(), now.getTime())).toBe('just now')
      expect(workElapsed(new Date(now.getTime() - 80 * 60_000).toISOString(), now.getTime())).toBe('1 h 20 min')
    })
  })

  describe('the bot chat’s groups, pins and pictures', () => {
    const at = (minutes: number) => new Date(Date.UTC(2026, 10, 12, 10, minutes)).toISOString()
    it('groups one sender’s messages within ten minutes, with a day line per day', () => {
      const places = placeMessages([
        { author: 'bot', at: at(0) }, { author: 'bot', at: at(5) }, { author: 'owner', at: at(6) }, { author: 'owner', at: at(30) },
      ], new Date(at(40)))
      expect(places.map((place) => [place.starts, place.ends])).toEqual([[true, false], [false, true], [true, true], [true, true]])
      expect(places[0].day).toBe('Today')
      expect(places[1].day).toBeUndefined()
    })
    it('gives a message whose time cannot be read a group of its own, and no day', () => {
      const places = placeMessages([{ author: 'bot', at: at(0) }, { author: 'bot', at: '' }, { author: 'bot', at: 'soon' }], new Date(at(40)))
      expect(places.map((place) => [place.starts, place.day])).toEqual([[true, 'Today'], [true, undefined], [true, undefined]])
    })
    it('labels reminders and work reports', () => {
      expect(botMessageLabel({ id: 'bm_rem_1', kind: 'run_report', author: 'bot' })).toBe('Reminder')
      expect(botMessageLabel({ id: 'bm_x', kind: 'run_report', author: 'bot' })).toBe('Work report')
      expect(botMessageLabel({ id: 'bm_x', kind: 'text', author: 'bot' })).toBeUndefined()
    })
    it('pins the newest open ask and the bot’s error, each pointing at its message', () => {
      const messages = [
        { seq: 1, id: 'a', at: at(0), author: 'bot' as const, kind: 'text' as const, text: '', chips: [], ask: { askId: 'k', title: 'read Gmail', note: '', status: 'open' as const } },
        { seq: 2, id: 'e', at: at(1), author: 'bot' as const, kind: 'error' as const, text: '', chips: [], error: { text: 'Gmail sign-in expired' } },
      ]
      expect(pinnedOf(messages, { name: 'Pip', error: { text: 'Gmail sign-in expired' } })).toEqual([
        { kind: 'ask', id: 'a', text: 'Pip wants to read Gmail' },
        { kind: 'error', id: 'e', text: 'Gmail sign-in expired' },
      ])
      expect(pinnedOf([], { name: 'Pip' })).toEqual([])
    })
    it('keeps each message once, in order', () => {
      const one = { seq: 2, id: 'b', at: at(0), author: 'bot' as const, kind: 'text' as const, text: 'old', chips: [] }
      const merged = upsertMessages([one], [{ ...one, text: 'new' }, { ...one, seq: 1, id: 'a' }])
      expect(merged.map((message) => `${message.id}:${message.text}`)).toEqual(['a:old', 'b:new'])
    })
    it('shows only raster data images, and never loads a web image', () => {
      expect(botImageSource('data:image/png;base64,iVBORw0KGgo=').kind).toBe('data')
      expect(botImageSource('data:image/svg+xml;base64,PHN2Zz4=').kind).toBe('blocked')
      expect(botImageSource('https://example.com/a.png').kind).toBe('link')
      expect(botImageSource('/Users/me/a.png').kind).toBe('blocked')
    })
    it('reads a picture by its path only inside the chat bot’s own files folder', () => {
      const folder = '/home/me/.mousse/profiles/p1/bots/files/bot-1'
      expect(botImageSource(`${folder}/shots/v2/1-home.png`, 'bot-1')).toEqual({ kind: 'file', ref: 'shots/v2/1-home.png' })
      expect(botImageSource(`file://${folder}/my%20shot.png`, 'bot-1')).toEqual({ kind: 'file', ref: 'my shot.png' })
      expect(botImageSource('C:\\Users\\me\\.mousse\\profiles\\p1\\bots\\files\\bot-1\\a.webp', 'bot-1')).toEqual({ kind: 'file', ref: 'a.webp' })
      // Another bot's folder, a path out of the folder, a file that is not a picture, or no bot: its name only.
      expect(botImageSource(`${folder}/a.png`, 'bot-2').kind).toBe('blocked')
      expect(botImageSource(`${folder}/../bot-2/a.png`, 'bot-1').kind).toBe('blocked')
      expect(botImageSource(`${folder}/logo.svg`, 'bot-1').kind).toBe('blocked')
      expect(botImageSource(`${folder}/a.png`).kind).toBe('blocked')
    })
  })

  describe('bots on the phone', () => {
    it('shows the chat in groups, with labels, pictures and the open ask pinned', async () => {
      // The demo chat's newest messages are minutes old: pin the clock to midday so they stay "Today" near midnight.
      const midday = new Date()
      midday.setHours(12, 0, 0, 0)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(midday)
      onTestFinished(() => { vi.useRealTimers() })
      // jsdom has no object URLs.
      Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:picture'), revokeObjectURL: vi.fn() })
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
      expect(await screen.findByText('Reminder')).toBeInTheDocument()
      expect(screen.getAllByRole('separator').map((line) => line.textContent)).toContain('Today')
      // The owner's attached picture is read from the computer; the reply's data image shows inline; the web one is a link.
      expect(await screen.findByRole('button', { name: 'Open image: receipt.png' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Open image: Mail this week' })).toBeInTheDocument()
      // A picture the reply names in Pip's files folder is read from the computer too.
      expect(await screen.findByRole('button', { name: 'Open image: Spending by week' })).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'the bank’s site' })).toBeInTheDocument()
      expect(within(screen.getByRole('status', { name: 'Waiting on you' })).getByRole('button', { name: /^Pip wants to read your Gmail/ })).toBeInTheDocument()
      // One face per group: Pip's first two messages share one.
      expect(document.querySelectorAll('.bot-msg--bot.is-group-start').length).toBeLessThan(document.querySelectorAll('.bot-msg--bot').length)
    })

    it('lists reminders, permissions, automations and opens Memory from the bot’s page', async () => {
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
      // The name in the header opens the page on Settings: what it can use, and its memory.
      fireEvent.click(await screen.findByRole('button', { name: 'About Pip' }))
      expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
      fireEvent.click(await screen.findByRole('button', { name: 'Remove search the web' }))
      await waitFor(() => expect(screen.queryByText('Search the web')).not.toBeInTheDocument())
      // Now holds what it owns: its reminders and automations.
      fireEvent.click(screen.getByRole('tab', { name: 'Now' }))
      expect(screen.getByRole('heading', { level: 1, name: 'Now' })).toBeInTheDocument()
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel reminder: Pay the electricity bill' }))
      await waitFor(() => expect(screen.queryByText('Pay the electricity bill')).not.toBeInTheDocument())
      fireEvent.click(screen.getByRole('button', { name: 'Remove every day · 08:00' }))
      expect(await screen.findByText(/Only when you message it/)).toBeInTheDocument()
      // Open the dedicated Memory sheet from Settings and forget one entry with confirmation.
      fireEvent.click(screen.getByRole('tab', { name: 'Settings' }))
      fireEvent.click(screen.getByTestId('bot-about-memory-open'))
      const entryText = await screen.findByText('No em dashes in summaries.')
      const entryRow = entryText.closest('li')!
      fireEvent.click(within(entryRow).getByRole('button', { name: 'Forget' }))
      const confirmGroup = within(entryRow).getByRole('group', { name: 'Forget this?' })
      fireEvent.click(within(confirmGroup).getByRole('button', { name: 'Forget' }))
      await waitFor(() => expect(screen.queryByText('No em dashes in summaries.')).not.toBeInTheDocument())
      expect(screen.getByText('Mail from the bank always needs me.')).toBeInTheDocument()
    })

    it('lists the bots in the Bots tab and opens a bot’s chat', async () => {
      renderApp({ signedIn: true })
      fireEvent.click(await screen.findByRole('tab', { name: 'Bots' }))
      const roster = await screen.findByRole('region', { name: 'Bots' })
      expect(within(roster).getByRole('button', { name: 'Message Pip' })).toBeInTheDocument()
      expect(screen.getAllByLabelText('1 unread').length).toBeGreaterThan(0)
      expect(within(roster).getByLabelText('1 unread')).toBeInTheDocument()
      fireEvent.click(within(roster).getByRole('button', { name: 'Message Pip' }))
      expect(await screen.findByText(/sort your inbox/)).toBeInTheDocument()
      expect(screen.getByRole('group', { name: 'Pip wants to read your Gmail' })).toBeInTheDocument()
    })

    it('sends a message and shows the bot’s reply', async () => {
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
      const input = await screen.findByPlaceholderText('Message Juno')
      fireEvent.change(input, { target: { value: 'Is Windows slow again?' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await waitFor(() => expect([...document.querySelectorAll('.bot-you-bubble')].map((bubble) => bubble.textContent)).toContain('Is Windows slow again?'))
      await waitFor(() => expect(screen.getByText(/I noted/)).toBeInTheDocument(), { timeout: 4000 })
    })

    it('attaches files and dictates in the bot composer, as in a thread', async () => {
      Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:thumb'), revokeObjectURL: vi.fn() })
      const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
      const input = await screen.findByPlaceholderText('Message Juno')
      // One row, as the phone app's: emoji, attach and the microphone in the field, send beside it.
      const form = input.closest('form')!
      expect(form).toHaveClass('m-composer--inline')
      const field = form.querySelector('.m-composer__field')!
      for (const name of ['Emoji', 'Attach files', 'Voice input']) expect(within(field as HTMLElement).getByRole('button', { name })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))
      // A bot takes documents too: Files beside Camera and Photos.
      const sheet = await screen.findByRole('dialog', { name: 'Attach' })
      for (const name of [/Camera/, /Photos/, /Files/]) expect(within(sheet).getByRole('button', { name })).toBeInTheDocument()
      fireEvent.click(within(sheet).getByRole('button', { name: /Files/ }))
      expect(screen.queryByRole('dialog', { name: 'Attach' })).not.toBeInTheDocument()
      const picker = screen.getByTestId('composer-file-input')
      // Any type of file, not only images.
      expect(picker).not.toHaveAttribute('accept')

      const png = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' })
      const pdf = new File([new Uint8Array([37, 80, 68, 70])], 'notes.pdf', { type: 'application/pdf' })
      const svg = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' })
      fireEvent.change(picker, { target: { files: [png, pdf, svg] } })
      expect(await screen.findByRole('button', { name: 'Remove shot.png' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Remove notes.pdf' })).toBeInTheDocument()
      // The image shows a thumbnail; any other type, SVG too, is a file tile with its name.
      expect(document.querySelector('.m-tile--picture img')).toHaveAttribute('src', 'blob:thumb')
      expect(screen.getByRole('group', { name: 'logo.svg' })).toHaveTextContent('logo.svg')
      expect(screen.getByRole('button', { name: 'Remove logo.svg' })).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      // Files without words leave the box empty: the microphone stays, and Send can send them.
      expect(within(field as HTMLElement).getByRole('button', { name: 'Voice input' })).toBeEnabled()
      expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()

      // Removing one gives its thumbnail back; the other files go with the message.
      fireEvent.click(screen.getByRole('button', { name: 'Remove shot.png' }))
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:thumb')
      fireEvent.change(input, { target: { value: 'Summarize this' } })
      // Words: the microphone stays, as in a thread.
      expect(within(field as HTMLElement).getByRole('button', { name: 'Voice input' })).toBeEnabled()
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      const session = await waitFor(() => {
        const value = (connection as unknown as { lastSession?: { bots: { sent: Array<{ text: string; files?: string[] }> } } }).lastSession
        expect(value?.bots.sent.at(-1)).toMatchObject({ text: 'Summarize this', files: ['notes.pdf', 'logo.svg'] })
        return value!
      })
      expect(session.bots.sent).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Remove notes.pdf' })).not.toBeInTheDocument()
      await waitFor(() => expect([...document.querySelectorAll('.bot-file-card__name')].map((name) => name.textContent)).toEqual(expect.arrayContaining(['notes.pdf', 'logo.svg'])))
      expect(within(field as HTMLElement).getByRole('button', { name: 'Voice input' })).toBeEnabled()
    })

    it('leaves out a file over the computer’s limit in the bot composer, with that limit, and takes a large video below it', async () => {
      Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:thumb'), revokeObjectURL: vi.fn() })
      const { FakeBots } = await import('../../src/ui/dev/fakeBots')
      vi.spyOn(FakeBots.prototype, 'fileLimit').mockResolvedValue(50 * 1024 * 1024)
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
      await screen.findByPlaceholderText('Message Juno')
      const sized = (name: string, size: number) => Object.defineProperty(new File([new Uint8Array(8)], name, { type: 'video/mp4' }), 'size', { value: size })
      fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [sized('short.mp4', 40 * 1024 * 1024), sized('long.mp4', 120 * 1024 * 1024)] } })
      expect(await screen.findByRole('button', { name: 'Remove short.mp4' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Remove long.mp4' })).not.toBeInTheDocument()
      expect(await screen.findByText('long.mp4 is larger than 50 MB, the most this computer takes in one file.')).toBeInTheDocument()
    })

    it('asks the computer’s file limit again when the link comes back, so an update while the chat is open counts', async () => {
      Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:thumb'), revokeObjectURL: vi.fn() })
      const bot: ListBot = { id: 'b1', name: 'Pip', description: '', look: { kind: 'blob', colour: 'amber', eyes: 'round', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
      // An older computer first (25 MB), then the same computer updated while the chat stayed open (2 GB).
      const fileLimit = vi.fn(async () => 25 * 1024 * 1024)
      const bots = { ...fakeFollow, chat: vi.fn(async () => ({ messages: [] })), markRead: vi.fn(async () => undefined), fileLimit } as unknown as ComputerBots
      const { rerender } = render(<BotChat bot={bot} bots={bots} live />)
      await waitFor(() => expect(fileLimit).toHaveBeenCalledTimes(1))
      rerender(<BotChat bot={bot} bots={bots} live={false} />)
      fileLimit.mockResolvedValue(2 * 1024 * 1024 * 1024)
      rerender(<BotChat bot={bot} bots={bots} live />)
      await waitFor(() => expect(fileLimit).toHaveBeenCalledTimes(2))
      const video = Object.defineProperty(new File([new Uint8Array(8)], 'trip.mp4', { type: 'video/mp4' }), 'size', { value: 100 * 1024 * 1024 })
      fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [video] } })
      expect(await screen.findByRole('button', { name: 'Remove trip.mp4' })).toBeInTheDocument()
      expect(screen.queryByText(/larger than/)).not.toBeInTheDocument()
    })

    it('answers an ask from the chat', async () => {
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
      const ask = await screen.findByRole('group', { name: 'Pip wants to read your Gmail' })
      fireEvent.click(within(ask).getByRole('button', { name: 'Allow' }))
      expect(await screen.findByText('You let Pip read your Gmail')).toBeInTheDocument()
      expect(screen.queryByRole('group', { name: 'Pip wants to read your Gmail' })).not.toBeInTheDocument()
    })

    it('makes a new bot and opens its chat', async () => {
      renderApp({ signedIn: true })
      fireEvent.click(await screen.findByRole('tab', { name: 'Bots' }))
      fireEvent.click(await screen.findByRole('button', { name: 'New bot' }))
      // The sheet loads the first time it opens, which can take a while when the whole suite runs.
      // Look first, then What it does, whose Next waits for a sentence.
      fireEvent.click(await screen.findByRole('button', { name: 'Next' }, { timeout: 5000 }))
      expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
      fireEvent.change(screen.getByLabelText('What should it do?'), { target: { value: 'Tell me which PRs wait for me.' } })
      fireEvent.click(screen.getByRole('button', { name: 'Next' }))
      // Computer: one that makes bots is picked already.
      await waitFor(() => expect(screen.getByRole('radio', { checked: true })).toBeInTheDocument())
      // Then Next through the steps the computer offers, to Review and Create bot.
      for (let steps = 0; steps < 6 && !screen.queryByRole('button', { name: 'Create bot' }); steps += 1) {
        await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled())
        fireEvent.click(screen.getByRole('button', { name: 'Next' }))
      }
      fireEvent.click(screen.getByRole('button', { name: 'Create bot' }))
      expect(await screen.findByPlaceholderText(/^Message /)).toBeInTheDocument()
    })
  })
})

describe('botChatFind', () => {
  function message(overrides: Partial<BotChatMessage>): BotChatMessage {
    return { seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: '', chips: [], ...overrides }
  }
  const rowsOf = (messages: BotChatMessage[]): BotChatRow[] => messages.map((item) => ({ kind: 'message', message: item }))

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

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    installMatchMedia()
  })
  afterEach(() => vi.unstubAllGlobals())

  describe('find in a bot chat', () => {
    it('counts every occurrence and says the count in words', () => {
      const matches = findBotMatches(rowsOf([
        message({ id: 'a', text: 'Deploy now, deploy later' }),
        message({ id: 'b', author: 'owner', text: 'No match here' }),
        message({ id: 'c', text: 'The DEPLOY failed' }),
      ]), ' deploy ')
      expect(matches.map((match) => [match.messageId, match.index, match.ordinal])).toEqual([['a', 0, 0], ['a', 1, 1], ['c', 2, 0]])
      expect(botFindCount(2, 12, 'x', false)).toBe('3 of 12')
      expect(botFindCount(2, 12, 'x', true)).toBe('3 of 12…')
      expect(botFindCount(0, 0, 'x', false)).toBe('No matches')
      expect(botFindCount(0, 0, 'x', true)).toBe('Searching…')
      expect(botFindCount(0, 0, '  ', false)).toBe('')
    })

    it('finds the ranges of a match in the words of a row, across inline elements and never in its buttons', () => {
      const article = document.createElement('article')
      article.innerHTML = '<div class="bot-msg__meta"><button>deploy</button></div><div class="bot-msg__text"><p>Run de<strong>ploy</strong> and deploy</p></div>'
      const ranges = findRanges(article, 'deploy')
      expect(ranges.map((range) => range.toString())).toEqual(['deploy', 'deploy'])
    })

    it('starts at the newest match and keeps the current one while older pages come in', () => {
      const newer = message({ seq: 5, id: 'new', text: 'invoice paid' })
      const older = message({ seq: 1, id: 'old', text: 'invoice sent' })
      const reveal = vi.fn(async () => null)
      const props = { botId: 'b', hasMore: false, loadOlder: async () => false, scroller: { current: null }, reveal }
      const { result, rerender } = renderHook((rows: BotChatRow[]) => useBotChatFind({ ...props, rows }), { initialProps: rowsOf([message({ id: 'x', text: 'hello' }), newer]) })
      act(() => result.current.openFind())
      act(() => result.current.setQuery('invoice'))
      expect(result.current.count).toBe('1 of 1')
      expect(result.current.currentMessageId).toBe('new')
      rerender(rowsOf([older, message({ id: 'x', text: 'hello' }), newer]))
      expect(result.current.currentMessageId).toBe('new')
      expect(result.current.count).toBe('2 of 2')
      act(() => result.current.prev())
      expect(result.current.currentMessageId).toBe('old')
      expect(result.current.count).toBe('1 of 2')
      act(() => result.current.prev())
      expect(result.current.count).toBe('2 of 2')
      act(() => result.current.closeFind())
      expect(result.current.open).toBe(false)
      expect(result.current.query).toBe('')
      expect(result.current.currentMessageId).toBeUndefined()
    })

    it('shows one tidy row with the count, steps and close, outlines the current message and clears it on close', async () => {
      const bot: ListBot = { id: 'b1', name: 'Pip', description: '', look: { kind: 'blob', colour: 'amber', eyes: 'round', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
      const messages = [
        message({ seq: 1, id: 'm1', text: 'The invoice is due' }),
        message({ seq: 2, id: 'm2', author: 'owner', text: 'Pay the invoice' }),
        message({ seq: 3, id: 'm3', text: 'Paid the invoice' }),
      ]
      const bots = { ...fakeFollow, chat: vi.fn(async () => ({ messages })), markRead: vi.fn(async () => undefined) } as unknown as ComputerBots
      const { container, rerender } = render(<BotChat bot={bot} bots={bots} findSignal={0} />)
      await screen.findByText('Paid the invoice')
      rerender(<BotChat bot={bot} bots={bots} findSignal={1} />)
      const bar = screen.getByRole('search', { name: 'Find in chat' })
      const field = screen.getByRole('searchbox', { name: 'Find in chat' })
      fireEvent.change(field, { target: { value: 'invoice' } })
      expect(await screen.findByText('3 of 3')).toBeInTheDocument()
      await waitFor(() => expect(container.querySelector('.is-found')).toHaveAttribute('data-message-id', 'm3'))
      // Enter goes up the chat, to older matches, as the up arrow does.
      fireEvent.keyDown(field, { key: 'Enter' })
      expect(screen.getByText('2 of 3')).toBeInTheDocument()
      expect(container.querySelector('.is-found')).toHaveAttribute('data-message-id', 'm2')
      fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
      expect(screen.getByText('3 of 3')).toBeInTheDocument()
      expect(bar.querySelectorAll('button')).toHaveLength(3)

      fireEvent.change(field, { target: { value: 'nothing like it' } })
      expect(screen.getByText('No matches')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Previous match' })).toBeDisabled()
      expect(container.querySelector('.is-found')).toBeNull()

      fireEvent.change(field, { target: { value: 'invoice' } })
      fireEvent.click(screen.getByRole('button', { name: 'Close find' }))
      expect(screen.queryByRole('search', { name: 'Find in chat' })).toBeNull()
      expect(container.querySelector('.is-found')).toBeNull()
    })
  })
})
