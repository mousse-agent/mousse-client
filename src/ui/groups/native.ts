import { nativeMousseNet } from '../../net/engine/plugin'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { FILE_METHODS, GROUP_PERMISSION_METHODS, PICTURE_METHODS, mayTakeAccess, operationId, type Availability, type Changed, type GroupAudience, type GroupPermissionCalls, type GroupPermissionMethod, type GroupsSource, type Input, type Limits, type Method, type Reply, type Request, type Uncapped, type WatchedBy } from './contract'
import { confirming, needsConsent } from './consent'
import { checkedAnswer } from './permissionAnswers'
import { mousseIdPicture } from './mousseIdPicture'
import { isPrivateCall, PRIVATE_NATIVE, privateClient, privatelyOffered } from './privateClient'
import type { CreationResult, GroupCreateRequest, ServerCandidate, Usage } from './creation'

const permissionMethods = new Set<string>(GROUP_PERMISSION_METHODS)
/** Named by a build whose client lifts its own caps toward a Group's server that takes more (both of `Limits`). */
const LIMITS = 'groups.limits'
/** This phone declared long names: its names have no length limit of their own. */
const LONG_NAMES = 'groups.names'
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
 * A private Groups server's identity, looked at and then trusted by the person before a Group there is joined. Like
 * approvals they belong to no Group. They go only when this build names both, and never through Mousse Plus.
 */
const SERVER_TRUST: readonly string[] = ['groups.server.review', 'groups.server.trust']

/**
 * Both native routes carry any operation name, so what may go is decided here: only what this build of the client has and
 * the Group last said works in it. Approvals belong to the person, not to a Group. They go only once some Group offers
 * them, and never with a Group's name. Private conversations also need the Group's live watch (`standing.watched`). What a
 * Group offered holds until access there may have changed (`standing.at`), and so does each read: a late answer shows nothing.
 */
function phoneRequests(send: <T>(method: string, input: object) => Promise<T>, { audienceV1, permissionMethods: built }: Built, standing: Standing, plus = false): Request {
  const names = Array.isArray(built) ? built as unknown[] : []
  const trusts = !plus && SERVER_TRUST.every(method => names.includes(method))
  const has = new Set(Array.isArray(built) ? built.filter((method): method is GroupPermissionMethod => permissionMethods.has(method)) : [])
  const files = new Set<string>(FILE_METHODS.every(method => names.includes(method)) ? FILE_METHODS : [])
  const pictures = PICTURE_METHODS.every(method => names.includes(method))
  const said = new Map<string, { at: number; methods: ReadonlySet<string> }>()
  const offered = (groupId: string) => { const now = said.get(groupId); return now?.at === standing.at(groupId) ? now.methods : undefined }
  /** The latest time each Group was asked. A failed answer that a later ask overtook takes nothing back. */
  const latest = new Map<string, number>()
  /**
   * The latest ask whose answer came. Several screens ask at once: each answer that comes first holds, as the one the
   * screens were given, and one that comes after a later ask's answer offers no more than that answer did.
   */
  const answered = new Map<string, number>()
  async function features(groupId: string) {
    const channels = audienceV1 === true ? ['groups.audience' as const] : []
    // Without this call, the client has nothing to say of any other.
    if (!has.has('groups.features')) return channels
    const turn = (latest.get(groupId) ?? 0) + 1
    latest.set(groupId, turn)
    const at = standing.at(groupId)
    let asked: GroupPermissionMethod[]
    try {
      asked = checkedAnswer('groups.features', { groupId }, await send('groups.features', { groupId })).methods
    } catch (reason) {
      // The newest failed: an older answer that comes after it restores nothing.
      if (latest.get(groupId) === turn) { said.delete(groupId); answered.set(groupId, turn) }
      throw reason
    }
    // What it offered before is no word of what it offers now.
    if (standing.at(groupId) !== at) throw { code: 'stale_revision' }
    const works = privatelyOffered(asked, names, standing.watched(groupId))
    let methods = asked.filter(method => (has.has(method) || files.has(method)) && method !== 'groups.features' && works(method))
    // Its server came to know pictures with the messages as they are now, and does not name them.
    if (pictures && (asked as string[]).includes('groups.messages.get')) methods.push('groups.picture.set' as GroupPermissionMethod)
    if (turn > (answered.get(groupId) ?? 0)) {
      answered.set(groupId, turn)
      said.set(groupId, { at, methods: new Set(methods) })
    } else {
      const now = offered(groupId)
      if (!now) throw { code: 'stale_revision' }
      methods = [...now] as GroupPermissionMethod[]
    }
    return [...new Set([...channels, ...methods])]
  }
  return async <M extends Method>(method: M, input: Input<M>): Promise<Reply<M>> => {
    if (SERVER_TRUST.includes(method)) {
      if (!trusts) throw { code: 'not_available' }
      return needsConsent(method, input) ? confirming(() => send(method, input)) : send(method, input)
    }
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
    const allowed = method.startsWith('groups.approvals.') ? [...said.keys()].some(id => offered(id)?.has(method)) : text(groupId) && offered(groupId)?.has(method)
    const conversation = method === 'groups.audience' && 'conversationId' in input && !('proposed' in input)
    const at = text(groupId) ? standing.at(groupId) : 0
    const same = () => !text(groupId) || standing.at(groupId) === at
    const live = () => text(groupId) && standing.watched(groupId) && same()
    const changes = 'opId' in input || 'clientMessageId' in input
    if (conversation ? !(text(groupId) && offered(groupId)?.has('groups.private.list') && live()) : !allowed) throw { code: 'not_available' }
    const asked = method as GroupPermissionMethod
    /** What is wrong with the answer to a change is no word that the change was not made. */
    const checked = (answer: unknown) => {
      try {
        return checkedAnswer(asked, input as GroupPermissionCalls[GroupPermissionMethod][0], answer) as Reply<M>
      } catch (reason) {
        throw changes ? { code: 'unknown' } : reason
      }
    }
    if (conversation || isPrivateCall(method)) {
      const own = method.startsWith('groups.private.drafts.')
      // It is made of several calls. None goes any more once access may have changed.
      const privately = privateClient(async (call, about) => { if (own ? !same() : !live()) throw { code: 'cannot_check' }; return send(call, about) })
      if (!own && !live()) throw { code: 'not_available' }
      const answer = conversation ? await privately.audience(input as { groupId: string; channelId: string; conversationId: string }) : await privately.request(method, input)
      // A change may have been made all the same. What was read is not known to be this person's still.
      if (own ? !same() : !live()) throw { code: changes ? 'unavailable' : 'cannot_check' }
      return checked(answer)
    }
    const answer = needsConsent(method, input) ? await confirming(() => send(method, input)) : await send(method, input)
    if (!changes && !same()) throw { code: 'cannot_check' }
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
 * One for each way to Groups.
 */
type Standing = { /** The Group's live watch is up. */ watched(groupId: string): boolean; /** Changes each time access there may have changed. */ at(groupId: string): number }
function liveWatches() {
  // `asked`: what this page asked last, a watch or none. `up`: the one that is, by the ID the engine gives it, if it does.
  const asked = new Map<string, boolean>(), up = new Map<string, string | undefined>(), epochs = new Map<string, number>()
  /** Who wants the watch of each Group now. */
  const wanted = new Map<string, Set<WatchedBy>>()
  // What the watch of each Group, up now, said its server takes past the old caps.
  const lifted = new Map<string, Partial<Limits>>()
  // What the watch of each Group, up now, said the owner's devices all take past the old caps.
  const owned = new Map<string, Partial<Uncapped>>()
  let signIns = 0
  const bump = (groupId: string) => epochs.set(groupId, (epochs.get(groupId) ?? 0) + 1)
  let current = '', hasPrivate = false
  let tell: ((event: Changed) => void) | undefined
  /**
   * What works there is asked anew, now that private conversations may no longer. A build without them offers the same
   * whether the watch is up or not, and nobody would ask it anew: what it offered still holds.
   */
  const changed = (groupId: string) => { if (hasPrivate) { bump(groupId); tell?.({ groupId, reason: 'permissions', what: 'private' }) } }
  const clear = () => {
    // What still waits for its turn is not wanted any more either.
    for (const wants of wanted.values()) wants.clear()
    asked.clear(); wanted.clear(); up.clear(); lifted.clear(); owned.clear(); signIns++
  }
  return {
    clear,
    /** What a session needs of it. An older session has no watch that is up. */
    of(sessionId: string, built: unknown, calls: { watch(groupId: string, channelIds: string[], places: Record<string, string>): Promise<unknown>; unwatch(groupId: string): Promise<unknown> }) {
      if (current !== sessionId) clear()
      current = sessionId
      const names: unknown[] = Array.isArray(built) ? built : []
      hasPrivate = PRIVATE_NATIVE.every(method => names.includes(method))
      const watched = (groupId: string) => current === sessionId && up.has(groupId)
      const standing: Standing = { watched, at: groupId => signIns * 1e6 + (epochs.get(groupId) ?? 0) }
      return {
        standing,
        session: {
          longNames: names.includes(LONG_NAMES),
          listsPrivate: (groupId: string) => watched(groupId) && PRIVATE_NATIVE.every(method => names.includes(method)),
          limits: (groupId: string): Limits => {
            const said = watched(groupId) ? lifted.get(groupId) : undefined
            const lifts = (key: keyof Limits) => said?.[key] === true && names.includes(LIMITS)
            return { unbounded: lifts('unbounded'), longBody: lifts('longBody') }
          },
          uncapped: (groupId: string): Uncapped => {
            const said = watched(groupId) ? owned.get(groupId) : undefined
            return { approvals: said?.approvals === true, botText: said?.botText === true }
          },
          watch: async (groupId: string, channelIds: string[], places: Record<string, string> = {}, by: WatchedBy = 'screen') => {
            if (current !== sessionId) throw { code: 'closed' }
            const wants = wanted.get(groupId) ?? new Set()
            wanted.set(groupId, wants)
            if (by === 'waiting' && wants.size) return
            if (by === 'screen') wants.delete('waiting')
            wants.add(by)
            return inOrder(async () => {
              // After the page was loaded anew the engine may still keep the watch of the page before, and says nothing of
              // one that goes on: it is begun anew, and says so.
              if (!asked.has(groupId)) await calls.unwatch(groupId).catch(() => {})
              // Let go before its turn came, or there is one already: only a screen says from where it goes on.
              if (!wants.has(by) || (by !== 'screen' && asked.get(groupId))) return
              asked.set(groupId, true)
              return calls.watch(groupId, channelIds, places).catch(reason => {
                if (wants.delete(by)) asked.set(groupId, false)
                throw reason
              })
            })
          },
          unwatch: async (groupId: string, by: WatchedBy = 'screen') => {
            const wants = wanted.get(groupId)
            if (current !== sessionId || !wants?.delete(by) || wants.size) return
            // At once, so what a screen that opens now asks is asked without it. The list says nothing of it: that screen
            // asks by itself, and a read of the whole list for each Group in it would hold that up.
            lifted.delete(groupId)
            owned.delete(groupId)
            if (up.delete(groupId)) (by === 'list' ? bump : changed)(groupId)
            return inOrder(async () => {
              if (current === sessionId) asked.set(groupId, false)
              await calls.unwatch(groupId)
            })
          },
        },
      }
    },
    /** Passes on what the engine tells of a Group. Returns how to stop. */
    hears(change: (event: Changed) => void) {
      tell = change
      return {
        heard(event: Changed) {
          const { groupId, reason, watchId } = event
          if (mayTakeAccess(event)) bump(groupId)
          // The end of an older one says nothing of the one that took its place.
          const now = up.get(groupId)
          if (reason === 'ended' && !(watchId && now && watchId !== now)) up.delete(groupId)
          const began = (reason === 'coverage' || reason === 'resumed') && !!wanted.get(groupId)?.size && !up.has(groupId)
          if (began || ((reason === 'coverage' || reason === 'resumed') && up.has(groupId))) up.set(groupId, watchId)
          // Each watch says it anew, and its server during it. A watch that ended said nothing of the next, and a word
          // with no values takes back what was lifted: a `true` from before never lets a send past an old cap.
          if (!up.has(groupId)) { lifted.delete(groupId); owned.delete(groupId) } else {
            if (['coverage', 'resumed', 'capabilities'].includes(reason ?? '')) {
              const said = event.limits && typeof event.limits === 'object' ? event.limits : {}
              lifted.set(groupId, { unbounded: said.unbounded === true, longBody: said.longBody === true })
            }
            if (['coverage', 'resumed', 'uncapped'].includes(reason ?? '')) {
              const said = event.uncapped && typeof event.uncapped === 'object' ? event.uncapped : {}
              owned.set(groupId, { approvals: said.approvals === true, botText: said.botText === true })
            }
          }
          change(event)
          // Now they may. That takes nothing away: what was read, and what else the Group offered, still holds.
          if (began && hasPrivate) change({ groupId, reason: 'watched' })
        },
        stop() { if (tell === change) tell = undefined },
      }
    },
  }
}
const hostedWatches = liveWatches(), privateWatches = liveWatches()

/**
 * A fresh phone has no Groups profile of its own, and so no session. A build that can open one without any server, only
 * when the person asks for it, says so (`prepareV1`) in the answer that has no session: then "Join a Group with a link"
 * is offered. Never with Mousse Plus, and never by an older build.
 */
let preparable = false
const preparableWatchers = new Set<() => void>()
function setPreparable(next: boolean) {
  if (preparable === next) return
  preparable = next
  for (const watcher of [...preparableWatchers]) watcher()
}
export const canPrepare = () => preparable
export const watchPreparable = (watcher: () => void) => { preparableWatchers.add(watcher); return () => { preparableWatchers.delete(watcher) } }
/** The phone's Groups as they are listened to now: each one is asked for its session again once a profile was opened. */
const resets = new Set<() => void>()
let opens: (() => Promise<unknown>) | undefined
/** How often the engine said that the session changed. */
let sessionChanges = 0
/**
 * Opens this phone's own Groups profile, as the person asked. The session that comes of it is read at once, as after a
 * sign-in. Refused (`not_available`) where the build cannot, or where there is a session already.
 */
export async function prepareGroups(): Promise<void> {
  if (!preparable || !opens) throw { code: 'not_available' }
  const before = sessionChanges
  await opens()
  // The engine says so itself when a profile was opened by this. Asked twice, the second would close what the first opened,
  // and the session read since may have said already that there is still none.
  if (sessionChanges !== before) return
  setPreparable(false)
  privateWatches.clear()
  for (const reset of [...resets]) reset()
}

/** The bridges carry objects only, and hand over the client's `null` as nothing at all. Here it is `null` again. */
const answered = async <T>(answer: Promise<T>) => (await answer) ?? null as T

const hosted: GroupsSource = {
  async session() {
    // Signed in to Plus: the phone's own profile is not offered.
    setPreparable(false)
    const { profileId, sessionId, pending, audienceV1, permissionMethods } = await hostedEngine().hostedSession()
    function send<T>(method: string, input: object) {
      return answered(hostedEngine().hostedRequest<T>({ sessionId, method, inputJson: JSON.stringify(input) }))
    }
    const { standing, session } = hostedWatches.of(sessionId, permissionMethods, {
      watch: async (groupId, channelIds, places) => hostedEngine().hostedWatch?.({ sessionId, groupId, channelIds, places }),
      unwatch: async groupId => hostedEngine().hostedUnwatch?.({ sessionId, groupId }),
    })
    return {
      profileId, sessionId, chat: true, manage: true, writable: false, asksOwner: asksOwner({ permissionMethods }), namesReaders: audienceV1 === true,
      request: phoneRequests(send, { audienceV1, permissionMethods }, standing, true), ...session, mousseId: mousseIdPicture(hostedEngine()),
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
    const watches = hostedWatches.hears(change)
    const stop = () => { watches.stop(); for (const listener of listeners) void listener.remove() }
    try {
      listeners.push(await engine.addListener('plusChanged', event => {
        if (event.kind !== 'link') return
        hostedWatches.clear()
        reset()
      }))
      listeners.push(await engine.addListener('groups.changed', watches.heard))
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
  session(): Promise<Availability & { profileId: string; channelsV1: boolean; chatV1?: boolean; manageV1?: boolean; audienceV1?: boolean; permissionMethods?: string[]; /** It can keep a live watch of a Group. */ watchV1?: boolean; /** With no session: `prepare` opens a profile. */ prepareV1?: boolean }>
  /** Opens this phone's own Groups profile without any server, kept for later starts of the app. Only on the person's ask. */
  prepare(): Promise<unknown>
  watch(args: { sessionId: string; groupId: string; channelIds: string[]; places: Record<string, string> }): Promise<unknown>
  unwatch(args: { sessionId: string; groupId: string }): Promise<unknown>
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
  opens = () => plugin.prepare()
  async function request<T>(sessionId: string, method: string, input: object): Promise<T> {
    let timer: number | undefined
    try {
      return await Promise.race([
        answered(plugin.request<T>({ sessionId, method, input })),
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
      let said: Awaited<ReturnType<PhoneGroups['session']>>
      try {
        said = await plugin.session()
      } catch (error) {
        setPreparable(false)
        throw error
      }
      const { profileId, sessionId, channelsV1, chatV1, manageV1, audienceV1, permissionMethods, watchV1, writable, prepareV1 } = said
      const usable = channelsV1 === true && !!profileId && !!sessionId
      setPreparable(prepareV1 === true && !usable)
      if (!usable) return
      function send<T>(method: string, input: object) {
        return answered(plugin.request<T>({ sessionId, method, input }))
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
      const { standing, session } = privateWatches.of(sessionId, permissionMethods, {
        watch: (groupId, channelIds, places) => plugin.watch({ sessionId, groupId, channelIds, places }),
        unwatch: groupId => plugin.unwatch({ sessionId, groupId }),
      })
      return {
        // A build that cannot watch has nothing that needs one either.
        ...(watchV1 === true ? session : {}),
        profileId, sessionId, creation: { port }, chat: chatV1 === true, manage: manageV1 === true, asksOwner: asksOwner({ permissionMethods }), namesReaders: audienceV1 === true,
        writable: writable === true, request: phoneRequests((method, input) => request(sessionId, method, input), { audienceV1, permissionMethods }, standing),
      }
    },
    async listen(change, reset, availability) {
      const listeners: PluginListenerHandle[] = []
      const watches = privateWatches.hears(change)
      resets.add(reset)
      const stop = () => { resets.delete(reset); watches.stop(); for (const listener of listeners) void listener.remove() }
      try {
        listeners.push(await plugin.addListener('sessionChanged', () => {
          sessionChanges++
          // Until the session says so anew.
          setPreparable(false)
          privateWatches.clear()
          reset()
        }))
        listeners.push(await plugin.addListener('groups.changed', watches.heard))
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
