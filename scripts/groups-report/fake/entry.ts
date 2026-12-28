// Made-up answers for the report's part B, injected into the real app's WebView before its page loads. Only the
// `MousseGroups` calls of `Capacitor.nativePromise` / `nativeCallback` are answered here; every other plugin, and all of
// the app's own code and checks, stay real.
//
// The answers come from the UI tests' Atlas sample (tests/ui/atlasChat, atlasPrivate, atlasPermissions), which speaks the
// app's contract. Below it is turned into the RAW answers of the phone's native client, as src/ui/groups/native.ts,
// privateClient.ts and permissionAnswers.ts read and check them, so those checks run as on a phone.
//
// A `request` goes to the real plugin first. The real plugin alone decides whether the person must confirm it and asks
// for the screen-lock PIN; then it finds no session and refuses with `closed`. Only after that does the sample answer.
// `not_confirmed`, or any other answer of the real plugin, is passed on unchanged.
import { atlasChat } from '../../../tests/ui/atlasChat'
import { atlasPermissions } from '../../../tests/ui/atlasPermissions'
import { atlasPrivate } from '../../../tests/ui/atlasPrivate'
import { GROUP_PERMISSION_METHODS } from '../../../src/ui/groups/groupPermissions'

type Raw = Record<string, any>
type Real = (plugin: string, method: string, options: unknown) => Promise<any>
type Options = { offline?: boolean }

const options: Options = (window as any).__reportOptions ?? {}
const SESSION = 'report-session'
const PLUGIN = 'MousseGroups'
const NATIVE_PRIVATE = ['groups.private.channels', 'groups.private.status']

const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told', dated: false })))
const { group, conversations } = sample
const contract = sample.request as unknown as (method: string, input: unknown) => Promise<any>
// One approval card waits on Jo's own bot (Notes): the sample has it ready, and none listed.
sample.cards.push(structuredClone(sample.card))

const control = {
  offline: !!options.offline,
  removed: false,
  /** Methods whose next answer is read when asked, and given only when released. */
  holds: new Set<string>(),
  waiting: new Map<string, () => void>(),
  calls: [] as { method: string; at: number; answer: string }[],
  /** Calls asked and not answered yet, by a number of their own. */
  inflight: new Map<number, { method: string; at: number }>(),
  /** The first loop seen, if any. */
  loop: undefined as string | undefined,
  asked: 0,
}
/** Kept bounded: a loop in the app must not fill the WebView's memory. */
function log(entry: { method: string; at: number; answer: string }) {
  control.calls.push(entry)
  if (control.calls.length > 1000) control.calls.splice(0, 500)
}
const listeners = new Map<string, { event: string; callback: (data: unknown) => void }>()
let listenerIds = 0
function tell(event: string, data: any) {
  log({ method: `event:${data?.reason ?? event}${data?.what ? `/${data.what}` : ''}`, at: Date.now(), answer: 'told' })
  for (const one of [...listeners.values()]) if (one.event === event) one.callback(data)
}

// ——— The raw answers of the native client ———

const ownerOf = (botId: string) => group.bots.find(bot => bot.botId === botId)?.ownerMemberId
/** `groups.audience` of a channel as the native client gives it: readers with why they read, bots with their owners. */
function channelAudience(input: Raw, audience: Raw): Raw {
  const bots = audience.bots.map((bot: Raw) => ({ botId: bot.botId, name: bot.name, ownerMemberId: ownerOf(bot.botId) }))
  const owners = new Set(bots.map((bot: Raw) => bot.ownerMemberId))
  const readers = audience.readers.flatMap((reader: Raw) => {
    const because = [...(reader.why === 'bot_owner' ? [] : ['member']), ...(owners.has(reader.memberId) ? ['botOwner'] : [])]
    return because.length ? [{ memberId: reader.memberId, name: reader.name, because }] : []
  })
  return { groupId: input.groupId, channelId: input.channelId, open: audience.everyone, revision: String(audience.version), readers, bots }
}

const repliersOf = (messages: Raw[]) => messages.filter((one, i) => messages.findIndex(other => (other.botId ?? other.memberId) === (one.botId ?? one.memberId)) === i)
  .map(one => ({ memberId: one.memberId, ...(one.botId ? { botId: one.botId } : {}) }))
/** A conversation as `groups.private.list` lists it: `floor` always, the head and count of what is there now. */
function row(conversationId: string): Raw {
  const { conversation, messages } = conversations.get(conversationId)!
  const last = messages.at(-1)
  return {
    ...structuredClone(conversation), head: String(messages.length), count: messages.length, floor: '0', repliers: repliersOf(messages),
    ...(last ? { last: { memberId: last.memberId, ...(last.botId ? { botId: last.botId } : {}) } } : {}),
  }
}
/** What became of each change, by its ID (`groups.private.status`). */
const done = new Map<string, Raw>()
/** The private drafts' edits, in the order they were made (`groups.private.drafts.*`). */
const edits: Raw[] = []

async function raw(method: string, input: Raw): Promise<unknown> {
  switch (method) {
    case 'groups.features': {
      const { methods } = await contract(method, input)
      return { methods: [...new Set([...methods, ...NATIVE_PRIVATE])] }
    }
    case 'groups.audience': {
      if (input.conversationId || input.proposed) return contract(method, input)
      return channelAudience(input, await contract(method, input))
    }
    case 'groups.private.channels':
      return { groupId: group.groupId, memberId: group.myMemberId, ownerId: group.members.find(m => m.role === 'owner')!.memberId, channelIds: group.channels.map(c => c.channelId) }
    case 'groups.private.list':
      return { conversations: [...conversations.keys()].map(row).filter(one => one.channelId === input.channelId) }
    case 'groups.private.open':
    case 'groups.private.history': {
      const one = conversations.get(input.conversationId)
      if (!one) throw { code: 'not_available' }
      if (method === 'groups.private.open') one.conversation.unread = 0
      const messages = input.before ? one.messages.filter(m => BigInt(m.sequence) < BigInt(input.before)) : input.after ? one.messages.filter(m => BigInt(m.sequence) > BigInt(input.after)) : one.messages
      return {
        conversationId: input.conversationId, audienceVersion: one.conversation.audience.version, excludedThrough: '0',
        page: { groupId: group.groupId, channelId: one.conversation.channelId, head: String(one.messages.length), floor: '0', messages: structuredClone(messages) },
      }
    }
    case 'groups.private.status': return done.get(input.opId) ?? null
    case 'groups.private.start': {
      const { conversation, receipt } = await contract(method, input)
      const change = { intent: { kind: 'start', input }, conversationId: conversation.conversationId, receipt }
      done.set(input.clientMessageId, change)
      return change
    }
    case 'groups.private.send': {
      const receipt = await contract(method, input)
      const change = { intent: { kind: 'send', input }, conversationId: input.conversationId, receipt }
      done.set(input.clientMessageId, change)
      return change
    }
    case 'groups.private.people': {
      await contract(method, input)
      const change = { intent: { kind: 'people', input }, conversationId: input.conversationId }
      done.set(input.opId, change)
      return change
    }
    case 'groups.private.drafts.list':
      return { edits: edits.filter(e => e.groupId === input.groupId && e.channelId === input.channelId) }
    case 'groups.private.drafts.save': {
      if (!edits.some(e => e.opId === input.opId)) edits.push({ groupId: input.groupId, channelId: input.channelId, opId: input.opId, replaces: input.replaces ?? null, draft: input.draft ?? null })
      return { edits: edits.filter(e => e.groupId === input.groupId && e.channelId === input.channelId) }
    }
    case 'groups.list': {
      const answer = await contract(method, input)
      // Removed from Atlas: the list says so, as the client says of a Group that refuses this device.
      if (control.removed) answer.groups = answer.groups.map((one: Raw) => one.groupId === group.groupId ? { ...one, unreachable: 'access_denied', channels: [] } : one)
      return answer
    }
    // Reads the sample has no answer for, answered here: in the sample they would reach its branch for changes.
    case 'groups.devices': {
      if (input.action !== 'list') throw { code: 'unsupported' }
      return { groupId: input.groupId, devices: [
        { deviceId: 'phone-report-0001', current: true, revoked: false, addedAt: Date.now() - 86_400_000 },
        { deviceId: 'tablet-report-0002', current: false, revoked: false, addedAt: Date.now() - 7 * 86_400_000 },
      ] }
    }
    case 'groups.pending.list': return { groupId: input.groupId, requests: [] }
    case 'groups.commands.status':
    case 'groups.join.status': throw { code: 'not_found' }
    default: {
      // A read must never change the sample: the app would rightly read again, for ever.
      const read = !('expectedRevision' in input) && !('opId' in input) && !('clientMessageId' in input) && !('action' in input)
      const before = group.revision
      const answer = await contract(method, input)
      if (read && group.revision !== before) throw new Error(`the made-up client changed its revision on a read: ${method}`)
      return answer
    }
  }
}

/** One call of the app to the made-up client. */
async function answer(method: string, input: Raw): Promise<unknown> {
  if (control.offline) throw { code: 'offline' }
  if (control.removed && input?.groupId === group.groupId) throw { code: 'access_denied' }
  return structuredClone(await raw(method, input))
}

// ——— The plugin's calls ———

const session = () => ({
  profileId: 'report-profile', sessionId: SESSION, channelsV1: true, chatV1: true, manageV1: true, audienceV1: true, watchV1: true, writable: true,
  prepareV1: false, permissionMethods: [...GROUP_PERMISSION_METHODS, ...NATIVE_PRIVATE],
})

/** More than this many calls of one method within a second is a loop. */
const LOOP = 50
const recent = new Map<string, number[]>()
function counted(method: string) {
  const now = Date.now(), times = (recent.get(method) ?? []).filter(at => now - at < 1000)
  times.push(now)
  recent.set(method, times)
  if (times.length > LOOP && !control.loop) control.loop = `${method}: ${times.length} calls within a second`
}

async function request(real: Real, args: Raw) {
  const { sessionId, method, input } = args
  if (sessionId !== SESSION) throw { code: 'closed' }
  counted(method)
  log({ method: `start:${method}`, at: Date.now(), answer: '' })
  const ticket = ++control.asked
  control.inflight.set(ticket, { method, at: Date.now() })
  try { return await answered(real, method, input) } finally { control.inflight.delete(ticket) }
}

async function answered(real: Real, method: string, input: Raw) {
  // The real plugin first, with a session it does not have: it asks for the PIN where the change needs the person.
  const said = await real(PLUGIN, 'request', { sessionId: 'no-session-here', method, input }).then(
    value => ({ value }),
    (error: any) => ({ error }),
  )
  if (!('error' in said)) throw { code: 'cannot_check', message: 'the real plugin answered without a session' }
  if (said.error?.code !== 'closed') throw said.error
  // Read now: a held answer is what was true when it was asked.
  const result = answer(method, input)
  if (control.holds.delete(method)) await new Promise<void>(resolve => { control.waiting.set(method, resolve) })
  return result.then(
    value => { log({ method, at: Date.now(), answer: 'ok' }); return value },
    error => { log({ method, at: Date.now(), answer: error?.code ?? 'error' }); throw error },
  )
}

async function stubPromise(real: Real, method: string, args: Raw) {
  switch (method) {
    case 'session': return session()
    case 'request': return request(real, args)
    case 'watch': {
      log({ method: `watch:${args.groupId}`, at: Date.now(), answer: (args.channelIds ?? []).join(',') })
      if (args.sessionId !== SESSION) throw { code: 'closed' }
      if (control.offline) throw { code: 'offline' }
      // The watch is up: the client says so, as the native side does once it covers the channels.
      setTimeout(() => tell('groups.changed', { groupId: args.groupId, reason: 'coverage', watchId: `w-${args.groupId}`, notLive: [] }), 200)
      return {}
    }
    case 'unwatch': log({ method: `unwatch:${args.groupId}`, at: Date.now(), answer: '' }); return {}
    case 'removeListener': listeners.delete(args.callbackId); return {}
    case 'removeAllListeners': listeners.clear(); return {}
    case 'prepare': throw { code: 'unavailable' }
    default: throw { code: 'unimplemented', message: `${method} is not made up` }
  }
}

function hook(cap: any) {
  if (!cap || cap.__reportHooked) return
  Object.defineProperty(cap, '__reportHooked', { value: true })
  const real: Record<string, any> = { nativePromise: cap.nativePromise, nativeCallback: cap.nativeCallback }
  const wrapped: Record<string, any> = {
    nativePromise: (plugin: string, method: string, args: Raw) => plugin === PLUGIN
      ? stubPromise((...call) => real.nativePromise.apply(cap, call), method, args ?? {})
      : real.nativePromise.apply(cap, [plugin, method, args]),
    nativeCallback: (plugin: string, method: string, args: Raw, callback: (data: unknown) => void) => {
      if (plugin !== PLUGIN) return real.nativeCallback.apply(cap, [plugin, method, args, callback])
      const id = `report-${++listenerIds}`
      if (method === 'addListener') listeners.set(id, { event: args.eventName, callback })
      return id
    },
  }
  for (const name of ['nativePromise', 'nativeCallback']) {
    Object.defineProperty(cap, name, {
      configurable: true, enumerable: true,
      get: () => (real[name] ? wrapped[name] : undefined),
      set: (value) => { real[name] = value },
    })
  }
}

let current = (window as any).Capacitor
hook(current)
Object.defineProperty(window, 'Capacitor', {
  configurable: true,
  get: () => current,
  set: (value) => { current = value; hook(value) },
})

// What the report's driver may say from outside: what the made-up client and its server do, never a tap.
;(window as any).__report = {
  calls: () => control.calls.slice(-200),
  loop: () => control.loop ?? null,
  inflight: () => [...control.inflight.values()].map(one => ({ method: one.method, seconds: Math.round((Date.now() - one.at) / 1000) })),
  sendMode: (mode: 'now' | 'slow' | 'fail') => { sample.sending.send = mode },
  offline: (on: boolean) => { control.offline = on },
  hold: (method: string) => { control.holds.add(method) },
  /** The calls held now: asked, and read already. */
  waiting: () => [...control.waiting.keys()],
  /** Gives what was held for `method`. Says whether anything was waiting. */
  release: (method: string) => {
    const resolve = control.waiting.get(method)
    if (!resolve) return false
    control.waiting.delete(method)
    resolve()
    return true
  },
  remove: () => {
    control.removed = true
    tell('groups.changed', { groupId: group.groupId, reason: 'ended', error: 'access_denied' })
  },
  tell: (data: unknown) => tell('groups.changed', data),
  card: () => sample.cards.map(card => ({ approvalId: card.approvalId, state: card.state })),
  rights: (botId: string) => structuredClone(sample.bots.get(botId)),
  sent: (text: string) => [...conversations.values()].some(one => one.messages.some(m => m.text === text)),
}
