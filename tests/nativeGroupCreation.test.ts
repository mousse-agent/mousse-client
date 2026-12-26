import { expect, it, vi } from 'vitest'
import { nativeGroups } from '../src/ui/groups/native'

const plugin = vi.hoisted(() => ({ session: vi.fn(), request: vi.fn(), hostedSession: vi.fn(), hostedRequest: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true },
  registerPlugin: () => plugin,
}))
vi.stubEnv('VITE_MOUSSE_GROUPS_PREVIEW', '1')

it('recovers the native submission and scopes cancellation to that login', async () => {
  const pending = { opId: 'op', name: 'Team', displayName: 'Mina', target: 'hosted' }
  plugin.hostedSession.mockResolvedValueOnce({ profileId: 'profile', sessionId: 'login', pending })
  const creation = (await nativeGroups(true)!.session())!.creation!
  expect(creation.pending?.request).toEqual(pending)
  if (creation.port.kind !== 'hosted') throw new Error()
  await creation.port['groups.cancel'](creation.pending!.request)
  expect(plugin.hostedRequest).toHaveBeenCalledWith({ sessionId: 'login', method: 'groups.cancel', inputJson: JSON.stringify(pending) })
})

it('keeps setup codes out of connection requests', async () => {
  plugin.session.mockResolvedValueOnce({profileId:'p',sessionId:'local',channelsV1:true})
  const port = (await nativeGroups()!.session())!.creation!.port
  if (port.kind !== 'private') throw new Error()
  plugin.request.mockResolvedValueOnce({codeHandle:'ticket'})
  await port.review('setup link')
  expect(plugin.request).toHaveBeenLastCalledWith({sessionId:'local',method:'groups.connect',input:{intent:'create', locator:'server_link',codeHandle:'ticket'}})
})
