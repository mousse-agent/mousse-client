// What was written in a Group and is not in its channel yet, across the end of the app, a sign-out and lost access. A
// made-up server and the phone's storage stay, and each `start` loads the app anew: nothing of its memory is left.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { base64ToBytes } from '../../src/connection/speech'
import type { ThreadCacheBackend, ThreadCacheRow } from '../../src/connection/threadCache'
import { FILE_METHODS, type GroupInfo, type GroupsSource, type Message, type Request, type Send } from '../../src/ui/groups/contract'
import { atlas } from './atlas'
import { fakeIndexedDb } from './fakeIndexedDb'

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

// The first load of the screens takes long on a busy machine: not on the clock of the first test.
beforeAll(() => import('../../src/ui/groups/GroupsTree'), 60_000)

let store: ReturnType<typeof fakeIndexedDb>
/** The messages the phone keeps, not the bytes of their files. */
const kept = () => [...store.rows.keys()].filter(key => key.split('\n').length === 3)

type Sent = Send & { clientMessageIds?: string[]; uploadId?: string; offset?: string; data?: string; name?: string; type?: string; size?: string; sha256?: string }
/** The server and, as the Groups client of the phone, what it knows of its own sends. They outlive the app. */
function world() {
  const group: GroupInfo = { ...atlas(), channels: [{ channelId: 'g', name: 'general', isGeneral: true, unread: 0 }, { channelId: 'p', name: 'plans', isGeneral: false, unread: 0 }] }
  const state = { profile: 'one' as string | undefined, /** The check of the sign-in fails with this. */ trouble: '', session: 1, groups: [group], adminsOnly: false, offline: false, bots: ['notes'], taken: [] as (Message & { input: Send })[] }
  const sends: Send[] = [], uploads = new Map<string, { name: string; sha256: string; size: number; had: number[] }>()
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
  async function usual(method: string, input: Sent): Promise<unknown> {
    if (state.offline) throw { code: 'offline' }
    if (method === 'groups.list') return { groups: structuredClone(state.groups) }
    if (method === 'groups.features') return { methods: [...FILE_METHODS] }
    if (method === 'groups.files.part') {
      const upload = uploads.get(input.uploadId!)!
      for (const byte of base64ToBytes(input.data!)) upload.had.push(byte)
      return { uploadId: input.uploadId, offset: String(upload.had.length), complete: upload.had.length === upload.size }
    }
    const found = state.groups.find(({ groupId }) => groupId === input.groupId)
    if (!found) throw { code: 'access_denied' }
    if (found.unreachable) throw { code: found.unreachable }
    if (method === 'groups.info') return structuredClone(found)
    const channel = found.channels.find(({ channelId }) => channelId === input.channelId)
    if (!channel) throw { code: 'not_found' }
    if (method === 'groups.send') return take(input)
    if (method === 'groups.files.begin') {
      expect(Object.keys(input).sort()).toEqual(['channelId', 'groupId', 'name', 'sha256', 'size', 'type'])
      const uploadId = `u${uploads.size + 1}`
      uploads.set(uploadId, { name: input.name!, sha256: input.sha256!, size: Number(input.size), had: [] })
      return { uploadId, offset: '0', complete: false }
    }
    if (method === 'groups.open') {
      const messages = state.taken.filter(message => message.input.channelId === input.channelId).map(({ input: sent, ...message }) =>
        ({ ...message, ...(input.clientMessageIds?.includes(sent.clientMessageId) ? { clientMessageId: sent.clientMessageId } : {}) }))
      return { groupId: 'atlas', channelId: input.channelId, head: String(state.taken.length), messages }
    }
    return { ...channel, groupId: found.groupId, revision: found.revision, memberIds: found.members.map(({ memberId }) => memberId), botIds: state.bots, canManage: false, adminsOnly: state.adminsOnly, muted: false }
  }
  const request = ((method: string, input: Send) => {
    if (method === 'groups.send') sends.push(structuredClone(input))
    const planned = next[method]?.shift()
    return planned ? planned(() => usual(method, input)) : usual(method, input)
  }) as unknown as Request
  let reset!: () => void, again!: () => void
  const source: GroupsSource = {
    async session() {
      if (state.trouble) throw { code: state.trouble }
      if (!state.profile) return undefined
      return { profileId: state.profile, sessionId: `s${state.session}`, writable: true, chat: true, request }
    },
    listen: async (notify, signedIn) => { again = () => notify({ groupId: '', reason: 'discovery' }); reset = signedIn; return () => {} },
  }
  return { state, sends, uploads, next, source, listAgain: () => again(), signInChanged: () => reset() }
}
let server: ReturnType<typeof world>
let end: (() => Promise<void>) | undefined

/** The app starts, with nothing in memory. */
async function start() {
  await end?.()
  vi.resetModules()
  phone.source = server.source
  server.state.session++
  const { act, cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react')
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
  const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 4)) }) }
  // The process ends: what it was doing says nothing more.
  end = async () => { cleanup(); forgetUnconfirmedSends(); end = undefined }
  const app = {
    screen, settle, waitFor, act,
    async show(shown = true) { view.rerender(<App shown={shown} />); await settle() },
    async open(name = 'general') { fireEvent.click(await screen.findByLabelText(`Open #${name}`)); await settle() },
    box: () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }),
    async press(name: string | RegExp) { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }); await settle() },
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
  const view = render(<App shown />)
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
