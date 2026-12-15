import { atlas, design } from './ui/atlas'
import type { Directory } from '../src/ui/groups/useGroups'
import type { Request } from '../src/ui/groups/contract'
import { expect, it, vi } from 'vitest'
import { bounded, trustedHost, verifyCreated, type ServerCandidate } from '../src/ui/groups/creation'

const candidate: ServerCandidate = {
  host: 'team.example:443', candidateId: 'server', fingerprint: 'AABB CCDD',
  trust: 'verified', capabilities: ['create'],
}

it('stops waiting for a lost reply and releases its timer', async () => {
  vi.useFakeTimers()
  try {
    const rejected = expect(bounded(new Promise<never>(() => {}))).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(10_000)
    await rejected
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('requires a reviewed server identity with Group creation rights', () => {
  expect(trustedHost(candidate)).toBe(candidate.host)
  for (const change of [
    { trust: 'unverified' }, { trust: 'mismatch' }, { capabilities: ['join'] },
    { host: 'https://team.example/link' }, { fingerprint: ' ' }, { candidateId: '' },
  ] satisfies Partial<ServerCandidate>[]) {
    expect(trustedHost({ ...candidate, ...change })).toBeUndefined()
  }
})

it('accepts a verified bracketed IPv6 address with an optional port', () => {
  for (const host of ['[fd00::5]', '[fd00::5]:8443', '[fd00::5]:443', '192.168.1.2:8443']) {
    expect(trustedHost({ ...candidate, host })).toBe(host)
    expect(trustedHost({ ...candidate, host, trust: 'mismatch' })).toBeUndefined()
  }
  for (const host of ['fd00::5', '[fd00:::5]', '[fd00::5]:0', '[fd00::5]:65536', '[fd00::5]/', 'a@[fd00::5]']) {
    expect(trustedHost({ ...candidate, host })).toBeUndefined()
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
