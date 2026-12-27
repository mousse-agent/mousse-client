import { nativeMousseNet } from '../../net/engine/plugin'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { operationId, type Availability, type Changed, type GroupsSource, type Input, type Method, type Reply } from './contract'
import type { CreationResult, GroupCreateRequest, ServerCandidate, Usage } from './creation'

function hostedEngine() {
  const engine = nativeMousseNet()
  if (!engine) throw new Error('unavailable')
  return engine
}

// The phone runs each call on its own, so two may arrive the other way round. A sheet that closes must not end the
// watch of the one that opens after it.
let lastWatch: Promise<unknown> = Promise.resolve()
function inOrder<T>(call: () => Promise<T>): Promise<T> {
  const next = lastWatch.then(call)
  lastWatch = next.catch(() => {})
  return next
}

const hosted: GroupsSource = {
  async session() {
    const { profileId, sessionId, owner, pending } = await hostedEngine().hostedSession()
    function send<T>(method: string, input: object) {
      return hostedEngine().hostedRequest<T>({ sessionId, method, inputJson: JSON.stringify(input) })
    }
    return {
      profileId, sessionId, owner: `hosted-${owner}`, chat: true, manage: true, writable: false,
      request: (method, input) => send(method, input),
      watch: (groupId, channelIds) => inOrder(async () => hostedEngine().hostedWatch?.({ sessionId, groupId, channelIds })),
      unwatch: groupId => inOrder(async () => hostedEngine().hostedUnwatch?.({ sessionId, groupId })),
      creation: {
        pending: pending ? { request: pending } : undefined,
        port: {
          kind: 'hosted',
          usage: () => send<Usage>('groups.usage', {}),
          'groups.create': (input: GroupCreateRequest) => send<CreationResult>('groups.create', input),
          'groups.cancel': (input: GroupCreateRequest) => send<CreationResult>('groups.cancel', input),
        },
      },
    }
  },
  async listen(change, reset) {
    const engine = hostedEngine()
    const listeners: PluginListenerHandle[] = []
    const stop = () => { for (const listener of listeners) void listener.remove() }
    try {
      listeners.push(await engine.addListener('plusChanged', event => {
        if (event.kind === 'link') reset()
      }))
      listeners.push(await engine.addListener('groups.changed', change))
      return stop
    } catch (error) {
      stop()
      throw error
    }
  },
}

// This is a phone-local capability. Never send these requests through a paired computer.
// Native rejects a stale sessionId before dispatch, including if the same profile signs in again.
interface PhoneGroups {
  session(): Promise<Availability & { profileId: string; channelsV1: boolean; chatV1?: boolean; manageV1?: boolean }>
  request<T>(args: { sessionId: string; method: string; input: object }): Promise<T>
  addListener(event: 'groups.changed', callback: (event: Changed) => void): Promise<PluginListenerHandle>
  addListener(event: 'groups.availability', callback: (event: Availability) => void): Promise<PluginListenerHandle>
  addListener(event: 'sessionChanged', callback: () => void): Promise<PluginListenerHandle>
}

let source: GroupsSource | undefined

/** The phone's own Groups, the only way to them: with none, no session, listener or live watch starts. */
export function nativeGroups(linked = false): GroupsSource | undefined {
  if (!Capacitor.isNativePlatform()) return
  if (linked) return Capacitor.isPluginAvailable('MousseNet') ? hosted : undefined
  if (!Capacitor.isPluginAvailable?.('MousseGroups')) return
  if (source) return source
  const plugin = registerPlugin<PhoneGroups>('MousseGroups')
  async function request<M extends Method>(sessionId: string, method: M, input: Input<M>): Promise<Reply<M>> {
    let timer: number | undefined
    try {
      return await Promise.race([
        plugin.request<Reply<M>>({ sessionId, method, input }),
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
      const { profileId, sessionId, channelsV1, chatV1, manageV1, writable } = await plugin.session()
      if (channelsV1 !== true || !profileId || !sessionId) return
      function send<T>(method: string, input: object) {
        return plugin.request<T>({ sessionId, method, input })
      }
      const port = {
        kind: 'private' as const,
        async review(value: string) {
          const { codeHandle } = await send<{ codeHandle: string }>('groups.protect', { value })
          return send<ServerCandidate>('groups.connect', { intent: 'create', locator: 'server_link', codeHandle })
        },
        confirm: (candidateId: string) => send<{state: string; serverHandle?: string}>('groups.confirm', { decision: 'connect', operationId: operationId(), candidateId }),
        'groups.create': (input: GroupCreateRequest) => send<CreationResult>('groups.create', input),
      }
      return {
        profileId, sessionId, owner: `private-${profileId}`, creation: { port }, chat: chatV1 === true, manage: manageV1 === true,
        writable: writable === true, request: (method, input) => request(sessionId, method, input),
      }
    },
    async listen(change, reset, availability) {
      const listeners: PluginListenerHandle[] = []
      const stop = () => { for (const listener of listeners) void listener.remove() }
      try {
        listeners.push(await plugin.addListener('sessionChanged', reset))
        listeners.push(await plugin.addListener('groups.changed', change))
        listeners.push(await plugin.addListener('groups.availability', availability))
        return stop
      } catch (error) {
        stop()
        throw error
      }
    },
  }
  return source
}
