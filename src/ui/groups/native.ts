import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { operationId, type Availability, type Changed, type GroupsSource, type Input, type Method, type Reply } from './contract'
import type { CreationMethod, CreationOptions, CreationSession, GroupCreationAdapter } from './creation'

// This is a phone-local capability. Never send these requests through a paired computer.
// Native rejects a stale sessionId before dispatch, including if the same profile signs in again.
interface PhoneGroups {
  session(): Promise<Availability & { profileId: string; channelsV1: boolean; chatV1?: boolean; manageV1?: boolean; creationV1?: CreationOptions & { displayName: string } }>
  protectInput(args: { sessionId: string; value: string }): Promise<{ codeHandle: string }>
  request<M extends CreationMethod>(args: {
    sessionId: string; method: M; input: Parameters<GroupCreationAdapter[M]>[0]
  }): Promise<Awaited<ReturnType<GroupCreationAdapter[M]>>>
  request<M extends Method>(args: { sessionId: string; method: M; input: Input<M> }): Promise<Reply<M>>
  addListener(event: 'groups.changed', callback: (event: Changed) => void): Promise<PluginListenerHandle>
  addListener(event: 'groups.availability', callback: (event: Availability) => void): Promise<PluginListenerHandle>
  addListener(event: 'sessionChanged', callback: () => void): Promise<PluginListenerHandle>
}

// Capacitor protects the value asynchronously. The UI gets a synchronous one-use
// ticket; only the native handle crosses the typed command boundary.
function creationPort(plugin: PhoneGroups, sessionId: string, displayName: string): CreationSession {
  let ticket: { id: string; handle: Promise<{ codeHandle: string }> } | undefined
  async function consume(id: string) {
    const pending = ticket
    if (!pending || pending.id !== id) throw new Error()
    const { codeHandle } = await pending.handle
    if (ticket !== pending || !codeHandle) throw new Error()
    ticket = undefined
    return codeHandle
  }
  const port: GroupCreationAdapter = {
    displayName,
    protectInput(value) {
      const id = operationId()
      ticket = { id, handle: plugin.protectInput({ sessionId, value }) }
      return id
    },
    'groups.prepare': input => plugin.request({ sessionId, method: 'groups.prepare', input }),
    'groups.connect': async input => plugin.request({
      sessionId, method: 'groups.connect', input: { ...input, codeHandle: await consume(input.codeHandle) },
    }),
    'groups.confirm': async input => plugin.request({
      sessionId, method: 'groups.confirm',
      input: input.decision === 'sign_in' && input.codeHandle
        ? { ...input, codeHandle: await consume(input.codeHandle) } : input,
    }),
    'groups.cancel': input => plugin.request({ sessionId, method: 'groups.cancel', input }),
    'groups.create': input => plugin.request({ sessionId, method: 'groups.create', input }),
    'groups.status': input => plugin.request({ sessionId, method: 'groups.status', input }),
  }
  return { port, clearInput: () => { ticket = undefined } }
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
      const { profileId, sessionId, channelsV1, chatV1, manageV1, writable, creationV1 } = await plugin.session()
      if (channelsV1 !== true || !profileId || !sessionId) return
      const validChoices = (rows?: { id: string; name: string }[]) => rows === undefined || (Array.isArray(rows)
        && rows.every(row => typeof row?.id === 'string' && row.id && typeof row.name === 'string' && row.name.trim())
        && new Set(rows.map(row => row.id)).size === rows.length)
      const creation = typeof creationV1?.displayName === 'string' && creationV1.displayName.trim()
        && validChoices(creationV1.projects) && validChoices(creationV1.agents)
        && (creationV1.agents ?? []).every(agent => typeof agent.available === 'boolean') ? {
        ...creationPort(plugin, sessionId, creationV1.displayName),
        projects: creationV1.projects,
        agents: creationV1.agents,
      } : undefined
      return { profileId, sessionId, creation, chat: chatV1 === true, manage: manageV1 === true, writable: writable === true, request: (method, input) => request(sessionId, method, input) }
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
