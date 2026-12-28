import { nativeMousseNet } from '../../net/engine/plugin'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { GROUP_PERMISSION_METHODS, operationId, type Availability, type Changed, type GroupAudience, type GroupPermissionCalls, type GroupPermissionMethod, type GroupsSource, type Input, type Method, type Reply, type Request } from './contract'
import { confirming, needsConsent } from './consent'
import { checkedAnswer } from './permissionAnswers'
import { PRIVATE_NATIVE, privateClient, privatelyOffered } from './privateClient'
import type { CreationResult, GroupCreateRequest, ServerCandidate, Usage } from './creation'

const permissionMethods = new Set<string>(GROUP_PERMISSION_METHODS)
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Only the embedded client knows the readers. Reject the whole answer if even one name or reason is missing. */
function channelAudience({ groupId, channelId }: Input<'groups.audience'>, answer: unknown): GroupAudience {
  const invalid = { code: 'cannot_check' }
  if (!record(answer) || answer.groupId !== groupId || answer.channelId !== channelId || 'conversationId' in answer
    || 'unconfirmed' in answer || typeof answer.open !== 'boolean'
    || typeof answer.revision !== 'string' || !/^(0|[1-9]\d*)$/.test(answer.revision)
    || !Array.isArray(answer.readers) || !answer.readers.length || !Array.isArray(answer.bots)) throw invalid
  const version = Number(answer.revision)
  if (!Number.isSafeInteger(version)) throw invalid
  const owners = new Map<string, string>()
  const botIds = new Set<string>()
  const bots = answer.bots.map(bot => {
    if (!record(bot) || !text(bot.botId) || !text(bot.name) || !text(bot.ownerMemberId) || botIds.has(bot.botId)) throw invalid
    botIds.add(bot.botId)
    if (!owners.has(bot.ownerMemberId)) owners.set(bot.ownerMemberId, bot.botId)
    return { botId: bot.botId, name: bot.name }
  })
  const seen = new Set<string>()
  const readers = answer.readers.map((reader): GroupAudience['readers'][number] => {
    if (!record(reader)) throw invalid
    const { memberId, name, because } = reader
    if (!text(memberId) || seen.has(memberId) || !text(name) || !Array.isArray(because)
      || because.some(reason => reason !== 'member' && reason !== 'botOwner')) throw invalid
    seen.add(memberId)
    const botId = owners.get(memberId)
    if (because.includes('botOwner') && !botId) throw invalid
    if (because.includes('member')) return { memberId, name, why: 'member' }
    if (!botId || !because.includes('botOwner')) throw invalid
    return { memberId, name, why: 'bot_owner', botId }
  })
  for (const owner of owners.keys()) if (!seen.has(owner)) throw invalid
  return { version, everyone: answer.open, laterReadEarlier: true, readers, bots }
}

/** What the native client says of itself: `audienceV1`, and the permission methods this build of it has. */
type Built = { audienceV1?: boolean; permissionMethods?: unknown }

const asksOwner = ({ permissionMethods: built }: Built) => Array.isArray(built) && built.includes('groups.approvals.list')

/**
 * Both native routes carry any operation name, so what may go is decided here: only what this build of the client has and
 * the Group last said works in it. Approvals belong to the person, not to a Group. They go only once some Group offers
 * them, and never with a Group's name. Private conversations also need the Group's live watch (`watched`): an answer that
 * comes once it is lost shows nothing.
 */
function phoneRequests(send: <T>(method: string, input: object) => Promise<T>, { audienceV1, permissionMethods: built }: Built, watched: (groupId: string) => boolean): Request {
  const privately = privateClient(send)
  const names = Array.isArray(built) ? built as unknown[] : []
  const has = new Set(Array.isArray(built) ? built.filter((method): method is GroupPermissionMethod => permissionMethods.has(method)) : [])
  const offered = new Map<string, ReadonlySet<string>>()
  /** The latest time each Group was asked. An answer that a later one overtook offers nothing, and takes nothing back. */
  const latest = new Map<string, number>()
  async function features(groupId: string) {
    const channels = audienceV1 === true ? ['groups.audience' as const] : []
    // Without this call, the client has nothing to say of any other.
    if (!has.has('groups.features')) return channels
    const turn = (latest.get(groupId) ?? 0) + 1
    latest.set(groupId, turn)
    let asked: GroupPermissionMethod[]
    try {
      asked = checkedAnswer('groups.features', { groupId }, await send('groups.features', { groupId })).methods
    } catch (reason) {
      if (latest.get(groupId) === turn) offered.delete(groupId)
      throw reason
    }
    const works = privatelyOffered(asked, names, watched(groupId))
    const methods = asked.filter(method => has.has(method) && method !== 'groups.features' && works(method))
    if (latest.get(groupId) === turn) offered.set(groupId, new Set(methods))
    return [...new Set([...channels, ...methods])]
  }
  return async <M extends Method>(method: M, input: Input<M>): Promise<Reply<M>> => {
    if (!permissionMethods.has(method)) return send(method, input)
    const { groupId, channelId } = input as { groupId?: unknown; channelId?: unknown }
    if (method === 'groups.features') {
      if (!text(groupId)) throw { code: 'invalid_request' }
      return { methods: await features(groupId) } as Reply<M>
    }
    if (method === 'groups.audience' && !('conversationId' in input) && !('proposed' in input)) {
      if (audienceV1 !== true || !text(groupId) || !text(channelId)) throw { code: 'not_available' }
      return channelAudience({ groupId, channelId }, await send('groups.audience', { groupId, channelId })) as Reply<M>
    }
    const allowed = method.startsWith('groups.approvals.') ? [...offered.values()].some(methods => methods.has(method)) : text(groupId) && offered.get(groupId)?.has(method)
    const conversation = method === 'groups.audience' && 'conversationId' in input && !('proposed' in input)
    const live = () => text(groupId) && watched(groupId)
    if (conversation ? !(text(groupId) && offered.get(groupId)?.has('groups.private.list') && live()) : !allowed) throw { code: 'not_available' }
    const asked = method as GroupPermissionMethod
    /** What is wrong with the answer to a change is no word that the change was not made. */
    const checked = (answer: unknown) => {
      try {
        return checkedAnswer(asked, input as GroupPermissionCalls[GroupPermissionMethod][0], answer) as Reply<M>
      } catch (reason) {
        throw 'opId' in input || 'clientMessageId' in input ? { code: 'unknown' } : reason
      }
    }
    if (conversation || privately.handles(method)) {
      const own = method.startsWith('groups.private.drafts.')
      if (!own && !live()) throw { code: 'not_available' }
      const answer = conversation ? await privately.audience(input as { groupId: string; channelId: string; conversationId: string }) : await privately.request(method, input)
      // A change may have been made all the same. What was read is not known to be this person's still.
      if (!own && !live()) throw { code: /\.(start|send|people)$/.test(method) ? 'unavailable' : 'cannot_check' }
      return checked(answer)
    }
    const answer = needsConsent(method, input) ? await confirming(() => send(method, input)) : await send(method, input)
    return checked(answer)
  }
}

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

/**
 * The Groups whose live watch is up, as the engine said last: `coverage` or `resumed` when it began or goes on, `ended`
 * when it stopped. Asking for one says nothing yet. Only then does the phone hear at once that somebody may no longer read.
 */
const watches = {
  session: '', asked: new Set<string>(), up: new Set<string>(), private: false,
  tell: undefined as ((event: Changed) => void) | undefined,
  clear() { this.asked.clear(); this.up.clear() },
  /** What works there is asked anew, now that private conversations may, or may no longer. */
  changed(groupId: string) { if (this.private) this.tell?.({ groupId, reason: 'permissions', what: 'private' }) },
}

const hosted: GroupsSource = {
  async session() {
    const { profileId, sessionId, pending, audienceV1, permissionMethods } = await hostedEngine().hostedSession()
    if (watches.session !== sessionId) watches.clear()
    watches.session = sessionId
    watches.private = Array.isArray(permissionMethods) && permissionMethods.includes('groups.private.channels')
    function send<T>(method: string, input: object) {
      return hostedEngine().hostedRequest<T>({ sessionId, method, inputJson: JSON.stringify(input) })
    }
    const watched = (groupId: string) => watches.session === sessionId && watches.up.has(groupId)
    return {
      profileId, sessionId, chat: true, manage: true, writable: false, asksOwner: asksOwner({ permissionMethods }),
      request: phoneRequests(send, { audienceV1, permissionMethods }, watched),
      listsPrivate: groupId => watched(groupId) && PRIVATE_NATIVE.every(method => permissionMethods?.includes(method)),
      watch: (groupId, channelIds) => inOrder(async () => {
        if (watches.session === sessionId) watches.asked.add(groupId)
        return hostedEngine().hostedWatch?.({ sessionId, groupId, channelIds })
      }),
      unwatch: groupId => inOrder(async () => {
        if (watches.session === sessionId) {
          watches.asked.delete(groupId)
          if (watches.up.delete(groupId)) watches.changed(groupId)
        }
        return hostedEngine().hostedUnwatch?.({ sessionId, groupId })
      }),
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
        if (event.kind !== 'link') return
        watches.clear()
        reset()
      }))
      listeners.push(await engine.addListener('groups.changed', event => {
        const { groupId, reason } = event
        if (reason === 'ended') watches.up.delete(groupId)
        const began = (reason === 'coverage' || reason === 'resumed') && watches.asked.has(groupId) && !watches.up.has(groupId)
        if (began) watches.up.add(groupId)
        change(event)
        if (began) watches.changed(groupId)
      }))
      watches.tell = change
      return () => {
        if (watches.tell === change) watches.tell = undefined
        stop()
      }
    } catch (error) {
      stop()
      throw error
    }
  },
}

// This is a phone-local capability. Never send these requests through a paired computer.
// Native rejects a stale sessionId before dispatch, including if the same profile signs in again.
interface PhoneGroups {
  session(): Promise<Availability & { profileId: string; channelsV1: boolean; chatV1?: boolean; manageV1?: boolean; audienceV1?: boolean; permissionMethods?: string[] }>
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
  async function request<T>(sessionId: string, method: string, input: object): Promise<T> {
    let timer: number | undefined
    try {
      return await Promise.race([
        plugin.request<T>({ sessionId, method, input }),
        new Promise<never>((_, reject) => {
          // The person may take their time over the phone's own prompt.
          timer = window.setTimeout(() => reject({ code: 'timeout' }), needsConsent(method, input) ? 5 * 60_000 : 30_000)
        }),
      ])
    } finally {
      window.clearTimeout(timer)
    }
  }
  source = {
    async session() {
      const { profileId, sessionId, channelsV1, chatV1, manageV1, audienceV1, permissionMethods, writable } = await plugin.session()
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
        profileId, sessionId, creation: { port }, chat: chatV1 === true, manage: manageV1 === true, asksOwner: asksOwner({ permissionMethods }),
        writable: writable === true, request: phoneRequests((method, input) => request(sessionId, method, input), { audienceV1, permissionMethods },
          // No live watch of a private server yet, so no private conversations there.
          () => false),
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
