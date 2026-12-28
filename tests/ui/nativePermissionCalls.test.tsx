import { afterEach, expect, it, vi } from 'vitest'
import { nativeGroups } from '../../src/ui/groups/native'

const plugin = vi.hoisted(() => ({ session: vi.fn(), hostedSession: vi.fn(), request: vi.fn(), hostedRequest: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
  registerPlugin: () => plugin,
}))
afterEach(() => vi.resetAllMocks())

const club = { groupId: 'club' }
const roles = { ...club, version: 1, canEdit: false, roles: [] }
const refused = { code: 'not_available' }

async function opened(linked: boolean, permissionMethods?: string[]) {
  const session = { profileId: 'p', sessionId: 's', channelsV1: true, pending: null, ...(permissionMethods && { permissionMethods }) }
  ;(linked ? plugin.hostedSession : plugin.session).mockResolvedValue(session)
  return { ...(await nativeGroups(linked)!.session())!, sent: linked ? plugin.hostedRequest : plugin.request }
}

it.each([false, true])('offers and sends nothing in a build that names no permission calls (linked %s)', async linked => {
  const { request, asksOwner, sent } = await opened(linked)
  expect(asksOwner).toBe(false)
  expect((await request('groups.features', club)).methods).toEqual([])
  await expect(request('groups.roles.list', club)).rejects.toEqual(refused)
  await expect(request('groups.approvals.list', {})).rejects.toEqual(refused)
  expect(sent).not.toHaveBeenCalled()
})

it.each([false, true])('sends only what both the build and the Group name (linked %s)', async linked => {
  const { request, sent } = await opened(linked, ['groups.features', 'groups.roles.list', 'groups.rights.read'])
  sent.mockResolvedValue({ methods: ['groups.roles.list', 'groups.approvals.list'] })
  await expect(request('groups.roles.list', club)).rejects.toEqual(refused)
  expect((await request('groups.features', club)).methods).toEqual(['groups.roles.list'])
  // The Group does not name one, the build does not have the other, and another Group was never asked.
  await expect(request('groups.rights.read', { ...club, botId: 'scout' })).rejects.toEqual(refused)
  await expect(request('groups.approvals.list', {})).rejects.toEqual(refused)
  await expect(request('groups.roles.list', { groupId: 'other' })).rejects.toEqual(refused)
  expect(sent).toHaveBeenCalledTimes(1)
})

it.each([false, true])('gives nothing back that a later answer took away (linked %s)', async linked => {
  const { request, sent } = await opened(linked, ['groups.features', 'groups.roles.list'])
  let late = (_: unknown) => {}
  sent.mockReturnValueOnce(new Promise(resolve => { late = resolve })).mockResolvedValueOnce({ methods: [] })
  const first = request('groups.features', club)
  await request('groups.features', club)
  late({ methods: ['groups.roles.list'] })
  await first
  await expect(request('groups.roles.list', club)).rejects.toEqual(refused)
  expect(sent).toHaveBeenCalledTimes(2)
})

it.each([false, true])('keeps the latest answer when an earlier read fails after it (linked %s)', async linked => {
  const { request, sent } = await opened(linked, ['groups.features', 'groups.roles.list'])
  let fail = (_: unknown) => {}
  sent.mockReturnValueOnce(new Promise((_, reject) => { fail = reject })).mockResolvedValueOnce({ methods: ['groups.roles.list'] })
  const first = request('groups.features', club)
  await request('groups.features', club)
  fail({ code: 'timeout' })
  await expect(first).rejects.toEqual({ code: 'timeout' })
  sent.mockResolvedValueOnce(roles)
  await expect(request('groups.roles.list', club)).resolves.toEqual(roles)
  expect(sent).toHaveBeenCalledTimes(3)
})
