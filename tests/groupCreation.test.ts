import { atlas, design } from './ui/atlas'
import type { Directory } from '../src/ui/groups/useGroups'
import type { Request } from '../src/ui/groups/contract'
import { expect, it, vi } from 'vitest'
import { trusted, verifyCreated, type ServerCandidate } from '../src/ui/groups/creation'

const candidate: ServerCandidate = {
  host: 'team.example:443', candidateId: 'server', fingerprint: 'AABB CCDD',
  trust: 'verified', capabilities: ['create'],
}

it('requires a reviewed server identity with Group creation rights', () => {
  expect(trusted(candidate)).toBe(true)
  for (const change of [
    { trust: 'unverified' }, { trust: 'mismatch' }, { capabilities: ['join'] },
    { host: 'https://team.example/link' }, { fingerprint: ' ' }, { candidateId: '' },
  ] satisfies Partial<ServerCandidate>[]) {
    expect(trusted({ ...candidate, ...change })).toBe(false)
  }
})

it.each(['valid', 'owner', 'general', 'channel', 'membership', 'revision', 'late'])(
  'checks the submitted Group against fresh details: %s', async scenario => {
    const summary = atlas()
    const group = atlas()
    const channel = { ...design(group), ...group.channels[0], memberIds: ['jo', 'mina'], botIds: ['notes', 'build'] }
    if (scenario === 'owner') group.members[0].role = 'admin'
    if (scenario === 'general') channel.isGeneral = false
    if (scenario === 'membership') channel.memberIds = ['jo']
    if (scenario === 'revision') channel.revision = '9007199254740992'
    const request = vi.fn().mockResolvedValueOnce(group).mockResolvedValueOnce(channel)
    const directory: Directory = {
      version: 1, sessionVersion: 1, groups: [], status: 'ready', current: () => true,
      canWrite: () => true, refresh: vi.fn(),
      session: { profileId: 'p', sessionId: 's', writable: true, request: request as Request },
      revalidate: async () => ({ ...directory, version: 2, groups: [summary] }),
    }
    const active = vi.fn().mockReturnValueOnce(true).mockReturnValue(scenario !== 'late')
    const result = await verifyCreated(directory, {
      state: 'created', groupId: 'atlas', channelId: scenario === 'channel' ? 'd' : 'g',
    }, active)
    if (scenario === 'valid') expect(result?.channelId).toBe('g')
    else expect(result).toBeUndefined()
    expect(request).toHaveBeenCalledTimes(scenario === 'channel' ? 0 : 2)
  },
)
