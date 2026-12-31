import { afterEach, expect, it, vi } from 'vitest'
import type { Changed } from '../../src/ui/groups/contract'
import { nativeGroups } from '../../src/ui/groups/native'

const plugin = vi.hoisted(() => ({
  listeners: {} as Record<string, (event: any) => void>, sessionId: 's1', answer: (_method: string, _input: any): any => undefined,
  hostedSession: async (): Promise<any> => ({ profileId: 'p', sessionId: plugin.sessionId, pending: null, audienceV1: true, permissionMethods: plugin.built }),
  built: [] as string[], asked: [] as string[],
  // No bridge carries a bare null: a page is handed nothing for it (MousseAnswer.kt, MousseAnswer.swift).
  hostedRequest: async ({ method, inputJson }: { method: string; inputJson: string }) => { plugin.asked.push(method); return plugin.answer(method, JSON.parse(inputJson)) ?? undefined },
  hostedWatch: async () => ({}), hostedUnwatch: async () => {},
  addListener: async (name: string, listener: (event: any) => void) => { plugin.listeners[name] = listener; return { remove: async () => {} } },
  watchV1: false, watches: [] as object[],
  watch: async (args: object) => { plugin.watches.push(args); return {} }, unwatch: async (args: object) => { plugin.watches.push(args) },
  session: async () => ({ profileId: 'p', sessionId: plugin.sessionId, channelsV1: true, audienceV1: true, permissionMethods: plugin.built, watchV1: plugin.watchV1 }),
  request: async ({ method, input }: { method: string; input: any }) => { plugin.asked.push(method); return plugin.answer(method, input) ?? undefined },
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true }, registerPlugin: () => plugin }))

const NINE = ['channels', 'list', 'start', 'open', 'history', 'send', 'people', 'preview', 'status'].map(one => `groups.private.${one}`)
const club = { groupId: 'club' }, dev = { ...club, channelId: 'dev' }
const refused = { code: 'not_available' }
const audience = { version: 1, everyone: false, laterReadEarlier: false, readers: [{ memberId: 'jo', name: 'Jo', why: 'you' }], bots: [] }
const row = { ...dev, conversationId: 'c1', startedBy: 'jo', audience, head: '1', count: 1, unread: 0, floor: '0', repliers: [{ memberId: 'jo' }] }

function answers(extra: (method: string, input: any) => unknown = () => undefined) {
  plugin.answer = (method, input) => extra(method, input) ?? ({
    'groups.features': { methods: NINE }, 'groups.private.channels': { ...club, memberId: 'jo', ownerId: 'jo', channelIds: ['dev'] },
    'groups.private.list': { conversations: [row] }, 'groups.private.status': null,
  } as Record<string, unknown>)[method]
}
async function open(built = ['groups.features', ...NINE], linked = true) {
  plugin.built = built
  plugin.asked = []
  answers()
  const heard: Changed[] = []
  const source = nativeGroups(linked)!
  const stop = await source.listen(event => { heard.push(event) }, () => {}, () => {})
  const session = (await source.session())!
  return { session, heard, stop, tell: (event: object) => plugin.listeners['groups.changed']!({ ...club, ...event }), offers: async () => (await session.request('groups.features', club)).methods }
}
let turn = 0
afterEach(() => { plugin.sessionId = `s${++turn + 1}` })

it('offers private conversations only once the watch of the Group is up, and says when to ask again', async () => {
  const { session, heard, tell, offers } = await open()
  expect(await offers()).toEqual(['groups.audience'])
  await session.watch!('club', ['dev'])
  // Asking for a watch is no word that it is up.
  expect(session.listsPrivate!('club')).toBe(false)
  await expect(session.request('groups.private.list', dev)).rejects.toEqual(refused)
  tell({ reason: 'coverage' })
  // Not as a word that access may be gone: that would have all of it read a second time.
  expect(heard.map(event => event.reason)).toEqual(['coverage', 'watched'])
  expect(session.listsPrivate!('club')).toBe(true)
  expect(await offers()).toContain('groups.private.list')
  expect((await session.request('groups.private.list', dev)).conversations).toMatchObject([{ conversationId: 'c1', count: 1 }])
  expect(await session.request('groups.audience', { ...dev, conversationId: 'c1' })).toEqual(audience)
})

it.each([
  ['the watch ended', async (at: Awaited<ReturnType<typeof open>>) => at.tell({ reason: 'ended', error: 'unavailable' })],
  ['the chat was closed', async (at: Awaited<ReturnType<typeof open>>) => at.session.unwatch!('club')],
  ['the sign-in changed', async () => plugin.listeners.plusChanged!({ kind: 'link' })],
])('asks for nothing private after %s', async (_, end) => {
  const at = await open()
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage' })
  await at.offers()
  await end(at)
  plugin.asked = []
  await expect(at.session.request('groups.private.list', dev)).rejects.toEqual(refused)
  expect(plugin.asked).toEqual([])
  expect(await at.offers()).toEqual(['groups.audience'])
})

it('shows nothing of an answer that comes after the watch was lost, and never says that a message did not go', async () => {
  const at = await open()
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage' })
  await at.offers()
  answers(method => { if (method === 'groups.private.list') at.tell({ reason: 'ended', error: 'unavailable' }) })
  await expect(at.session.request('groups.private.list', dev)).rejects.toEqual({ code: 'cannot_check' })
  at.tell({ reason: 'resumed' })
  await at.offers()
  answers((method, input) => {
    if (method !== 'groups.private.send') return
    at.tell({ reason: 'ended', error: 'unavailable' })
    return { intent: { kind: 'send', input }, conversationId: 'c1', receipt: { ...dev, clientMessageId: 'op', messageId: 'm', sequence: '2' } }
  })
  await expect(at.session.request('groups.private.send', { ...club, conversationId: 'c1', clientMessageId: 'op', text: 'Hi', mentions: [], audienceVersion: 1 })).rejects.toEqual({ code: 'unavailable' })
})

it.each([
  ['rights changed, or the Group was handed over', { watchId: 'w1', reason: 'permissions', what: 'rights' }],
  ['something private changed, without a word of where', { reason: 'permissions', what: 'private' }],
  ['something changed of a kind the app does not know', { reason: 'permissions', what: 'features' }],
  ['the watch began anew', { reason: 'resumed' }],
])('takes back all it offered once %s, until the Group says it again', async (_, event) => {
  const at = await open()
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage', watchId: 'w1' })
  await at.offers()
  answers(method => { if (method === 'groups.private.list') at.tell(event) })
  // Read before, answered after.
  await expect(at.session.request('groups.private.list', dev)).rejects.toEqual({ code: 'cannot_check' })
  answers()
  plugin.asked = []
  await expect(at.session.request('groups.private.list', dev)).rejects.toEqual(refused)
  expect(plugin.asked).toEqual([])
  expect(await at.offers()).toContain('groups.private.list')
  await expect(at.session.request('groups.private.list', dev)).resolves.toBeTruthy()
})

it('offers nothing on an answer about what works there that was asked for before the change', async () => {
  const at = await open()
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage' })
  answers(method => { if (method === 'groups.features') at.tell({ reason: 'permissions', what: 'rights' }) })
  await expect(at.offers()).rejects.toEqual({ code: 'stale_revision' })
  await expect(at.session.request('groups.private.list', dev)).rejects.toEqual(refused)
})

// The client answers `null` for an ID that it knows nothing of: each private message asks that before it goes.
it.each([['a private server', false], ['Mousse Plus', true]])('sends a private message that the client knows nothing of yet, once, on %s', async (_, linked) => {
  plugin.watchV1 = true
  const at = await open(undefined, linked)
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage' })
  await at.offers()
  let gone: object | null = null
  answers((method, input) => {
    if (method === 'groups.private.status') return gone
    if (method === 'groups.private.send') return gone = { intent: { kind: 'send', input }, conversationId: 'c1', receipt: { ...dev, clientMessageId: 'op', messageId: 'm', sequence: '2' } }
  })
  const send = () => at.session.request('groups.private.send', { ...club, conversationId: 'c1', clientMessageId: 'op', text: 'Hi', mentions: [], audienceVersion: 1 })
  expect(await send()).toMatchObject({ messageId: 'm' })
  // Retry: known now, and does not go a second time.
  expect(await send()).toMatchObject({ messageId: 'm' })
  expect(plugin.asked.filter(method => method === 'groups.private.send')).toHaveLength(1)
  plugin.watchV1 = false
})

it('sends nothing once access changed while it was being checked', async () => {
  const at = await open()
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage' })
  await at.offers()
  answers(method => { if (method === 'groups.private.status') { at.tell({ reason: 'permissions', what: 'rights' }); return null } })
  plugin.asked = []
  await expect(at.session.request('groups.private.send', { ...club, conversationId: 'c1', clientMessageId: 'op', text: 'Hi', mentions: [], audienceVersion: 1 })).rejects.toEqual({ code: 'cannot_check' })
  expect(plugin.asked).not.toContain('groups.private.send')
})

const calls = () => plugin.watches.splice(0).map(call => (call as { channelIds?: string[] }).channelIds?.join() ?? 'end')

it('begins a watch for a message that waits only where there is none, and ends no other', async () => {
  plugin.watchV1 = true
  const { session, tell } = await open(undefined, false)
  calls()
  await session.watch!('club', ['dev'], {}, 'waiting')
  expect(calls()).toEqual(['end', 'dev'])
  tell({ reason: 'coverage' })
  expect(session.listsPrivate!('club')).toBe(true)
  // It goes on, whoever asks for one more.
  await session.watch!('club', ['dev'], {}, 'waiting')
  expect(calls()).toEqual([])
  // A chat opens: it is the chat's now.
  await session.watch!('club', ['dev', 'general'])
  await session.unwatch!('club', 'waiting')
  await session.watch!('club', ['dev'], {}, 'waiting')
  expect(calls()).toEqual(['dev,general'])
  expect(session.listsPrivate!('club')).toBe(true)
  await session.unwatch!('club')
  await session.watch!('club', ['dev'], {}, 'waiting')
  await session.unwatch!('club', 'waiting')
  expect(calls()).toEqual(['end', 'dev', 'end'])
  // One that could not begin is begun again.
  vi.spyOn(plugin, 'watch').mockRejectedValueOnce({ code: 'closed' })
  await expect(session.watch!('club', ['dev'], {}, 'waiting')).rejects.toEqual({ code: 'closed' })
  await session.watch!('club', ['dev'], {}, 'waiting')
  expect(calls()).toEqual(['dev'])
})

it('keeps one watch for the list and for a message that waits, until neither wants it', async () => {
  plugin.watchV1 = true
  const { session, tell } = await open(undefined, false)
  calls()
  await session.watch!('club', ['dev'], {}, 'list')
  tell({ reason: 'coverage' })
  await session.watch!('club', ['dev'], {}, 'waiting')
  await session.unwatch!('club', 'waiting')
  expect([calls(), session.listsPrivate!('club')]).toEqual([['end', 'dev'], true])
  await session.unwatch!('club', 'list')
  // The other way round: the message goes on once the list is left.
  await session.watch!('club', ['dev'], {}, 'waiting')
  await session.watch!('club', ['dev'], {}, 'list')
  await session.unwatch!('club', 'list')
  expect(calls()).toEqual(['end', 'dev'])
  await session.unwatch!('club', 'waiting')
  await session.unwatch!('club', 'waiting')
  expect(calls()).toEqual(['end'])
})

it('begins none for a list that was left before its turn came', async () => {
  plugin.watchV1 = true
  const { session } = await open(undefined, false)
  calls()
  void session.watch!('club', ['dev'], {}, 'list')
  await session.unwatch!('club', 'list')
  expect(calls()).not.toContain('dev')
})

it('hands over from the list to a chat and back: the chat says from where it goes on, and what it asks at once holds', async () => {
  plugin.watchV1 = true
  const { session, heard, tell, offers } = await open(undefined, false)
  await session.watch!('club', ['dev'], {}, 'list')
  tell({ reason: 'coverage' })
  heard.splice(0)
  calls()
  void session.unwatch!('club', 'list')
  // Asked in the same moment, as a chat does while the list goes away.
  expect(await offers()).toEqual(['groups.audience'])
  await session.watch!('club', ['dev'], { dev: '7' })
  expect(plugin.watches).toEqual([expect.not.objectContaining({ channelIds: ['dev'] }), expect.objectContaining({ channelIds: ['dev'], places: { dev: '7' } })])
  // No word of it: that would have the whole list read before the chat shows.
  expect(heard).toEqual([])
  tell({ reason: 'coverage' })
  calls()
  void session.unwatch!('club')
  await session.watch!('club', ['dev'], {}, 'list')
  expect(calls()).toEqual(['end', 'dev'])
  expect(heard.map(event => event.reason)).toEqual(['coverage', 'watched', 'permissions'])
})

it('keeps the new watch when the end of the one before is told late', async () => {
  const at = await open()
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage', watchId: 'w1' })
  at.tell({ reason: 'resumed', watchId: 'w2' })
  at.tell({ reason: 'ended', watchId: 'w1', error: 'unavailable' })
  expect(at.session.listsPrivate!('club')).toBe(true)
  at.tell({ reason: 'ended', watchId: 'w2', error: 'unavailable' })
  expect(at.session.listsPrivate!('club')).toBe(false)
})

it('hears of no other Group, and has no watch to trust in another sign-in', async () => {
  const at = await open()
  at.tell({ reason: 'coverage' })
  expect(at.session.listsPrivate!('club')).toBe(false)
  await at.session.watch!('club', ['dev'])
  at.tell({ reason: 'coverage' })
  plugin.sessionId = 'other'
  await nativeGroups(true)!.session()
  expect(at.session.listsPrivate!('club')).toBe(false)
})

it('says nothing more in a build without private conversations', async () => {
  const { session, heard, tell } = await open(['groups.features'])
  await session.watch!('club', ['dev'])
  tell({ reason: 'coverage' })
  await session.unwatch!('club')
  expect(heard.map(event => event.reason)).toEqual(['coverage'])
})

it('offers none on a private server that the phone cannot watch', async () => {
  plugin.built = ['groups.features', ...NINE]
  plugin.watchV1 = false
  answers()
  const session = (await nativeGroups()!.session())!
  expect(session.watch).toBeUndefined()
  expect(session.listsPrivate).toBeUndefined()
  expect((await session.request('groups.features', club)).methods).toEqual(['groups.audience'])
  await expect(session.request('groups.private.list', dev)).rejects.toEqual(refused)
})

it('watches a Group on a private server, and offers them there only while that is up', async () => {
  plugin.built = ['groups.features', ...NINE]
  plugin.watchV1 = true
  plugin.watches = []
  answers()
  const source = nativeGroups()!
  const heard: Changed[] = []
  await source.listen(event => { heard.push(event) }, () => {}, () => {})
  const session = (await source.session())!
  await session.watch!('club', ['dev'])
  await session.watch!('club', ['dev', 'ops'])
  const about = { sessionId: plugin.sessionId, groupId: 'club' }
  // What a page before may have left is ended first, and only then.
  expect(plugin.watches).toEqual([about, { ...about, channelIds: ['dev'], places: {} }, { ...about, channelIds: ['dev', 'ops'], places: {} }])
  expect((await session.request('groups.features', club)).methods).toEqual(['groups.audience'])
  plugin.listeners['groups.changed']!({ ...club, reason: 'coverage', channels: [] })
  expect(heard.at(-1)).toEqual({ ...club, reason: 'watched' })
  expect((await session.request('groups.features', club)).methods).toContain('groups.private.open')
  // Another person signs in: what was up for the one before says nothing.
  plugin.listeners.sessionChanged!({})
  await expect(session.request('groups.private.list', dev)).rejects.toEqual(refused)
})
