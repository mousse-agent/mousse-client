// What was written in a Group and is not in its channel yet, across the end of the app, a sign-out and lost access. A
// made-up server and the phone's storage stay, and each `start` loads the app anew: nothing of its memory is left.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { base64ToBytes } from '../../src/connection/speech'
import type { ThreadCacheBackend, ThreadCacheRow } from '../../src/connection/threadCache'
import { FILE_METHODS, type Changed, type GroupInfo, type GroupsSource, type Message, type Request, type Send, type WatchedBy } from '../../src/ui/groups/contract'
import { atlas } from './atlas'
import { fakeIndexedDb } from './fakeIndexedDb'
import { hold } from './held'
import { whole, wholePage } from './whole'

const phone = vi.hoisted(() => ({
  secrets: new Map<string, string>(), /** Secure storage can't be read now. */ locked: false, source: undefined as unknown,
  /** What the phone saved of the Groups themselves, when the test keeps that too. */
  saved: undefined as Map<string, { row: ThreadCacheRow; data: string }> | undefined, /** It is read only after this. */ reading: undefined as Promise<void> | undefined,
}))
vi.mock('../../src/connection/threadCache', async original => ({
  ...await original<typeof import('../../src/connection/threadCache')>(),
  indexedDbThreadCacheBackend: (): ThreadCacheBackend | undefined => {
    const { saved } = phone
    return saved && {
      rows: async () => [...saved.values()].map(({ row }) => row), get: async key => { await phone.reading; return saved.get(key)?.data },
      put: async (row, data) => { saved.set(row.key, { row, data }) }, touch: async () => {}, delete: async keys => { for (const key of keys) saved.delete(key) },
    }
  },
}))
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  SecureStorage: {
    getItem: async (key: string) => { if (phone.locked) throw new Error('locked'); return phone.secrets.get(key) ?? null },
    setItem: async (key: string, value: string) => { if (phone.locked) throw new Error('locked'); phone.secrets.set(key, value) },
    get: async (key: string) => { if (phone.locked) throw new Error('locked'); return phone.secrets.get(key) ?? null },
    set: async (key: string, value: string) => { if (phone.locked) throw new Error('locked'); phone.secrets.set(key, value) },
    keys: async () => [...phone.secrets.keys()], removeItem: async (key: string) => { phone.secrets.delete(key) },
  },
}))
vi.mock('@capacitor/core', async original => ({
  ...await original<typeof import('@capacitor/core')>(),
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => false, getPlatform: () => 'android', convertFileSrc: (path: string) => path },
}))
vi.mock('../../src/ui/groups/native', async original => ({ ...await original<typeof import('../../src/ui/groups/native')>(), nativeGroups: () => phone.source }))

// Each start loads the whole app anew, which takes long on a busy machine.
vi.setConfig({ testTimeout: 20_000 })

const PRIVATE = ['groups.audience', ...['preview', 'list', 'open', 'start', 'send', 'drafts.list', 'drafts.save'].map(name => `groups.private.${name}`)]
let store: ReturnType<typeof fakeIndexedDb>
/** The messages the phone keeps, not the bytes of their files. */
const kept = () => [...store.rows.keys()].filter(key => key.split('\n').length === 3)

type Sent = Send & { clientMessageIds?: string[]; uploadId?: string; offset?: string; data?: string; name?: string; type?: string; size?: string; sha256?: string }
/** The server and, as the Groups client of the phone, what it knows of its own sends. They outlive the app. */
function world() {
  const group: GroupInfo = { ...atlas(), channels: [{ channelId: 'g', name: 'general', isGeneral: true, unread: 0 }, { channelId: 'p', name: 'plans', isGeneral: false, unread: 0 }] }
  const state = { profile: 'one' as string | undefined, /** The check of the sign-in fails with this. */ trouble: '', session: 1, groups: [group], adminsOnly: false, offline: false, bots: ['notes'], taken: [] as (Message & { input: Send })[],
    /** Private conversations with Jo, and the version of who reads them. */
    talks: [] as { groupId: string; channelId: string; conversationId: string; startedBy: string; said: { clientMessageId: string; text: string }[] }[], readers: 1,
    /** A live watch of the Group comes up when it is asked for. */
    watched: true,
    /** The client could not read who owns the Group: it lists no private conversation, and says nothing of why. */
    ownerUnread: false,
    /** What is written behind a lock, as the other devices of the person see it. */
    drafts: [] as { id: string; draft: unknown }[] }
  /** Nothing private goes without the Group's live watch, nor before it was asked what the Group offers since it came up. */
  let live: { by: Set<WatchedBy>; up?: boolean; offered?: boolean } = { by: new Set() }
  const sends: Send[] = [], edits: { opId: string; text: string }[] = [], uploads = new Map<string, { name: string; sha256: string; size: number; had: number[] }>()
  /** The next calls of a method, instead of the usual answer. */
  const next: Record<string, ((usual: () => Promise<unknown>) => Promise<unknown>)[]> = {}
  function take(input: Send) {
    // As the phone's client: the same message is the same words, time and files, whatever their uploads are called.
    const same = (one: Send) => JSON.stringify({ ...one, files: one.files?.map(id => uploads.get(id)!.sha256) })
    const known = state.taken.find(message => message.input.clientMessageId === input.clientMessageId)
    if (known && same(known.input) !== same(input)) throw { code: 'id_conflict' }
    const row = known ?? { messageId: `m${state.taken.length + 1}`, sequence: String(state.taken.length + 1), memberId: 'mina', text: input.text, input }
    if (!known) state.taken.push(row)
    return { groupId: input.groupId, channelId: input.channelId, clientMessageId: input.clientMessageId, messageId: row.messageId, sequence: row.sequence }
  }
  /** Private conversations as the phone's client answers: the same message arrives once, and only for the readers it was written for. */
  function privately(method: string, input: { channelId: string; conversationId?: string; clientMessageId: string; text: string; mentions: string[]; audienceVersion: number }) {
    const talk = state.talks.find(({ conversationId }) => conversationId === input.conversationId)
    if (method === 'groups.private.list') return { conversations: state.talks.filter(({ channelId }) => !state.ownerUnread && channelId === input.channelId).map(({ said, ...one }) => ({ ...one, audience: audience(), head: String(said.length), count: said.length, unread: 0 })) }
    if (method === 'groups.private.preview' || (method === 'groups.audience' && !input.conversationId)) return audience()
    if (method === 'groups.private.drafts.save') {
      const { opId, replaces, draft } = input as unknown as { opId: string; replaces: string | null; draft: unknown }
      state.drafts = [...state.drafts.filter(({ id }) => id !== replaces), ...(draft ? [{ id: opId, draft }] : [])]
    }
    if (method.startsWith('groups.private.drafts.')) return { drafts: structuredClone(state.drafts) }
    if (method !== 'groups.private.start' && !talk) throw { code: 'not_available' }
    if (method === 'groups.audience') return audience()
    if (method === 'groups.private.open') return { groupId: 'atlas', channelId: talk!.channelId, head: String(talk!.said.length), messages: talk!.said.map((one, at) => ({ messageId: `${talk!.conversationId}-${at}`, sequence: String(at + 1), memberId: 'mina', text: one.text })) }
    const known = state.talks.find(({ said }) => said.some(one => one.clientMessageId === input.clientMessageId))
    if (!known && input.audienceVersion !== state.readers) throw { code: 'readers_changed' }
    const into = known ?? talk ?? { groupId: 'atlas', channelId: input.channelId, conversationId: `t${state.talks.length + 1}`, startedBy: 'mina', said: [] }
    if (!state.talks.includes(into)) state.talks.push(into)
    if (!known) into.said.push(input)
    const receipt = { clientMessageId: input.clientMessageId, messageId: 'x', sequence: '1' }
    return method === 'groups.private.start' ? { conversation: { ...into, audience: audience(), head: '1', count: 1, unread: 0 }, receipt } : receipt
  }
  const audience = () => ({ version: state.readers, everyone: false, laterReadEarlier: false, bots: [], readers: [{ memberId: 'mina', name: 'Mina', why: 'you' }, { memberId: 'jo', name: 'Jo', why: 'chosen' }, ...(state.readers > 1 ? [{ memberId: 'kim', name: 'Kim', why: 'chosen' }] : [])] })
  async function usual(method: string, input: Sent): Promise<unknown> {
    if (state.offline) throw { code: 'offline' }
    if (method === 'groups.list') return { groups: structuredClone(state.groups) }
    if (method === 'groups.features') { live.offered = live.up; return { methods: [...FILE_METHODS, ...live.up ? PRIVATE : []] } }
    if (method === 'groups.files.part') {
      const upload = uploads.get(input.uploadId!)!
      for (const byte of base64ToBytes(input.data!)) upload.had.push(byte)
      return { uploadId: input.uploadId, offset: String(upload.had.length), complete: upload.had.length === upload.size }
    }
    const found = state.groups.find(({ groupId }) => groupId === input.groupId)
    if (!found) throw { code: 'access_denied' }
    if (found.unreachable) throw { code: found.unreachable }
    if (method === 'groups.info') return structuredClone(found)
    if (method.startsWith('groups.private.') || method === 'groups.audience') {
      if (!live.offered && (method !== 'groups.audience' || 'conversationId' in input)) throw { code: 'not_available' }
      return privately(method, input as never)
    }
    const channel = found.channels.find(({ channelId }) => channelId === input.channelId)
    if (!channel) throw { code: 'not_found' }
    if (method === 'groups.send') return take(input)
    if (method === 'groups.messages.edit') {
      const { messageId, text } = input as Sent & { messageId: string }, { input: sent, ...message } = state.taken.find(one => one.messageId === messageId)!
      state.taken = state.taken.map(one => (one.messageId === messageId ? { ...one, text } : one))
      return { state: 'saved', message: whole({ ...message, clock: '99', version: 'v1', text }) }
    }
    if (method === 'groups.files.begin') {
      expect(Object.keys(input).sort()).toEqual(['channelId', 'groupId', 'name', 'sha256', 'size', 'type'])
      const uploadId = `u${uploads.size + 1}`
      uploads.set(uploadId, { name: input.name!, sha256: input.sha256!, size: Number(input.size), had: [] })
      return { uploadId, offset: '0', complete: false }
    }
    if (method === 'groups.open') {
      const messages = state.taken.filter(message => message.input.channelId === input.channelId).map(({ input: sent, ...message }) =>
        ({ ...message, ...(input.clientMessageIds?.includes(sent.clientMessageId) ? { clientMessageId: sent.clientMessageId } : {}) }))
      return wholePage({ groupId: 'atlas', channelId: input.channelId, head: String(state.taken.length), messages })
    }
    return { ...channel, groupId: found.groupId, revision: found.revision, memberIds: found.members.map(({ memberId }) => memberId), botIds: state.bots, canManage: false, adminsOnly: state.adminsOnly, muted: false }
  }
  const request = ((method: string, input: Send) => {
    if (method === 'groups.send' || method === 'groups.private.start' || method === 'groups.private.send') sends.push(structuredClone(input))
    if (method === 'groups.messages.edit') edits.push(structuredClone(input as never))
    const planned = next[method]?.shift()
    return planned ? planned(() => usual(method, input)) : usual(method, input)
  }) as unknown as Request
  let reset!: () => void, again!: () => void, tell!: (event: Changed) => void
  const source: GroupsSource = {
    async session() {
      if (state.trouble) throw { code: state.trouble }
      if (!state.profile) return undefined
      live = { by: new Set() }
      return {
        profileId: state.profile, sessionId: `s${state.session}`, writable: false, manage: true, chat: true, request, listsPrivate: () => live.up === true,
        async watch(groupId, _, __, by = 'screen') {
          if (by === 'waiting' && live.by.size) return
          if (by === 'screen') live.by.delete('waiting')
          live.by.add(by)
          if (live.up || !state.watched) return
          live.up = true
          tell({ groupId, reason: 'coverage' })
          tell({ groupId, reason: 'watched' })
        },
        async unwatch(groupId, by = 'screen') {
          if (!live.by.delete(by) || live.by.size) return
          const { up } = live
          live = { by: new Set() }
          if (up) tell({ groupId, reason: 'permissions', what: 'private' })
        },
      }
    },
    listen: async (notify, signedIn) => { tell = notify; again = () => notify({ groupId: '', reason: 'discovery' }); reset = signedIn; return () => {} },
  }
  return { state, sends, edits, uploads, next, source, watches: () => (live.up ? [...live.by].join() : undefined), listAgain: () => again(), signInChanged: () => reset() }
}
let server: ReturnType<typeof world>
let end: (() => Promise<void>) | undefined

/** How much is encrypted, opened or hashed now: a busy computer takes its time for it. */
let sealing = 0
/**
 * The app starts, with nothing in memory. `shown`: on the Groups tab. Its list has a live watch of its own, and either that
 * or what the phone kept may come first: a test about the watch of a message that waits starts on another tab.
 */
async function start(shown = true) {
  await end?.()
  vi.resetModules()
  phone.source = server.source
  server.state.session++
  const { act, cleanup, fireEvent, getByRole, render, screen, waitFor } = await import('@testing-library/react')
  const { GroupsTree } = await import('../../src/ui/groups/GroupsTree')
  const { useGroups } = await import('../../src/ui/groups/useGroups')
  const { useWaitsToGo } = await import('../../src/ui/groups/sendWaiting')
  const { forgetUnconfirmedSends } = await import('../../src/ui/groups/ChannelChat')
  /** `shown`: the Groups tab is. Elsewhere Groups are read only while something waits to go. */
  function App({ shown }: { shown: boolean }) {
    const waits = useWaitsToGo()
    const directory = useGroups(shown || waits)
    return <>{shown && directory && <GroupsTree directory={directory} />}{waits && <p>waits</p>}</>
  }
  const settle = async () => { for (let quiet = 0; quiet < 4; quiet = sealing ? 0 : quiet + 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)) }) }
  // The process ends: what it was doing says nothing more.
  end = async () => { cleanup(); forgetUnconfirmedSends(); end = undefined }
  const app = {
    screen, settle, waitFor, act,
    async show(shown = true) { view.rerender(<App shown={shown} />); await settle() },
    /** From another screen to a tab beside Groups. */
    async comeBack() { view.unmount(); view = render(<App shown={false} />); await settle() },
    async open(name = 'general') { fireEvent.click(await screen.findByLabelText(`Open #${name}`)); await settle() },
    type: (into: HTMLElement, value: string) => fireEvent.change(into, { target: { value } }),
    box: () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }),
    async press(name: string | RegExp, within: HTMLElement = document.body) { await act(async () => { fireEvent.click(getByRole(within, 'button', { name })) }); await settle() },
    async send(text: string, ...files: File[]) {
      if (files.length) { fireEvent.change(await screen.findByTestId('composer-file-input'), { target: { files } }); await settle() }
      fireEvent.change(app.box(), { target: { value: text } })
      await app.press('Send')
    },
    rows: () => [...document.querySelectorAll('.mg-msg__text')].map(row => row.textContent),
    listAgain: async () => { await act(async () => server.listAgain()); await settle() },
    /** Signed out, or in as `profile`. */
    async signIn(profile?: string) { server.state.profile = profile; server.state.session++; await act(async () => server.signInChanged()); await settle() },
  }
  let view = render(<App shown={shown} />)
  await settle()
  return app
}
const never = () => new Promise<never>(() => {})
const fails = (code: string) => async () => { throw { code } }
/** An earlier run of the app wrote this and was closed as it was on its way, or failed with `code`. */
async function leave(texts: string[], { channel = 'general', code, files = [] }: { channel?: string; code?: string; files?: File[] } = {}) {
  const app = await start()
  await app.open(channel)
  server.sends.length = 0
  server.next['groups.send'] = code ? texts.map(() => fails(code)) : [never]
  for (const text of texts) await app.send(text, ...files)
  await app.waitFor(() => expect(server.sends).toHaveLength(code ? texts.length : 1), { timeout: 4000 })
  delete server.next['groups.send']
  await app.settle()
  await end!()
  return server.sends.splice(0)
}
const pdf = (size = 1_200_000) => new File([Uint8Array.from({ length: size }, (_, at) => at % 251)], 'Prices.pdf', { type: 'application/pdf' })

beforeEach(() => {
  sealing = 0
  for (const name of ['encrypt', 'decrypt', 'digest', 'importKey', 'generateKey'] as const) {
    const own = (crypto.subtle[name] as (...input: unknown[]) => Promise<unknown>).bind(crypto.subtle)
    vi.spyOn(crypto.subtle, name as 'encrypt').mockImplementation((async (...input: unknown[]) => { sealing++; try { return await own(...input) } finally { sealing-- } }) as never)
  }
  store = fakeIndexedDb({ ordered: true })
  // Only this store: what else is saved of the Groups is in memory.
  vi.stubGlobal('indexedDB', { open: (name: string) => {
    if (name === 'mousse-groups-unsent') return store.factory.open()
    const none: { onerror?: () => void } = {}
    queueMicrotask(() => none.onerror?.())
    return none
  } })
  URL.createObjectURL = () => 'blob:1'
  URL.revokeObjectURL = () => {}
  phone.secrets.clear()
  phone.locked = false
  phone.saved = phone.reading = undefined
  server = world()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => { await end?.(); vi.useRealTimers(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('after the app was closed', () => {
  it.each([['the request was lost', () => never()], ['the answer was lost', async (usual: () => Promise<unknown>) => { await usual(); return never() }]] as const)(
    'sends the same message again by itself, with no chat open, and the channel has it once: %s', async (_, answer) => {
      const app = await start()
      await app.open()
      server.next['groups.send'] = [answer]
      await app.send('On my way')
      expect(kept()).toHaveLength(1)
      const again = await start()
      expect(server.sends).toHaveLength(2)
      expect(server.sends[1]).toEqual(server.sends[0])
      expect(server.sends[0]).toEqual({ groupId: 'atlas', channelId: 'g', clientMessageId: expect.stringMatching(/^[0-9a-f]{32}$/), createdAt: expect.any(Number), text: 'On my way', mentions: [] })
      expect(server.state.taken).toHaveLength(1)
      await again.open()
      expect(again.rows()).toEqual(['On my way'])
      expect(store.rows.size).toBe(0)
      // Nothing is left to send.
      await start()
      expect(server.sends).toHaveLength(2)
    })

  it('shows one that went out before its channel was opened from the start, not only once the page has it', async () => {
    await leave(['On my way', ''], { files: [pdf(20)] })
    const app = await start()
    expect(server.state.taken).toHaveLength(2)
    let answer!: () => void
    server.next['groups.open'] = [usual => new Promise<void>(resolve => { answer = resolve }).then(usual)]
    await app.open()
    const [row] = document.querySelectorAll('.mg-msg__text')
    expect(row).toHaveTextContent('On my way')
    expect(app.screen.getAllByText('Prices.pdf')).toHaveLength(2)
    await app.act(async () => answer())
    await app.settle()
    expect(app.rows()).toEqual(['On my way'])
    expect(document.querySelector('.mg-msg__text')).toBe(row)
  })

  it('has Groups read on any tab for as long as something waits to go', async () => {
    await leave(['On my way'])
    server.state.offline = true
    const app = await start()
    await app.show(false)
    expect(app.screen.getByText('waits')).toBeInTheDocument()
    expect(server.sends).toEqual([])
    server.state.offline = false
    await app.signIn('one')
    expect(server.state.taken.map(({ text }) => text)).toEqual(['On my way'])
    expect(app.screen.queryByText('waits')).toBeNull()
  })

  it('sends those of a channel in their order, each after the one before', async () => {
    const written = await leave(['One', 'Two', 'Three'])
    expect(written.map(({ text }) => text)).toEqual(['One'])
    let go!: () => void
    server.next['groups.send'] = [async usual => { await new Promise<void>(resolve => { go = resolve }); return usual() }]
    const app = await start()
    expect(server.sends.map(({ text }) => text)).toEqual(['One'])
    await app.act(async () => go())
    await app.settle()
    expect(server.state.taken.map(({ text }) => text)).toEqual(['One', 'Two', 'Three'])
    expect(kept()).toEqual([])
  })

  it('shows what waits in its place, and takes a page that has it for the receipt', async () => {
    const app = await start()
    await app.open()
    server.next['groups.send'] = [async usual => { await usual(); return never() }]
    await app.send('Seen')
    const again = await start()
    server.next['groups.send'] = [never]
    await again.open()
    expect(again.rows()).toEqual(['Seen'])
    expect(kept()).toEqual([])
  })

  it('leaves one that was not sent to its writer: Retry sends it as it was, Remove deletes it', async () => {
    await leave(['Hold this', 'And this'], { code: 'invalid_input' })
    const app = await start()
    expect(server.sends).toEqual([])
    await app.open()
    expect(app.rows()).toEqual(['Hold this', 'And this'])
    server.next['groups.send'] = [never]
    await app.act(async () => { app.screen.getAllByRole('button', { name: 'Retry' })[0]!.click() })
    await app.press('Remove')
    expect(kept()).toHaveLength(1)
    // Tried again by hand, it goes by itself after the next start.
    await start()
    expect(server.state.taken.map(({ text }) => text)).toEqual(['Hold this'])
    expect(kept()).toEqual([])
  })

  it('brings its files again as they were, and shows them meanwhile', async () => {
    const [before] = await leave(['The prices'], { files: [pdf()] })
    expect(store.rows.size).toBe(3)
    const first = [...server.uploads.values()][0]!
    server.next['groups.files.begin'] = [async usual => { await new Promise(resolve => setTimeout(resolve, 60)); return usual() }]
    const app = await start()
    await app.open()
    expect(app.screen.getByText('Prices.pdf')).toBeInTheDocument()
    expect(app.screen.getByText(/1\.\d MB/)).toBeInTheDocument()
    await app.waitFor(() => expect(server.state.taken).toHaveLength(1), { timeout: 4000 })
    const [, again] = [...server.uploads.values()]
    expect(again).toEqual(first)
    expect(server.sends[0]).toEqual({ ...before, files: ['u2'] })
    await app.settle()
    expect(store.rows.size).toBe(0)
  })

  it('does not send a message whose file was not all kept: its words stay', async () => {
    await leave(['The prices'], { files: [pdf()] })
    // The app was closed before the last write, which says that all of the file is there.
    const [key] = kept(), { sealed, unsealed, groupsKey } = await import('../../src/connection/groupsCache')
    const record = JSON.parse(new TextDecoder().decode(await unsealed(await groupsKey(), store.rows.get(key!) as Uint8Array<ArrayBuffer>)))
    delete record.files[0].sha256
    store.rows.set(key!, await sealed(await groupsKey(), new TextEncoder().encode(JSON.stringify(record))))
    const app = await start()
    await app.open()
    expect(server.sends).toEqual([])
    expect(app.rows()).toEqual(['The prices'])
    expect(app.screen.getByRole('alert')).toHaveTextContent('Retry · Remove')
  })
})

describe('on the phone', () => {
  it('has its words, and the names around them, nowhere to read', async () => {
    await leave(['See you at ten'], { files: [new File(['Twenty posters'], 'Notes.txt', { type: 'text/plain' })] })
    const text = (value: unknown) => new TextDecoder('latin1').decode(value as Uint8Array)
    const rows = JSON.stringify([...store.rows].map(([key, value]) => [key, text(value)]))
    const others = JSON.stringify(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).map(key => [key, localStorage.getItem(key)]))
    // The list of Groups keeps which channel was open, by member ID.
    expect(others).toContain('groups.navigation')
    for (const word of ['See you', 'Twenty', 'Notes', 'Atlas', 'general']) expect(rows + others).not.toContain(word)
    expect(rows).not.toContain('mina')
  })

  it('is sent all the same when the phone can’t keep it', async () => {
    phone.locked = true
    const app = await start()
    await app.open()
    await app.send('On my way')
    expect(server.state.taken.map(({ text }) => text)).toEqual(['On my way'])
    expect(app.rows()).toEqual(['On my way'])
  })

  it('stays while its key can’t be read, and is deleted once the key is another one', async () => {
    await leave(['On my way'])
    phone.locked = true
    const app = await start()
    expect(server.sends).toEqual([])
    expect(kept()).toHaveLength(1)
    phone.locked = false
    await app.signIn('one')
    expect(server.state.taken).toHaveLength(1)
    await leave(['Another'])
    phone.secrets.clear()
    await start()
    expect(server.sends).toEqual([])
    expect(store.rows.size).toBe(0)
  })
})

describe('whose it is', () => {
  it('is deleted once somebody else signs in', async () => {
    await leave(['From one'], { files: [pdf(20)] })
    server.state.profile = 'two'
    const app = await start()
    await app.open()
    expect(app.rows()).toEqual([])
    expect(store.rows.size).toBe(0)
    await app.signIn('one')
    expect(server.sends).toEqual([])
  })

  it('is not shown to the next person when it went out with no chat open', async () => {
    await leave(['On my way'])
    const app = await start()
    expect(server.state.taken).toHaveLength(1)
    await app.signIn('two')
    server.next['groups.open'] = [never]
    await app.open()
    expect(app.box()).toBeVisible()
    expect(app.rows()).toEqual([])
  })

  it('is deleted as the person signs out, also with Groups closed', async () => {
    const app = await start()
    await app.open()
    server.next['groups.send'] = [never]
    await app.send('From one', pdf(20))
    const { forgetUnsent } = await import('../../src/ui/groups/unsentStore')
    forgetUnsent('groups:hosted')
    await app.settle()
    expect(kept()).toHaveLength(1)
    forgetUnsent('groups:private')
    await app.settle()
    expect(store.rows.size).toBe(0)
  })

  it.each([['fails', () => { server.state.trouble = 'unavailable' }], ['finds no session for now', () => { server.state.profile = undefined }]] as const)('stays when the check of the sign-in %s, and goes with the next one', async (_, trouble) => {
    await leave(['On my way'])
    trouble()
    const app = await start()
    expect(kept()).toHaveLength(1)
    server.state.trouble = ''
    await app.signIn('one')
    expect(server.state.taken.map(({ text }) => text)).toEqual(['On my way'])
  })

  it('stays in memory, with the draft, for the same sign-in on a new Groups screen', async () => {
    const app = await start()
    await app.open()
    server.next['groups.send'] = [never]
    await app.send('On its way')
    const { fireEvent } = await import('@testing-library/react')
    fireEvent.change(app.box(), { target: { value: 'Still writing' } })
    await app.show(false)
    await app.show()
    await app.open()
    expect(app.rows()).toEqual(['On its way'])
    expect(app.box()).toHaveValue('Still writing')
    expect(server.sends).toHaveLength(1)
  })
})

describe('sent only where it was written', () => {
  it.each(['channel', 'Group'])('its %s is gone: the words are there to copy or remove under the Groups, and its files go', async gone => {
    await leave(['Kept words', ''], { channel: 'plans', files: [pdf(20)] })
    if (gone === 'channel') server.state.groups[0]!.channels.pop()
    else server.state.groups.pop()
    const app = await start()
    expect(server.sends).toEqual([])
    // The one without words had only its file.
    expect(store.rows.size).toBe(1)
    await app.press(/^Unsent messages/)
    expect(app.screen.getByText('Kept words')).toBeVisible()
    expect(app.screen.getByText('Atlas · #plans')).toBeVisible()
    const copy = vi.fn(async () => {})
    vi.stubGlobal('navigator', Object.assign(navigator, { clipboard: { writeText: copy } }))
    await app.press('Copy')
    expect(copy).toHaveBeenCalledWith('Kept words')
    await app.press('Remove')
    expect(app.screen.queryByText('Kept words')).toBeNull()
    expect(app.screen.queryByRole('button', { name: /^Unsent messages/ })).toBeNull()
    expect(store.rows.size).toBe(0)
  })

  it('waits while its Group can’t be reached, is not called lost, and goes soon after the Group answers again', async () => {
    await leave(['Later'])
    vi.useFakeTimers({ shouldAdvanceTime: true })
    server.state.groups[0]!.unreachable = 'timeout'
    const app = await start(), later = async () => { await app.act(async () => { await vi.advanceTimersByTimeAsync(10_000) }); await app.settle() }
    expect(app.screen.queryByText('Unsent messages')).toBeNull()
    await later()
    // A list that fails altogether ends nothing.
    server.next['groups.list'] = [fails('offline')]
    await later()
    expect(app.screen.getByRole('button', { name: /Atlas, not reachable right now/ })).toBeVisible()
    delete server.state.groups[0]!.unreachable
    // Nothing is asked without a network.
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await later()
    expect(server.sends).toEqual([])
    expect(kept()).toHaveLength(1)
    online.mockReturnValue(true)
    await later()
    expect(server.state.taken.map(({ text }) => text)).toEqual(['Later'])
    expect(app.screen.getByLabelText('Open #general')).toBeVisible()
    // With nothing left to go the Groups are not read again.
    const list = vi.fn(fails('offline'))
    server.next['groups.list'] = [list]
    await later()
    expect(list).not.toHaveBeenCalled()
  })

  it('goes from a channel opened and written in without a connection since the app started, once there is one', async () => {
    phone.saved = new Map()
    const first = await start()
    await first.open()
    await first.send('Before')
    // No network, and the app starts: the Group gives no answer, and what the phone has of it stays.
    server.state.groups[0]!.unreachable = 'unavailable'
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    let read!: () => void
    phone.reading = new Promise(resolve => { read = resolve })
    const app = await start()
    expect(app.screen.getByRole('button', { name: /Atlas, not reachable right now: No answer/ })).toBeVisible()
    expect(app.screen.queryByLabelText('Open #general')).toBeNull()
    // Its channels come from the phone's storage, also when that takes longer than to hear that nobody answers.
    await app.act(async () => read())
    await app.settle()
    expect(app.screen.getByLabelText('Open #general')).toBeVisible()
    expect(app.screen.queryByRole('button', { name: 'Add channel' })).toBeNull()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const asked = server.sends.length
    await app.open()
    expect(app.rows()).toEqual(['Before'])
    // One line says it, and words are taken. Files wait for the server to say that it takes them.
    expect(app.screen.getAllByRole('status').map(one => one.textContent)).toContain('No connection to Atlas · Try again')
    expect(app.screen.queryByText(/can’t be opened|Could not load/)).toBeNull()
    const plus = () => app.screen.queryByRole('button', { name: 'Attach' })
    expect(plus()).toBeNull()
    await app.send('Written in a tunnel')
    expect(app.rows()).toEqual(['Before', 'Written in a tunnel'])
    await app.act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    const waits = () => app.screen.queryByText(/Waiting for a connection/)
    expect(waits()).toHaveTextContent('Waiting for a connection · Remove')
    expect(kept()).toHaveLength(1)
    expect(server.sends).toHaveLength(asked)
    // The network is back: the Group is asked at once, not only after the next look for what waits.
    delete server.state.groups[0]!.unreachable
    online.mockReturnValue(true)
    await app.act(async () => { window.dispatchEvent(new Event('online')) })
    await app.settle()
    await app.settle()
    expect(server.state.taken.map(({ text }) => text)).toEqual(['Before', 'Written in a tunnel'])
    expect(waits()).toBeNull()
    expect(app.screen.queryByText(/No connection/)).toBeNull()
    expect(plus()).toBeVisible()
    expect(kept()).toHaveLength(0)
  })

  it('lets go of one that waits for a connection, for good', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const app = await start()
    await app.open()
    server.next['groups.send'] = [never]
    await app.send('Never mind')
    expect(app.screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    await app.act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    await app.press('Remove')
    expect(app.rows()).toEqual([])
    expect(kept()).toHaveLength(0)
    const sent = server.sends.length
    await start()
    expect(server.sends).toHaveLength(sent)
  })

  it('asks a Group again with the network, also when nothing waits to go', async () => {
    server.state.groups[0]!.unreachable = 'unavailable'
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true), signal = async (now: boolean) => {
      online.mockReturnValue(now)
      await app.act(async () => { window.dispatchEvent(new Event(now ? 'online' : 'offline')) })
      await app.settle()
    }
    const app = await start(), away = () => app.screen.queryByRole('button', { name: /Atlas, not reachable right now/ })
    expect(away()).toBeVisible()
    delete server.state.groups[0]!.unreachable
    // It is about the network's return, not each word about how strong it is.
    await signal(true)
    await signal(false)
    expect(away()).toBeVisible()
    await signal(true)
    expect(away()).toBeNull()
    expect(app.screen.getByLabelText('Open #general')).toBeVisible()
    // With an answer from every Group nothing is read again.
    const list = vi.fn(fails('offline'))
    server.next['groups.list'] = [list]
    await signal(false)
    await signal(true)
    expect(list).not.toHaveBeenCalled()
    // A list that failed altogether is.
    server.next['groups.list'] = [fails('offline')]
    await app.listAgain()
    server.next['groups.list'] = [list]
    await signal(false)
    await signal(true)
    expect(list).toHaveBeenCalledOnce()
  })

  it.each(['before', 'after'])('has its Group and channels saved through starts without a connection, the first list there %s what was saved', async first => {
    phone.saved = new Map()
    await leave(['Later'])
    server.state.groups[0]!.unreachable = 'unavailable'
    let answer!: () => void
    const waits = new Promise<void>(resolve => { answer = resolve })
    if (first === 'before') phone.reading = waits
    else server.next['groups.list'] = [usual => waits.then(usual)]
    const app = await start()
    if (first === 'after') expect(app.screen.getByLabelText('Open #plans')).toBeVisible()
    await app.act(async () => answer())
    await app.settle()
    expect(app.screen.getByRole('button', { name: /Atlas, not reachable right now/ })).toBeVisible()
    server.next['groups.list'] = [never]
    expect((await start()).screen.getByLabelText('Open #plans')).toBeVisible()
    expect(kept()).toHaveLength(1)
  })

  it.each([
    ['the person is another member now', () => { const [group] = server.state.groups; group!.myMemberId = 'again'; group!.members[0]!.memberId = 'again'; group!.bots[1]!.ownerMemberId = 'again' }],
    ['only admins write there now', () => { const [group] = server.state.groups; group!.role = group!.members[0]!.role = 'member'; group!.members[1]!.role = 'owner'; server.state.adminsOnly = true }],
  ] as const)('does not go by itself when %s', async (_, change) => {
    await leave(['Under the old rules'])
    change()
    const app = await start()
    expect(server.sends).toEqual([])
    await app.open()
    expect(app.rows()).toEqual(['Under the old rules'])
    expect(app.screen.getByRole('alert')).toHaveTextContent('May not have been sent · Retry · Remove')
    // It stays so after the next start.
    await start()
    expect(server.sends).toEqual([])
    expect(kept()).toHaveLength(1)
  })

  it('does not go by itself once a bot it names left the channel', async () => {
    const app = await start()
    await app.open()
    const { outbox } = await import('../../src/ui/groups/ChannelChat')
    server.next['groups.send'] = [never]
    await app.act(async () => outbox.add('atlas/g', { groupId: 'atlas', channelId: 'g', clientMessageId: '0a'.repeat(16), text: '@Notes sum this up', mentions: ['notes'] }, { memberId: 'mina', group: 'Atlas', channel: 'general' }))
    await app.settle()
    server.sends.length = 0
    server.state.bots = []
    const again = await start()
    expect(server.sends).toEqual([])
    await again.open()
    // It says why. To try again would change nothing, so its words are there to copy.
    expect(again.screen.getByRole('alert')).toHaveTextContent('May not have been sent: Notes is no longer in #general · Copy · Remove')
  })
})

describe('a change of a message', () => {
  /** "Before" stands in the channel, and an earlier run of the app was changing it to "After" as it was closed. */
  async function leaveEdit(answer: () => Promise<never>, channel = 'general') {
    server.state.taken = [{ messageId: 'm1', sequence: '1', memberId: 'mina', text: 'Before', input: { groupId: 'atlas', channelId: channel === 'general' ? 'g' : 'p' } as Send }]
    const app = await start()
    await app.open(channel)
    server.next['groups.messages.edit'] = [answer]
    app.act(() => hold(document.querySelector('[data-message-id="m1"]')!))
    await app.press('More')
    await app.press('Edit')
    app.type(app.screen.getByRole('textbox', { name: 'Edit message' }), 'After')
    await app.press('Save')
    await app.waitFor(() => expect(server.edits).toHaveLength(1))
    await app.settle()
    await end!()
  }

  it('goes on from any tab, as the same one', async () => {
    await leaveEdit(never)
    expect([server.state.taken[0]!.text, store.rows.size]).toEqual(['Before', 1])
    server.state.offline = true
    const app = await start()
    await app.show(false)
    expect(app.screen.getByText('waits')).toBeInTheDocument()
    server.state.offline = false
    await app.signIn('one')
    expect([server.state.taken[0]!.text, store.rows.size, app.screen.queryByText('waits')]).toEqual(['After', 0, null])
    expect(server.edits[1]).toEqual(server.edits[0])
  })

  it('that was refused is its writer’s until they let go of it', async () => {
    await leaveEdit(fails('invalid_request'))
    let app = await start()
    expect(app.screen.queryByText('waits')).toBeNull()
    await app.open()
    expect([app.rows(), app.screen.getByRole('textbox', { name: 'Edit message' })]).toEqual([['Before'], expect.objectContaining({ value: 'After' })])
    // Not let go of by leaving.
    app = await start()
    await app.open()
    await app.press('Cancel')
    expect([app.rows(), store.rows.size, server.edits.length]).toEqual([['Before'], 0, 1])
  })

  it('whose channel is gone has its words under the Groups', async () => {
    await leaveEdit(never, 'plans')
    server.state.groups[0]!.channels.pop()
    const app = await start()
    await app.press(/^Unsent messages/)
    expect([app.screen.getByText('After'), app.screen.getByText('Atlas · #plans')]).toEqual([expect.anything(), expect.anything()])
    await app.press('Remove')
    expect([store.rows.size, server.edits.length]).toEqual([0, 1])
  })
})

describe('a private message', () => {
  type App = Awaited<ReturnType<typeof start>>
  const card = () => document.querySelector('.mg-private-card')?.textContent
  /** Written to Jo from the channel's box, behind the lock. */
  async function begin(app: App, text: string) {
    await app.open('plans')
    await app.press('Write privately')
    // The only bot there is chosen at first.
    await app.press('Change')
    for (const name of [/^Notes/, /^Jo/]) await app.act(async () => { app.screen.getByRole('switch', { name }).click() })
    await app.press('Done')
    await app.send(text)
  }
  /** Opens the one conversation there is. */
  async function talk(app: App) {
    await app.open('plans')
    await app.press(/^Private conversations/)
    await app.act(async () => { document.querySelector<HTMLElement>('.mg-private-row')!.click() })
    await app.settle()
  }
  const boxOf = (app: App) => app.screen.getByPlaceholderText<HTMLTextAreaElement>('Message privately')
  async function answer(app: App, text: string) {
    const { fireEvent } = await import('@testing-library/react')
    fireEvent.change(boxOf(app), { target: { value: text } })
    await app.act(async () => { app.screen.getAllByRole('button', { name: 'Send' }).at(-1)!.click() })
    await app.settle()
  }
  const said = () => server.state.talks.map(one => one.said.map(({ text }) => text))
  /** An earlier run of the app began a conversation, and in it was closed as this was on its way, or failed with `code`. */
  async function left(text: string, code?: string) {
    const app = await start()
    await begin(app, 'Hello Jo')
    server.next['groups.private.send'] = [code ? fails(code) : never]
    await answer(app, text)
    await end!()
    delete server.next['groups.private.send']
    return server.sends.splice(0).at(-1)
  }

  it.each([['the request was lost', () => never()], ['the answer was lost', async (usual: () => Promise<unknown>) => { await usual(); return never() }]] as const)(
    'goes again by itself after the app was closed, with nothing open, and arrives once: %s', async (_, lost) => {
      const app = await start()
      server.next['groups.private.start'] = [lost]
      await begin(app, 'Can you swap?')
      expect(card()).toBe('Sending privately…Can you swap?')
      expect(kept()).toHaveLength(1)
      const next = await start()
      expect(server.sends).toHaveLength(2)
      expect(server.sends[1]).toEqual(server.sends[0])
      expect(said()).toEqual([['Can you swap?']])
      expect(store.rows.size).toBe(0)
      // The watch begun for it is over: only the list, which is on screen, has one.
      expect(server.watches()).toBe('list')
      server.next['groups.private.send'] = [lost]
      await talk(next)
      await answer(next, 'On Friday')
      const last = await start()
      expect(said()).toEqual([['Can you swap?', 'On Friday']])
      expect(server.sends).toHaveLength(4)
      expect(store.rows.size).toBe(0)
      await talk(last)
      expect(last.rows()).toEqual(['Can you swap?', 'On Friday'])
      expect(card()).toBeUndefined()
    })

  it('that was not sent stays where it was written: Retry sends it as it was, Remove deletes it', async () => {
    const before = await left('On Friday', 'internal')
    const app = await start()
    expect(server.sends).toEqual([])
    await talk(app)
    expect(card()).toBe('This may not have been sent.On FridayRetryRemove')
    await app.press('Retry')
    expect(server.sends).toEqual([before])
    expect(said()).toEqual([['Hello Jo', 'On Friday']])
    expect(store.rows.size).toBe(0)
    server.next['groups.private.send'] = [fails('internal')]
    await answer(app, 'Or not')
    const next = await start()
    await talk(next)
    await next.press('Remove')
    await start()
    expect(said()).toEqual([['Hello Jo', 'On Friday']])
    expect(store.rows.size).toBe(0)
  })

  it('goes to nobody who did not read there when it was written', async () => {
    await left('Not for Kim')
    server.state.readers = 2
    const app = await start()
    expect(said()).toEqual([['Hello Jo']])
    await talk(app)
    expect(card()).toBe('Kim was added. Nothing was sent. Kim would read this too.Not for KimSendRemove')
  })

  it('that is sent for other readers after all is kept once, under its new ID', async () => {
    const app = await start()
    await begin(app, 'Hello Jo')
    server.state.readers = 2
    await answer(app, 'For both')
    expect(card()).toContain('Nothing was sent.')
    await app.listAgain()
    server.next['groups.private.send'] = [never]
    await app.press('Send', document.querySelector<HTMLElement>('.mg-private-card')!)
    expect(server.sends.at(-1)!.clientMessageId).not.toBe(server.sends.at(-2)!.clientMessageId)
    expect(kept()).toEqual([expect.stringContaining(server.sends.at(-1)!.clientMessageId)])
  })

  it.each(['conversation', 'channel', 'Group'])('is deleted, words and all, once its %s is not this person’s any more', async gone => {
    await left('For Jo')
    if (gone === 'conversation') server.state.talks = [{ ...server.state.talks[0]!, conversationId: 'another' }]
    else if (gone === 'channel') server.state.groups[0]!.channels.pop()
    else server.state.groups = []
    const app = await start()
    await app.waitFor(() => expect(store.rows.size).toBe(0))
    expect(server.sends).toEqual([])
    expect(document.body).not.toHaveTextContent('For Jo')
    expect(app.screen.queryByRole('button', { name: /^Unsent messages/ })).toBeNull()
  })

  it('waits on while no conversation at all is listed, which proves nothing, and goes once it is listed again', async () => {
    await left('For Jo')
    server.state.ownerUnread = true
    const app = await start()
    expect([kept().length, server.sends]).toEqual([1, []])
    server.state.ownerUnread = false
    await app.listAgain()
    expect(said()).toEqual([['Hello Jo', 'For Jo']])
    expect(kept()).toEqual([])
  })

  it('is its writer’s again after 30 seconds of that', async () => {
    await left('For Jo')
    server.state.ownerUnread = true
    const app = await start(), now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000)
    await app.listAgain()
    server.state.ownerUnread = false
    await talk(app)
    expect(card()).toBe('This may not have been sent.For JoRetryRemove')
    expect(server.sends).toEqual([])
  })

  it('that was not sent stays while no conversation at all is listed', async () => {
    await left('For Jo', 'internal')
    const app = await start()
    // An open chat keeps the watch, so the list is asked for.
    await app.open('plans')
    server.state.ownerUnread = true
    await app.listAgain()
    expect(kept()).toHaveLength(1)
    server.state.ownerUnread = false
    await app.listAgain()
    await talk(app)
    expect(card()).toBe('This may not have been sent.For JoRetryRemove')
  })

  it('that an open chat is sending stays kept while no conversation at all is listed', async () => {
    const app = await start()
    await begin(app, 'Hello Jo')
    let go!: () => void
    server.next['groups.private.send'] = [async usual => { await new Promise<void>(resolve => { go = resolve }); return usual() }]
    await answer(app, 'For Jo')
    server.state.ownerUnread = true
    await app.listAgain()
    expect(kept()).toHaveLength(1)
    server.state.ownerUnread = false
    await app.act(async () => go())
    await app.settle()
    expect(said()).toEqual([['Hello Jo', 'For Jo']])
    expect(kept()).toEqual([])
  })

  it('stays while its Group can’t be reached, or can’t say who reads it', async () => {
    await left('For Jo')
    const { name, ...group } = server.state.groups[0]!
    server.state.groups = [{ ...group, name, unreachable: 'unavailable' } as GroupInfo]
    await start()
    expect(kept()).toHaveLength(1)
    server.state.groups = [{ ...group, name }]
    server.state.watched = false
    let asked = 0
    server.next['groups.private.list'] = [async () => { asked++; throw { code: 'unsupported' } }]
    await start()
    expect([asked, kept().length]).toEqual([0, 1])
    server.state.watched = true
    server.next['groups.private.list'] = Array.from({ length: 3 }, () => fails('unsupported'))
    const app = await start()
    expect(kept()).toHaveLength(1)
    expect(server.sends).toEqual([])
    await app.listAgain()
    await app.listAgain()
    await app.listAgain()
    expect(said()).toEqual([['Hello Jo', 'For Jo']])
    expect(kept()).toEqual([])
  })

  it('has Groups read on any tab until it went, and is tried once at a time', async () => {
    await left('For Jo')
    server.state.offline = true
    const app = await start()
    await app.show(false)
    expect(app.screen.getByText('waits')).toBeInTheDocument()
    expect(server.sends).toEqual([])
    server.state.offline = false
    let go!: () => void
    server.next['groups.private.send'] = [async usual => { await new Promise<void>(resolve => { go = resolve }); return usual() }]
    await app.signIn('one')
    await app.listAgain()
    expect(server.sends).toHaveLength(1)
    await app.act(async () => go())
    await app.settle()
    expect(said()).toEqual([['Hello Jo', 'For Jo']])
    expect(app.screen.queryByText('waits')).toBeNull()
  })

  it('ends the watch begun for it with its channel', async () => {
    await left('For Jo')
    server.next['groups.private.send'] = [fails('unavailable')]
    const app = await start(false)
    await app.show()
    expect(server.watches()).toBe('waiting,list')
    server.state.groups[0]!.channels.pop()
    await app.listAgain()
    expect([kept(), server.watches()]).toEqual([[], 'list'])
  })

  it('leaves the watch to a chat that is opened meanwhile', async () => {
    await left('For Jo')
    // Access changed as it went: nothing was sent.
    server.next['groups.private.send'] = [fails('not_available')]
    const app = await start(false)
    await app.show()
    expect(server.watches()).toBe('waiting,list')
    await app.open('plans')
    expect(server.watches()).toBe('screen')
    await app.listAgain()
    expect(said()).toEqual([['Hello Jo', 'For Jo']])
    expect(server.watches()).toBe('screen')
  })

  it('that waits for its writer has nothing read for it', async () => {
    await left('For Jo', 'internal')
    const app = await start()
    let asked = 0
    server.next['groups.list'] = [async usual => { asked++; return usual() }]
    await app.comeBack()
    expect([asked, kept().length]).toEqual([0, 1])
  })

  it('takes its draft from the other devices once it went, and never shows it as one here', async () => {
    const { fireEvent } = await import('@testing-library/react')
    const app = await start()
    await begin(app, 'Hello Jo')
    fireEvent.change(boxOf(app), { target: { value: 'For Jo' } })
    await app.waitFor(() => expect(server.state.drafts).toHaveLength(1), { timeout: 3000 })
    server.next['groups.private.send'] = [never]
    await answer(app, 'For Jo')
    server.next['groups.private.send'] = [fails('unavailable')]
    const next = await start(false)
    await next.show()
    await talk(next)
    expect(server.state.drafts).toHaveLength(1)
    expect(card()).toBe('Sending privately…For Jo')
    expect(boxOf(next).value).toBe('')
    await next.listAgain()
    expect(said()).toEqual([['Hello Jo', 'For Jo']])
    expect(server.state.drafts).toEqual([])
  })

  it('that gets no answer is its writer’s again after 30 seconds', async () => {
    await left('For Jo')
    server.next['groups.private.send'] = [fails('cannot_check'), fails('unavailable')]
    const app = await start(), now = Date.now()
    expect(server.sends).toHaveLength(1)
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000)
    await app.listAgain()
    expect(server.sends).toHaveLength(2)
    await talk(app)
    expect(card()).toBe('This may not have been sent.For JoRetryRemove')
  })

  it('that fails after its writer signed out comes back for nobody', async () => {
    await left('For Jo')
    let fail!: (reason: unknown) => void
    server.next['groups.private.send'] = [() => new Promise((_, reject) => { fail = reject })]
    const app = await start()
    expect(server.sends).toHaveLength(1)
    await app.signIn('two')
    await app.act(async () => fail({ code: 'internal' }))
    await talk(app)
    expect(document.body).not.toHaveTextContent('For Jo')
    expect(store.rows.size).toBe(0)
  })

  it('is nowhere once its writer signed out, nor for the next person', async () => {
    await left('For Jo', 'internal')
    const app = await start()
    await talk(app)
    expect(card()).toContain('For Jo')
    await app.signIn('two')
    expect(document.body).not.toHaveTextContent('For Jo')
    expect(store.rows.size).toBe(0)
    await app.signIn('one')
    await talk(app)
    expect(card()).toBeUndefined()
  })
})
