import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openUnsent, UnsentMessages } from '../src/ui/groups/unsent'
import { unsentStorage } from '../src/storage'

const phone = vi.hoisted(() => ({ native: true, platform: 'android', did: [] as string[], disk: new Map<string, string>(), refuse: undefined as string | undefined }))
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  SecureStorage: {
    keys: async () => [...phone.disk.keys()], getKeyPrefix: async () => 'prefix_',
    getItem: async (key: string) => phone.disk.get(key) ?? null,
    setItem: async (key: string, text: string) => {
      phone.did.push(`set ${key}`)
      if (phone.refuse === 'set') throw new Error('full')
      phone.disk.set(key, text)
    },
    removeItem: async (key: string) => {
      if (phone.refuse === 'remove') throw new Error('locked')
      phone.disk.delete(key)
    },
  },
}))
vi.mock('@capacitor/preferences', () => ({ Preferences: new Proxy({}, { get: () => async () => { phone.did.push('preferences') } }) }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => phone.native, getPlatform: () => phone.platform },
  registerPlugin: (name: string) => ({ settle: async ({ key }: { key: string }) => { phone.did.push(`${name} settles ${key}`) } }),
}))

beforeEach(() => { phone.disk.clear(); phone.did.length = 0; Object.assign(phone, { native: true, platform: 'android', refuse: undefined }); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks() })

const message = (n: number, createdAt = 1000) => ({
  input: { groupId: 'g', channelId: 'c', clientMessageId: String(n).repeat(32), createdAt, text: `Message ${n}`, mentions: [] },
  myMemberId: 'm', groupName: 'Atlas', channelName: 'general',
})
const id = (n: number) => String(n).repeat(32)
/** What the next start of the app finds. */
async function reopened(owner = 'one') {
  const messages = new UnsentMessages(owner)
  await messages.load()
  return messages
}

it('is on the disk when saved: Android is asked, the iPhone answers only then', async () => {
  await unsentStorage.set('one', 'a', 'text')
  expect(phone.did).toEqual(['set mousse.groups.unsent.v1.one.a', 'MousseStorage settles prefix_mousse.groups.unsent.v1.one.a'])
  phone.did.length = 0
  phone.platform = 'ios'
  await unsentStorage.set('one', 'b', 'text')
  expect(phone.did).toEqual(['set mousse.groups.unsent.v1.one.b'])
})

it('writes nothing anywhere without secure storage', async () => {
  phone.native = false
  await expect(unsentStorage.set('one', 'a', 'text')).rejects.toThrow()
  await expect(new UnsentMessages('one').save(message(1))).rejects.toThrow()
  phone.native = true
  phone.refuse = 'set'
  await expect(unsentStorage.set('one', 'a', 'text')).rejects.toThrow()
  expect(phone.did).toEqual(['set mousse.groups.unsent.v1.one.a'])
  expect(phone.disk.size).toBe(0)
})

it('keeps the order they were written in, also when the clock went back, and tells one account of its own only', async () => {
  const messages = await reopened()
  await Promise.all([messages.save(message(1, 5000)), messages.save(message(2, 1000)), messages.save(message(3, 9000))])
  await (await reopened('one.more')).save(message(4))
  expect((await reopened()).messages.map(({ input }) => input)).toEqual([message(1, 5000).input, message(2, 1000).input, message(3, 9000).input])
  expect((await reopened('one.more')).messages.map(({ input }) => input.text)).toEqual(['Message 4'])
  expect((await reopened('two')).messages).toEqual([])
})

it('writes that one was refused again until the disk takes it, and changes nothing of the request', async () => {
  const messages = await reopened()
  await messages.save(message(1))
  phone.refuse = 'set'
  await messages.mark(id(1), true, true)
  expect((await reopened()).messages[0].held).toBeUndefined()
  phone.refuse = undefined
  await messages.load()
  expect((await reopened()).messages[0]).toEqual({ ...message(1), order: 1000, held: true, maybe: true })
})

it('hears of a refusal after its account signed out, and shows nothing of it', async () => {
  const messages = await reopened()
  await messages.save(message(1))
  messages.close()
  await messages.mark(id(1), true)
  expect(messages.messages).toEqual([])
  expect((await reopened()).messages[0].held).toBe(true)
})

it('has nothing of an account in memory once another one, or nobody, is signed in', async () => {
  const one = openUnsent('one')!
  await one.load()
  await one.save(message(1))
  expect(one.messages).toHaveLength(1)
  openUnsent('two')
  await vi.waitFor(() => expect(one.messages).toEqual([]))
  await openUnsent('one')!.load()
  expect(one.messages).toHaveLength(1)
  openUnsent()
  await vi.waitFor(() => expect(one.messages).toEqual([]))
})

it('never sends a confirmed one again in this run while the disk keeps it, and lets go of it later', async () => {
  const messages = await reopened()
  await messages.save(message(1))
  phone.refuse = 'remove'
  messages.confirmed(id(1))
  await messages.mark(id(1), true)
  await messages.load()
  expect(messages.messages).toEqual([])
  expect(phone.disk.size).toBe(1)
  phone.refuse = undefined
  await messages.load()
  expect(phone.disk.size).toBe(0)
})

it.each([
  ['cut short', '{"input":'], ['of another ID', JSON.stringify({ ...message(2), order: 1 })],
  ['without its time', JSON.stringify({ ...message(1), order: 1, input: { ...message(1).input, createdAt: undefined } })],
])('leaves one that is %s where it is, and never sends it', async (_, text) => {
  phone.disk.set(`mousse.groups.unsent.v1.one.${id(1)}`, text)
  const messages = await reopened()
  expect(messages.messages).toEqual([])
  expect(messages.unreadable).toEqual([id(1)])
  expect(phone.disk.size).toBe(1)
})
