import { describe, expect, it } from 'vitest'
import {
  cachedCopy, cachedDetails, cachedGroups, chatKey, detailsKey, encryptedBackend, forgetGroups, groupsCache, GROUPS_CACHE_CHAT, GROUPS_CACHE_FORMAT, GROUPS_LIST_KEY,
  isOfGroup, keptEntries, openGroupsScope, pictureKey, savedChat, savedList, secureCacheKey, type CachedGroups,
} from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend, ThreadCache, type ThreadCacheBackend } from '../../src/connection/threadCache'

const groupsCacheOver = (backend: ThreadCacheBackend) => groupsCache(backend)
import type { ChannelInfo, GroupInfo, GroupSummary, Message } from '../../src/ui/groups/contract'
import { listOf, withPage, type GroupCopy } from '../../src/ui/groups/groupCopy'
import { copyOf, savedMessages, whole, wholePage } from '../ui/whole'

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
    before.write(chat, savedChat(copyOf([message(1), message(2)]), 1))
    await new Promise(resolve => setTimeout(resolve, 0))

    const after = groupsCache(backend).scope('acct', 'node')
    expect(cachedGroups(await after.read(GROUPS_LIST_KEY))?.map(g => g.groupId)).toEqual(['g1'])
    expect(savedMessages(await after.read(chat))?.map(m => m.text)).toEqual(['m1', 'm2'])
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
    cache.scope('a', 'node').write(chat, savedChat(copyOf([message(1)]), 1))
    cache.scope('b', 'node').write(chat, savedChat(copyOf([message(9)]), 1))
    await cache.clearAccount('a')
    expect(await cache.scope('a', 'node').read(chat)).toBeUndefined()
    expect(await groupsCache(backend).scope('a', 'node').read(chat)).toBeUndefined()
    expect(savedMessages(await cache.scope('b', 'node').read(chat))?.map(m => m.text)).toEqual(['m9'])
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
    scope.write(chat, savedChat(copyOf([message(1)]), 1), since)
    expect(await scope.read(chat)).toBeUndefined()
  })

  it('gives what was written meanwhile, not what was read', async () => {
    const disk = memoryThreadCacheBackend()
    const seed = groupsCache(disk)
    seed.scope('acct', 'node').write(chat, savedChat(copyOf([message(1)]), 1))
    await seed.settle()
    const scope = groupsCache(disk).scope('acct', 'node')
    const read = scope.read(chat)
    scope.write(chat, savedChat(copyOf([message(2)]), 2))
    expect(savedMessages(await read)?.map(m => m.messageId)).toEqual(['id2'])
  })

  it('keeps an entry written while a broken older one was read', async () => {
    const disk = memoryThreadCacheBackend()
    const seed = groupsCache(disk)
    seed.scope('acct', 'node').write('chat', savedChat(copyOf([message(1)]), 1))
    await seed.settle()
    for (const key of disk.data.keys()) disk.data.set(key, '{')
    const cache = groupsCache(disk), scope = cache.scope('acct', 'node')
    const older = scope.read('chat')
    scope.write('chat', savedChat(copyOf([message(2)]), 2))
    expect(await older).toBeUndefined()
    await cache.settle()
    expect(savedMessages(await groupsCache(disk).scope('acct', 'node').read('chat'))?.map(m => m.messageId)).toEqual(['id2'])
  })

  it('keeps the newest messages, the replies read last and how far the live updates came, and no Group this phone could not read', () => {
    const { messages: MOST, replies: LISTS } = GROUPS_CACHE_CHAT
    const place = { groupId: 'g1', channelId: 'general' }, all = Array.from({ length: MOST + 5 }, (_, i) => message(i + 1))
    let copy: GroupCopy = { ...copyOf(all), place: 'there' }
    for (let i = 0; i < LISTS + 2; i++) {
      const parentId = `p${i}`, parent = whole({ ...message(1), messageId: parentId })
      copy = withPage(copy, wholePage({ ...place, parentId, parent, head: String(MOST + 5), messages: [] }))!
    }
    const saved = cachedCopy(savedChat(copy, 1))!
    expect(saved.place).toBe('there')
    expect(listOf(saved).map(m => m.text)).toEqual(all.slice(5).map(m => m.text))
    expect(saved.lists.get('')!.older).toBe(true)
    expect([...saved.lists.keys()].slice(1)).toEqual([...copy.lists.keys()].slice(-LISTS))
    expect(cachedGroups(savedList([group('g1', { unreachable: 'access_denied' }), group('g2')], 1))?.map(g => g.groupId)).toEqual(['g2'])
  })

  it('keeps fewer messages when they are long, and the newest one whatever its size', () => {
    const long = Array.from({ length: 30 }, (_, i) => message(i + 1, 'x'.repeat(32 * 1024)))
    expect(savedMessages(savedChat(copyOf(long), 1))!.map(m => m.messageId)).toEqual(long.slice(-12).map(m => m.messageId))
    expect(savedMessages(savedChat(copyOf([message(1), message(2, 'x'.repeat(GROUPS_CACHE_CHAT.bytes + 1))]), 1))).toHaveLength(1)
  })

  it('still has the messages saved before they had a clock, and takes a page for all that is newer', async () => {
    const backend = memoryThreadCacheBackend()
    groupsCache(backend).scope('acct', 'node').write(chat, savedChat(copyOf([message(1)]), 1))
    await new Promise(resolve => setTimeout(resolve, 0))
    for (const [key, data] of backend.data) {
      const { copy: _copy, ...value } = JSON.parse(data)
      backend.data.set(key, JSON.stringify({ ...value, messages: [message(4), message(5)] }))
    }
    const saved = cachedCopy(await groupsCache(backend).scope('acct', 'node').read(chat))!
    expect(listOf(saved).map(m => m.messageId)).toEqual(['id4', 'id5'])
    // Nothing says from where its live updates go on: the channel is read again.
    expect(saved.place).toBeUndefined()
    const page = withPage(saved, wholePage({ groupId: 'g1', channelId: 'general', messages: [message(3), message(4, 'edited'), message(6)] }))!
    expect(listOf(page).map(m => m.text)).toEqual([message(3).text, 'edited', message(6).text])
  })

  it('drops a saved entry of another format or a broken shape instead of showing it', async () => {
    const backend = memoryThreadCacheBackend()
    const scope = groupsCache(backend).scope('acct', 'node')
    scope.write(GROUPS_LIST_KEY, savedList([group('g1')], 1))
    scope.write(chat, savedChat(copyOf([message(1)]), 1))
    await new Promise(resolve => setTimeout(resolve, 0))
    for (const [key, data] of backend.data) {
      const value = JSON.parse(data)
      backend.data.set(key, JSON.stringify(key.includes('list') ? { ...value, format: GROUPS_CACHE_FORMAT + 1 } : { ...value, copy: { ...value.copy, messages: [{ messageId: 1 }] } }))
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
    before.scope('acct', 'node').write(chat, savedChat(copyOf([message(1, 'secret words')]), 1))
    await before.settle()
    expect([...disk.data.values()].join()).not.toContain('secret words')
    const after = groupsCacheOver(encryptedBackend(disk, secureCacheKey(storage)))
    expect(savedMessages(await after.scope('acct', 'node').read(chat))?.map(m => m.text)).toEqual(['secret words'])
  })

  it('saves and reads back an entry near the size limit', async () => {
    const disk = memoryThreadCacheBackend()
    const storage = keys()
    const big = Array.from({ length: GROUPS_CACHE_CHAT.messages }, (_, i) => message(i + 1, 'x'.repeat(3800)))
    const before = groupsCacheOver(encryptedBackend(disk, secureCacheKey(storage)))
    before.scope('acct', 'node').write(chat, savedChat(copyOf(big), 1))
    await before.settle()
    expect(disk.data.size).toBe(1)
    const after = groupsCacheOver(encryptedBackend(disk, secureCacheKey(storage)))
    expect(savedMessages(await after.scope('acct', 'node').read(chat))).toHaveLength(GROUPS_CACHE_CHAT.messages)
  })

  it('shows nothing it cannot decrypt, and keeps entries in memory only without a key', async () => {
    const disk = memoryThreadCacheBackend()
    const before = groupsCacheOver(encryptedBackend(disk, secureCacheKey(keys())))
    before.scope('acct', 'node').write(chat, savedChat(copyOf([message(1)]), 1))
    await before.settle()
    expect(await groupsCacheOver(encryptedBackend(disk, secureCacheKey(keys()))).scope('acct', 'node').read(chat)).toBeUndefined()

    const locked = memoryThreadCacheBackend()
    const noKey = groupsCacheOver(encryptedBackend(locked, () => Promise.reject(new Error('keystore_locked'))))
    noKey.scope('acct', 'node').write(chat, savedChat(copyOf([message(2)]), 1))
    await noKey.settle()
    expect(locked.data.size).toBe(0)
    expect(savedMessages(noKey.scope('acct', 'node').peek(chat))?.map(m => m.text)).toEqual(['m2'])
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

  it('keeps people\'s pictures apart, sealed, and takes them away with their Group, a refusal and a sign-out', async () => {
    const disk = memoryThreadCacheBackend(), crypto = globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) as Promise<CryptoKey>
    const kind = { format: 1, parse: (value: Record<string, unknown>) => value as { data: string; savedAt: number } }
    const cache = groupsCache(memoryThreadCacheBackend()), faces = new ThreadCache(encryptedBackend(disk, () => crypto), { kind, memoryThreads: 1 })
    const scope = openGroupsScope('groups:hosted', 'jo', cache, faces), settle = async () => { await new Promise(go => setTimeout(go, 5)); await faces.settle() }
    const left = async () => { await settle(); return (await disk.rows()).map(row => JSON.parse(row.threadId)[1]).sort() }
    const save = () => { for (const id of ['g1', 'g2', 'g3']) scope.pictures!.write(pictureKey(id, 'cat'), { data: 'meow', savedAt: 1 }) }
    save()
    expect(await left()).toEqual(['g1', 'g2', 'g3'])
    expect(await disk.get((await disk.rows())[0]!.key)).not.toContain('meow')
    // The Group is refused, or goes from the list. One out of reach stays.
    await scope.retain(key => !isOfGroup('g1', key))
    expect(await left()).toEqual(['g2', 'g3'])
    await scope.retain(keptEntries([group('g3', { unreachable: 'offline' })], () => false))
    expect(await left()).toEqual(['g3'])
    save()
    await scope.retain(keptEntries([group('g1'), group('g2', { unreachable: 'access_denied' })], code => code === 'access_denied'))
    expect(await left()).toEqual(['g1'])
    await scope.refused(scope.begin())
    expect(await left()).toEqual([])
    save()
    openGroupsScope('groups:hosted', 'sam', cache, faces)
    expect(await left()).toEqual([])
    openGroupsScope('groups:hosted', 'sam', cache, faces).pictures!.write(pictureKey('g1', 'cat'), { data: 'meow', savedAt: 1 })
    await forgetGroups('groups:hosted', cache, faces)
    expect(await left()).toEqual([])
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
