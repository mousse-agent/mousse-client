import { expect, it, vi } from 'vitest'
import { nativeGroups } from '../src/ui/groups/native'

const plugin = vi.hoisted(() => ({
  session: vi.fn(), request: vi.fn(), protectInput: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: (key: string) => key === 'MousseGroups' },
  registerPlugin: () => plugin,
}))

const base = { channelsV1: true, profileId: 'profile', sessionId: 'phone', writable: true }
const creationV1 = { displayName: 'Mina' }

it('requires both phone capabilities and leaves existing channel support alone', async () => {
  const source = nativeGroups()!
  plugin.session.mockResolvedValueOnce({ ...base, creationV1, channelsV1: false })
  expect(await source.session()).toBeUndefined()
  for (const capability of [undefined, true, {}, { ...creationV1, agents: [null] }]) {
    plugin.session.mockResolvedValueOnce({ ...base, creationV1: capability })
    const session = await source.session()
    expect(session?.sessionId).toBe('phone')
    expect(session?.creation).toBeUndefined()
  }
})

it('consumes a protected input once and cancels delayed protection before dispatch', async () => {
  plugin.session.mockResolvedValueOnce({ ...base, creationV1 })
  const { port, clearInput } = (await nativeGroups()!.session())!.creation!
  plugin.protectInput.mockResolvedValue({ codeHandle: 'native' })
  const link = { intent: 'create' as const, locator: 'server_link' as const, codeHandle: port.protectInput('sample') }
  await port['groups.connect'](link)
  expect(plugin.request).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'phone', method: 'groups.connect', input: { ...link, codeHandle: 'native' },
  })
  await expect(port['groups.connect'](link)).rejects.toThrow()
  const confirmation = port['groups.confirm']({
    decision: 'sign_in', operationId: 'draft', codeHandle: port.protectInput('discard'),
  })
  clearInput!()
  await expect(confirmation).rejects.toThrow()
  expect(plugin.request).toHaveBeenCalledOnce()
})
