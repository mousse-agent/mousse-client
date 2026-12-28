import { afterEach, expect, it, vi } from 'vitest'
import { canPrepare, nativeGroups, prepareGroups } from '../../src/ui/groups/native'

const plugin = vi.hoisted(() => ({ session: vi.fn(), hostedSession: vi.fn(), request: vi.fn(), hostedRequest: vi.fn(), prepare: vi.fn(), addListener: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
  registerPlugin: () => plugin,
}))
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks() })

const TRUST = ['groups.server.review', 'groups.server.trust']
const refused = { code: 'not_available' }
/** The two calls are new to the contract: called by name, as the join sheet will. */
type Loose = (method: string, input: object) => Promise<unknown>

async function opened(linked: boolean, permissionMethods: string[]) {
  const session = { profileId: 'p', sessionId: 's', channelsV1: true, pending: null, permissionMethods }
  ;(linked ? plugin.hostedSession : plugin.session).mockResolvedValue(session)
  const { request } = (await nativeGroups(linked)!.session())!
  return { request: request as unknown as Loose, sent: linked ? plugin.hostedRequest : plugin.request }
}

it('reviews and trusts a private server without a Group where the build names both', async () => {
  const { request, sent } = await opened(false, TRUST)
  sent.mockResolvedValueOnce({ candidateId: 'c1', host: 'groups.example', fingerprint: 'f1' }).mockResolvedValueOnce({ state: 'trusted' })
  await request('groups.server.review', { locator: 'link' })
  await request('groups.server.trust', { operationId: 'op1', candidateId: 'c1', fingerprint: 'f1' })
  expect(sent.mock.calls.map(([call]) => call)).toEqual([
    { sessionId: 's', method: 'groups.server.review', input: { locator: 'link' } },
    { sessionId: 's', method: 'groups.server.trust', input: { operationId: 'op1', candidateId: 'c1', fingerprint: 'f1' } },
  ])
})

it.each([[['groups.server.review']], [['groups.server.trust']], [[]]])('sends neither where the build names only %j', async methods => {
  const { request, sent } = await opened(false, methods)
  await expect(request('groups.server.review', { locator: 'link' })).rejects.toEqual(refused)
  await expect(request('groups.server.trust', { operationId: 'op1', candidateId: 'c1', fingerprint: 'f1' })).rejects.toEqual(refused)
  expect(sent).not.toHaveBeenCalled()
})

it('never sends them through Mousse Plus', async () => {
  const { request, sent } = await opened(true, TRUST)
  await expect(request('groups.server.review', { locator: 'link' })).rejects.toEqual(refused)
  await expect(request('groups.server.trust', { operationId: 'op1', candidateId: 'c1', fingerprint: 'f1' })).rejects.toEqual(refused)
  expect(sent).not.toHaveBeenCalled()
})

it('waits for the person on a trust, and not on a review', async () => {
  const { request, sent } = await opened(false, TRUST)
  vi.useFakeTimers()
  sent.mockReturnValue(new Promise(() => {}))
  const review = request('groups.server.review', { locator: 'link' }).catch(reason => reason)
  const trust = request('groups.server.trust', { operationId: 'op1', candidateId: 'c1', fingerprint: 'f1' }).then(() => 'answered', reason => reason)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await review).toEqual({ code: 'timeout' })
  await vi.advanceTimersByTimeAsync(4 * 60_000)
  let settled = false
  void trust.then(() => { settled = true })
  await vi.advanceTimersByTimeAsync(0)
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await trust).toEqual({ code: 'timeout' })
})

it('offers to open the phone’s own Groups only where a build without a session says it can, and reads the session after', async () => {
  const source = nativeGroups()!
  const reset = vi.fn()
  plugin.addListener.mockResolvedValue({ remove: vi.fn() })
  const stop = await source.listen(vi.fn(), reset, vi.fn())
  // An older build: no session, and nothing to offer.
  plugin.session.mockResolvedValueOnce({ channelsV1: false })
  expect(await source.session()).toBeUndefined()
  expect(canPrepare()).toBe(false)
  await expect(prepareGroups()).rejects.toEqual(refused)
  // A build that can: offered, and once opened, no longer.
  plugin.session.mockResolvedValueOnce({ channelsV1: false, prepareV1: true })
  expect(await source.session()).toBeUndefined()
  expect(canPrepare()).toBe(true)
  plugin.prepare.mockResolvedValueOnce({})
  await prepareGroups()
  expect(plugin.prepare).toHaveBeenCalledOnce()
  expect(canPrepare()).toBe(false)
  expect(reset).toHaveBeenCalledOnce()
  // The same profile on the next start: a session, and nothing offered.
  plugin.session.mockResolvedValueOnce({ profileId: 'fresh', sessionId: 's2', channelsV1: true, prepareV1: true })
  expect((await source.session())?.profileId).toBe('fresh')
  expect(canPrepare()).toBe(false)
  stop()
})

it('offers nothing once the phone is signed in to Mousse Plus, and keeps the offer where opening failed', async () => {
  const source = nativeGroups()!
  plugin.session.mockResolvedValueOnce({ channelsV1: false, prepareV1: true })
  await source.session()
  expect(canPrepare()).toBe(true)
  plugin.prepare.mockRejectedValueOnce({ code: 'unavailable' })
  await expect(prepareGroups()).rejects.toEqual({ code: 'unavailable' })
  expect(canPrepare()).toBe(true)
  plugin.hostedSession.mockResolvedValueOnce({ profileId: 'plus', sessionId: 'h1', pending: null })
  await nativeGroups(true)!.session()
  expect(canPrepare()).toBe(false)
})
