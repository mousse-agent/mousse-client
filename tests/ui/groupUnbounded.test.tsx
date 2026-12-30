import { afterEach, expect, it, vi } from 'vitest'
import { messageText } from '../../src/ui/groups/contract'
import { nativeGroups } from '../../src/ui/groups/native'

// A Group takes more than an old wire cap only with both words (mousse-spaces#152): the build's client lifts its own
// (`groups.limits` among the names it is built with) and the Group's live watch, up now, says
// that its server does (`limits`).
const plugin = vi.hoisted(() => ({
  listeners: {} as Record<string, (event: any) => void>, sessionId: 's1', built: [] as string[],
  addListener: async (name: string, listener: (event: any) => void) => { plugin.listeners[name] = listener; return { remove: async () => {} } },
  hostedSession: async (): Promise<any> => ({ profileId: 'p', sessionId: plugin.sessionId, pending: null, audienceV1: true, permissionMethods: plugin.built }),
  hostedRequest: async () => undefined, hostedWatch: async () => ({}), hostedUnwatch: async () => {},
  watch: async () => ({}), unwatch: async () => {},
  session: async () => ({ profileId: 'p', sessionId: plugin.sessionId, channelsV1: true, chatV1: true, permissionMethods: plugin.built, watchV1: true }),
  request: async () => undefined,
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true }, registerPlugin: () => plugin }))

let turn = 0
afterEach(() => { plugin.sessionId = `s${++turn + 1}` })

const BOTH = ['groups.features', 'groups.limits']
const none = { unbounded: false, longBody: false }, all = { unbounded: true, longBody: true }

async function open(built = BOTH) {
  plugin.built = built
  const source = nativeGroups(true)!
  await source.listen(() => {}, () => {}, () => {})
  const session = (await source.session())!
  const tell = (groupId: string, event: object) => plugin.listeners['groups.changed']!({ groupId, ...event })
  const limits = (groupId = 'club') => session.limits!(groupId)
  return { session, tell, limits }
}

it('takes more only with both words, each for itself, and keeps the old caps when either is missing', async () => {
  const { session, tell, limits } = await open()
  await session.watch!('club', ['dev'])
  // Asking for a watch is no word from its server.
  expect(limits()).toEqual(none)
  tell('club', { reason: 'coverage', notLive: [] })
  expect(limits()).toEqual(none)
  tell('club', { reason: 'coverage', notLive: [], limits: { unbounded: true } })
  expect(limits()).toEqual({ unbounded: true, longBody: false })
  // A word that is not `true` is no word.
  tell('club', { reason: 'coverage', notLive: [], limits: { unbounded: 'yes', longBody: true } })
  expect(limits()).toEqual({ unbounded: false, longBody: true })

  // A build whose client lifts none, or names only those of an earlier draft: whatever the server says.
  for (const [built, expected] of [[['groups.features', 'groups.unbounded', 'groups.long-body'], none], [['groups.features'], none]] as const) {
    const older = await open([...built])
    await older.session.watch!('club', ['dev'])
    older.tell('club', { reason: 'coverage', notLive: [], limits: all })
    expect(older.limits()).toEqual(expected)
  }
})

it('forgets it when the watch ends, and takes it again only from the watch that comes back', async () => {
  const { session, tell, limits } = await open()
  await session.watch!('club', ['dev'])
  tell('club', { reason: 'coverage', notLive: [], limits: all })
  expect(limits()).toEqual(all)
  tell('club', { reason: 'ended', error: 'unavailable' })
  expect(limits()).toEqual(none)
  // Said during no watch: nothing.
  tell('club', { reason: 'capabilities', limits: all })
  expect(limits()).toEqual(none)
  // Back, from a server that says nothing of it: the old caps.
  tell('club', { reason: 'resumed' })
  expect(limits()).toEqual(none)
  tell('club', { reason: 'ended', error: 'restarting' })
  tell('club', { reason: 'resumed', limits: all })
  expect(limits()).toEqual(all)
  // The end of an older watch told late says nothing of this one.
  tell('club', { reason: 'ended', error: 'unavailable', watchId: 'w0' })
  tell('club', { reason: 'coverage', notLive: [], limits: all, watchId: 'w1' })
  tell('club', { reason: 'ended', error: 'unavailable', watchId: 'w0' })
  expect(limits()).toEqual(all)
})

it('follows the server during a watch, and goes back to the old caps when it does', async () => {
  const { session, tell, limits } = await open()
  await session.watch!('club', ['dev'])
  tell('club', { reason: 'coverage', notLive: [] })
  tell('club', { reason: 'capabilities', limits: all })
  expect(limits()).toEqual(all)
  tell('club', { reason: 'capabilities', limits: { unbounded: true, longBody: false } })
  expect(limits()).toEqual({ unbounded: true, longBody: false })
  tell('club', { reason: 'capabilities', limits: {} })
  expect(limits()).toEqual(none)
  tell('club', { reason: 'resumed', limits: all })
  tell('club', { reason: 'coverage', notLive: [], limits: { longBody: false } })
  expect(limits()).toEqual(none)
  // A word with no values at all takes back a `true` from before, until the watch says it again.
  tell('club', { reason: 'capabilities', limits: all })
  tell('club', { reason: 'capabilities' })
  expect(limits()).toEqual(none)
  tell('club', { reason: 'coverage', notLive: [], limits: all })
  tell('club', { reason: 'coverage', notLive: [] })
  expect(limits()).toEqual(none)
  tell('club', { reason: 'capabilities', limits: 'yes' })
  expect(limits()).toEqual(none)
})

it('is of one Group: another keeps its caps, and one closed or of another sign-in has none to lift', async () => {
  const { session, tell, limits } = await open()
  await session.watch!('club', ['dev'])
  await session.watch!('park', ['main'])
  tell('club', { reason: 'coverage', notLive: [], limits: all })
  tell('park', { reason: 'coverage', notLive: [] })
  expect([limits('club'), limits('park')]).toEqual([all, none])
  // A word of a Group never asked for counts for nothing.
  tell('far', { reason: 'coverage', notLive: [], limits: all })
  expect(limits('far')).toEqual(none)
  await session.unwatch!('club')
  expect(limits('club')).toEqual(none)
  await session.watch!('club', ['dev'])
  tell('club', { reason: 'coverage', notLive: [] })
  expect(limits('club')).toEqual(none)

  tell('park', { reason: 'capabilities', limits: all })
  expect(limits('park')).toEqual(all)
  // Somebody else signs in: what the session before heard is not theirs.
  plugin.sessionId = 'another sign-in'
  const next = await open()
  expect(next.limits('park')).toEqual(none)
  expect(limits('park')).toEqual(none)
})

it('checks 16 KiB only where the Group keeps that cap', () => {
  const long = 'x'.repeat(16 * 1024 + 1)
  expect([messageText(long), messageText(long, true)]).toEqual([false, true])
  // What can never be sent stays so.
  expect([messageText('   ', true), messageText('\uD800', true)]).toEqual([false, false])
})
