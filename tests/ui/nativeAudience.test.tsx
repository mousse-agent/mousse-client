import { afterEach, expect, it, vi } from 'vitest'
import { nativeGroups } from '../../src/ui/groups/native'

const plugin = vi.hoisted(() => ({
  session: vi.fn(async () => ({ profileId: 'p', sessionId: 'local', channelsV1: true, chatV1: true, manageV1: true, audienceV1: true })),
  hostedSession: vi.fn(async () => ({ profileId: 'p', sessionId: 'linked', pending: null, audienceV1: true })),
  request: vi.fn(), hostedRequest: vi.fn(),
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
  registerPlugin: () => plugin,
}))
afterEach(() => vi.resetAllMocks())

const channel = { groupId: 'club', channelId: 'design' }
const roster = {
  ...channel, revision: '8', open: false,
  readers: [
    { memberId: 'jo', name: 'Jo', role: 'member', because: ['member', 'botOwner'] },
    { memberId: 'sam', name: 'Sam', role: 'owner', because: ['botOwner'] },
  ],
  bots: [{ botId: 'scout', name: 'Scout', ownerMemberId: 'sam' }, { botId: 'map', name: 'Map', ownerMemberId: 'jo' }],
}

it.each([false, true])('only reports the channel readers confirmed by native (linked %s)', async linked => {
  const { request, namesReaders } = (await nativeGroups(linked)!.session())!
  expect(namesReaders).toBe(true)
  const ask = linked ? plugin.hostedRequest : plugin.request
  ask.mockImplementation(async ({ method, inputJson, input, sessionId }) => {
    if (method !== 'groups.audience' || sessionId !== (linked ? 'linked' : 'local')) throw Error()
    expect(linked ? JSON.parse(inputJson) : input).toEqual(channel)
    return roster
  })
  expect((await request('groups.features', { groupId: 'club' })).methods).toEqual(['groups.audience'])
  await expect(request('groups.audience', channel)).resolves.toEqual({
    version: 8, everyone: false, laterReadEarlier: true,
    readers: [{ memberId: 'jo', name: 'Jo', why: 'member' }, { memberId: 'sam', name: 'Sam', why: 'bot_owner', botId: 'scout' }],
    bots: [{ botId: 'scout', name: 'Scout' }, { botId: 'map', name: 'Map' }],
  })
})

it.each([false, true])('chat support alone never grants an audience read (linked %s)', async linked => {
  plugin.session.mockResolvedValueOnce({ profileId: 'p', sessionId: 'local', channelsV1: true, chatV1: true, manageV1: true, audienceV1: false })
  plugin.hostedSession.mockResolvedValueOnce({ profileId: 'p', sessionId: 'linked', pending: null, audienceV1: false })
  const { request, namesReaders } = (await nativeGroups(linked)!.session())!
  expect(namesReaders).toBe(false)
  expect((await request('groups.features', { groupId: 'club' })).methods).toEqual([])
  await expect(request('groups.audience', channel)).rejects.toMatchObject({ code: 'not_available' })
})

it('does not send private words, approvals or unsupported audience variants through the Group', async () => {
  const { request } = (await nativeGroups(true)!.session())!
  const denied = { code: 'not_available' }
  await expect(request('groups.audience', { ...channel, conversationId: 'x' })).rejects.toMatchObject(denied)
  await expect(request('groups.audience', { ...channel, proposed: { memberIds: [], botIds: [] } })).rejects.toMatchObject(denied)
  await expect(request('groups.approvals.list', {})).rejects.toMatchObject(denied)
  await expect(request('groups.private.send', { groupId: 'club', conversationId: 'x', clientMessageId: 'm',
    mentions: [], audienceVersion: 8, text: 'private' })).rejects.toMatchObject(denied)
  expect(plugin.hostedRequest).not.toHaveBeenCalled()
})

it('refuses wrong places, unsafe versions and incomplete rosters, and recovers on a fresh read', async () => {
  const { request } = (await nativeGroups(true)!.session())!
  for (const change of [
    { channelId: 'other' }, { groupId: 'other' }, { revision: '9007199254740993' }, { revision: '1e3' },
    { open: 'true' }, { readers: [] }, { bots: [] }, { readers: [roster.readers[0]] },
    { readers: [...roster.readers, roster.readers[0]] }, { unconfirmed: true },
  ]) {
    plugin.hostedRequest.mockResolvedValueOnce({ ...roster, ...change })
    await expect(request('groups.audience', channel)).rejects.toMatchObject({ code: 'cannot_check' })
  }
  plugin.hostedRequest.mockRejectedValueOnce({ code: 'access_denied' }).mockResolvedValueOnce({ ...roster, revision: '9' })
  await expect(request('groups.audience', channel)).rejects.toMatchObject({ code: 'access_denied' })
  await expect(request('groups.audience', channel)).resolves.toMatchObject({ version: 9 })
})
