import { describe, expect, it } from 'vitest'
import {
  cachedDetails, cachedGroups, cachedMessages, chatKey, detailsKey, encryptedBackend, forgetGroups, groupsCache, GROUPS_CACHE_FORMAT, GROUPS_CACHE_MESSAGES, GROUPS_LIST_KEY,
  isOfGroup, keptEntries, openGroupsScope, savedChat, savedList, secureCacheKey, storedMessages, StoredMessages, type CachedGroups,
} from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend, ThreadCache, type ThreadCacheBackend } from '../../src/connection/threadCache'

const groupsCacheOver = (backend: ThreadCacheBackend) => groupsCache(backend)
import type { ChannelInfo, GroupInfo, GroupSummary, Message } from '../../src/ui/groups/contract'

const group = (groupId: string, extra: Partial<GroupSummary> = {}): GroupSummary => ({
  groupId, name: `Group ${groupId}`, revision: '1', myMemberId: 'me', role: 'member', membersCanAddChannels: true, membersCanInvite: true,
  channels: [{ channelId: 'general', name: 'general', isGeneral: true, unread: 0 }], ...extra,
})
const message = (n: number, text = `m${n}`): Message => ({ messageId: `id${n}`, sequence: String(n), memberId: 'me', text })
const chat = chatKey('g1', 'general')

describe('groups cache', () => {
  it('shows the saved list and chat again after a restart', async () => {
    const backend = memoryThreadCacheBackend()
    const before = groupsCache(backend).scope('acct', 'node')
    before.write(GROUPS_LIST_KEY, savedList([group('g1')], 1))
    before.write(chat, savedChat([message(1), message(2)], 1))
    await new Promise(resolve => setTimeout(resolve, 0))

    const after = groupsCache(backend).scope('acct', 'node')
    expect(cachedGroups(await after.read(GROUPS_LIST_KEY))?.map(g => g.groupId)).toEqual(['g1'])
    expect(cachedMessages(await after.read(chat))?.map(m => m.text)).toEqual(['m1', 'm2'])
  })

  it('keeps accounts and computers apart', async () => {
    const cache = groupsCache(memoryThreadCacheBackend())
    cache.scope('a', 'node').write(GROUPS_LIST_KEY, savedList([group('g1')], 1))
    expect(await cache.scope('b', 'node').read(GROUPS_LIST_KEY)).toBeUndefined()
    expect(await cache.scope('a', 'other').read(GROUPS_LIST_KEY)).toBeUndefined()
  })

  it('forgets everything of an account on sign-out, also on disk', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = groupsCache(backend)
    cache.scope('a', 'node').write(chat, savedChat([message(1)], 1))
    cache.scope('b', 'node').write(chat, savedChat([message(9)], 1))
    await cache.clearAccount('a')
    expect(await cache.scope('a', 'node').read(chat)).toBeUndefined()
    expect(await groupsCache(backend).scope('a', 'node').read(chat)).toBeUndefined()
    expect(cachedMessages(await cache.scope('b', 'node').read(chat))?.map(m => m.text)).toEqual(['m9'])
  })

  it('drops saved groups when the computer refuses for lost access, and shows no answer from before it', async () => {
    const scope = groupsCache(memoryThreadCacheBackend()).scope('acct', 'node')
    scope.write(GROUPS_LIST_KEY, savedList([group('g1')], 1))
    const older = scope.begin()
    const refusedRequest = scope.begin()
    await scope.refused(refusedRequest)
    expect(await scope.read(GROUPS_LIST_KEY)).toBeUndefined()
    expect(scope.outdated(older)).toBe(true)
    // A late answer to the older request is not saved either.
    scope.write(GROUPS_LIST_KEY, savedList([group('g1')], 2), undefined, older)
    expect(scope.peek(GROUPS_LIST_KEY)).toBeUndefined()
    const newer = scope.begin()
    expect(scope.outdated(newer)).toBe(false)
  })

  it('does not bring back a chat removed while its read was on the way', async () => {
    const scope = groupsCache(memoryThreadCacheBackend()).scope('acct', 'node')
    const since = scope.mark(chat)
    scope.remove(chat)
    scope.write(chat, savedChat([message(1)], 1), since)
    expect(await scope.read(chat)).toBeUndefined()
  })

  it('gives what was saved before a write that landed while it was read, only to who asks for that', async () => {
    const disk = memoryThreadCacheBackend()
    const seed = groupsCache(disk)
    seed.scope('acct', 'node').write('chat', savedChat([message(1)], 1))
    await seed.settle()
    const scope = groupsCache(disk).scope('acct', 'node')
    const plain = scope.read('chat'), older = scope.stored('chat')
    scope.write('chat', savedChat([message(2)], 2))
    expect(cachedMessages(await plain)?.map(m => m.messageId)).toEqual(['id2'])
    expect(cachedMessages(await older)?.map(m => m.messageId)).toEqual(['id1'])
    // The newer one stays the saved one.
    expect(cachedMessages(scope.peek('chat'))?.map(m => m.messageId)).toEqual(['id2'])
  })

  it('reads a chat from storage once for one person, also when their saved Groups are opened again meanwhile, and anew after a sign-out', async () => {
    const cache = groupsCache(memoryThreadCacheBackend()), scope = cache.scope('acct', 'node')
    const read = storedMessages(scope, chat)
    expect(storedMessages(cache.scope('acct', 'node'), chat)).toBe(read)
    expect(cache.scope('acct', 'other')).not.toBe(scope)
    await forgetGroups('acct', cache)
    expect(cache.scope('acct', 'node')).not.toBe(scope)
  })

  it('says which saved messages stand by every page that came while they were read', async () => {
    const saved = [1, 2, 3, 4, 5].map(n => message(n)), other = (n: number) => ({ ...message(n), messageId: `other${n}` })
    const standing = async (...pages: Array<Parameters<StoredMessages['accept']>[0]>) => {
      const stored = new StoredMessages(Promise.resolve(saved))
      for (const page of pages) stored.accept(page)
      await stored.ready
      return stored.standing()?.map(m => m.messageId)
    }
    const all = saved.map(m => m.messageId)
    expect(await standing()).toEqual(all)
    expect(await standing({ head: '9', messages: [message(9)] })).toEqual(all)
    // The highest floor and the lowest head count, in whatever order they came.
    expect(await standing({ head: '9', floor: '2', messages: [] }, { head: '9', floor: '1', messages: [] }, { head: '9', messages: [] })).toEqual(['id3', 'id4', 'id5'])
    expect(await standing({ head: '3', messages: [] }, { head: '9', messages: [] })).toEqual(['id1', 'id2', 'id3'])
    expect(await standing({ head: '0', messages: [] })).toBeUndefined()
    // A head or floor that is not a number says nothing.
    expect(await standing({ head: 'x', floor: '', messages: [] }, { messages: [] })).toEqual(all)
    // Another message at 4: what agrees below it stands; with nothing that agrees, nothing does.
    expect(await standing({ head: '4', messages: [message(3), other(4)] }, { head: '9', messages: [message(9)] })).toEqual(['id1', 'id2', 'id3'])
    expect(await standing({ head: '5', messages: [other(4), other(5)] }, { head: '9', messages: [message(9)] })).toBeUndefined()
    expect(await standing({ head: '5', messages: [message(1), { ...message(3), sequence: '2' }] })).toEqual(['id1'])
    // A saved message the computer has at another place.
    expect(await standing({ head: '6', messages: [message(4), { ...message(5), sequence: '6' }] })).toEqual(['id1', 'id2', 'id3', 'id4'])
  })

  it('keeps an entry written while a broken older one was read', async () => {
    const disk = memoryThreadCacheBackend()
    const seed = groupsCache(disk)
    seed.scope('acct', 'node').write('chat', savedChat([message(1)], 1))
    await seed.settle()
    for (const key of disk.data.keys()) disk.data.set(key, '{')
    const cache = groupsCache(disk), scope = cache.scope('acct', 'node')
    const older = scope.stored('chat')
    scope.write('chat', savedChat([message(2)], 2))
    expect(await older).toBeUndefined()
    await cache.settle()
    expect(cachedMessages(await groupsCache(disk).scope('acct', 'node').read('chat'))?.map(m => m.messageId)).toEqual(['id2'])
  })

  it('replaces the saved chat with the newest page, so deleted messages go and none repeat', () => {
    const scope = groupsCache(memoryThreadCacheBackend()).scope('acct', 'node')
    scope.write(chat, savedChat([message(1), message(2), message(3)], 1))
    scope.write(chat, savedChat([message(1), message(3), message(3, 'edited')], 2))
    expect(cachedMessages(scope.peek(chat))).toEqual([message(1), message(3, 'edited')])
  })

  it('keeps only the newest messages and no Group this phone could not read', () => {
    const many = Array.from({ length: GROUPS_CACHE_MESSAGES + 5 }, (_, i) => message(i))
    const saved = cachedMessages(savedChat(many, 1))!
    expect(saved).toHaveLength(GROUPS_CACHE_MESSAGES)
    expect(saved[0]).toEqual(message(5))
    expect(cachedGroups(savedList([group('g1', { unreachable: 'access_denied' }), group('g2')], 1))?.map(g => g.groupId)).toEqual(['g2'])
  })

  it('drops a saved entry of another format or a broken shape instead of showing it', async () => {
    const backend = memoryThreadCacheBackend()
    const scope = groupsCache(backend).scope('acct', 'node')
    scope.write(GROUPS_LIST_KEY, savedList([group('g1')], 1))
    scope.write(chat, savedChat([message(1)], 1))
    await new Promise(resolve => setTimeout(resolve, 0))
    for (const [key, data] of backend.data) {
      const value = JSON.parse(data)
      backend.data.set(key, JSON.stringify(key.includes('list') ? { ...value, format: GROUPS_CACHE_FORMAT + 1 } : { ...value, messages: [{ messageId: 1 }] }))
    }
    const reopened = groupsCache(backend).scope('acct', 'node')
    expect(await reopened.read(GROUPS_LIST_KEY)).toBeUndefined()
    expect(await reopened.read(chat)).toBeUndefined()
  })
})

describe('saved channel details', () => {
  const info: GroupInfo = { ...group('g1'), retentionDays: 30, members: [{ memberId: 'me', name: 'Me', role: 'member' }], bots: [] }
  const channel: ChannelInfo = {
    ...info.channels[0]!, groupId: 'g1', revision: '1', memberIds: ['me'], botIds: [], canManage: false, adminsOnly: false, muted: false,
  }
  const key = detailsKey('g1', 'general')
  async function readBack(change?: (value: Record<string, unknown>) => Record<string, unknown>) {
    const backend = memoryThreadCacheBackend()
    groupsCache(backend).scope('acct', 'node').write(key, { kind: 'details', group: info, channel, savedAt: 1 })
    await new Promise(resolve => setTimeout(resolve, 0))
    if (change) for (const [row, data] of backend.data) backend.data.set(row, JSON.stringify(change(JSON.parse(data))))
    return groupsCache(backend).scope('acct', 'node').read(key)
  }

  it('reads back the Group and channel details after a restart', async () => {
    expect(cachedDetails(await readBack())).toEqual({ group: info, channel })
    expect(cachedDetails(await readBack(value => ({ ...value, channel: undefined })))).toEqual({ group: info, channel: undefined })
  })

  it('drops details missing a field the chat reads', async () => {
    const broken: ((value: Record<string, unknown>) => Record<string, unknown>)[] = [
      value => ({ ...value, group: { ...info, members: [{ memberId: 'me' }] } }),
      value => ({ ...value, group: { ...info, bots: undefined } }),
      value => ({ ...value, group: { ...info, myMemberId: 1 } }),
      value => ({ ...value, group: { ...info, channels: undefined } }),
      value => ({ ...value, channel: { ...channel, botIds: [1] } }),
      value => ({ ...value, channel: { ...channel, adminsOnly: 'no' } }),
      value => ({ ...value, channel: null }),
    ]
    for (const change of broken) expect(await readBack(change)).toBeUndefined()
  })
})

describe('groups cache on disk', () => {
  const keys = () => {
    let raw: string | null = null
    return { get: async () => raw, set: async (value: string) => { raw = value } }
  }

  it('saves nothing readable and reads it back after a restart with the same key', async () => {
    const disk = memoryThreadCacheBackend()
    const storage = keys()
    const before = groupsCacheOver(encryptedBackend(disk, secureCacheKey(storage)))
    before.scope('acct', 'node').write(chat, savedChat([message(1, 'secret words')], 1))
    await before.settle()
    expect([...disk.data.values()].join()).not.toContain('secret words')
    const after = groupsCacheOver(encryptedBackend(disk, secureCacheKey(storage)))
    expect(cachedMessages(await after.scope('acct', 'node').read(chat))?.map(m => m.text)).toEqual(['secret words'])
  })

  it('saves and reads back an entry near the size limit', async () => {
    const disk = memoryThreadCacheBackend()
    const storage = keys()
    const big = Array.from({ length: GROUPS_CACHE_MESSAGES }, (_, i) => message(i, 'x'.repeat(4000)))
    const before = groupsCacheOver(encryptedBackend(disk, secureCacheKey(storage)))
    before.scope('acct', 'node').write(chat, savedChat(big, 1))
    await before.settle()
    expect(disk.data.size).toBe(1)
    const after = groupsCacheOver(encryptedBackend(disk, secureCacheKey(storage)))
    expect(cachedMessages(await after.scope('acct', 'node').read(chat))).toHaveLength(GROUPS_CACHE_MESSAGES)
  })

  it('shows nothing it cannot decrypt, and keeps entries in memory only without a key', async () => {
    const disk = memoryThreadCacheBackend()
    const before = groupsCacheOver(encryptedBackend(disk, secureCacheKey(keys())))
    before.scope('acct', 'node').write(chat, savedChat([message(1)], 1))
    await before.settle()
    expect(await groupsCacheOver(encryptedBackend(disk, secureCacheKey(keys()))).scope('acct', 'node').read(chat)).toBeUndefined()

    const locked = memoryThreadCacheBackend()
    const noKey = groupsCacheOver(encryptedBackend(locked, () => Promise.reject(new Error('keystore_locked'))))
    noKey.scope('acct', 'node').write(chat, savedChat([message(2)], 1))
    await noKey.settle()
    expect(locked.data.size).toBe(0)
    expect(cachedMessages(noKey.scope('acct', 'node').peek(chat))?.map(m => m.text)).toEqual(['m2'])
  })

  it('forgets other sign-ins of a source when one opens, and all of them on sign-out', async () => {
    const cache = groupsCache(memoryThreadCacheBackend())
    openGroupsScope('groups:private', 'alice', cache).write(GROUPS_LIST_KEY, savedList([group('g1')], 1))
    openGroupsScope('groups:hosted', 'alice', cache).write(GROUPS_LIST_KEY, savedList([group('g2')], 1))
    const bob = openGroupsScope('groups:private', 'bob', cache)
    await cache.settle()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(await cache.scope('groups:private', 'alice').read(GROUPS_LIST_KEY)).toBeUndefined()
    expect(await bob.read(GROUPS_LIST_KEY)).toBeUndefined()
    expect(cachedGroups(await cache.scope('groups:hosted', 'alice').read(GROUPS_LIST_KEY))?.map(g => g.groupId)).toEqual(['g2'])
    await forgetGroups('groups:hosted', cache)
    expect(await cache.scope('groups:hosted', 'alice').read(GROUPS_LIST_KEY)).toBeUndefined()
  })

  it('on sign-out, a scope that saved nothing yet cannot save the answer it was waiting for', async () => {
    const cache = groupsCache(memoryThreadCacheBackend())
    const scope = openGroupsScope('groups:private', 'alice', cache)
    const since = scope.mark(GROUPS_LIST_KEY)
    const under = scope.begin()
    await forgetGroups('groups:private', cache)
    scope.write(GROUPS_LIST_KEY, savedList([group('g1')], 1), since, under)
    expect(scope.peek(GROUPS_LIST_KEY)).toBeUndefined()
    expect(await cache.scope('groups:private', 'alice').read(GROUPS_LIST_KEY)).toBeUndefined()
  })

  it('does not save discovered Groups or their names, and tells which entries are a Group\'s chats', () => {
    expect(cachedGroups(savedList([group('g1'), group('g2', { discovered: true, name: 'native-id-name' })], 1))?.map(g => g.groupId)).toEqual(['g1'])
    expect(isOfGroup('g1', chatKey('g1', 'general'))).toBe(true)
    expect(isOfGroup('g1', detailsKey('g1', 'general'))).toBe(true)
    expect(isOfGroup('g1', chatKey('g10', 'general'))).toBe(false)
    expect(isOfGroup('g1', detailsKey('g10', 'general'))).toBe(false)
    expect(isOfGroup('g1', GROUPS_LIST_KEY)).toBe(false)
  })

  it('keeps the details of listed channels and of a Group out of reach for now, and drops the rest', () => {
    const keep = keptEntries([group('g1'), group('g2', { unreachable: 'offline', channels: [] }), group('g3', { unreachable: 'access_denied', channels: [] })],
      code => code === 'access_denied')
    expect(keep(detailsKey('g1', 'general'))).toBe(true)
    expect(keep(detailsKey('g1', 'gone'))).toBe(false)
    expect(keep(detailsKey('g2', 'general'))).toBe(true)
    expect(keep(detailsKey('g3', 'general'))).toBe(false)
    expect(keep(detailsKey('g4', 'general'))).toBe(false)
  })
})
