import { afterEach, expect, it, vi } from 'vitest'
import { FILE_METHODS } from '../../src/ui/groups/contract'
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

/** As client 43d6aaa's build names them (`roles.rs` `METHODS`): requests and approvals, no agreements or receipts yet. */
const BUILT_43D6AAA = ['groups.features', 'groups.roles.list', 'groups.rights.read', 'groups.requests.list', 'groups.requests.cancel', 'groups.requests.confirm', 'groups.requests.mine',
  'groups.approvals.list', 'groups.approvals.decide', 'groups.approvals.revise', 'groups.approvals.end']

it('asks for the owner’s cards with no Group once one of several Groups offers them, and not after it stopped', async () => {
  const { request, sent } = await opened(false, BUILT_43D6AAA)
  sent.mockResolvedValueOnce({ methods: ['groups.features', 'groups.audience'] })
    .mockResolvedValueOnce({ methods: ['groups.features', 'groups.audience', 'groups.requests.list', 'groups.approvals.list', 'groups.approvals.decide'] })
  expect((await request('groups.features', { groupId: 'other' })).methods).toEqual([])
  expect((await request('groups.features', club)).methods).toEqual(['groups.requests.list', 'groups.approvals.list', 'groups.approvals.decide'])
  sent.mockResolvedValueOnce({ cards: [], agreements: [] })
  await expect(request('groups.approvals.list', {})).resolves.toEqual({ cards: [], agreements: [] })
  expect(sent).toHaveBeenLastCalledWith({ sessionId: 's', method: 'groups.approvals.list', input: {} })
  // Agreements and receipts: the Group may name them, this build does not.
  sent.mockResolvedValueOnce({ methods: ['groups.features', 'groups.rights.agree', 'groups.receipts.list'] })
  expect((await request('groups.features', club)).methods).toEqual([])
  await expect(request('groups.approvals.list', {})).rejects.toEqual(refused)
  await expect(request('groups.receipts.list', { ...club, botId: 'scout' })).rejects.toEqual(refused)
  expect(sent).toHaveBeenCalledTimes(4)
})

it.each([false, true])('offers files where both the build and the Group have them, and sends their calls (linked %s)', async linked => {
  const has = ['groups.features', ...FILE_METHODS], piece = { ...club, channelId: 'c', messageId: 'm', index: 0, offset: '0' }
  const { request, sent } = await opened(linked, has)
  sent.mockResolvedValueOnce({ methods: has }).mockResolvedValueOnce({ methods: ['groups.features'] })
  expect((await request('groups.features', club)).methods).toEqual([...FILE_METHODS])
  expect((await request('groups.features', { groupId: 'other' })).methods).toEqual([])
  sent.mockResolvedValueOnce({ offset: '0' })
  await request('groups.files.read', piece)
  expect(sent).toHaveBeenLastCalledWith({ sessionId: 's', method: 'groups.files.read', ...(linked ? { inputJson: JSON.stringify(piece) } : { input: piece }) })
  // A build from before files.
  const older = await opened(linked, ['groups.features'])
  older.sent.mockResolvedValueOnce({ methods: has })
  expect((await older.request('groups.features', club)).methods).toEqual([])
})
