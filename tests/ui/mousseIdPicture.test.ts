/**
 * The picture of the Mousse ID that is signed in, down to the phone's engine, which alone is faked.
 * What goes wrong silently: a mark that no other device makes; everybody without a picture gets the same swirl; bytes
 * that are not those of the address.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import type { MousseNetPluginInterface } from '../../src/net/engine/contract'
import { nameOf } from './pictureWorld'

const phone = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), methods: [] as string[] }))
vi.mock('@capacitor/core', async original => ({
  ...await original<typeof import('@capacitor/core')>(),
  CapacitorHttp: { get: phone.get },
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android' },
  registerPlugin: () => ({ hostedSession: async () => ({ profileId: 'p', sessionId: 's', pending: null, permissionMethods: phone.methods }), hostedRequest: phone.request }),
}))
const { markOf, mousseIdPicture } = await import('../../src/ui/groups/mousseIdPicture')
const { nativeGroups } = await import('../../src/ui/groups/native')

const ACCOUNT = '000102030405060708090a0b0c0d0e0f', MARK = '24ba86c73d0d8d906644c7d1870b82d89962a77e14d143e7927eeb28abf93859'
const at = (data: string) => `https://plus.example/v1/avatars/${nameOf(data)}.webp`
const state = { account: ACCOUNT as string | undefined, avatarUrl: null as string | null, state: 'connected' }
const id = () => mousseIdPicture({
  plusStatus: async () => ({ state: state.state, url: 'https://plus.example' }), accountStatus: async () => ({ state: 'ready', account: state.account }),
  plusProfile: async () => ({ username: 'jo', avatarUrl: state.avatarUrl, revision: 1 }), plusAvatarDefaults: async () => ({ defaults: [{ id: 'lilac', url: at('lilac') }, { id: 'moss', url: at('moss') }] }),
} as unknown as MousseNetPluginInterface)
beforeEach(() => { Object.assign(state, { account: ACCOUNT, avatarUrl: at('cat'), state: 'connected' }); vi.clearAllMocks() })

it('names it by what its address says, with the mark every device of that Mousse ID makes', async () => {
  expect(markOf(ACCOUNT)).toBe(MARK)
  expect(await id().now()).toEqual({ mark: MARK, picture: nameOf('cat'), url: at('cat') })
  state.avatarUrl = at('moss')
  expect((await id().now()).picture).toBe(nameOf('moss'))
})

it.each([[null], [at('lilac')]])('has none when nobody chose one (%s)', async avatarUrl => {
  state.avatarUrl = avatarUrl
  expect(await id().now()).toEqual({ mark: MARK })
})

it.each([
  ['signed out', { state: 'signed_out' }], ['no account yet', { account: undefined }],
  ['an address elsewhere', { avatarUrl: at('cat').replace('plus.', 'other.') }], ['an address that names no picture', { avatarUrl: 'https://plus.example/cat.webp' }],
])('can’t tell: %s', async (_, now) => {
  Object.assign(state, now)
  await expect(id().now()).rejects.toEqual({ code: 'unreachable' })
})

it('gives the bytes of that address and no others, loaded once', async () => {
  const one = id(), cat = await one.now(), data = btoa('cat')
  phone.get.mockResolvedValueOnce({ status: 200, data: btoa('dog') }).mockResolvedValueOnce({ status: 404, data: data })
  await expect(one.bytes(cat)).rejects.toEqual({ code: 'unreachable' })
  await expect(one.bytes(cat)).rejects.toEqual({ code: 'unreachable' })
  phone.get.mockResolvedValue({ status: 200, data: data.slice(0, 2) + '\n' + data.slice(2) + '\n' })
  expect([await one.bytes(cat), await one.bytes(cat)]).toEqual([data, data])
  expect(phone.get).toHaveBeenCalledTimes(3)
  expect(phone.get.mock.calls[0]![0]).toMatchObject({ url: at('cat'), disableRedirects: true })
})

it.each([
  ['a new server and a new app', ['groups.picture.read', 'groups.picture.set'], ['groups.messages.get'], true],
  ['an older server', ['groups.picture.read', 'groups.picture.set'], ['groups.roles.list'], false],
  ['an app from before', [], ['groups.messages.get'], false],
])('offers pictures with %s: ', async (_, built, listed, offered) => {
  phone.methods = ['groups.features', ...built]
  phone.request.mockResolvedValue({ methods: listed })
  const session = (await nativeGroups(true)!.session())!
  const { methods } = await session.request('groups.features', { groupId: 'atlas' })
  expect((methods as string[]).includes('groups.picture.set')).toBe(offered)
  expect(session.mousseId).toBeDefined()
})
