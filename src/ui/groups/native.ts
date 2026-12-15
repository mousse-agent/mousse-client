import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { Changed, GroupsSource, Input, Method, Reply } from './contract'

// This is a phone-local capability. Never send these requests through a paired computer.
// Native rejects a stale sessionId before dispatch, including if the same profile signs in again.
interface PhoneGroups {
  session(): Promise<{ profileId: string; sessionId: string; channelsV1: boolean }>
  request<M extends Method>(args: { sessionId: string; method: M; input: Input<M> }): Promise<Reply<M>>
  addListener(event: 'groups.changed', callback: (event: Changed) => void): Promise<PluginListenerHandle>
  addListener(event: 'sessionChanged', callback: () => void): Promise<PluginListenerHandle>
}

let source: GroupsSource | undefined

export function nativeGroups(): GroupsSource | undefined {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable?.('MousseGroups')) return
  if (source) return source
  const plugin = registerPlugin<PhoneGroups>('MousseGroups')
  async function request<M extends Method>(sessionId: string, method: M, input: Input<M>): Promise<Reply<M>> {
    let timer: number | undefined
    try {
      return await Promise.race([
        plugin.request({ sessionId, method, input }),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject({ code: 'timeout' }), 30_000)
        }),
      ])
    } finally {
      window.clearTimeout(timer)
    }
  }
  source = {
    async session() {
      const { profileId, sessionId, channelsV1 } = await plugin.session()
      if (channelsV1 !== true || !profileId || !sessionId) return
      return { profileId, sessionId, request: (method, input) => request(sessionId, method, input) }
    },
    async listen(change, reset) {
      const session = await plugin.addListener('sessionChanged', reset)
      try {
        const groups = await plugin.addListener('groups.changed', change)
        return () => { void session.remove(); void groups.remove() }
      } catch (error) {
        await session.remove()
        throw error
      }
    },
  }
  return source
}
