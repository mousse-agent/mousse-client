import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ComputerView } from '../../connection/computerStore'
import type { Computer } from '../../connection/types'
import { isLimited, mayWrite } from '../../net/accessByPerson'
import { operationId, type JoinableBot, type Session } from './contract'
import { canKeep, keep, keptAdds, letGo, setAllAside, setAside, takeBack, type KeptAdd } from './keptAdds'
import { EARLIER_ACCESS, NOT_IN_GROUP, type AddCode, type AddInput, type AddState, type GroupBotsLink, type Pending, type Place } from './ownerComputer'
import { codeOf } from './problems'
import type { Directory } from './useGroups'

/** One of this person's own computers. `link`: how it is asked, while it is connected. `grant`: another one is another access. */
export type OwnerComputer = { nodeId: string; name: string; grant: number; link?: GroupBotsLink }
const NONE: readonly OwnerComputer[] = []
const NONE_LOST: readonly string[] = []
/** This person's computers, where the app has any. Without a provider there are none, and nothing is offered. */
export const OwnerComputers = createContext<readonly OwnerComputer[]>(NONE)

/** `[]` for a computer that gives this phone less than Full access. Only its owner gives that. */
export function ownerComputer({ nodeId, name }: Pick<Computer, 'nodeId' | 'name'>, view: ComputerView | undefined): OwnerComputer[] {
  if (!view || view.link === 'removed' || !mayWrite(view.access)) return []
  const link = view.link === 'open' ? view.session?.groupBots : undefined
  return [{ nodeId, name, grant: view.grant ?? 0, ...(link ? { link } : {}) }]
}

/** The computer itself said that this phone may no longer change things. Not known, or a computer that can't be reached, is no such word. */
export const lostFullAccess = (view: ComputerView | undefined): boolean => isLimited(view?.access)

// In memory, for all screens: a screen opened again asks no connection a second time.
const watchers = new Set<() => void>()
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }
let changes = 0
const tell = () => { changes++; for (const watcher of [...watchers]) watcher() }
let offers: ReadonlyMap<string, { link: GroupBotsLink; offered: boolean }> = new Map()
let asked = new WeakSet<GroupBotsLink>()
const access = ({ nodeId, grant }: OwnerComputer) => JSON.stringify([nodeId, grant])

/**
 * Those that offer it, or did a moment ago: then without `link` while they are away. Each connection is asked once. None
 * where this phone can't keep what it asked for.
 */
export function useOwnerComputers(): readonly OwnerComputer[] {
  const computers = useContext(OwnerComputers)
  const said = useSyncExternalStore(watch, () => offers)
  useEffect(() => {
    if (!canKeep()) return
    for (const computer of computers) {
      const { link } = computer
      if (!link || asked.has(link)) continue
      asked.add(link)
      void link.offered().then(offered => {
        offers = new Map(offers).set(access(computer), { link, offered })
        tell()
      }, () => { asked.delete(link) })
    }
  }, [computers])
  return useMemo(() => computers.flatMap(computer => {
    const answer = said.get(access(computer))
    if (!answer?.offered) return []
    // Connected anew: not asked through before it says that it still has the calls.
    return [{ ...computer, link: computer.link === answer.link ? answer.link : undefined }]
  }), [computers, said])
}

/**
 * Those of them a bot can be added through in this Group. One that says it isn't in it is left out: each is asked at every
 * look at the Group, since it may have joined it meanwhile, and again once other bots are `here`. `offered` once one has
 * answered. A call that failed is no such word, and is told of where the bots are shown. `bots`: those it can add now.
 */
export function useGroupComputers({ groupId, memberId }: Place, ready: boolean, here = '') {
  const computers = useOwnerComputers()
  const [said, setSaid] = useState<ReadonlyMap<GroupBotsLink, { memberId: string; here: string; inIt: boolean; bots: readonly JoinableBot[] }>>(new Map())
  const asking = useRef(new Map<GroupBotsLink, string>())
  const about = JSON.stringify([memberId, here])
  useEffect(() => {
    if (!ready) return
    for (const { link } of computers) {
      if (!link || asking.current.get(link) === about) continue
      asking.current.set(link, about)
      void link.list({ groupId, memberId }).then(({ bots }) => ({ inIt: true, bots: bots.filter(one => !one.joined) }), reason => ({ inIt: codeOf(reason) !== NOT_IN_GROUP, bots: [] }))
        .then(word => { if (asking.current.get(link) === about) setSaid(before => new Map(before).set(link, { memberId, here, ...word })) })
    }
  }, [computers, ready, groupId, memberId, about])
  return useMemo(() => {
    const word = ({ link }: OwnerComputer) => { const word = link && said.get(link); return word?.memberId === memberId ? word : undefined }
    return {
      computers: computers.filter(one => word(one)?.inIt !== false), offered: computers.some(one => word(one)?.inIt),
      // Not as they were before one came or went.
      bots: computers.flatMap(computer => { const now = word(computer); return now?.here === here ? now.bots.map(bot => ({ computer, bot })) : [] }),
    }
  }, [computers, said, memberId, here])
}

/** An add that was asked for, once. What was chosen for it is not kept: it is never sent again. */
export type Add = {
  opId: string
  mousseBotId: string
  /** `sending`: not answered yet. `added`, `refused` and `unsent` (it never left the phone) are the end of it; any other is not. */
  state: 'sending' | 'unsent' | AddState['state']
  code?: AddCode
  botId?: string
  /** The last question about it was not answered. */
  unanswered?: true
  /** The computer said that it was asked for under an access that is over. */
  earlier?: true
  /** The connection it is asked about on right now. */
  via?: GroupBotsLink
  /**
   * The computer turned the `add` call away with this code. That is no end: only `status` can say how it ended, and until
   * then it isn't known. It is never sent again for it.
   */
  turned?: AddRefusal
}
/**
 * The codes the computer refuses an `add` with (`TOLD` in its src/mms/bridge/routed/phoneGroups.ts). A choice it refuses,
 * such as a bot that joined meanwhile, comes as `not_available`, as does every refusal it doesn't name.
 */
export type AddRefusal = 'limit' | 'stale_revision' | 'invalid_params' | 'id_conflict' | 'not_available'
const REFUSALS: readonly string[] = ['limit', 'stale_revision', 'invalid_params', 'id_conflict', 'not_available']
export const isOpen = (add: Add | undefined) => !!add && add.state !== 'added' && add.state !== 'refused' && add.state !== 'unsent'

// By sign-in, access to a computer, Group, member and bot. Kept beside the screens, in memory only: closed and opened
// again, the sheet still knows what is not settled. After a restart there is what was kept (`keptAdds`), without the choices.
type Where = { signIn: string; nodeId: string; grant: number } & Place
const adds = new Map<string, Add>()
const keyOf = ({ signIn, nodeId, grant, groupId, memberId }: Where, mousseBotId: string) => JSON.stringify([signIn, nodeId, grant, groupId, memberId, mousseBotId])
const whereOf = (key: string) => {
  const [signIn, nodeId, grant, groupId, memberId] = JSON.parse(key) as [string, string, number, string, string]
  return { signIn, nodeId, grant, groupId, memberId }
}
/** By `opId`: those kept aside (`KeptAdd.aside`), as far as they were read. None of them is in `adds`. */
const past = new Map<string, KeptAdd>()
/** By `opId`: those that open no sheet by themselves. The person closed it, or they are from before a restart. */
const aside = new Set<string>()
/** The connections that were asked about what was kept, for whom. */
let recalled = new WeakMap<GroupBotsLink, Set<string>>()
function put(key: string, add?: Add) {
  if (add) adds.set(key, add)
  else adds.delete(key)
  tell()
}
/** Somebody else signs in, or nobody: nothing of it stays in memory, and an answer still to come counts for nothing. What is kept stays. */
export function forgetAdds() {
  adds.clear()
  past.clear()
  aside.clear()
  recalled = new WeakMap()
  tell()
}
/** For tests: as after a restart. */
export function forgetOwnerAdds() {
  offers = new Map()
  asked = new WeakSet()
  forgetAdds()
}

export const signInOf = ({ profileId, sessionId }: Pick<Session, 'profileId' | 'sessionId'>) => JSON.stringify([profileId, sessionId])
const personOf = (signIn: string) => (JSON.parse(signIn) as [string])[0]
/**
 * The computer that is still asked for a bot of this place. A return to the app opens Group info anew, and so this too:
 * the person may just come from confirming it. Not once they closed it, nor for one from before a restart.
 */
export function askedComputer(signIn: string, { groupId, memberId }: Place): string | undefined {
  for (const [key, add] of adds) {
    const where = whereOf(key)
    if (where.signIn === signIn && where.groupId === groupId && where.memberId === memberId && isOpen(add) && !aside.has(add.opId)) return where.nodeId
  }
}

/**
 * One question about an add. Only the computer's own word ends it, `added` or `refused` with its proof. A call that failed,
 * whatever its code, says nothing of it. Once that word is taken in here, what was kept is let go of.
 *
 * After `not_available`, `not_in_group` or `earlier_access` what was last said of it may no longer hold, and what became of it is not told.
 * `earlier_access` alone can set it aside (`release`).
 */
async function ask(key: string, add: Add, link: GroupBotsLink, asks: 'add' | 'status', call: () => Promise<AddState>): Promise<Add | undefined> {
  const mine: Add = { ...add, via: link }
  put(key, mine)
  let next: Add
  try {
    const answer = await call()
    // The same ID with other choices: this phone never sends that. Whatever has the ID may still be added.
    const said: AddState = answer.code === 'id_conflict' ? { state: 'unknown' } : answer
    // `turned` holds until the computer says where it stands: then it has it after all, or it ended.
    next = { ...mine, ...said, via: undefined, unanswered: undefined, earlier: undefined, turned: said.state === 'unknown' ? mine.turned : undefined }
  } catch (reason) {
    const never = asks === 'add' && add.state === 'sending' && (reason as { unsent?: unknown } | null)?.unsent === true
    const said = codeOf(reason), code = said === NOT_IN_GROUP ? 'not_available' : said, earlier = code === EARLIER_ACCESS
    next = {
      ...mine, state: never ? 'unsent' : mine.state === 'sending' || earlier || code === 'not_available' ? 'unknown' : mine.state,
      via: undefined, unanswered: true, earlier: asks === 'status' && earlier ? true : undefined,
      turned: asks === 'add' && !never && REFUSALS.includes(code) ? code as AddRefusal : mine.turned,
    }
  }
  // Forgotten meanwhile, or asked about on another connection since. What was kept stays, and is asked about again.
  if (adds.get(key) !== mine) return undefined
  put(key, next)
  if (!isOpen(next)) void letGo(next.opId)
  if (next.earlier) void release(key, next.opId, link)
  return next
}

const recordOf = ({ signIn, nodeId, groupId, memberId }: Where, { opId, mousseBotId }: Pending): KeptAdd =>
  ({ opId, profileId: personOf(signIn), nodeId, groupId, memberId, mousseBotId })
const releasing = new Set<string>()
/**
 * One that the computer just said is from an earlier access. It is set aside only if a list read after that, for the same
 * person and Group, names all of this phone's adds without it. A list that failed, or was no whole one, is no such word. Set
 * aside, it is kept as it was, with no end to it, and holds up no new add.
 */
async function release(key: string, opId: string, link: GroupBotsLink) {
  if (releasing.has(opId)) return
  releasing.add(opId)
  try {
    const where = whereOf(key), now = () => adds.get(key)
    const still = () => now()?.opId === opId && !!now()?.earlier
    const { pending } = await link.list({ groupId: where.groupId, memberId: where.memberId })
    if (pending.some(one => one.opId === opId) || !still()) return
    const record = recordOf(where, now()!)
    if (!await setAside(record, still)) return
    // Known again while that was saved. One that ended meanwhile is let go of by itself.
    if (!still()) return isOpen(now()) && now()?.opId === opId ? await takeBack(opId) : undefined
    past.set(opId, record)
    put(key)
  } catch { /* It stays as it is, and is asked about again. */ } finally { releasing.delete(opId) }
}
/** This phone's Full access to the computer is over, by its own word: nothing asked for under it can be confirmed any more. */
function lose(nodeId: string) {
  for (const [key, add] of [...adds]) {
    const where = whereOf(key)
    if (where.nodeId !== nodeId) continue
    // One not sent yet never is, now.
    if (isOpen(add) && !(add.state === 'sending' && !add.via)) past.set(add.opId, recordOf(where, add))
    adds.delete(key)
  }
  tell()
  // Where it can't be saved, each is asked about once there is access again, and set aside then.
  void setAllAside(nodeId).catch(() => {})
}
async function check(where: Where, mousseBotId: string, link: GroupBotsLink): Promise<Add | undefined> {
  const key = keyOf(where, mousseBotId), now = adds.get(key)
  // One asked on a connection that is gone may never be answered.
  if (!now || !isOpen(now) || now.via === link) return undefined
  // Not sent yet: it is being kept.
  if (now.state === 'sending' && !now.via) return undefined
  return ask(key, now, link, 'status', () => link.status({ groupId: where.groupId, memberId: where.memberId, opId: now.opId }))
}

/** One this phone asked for before, without its choices: only where it stands can be asked. */
function adopt(where: Where, { opId, mousseBotId }: Pending) {
  const key = keyOf(where, mousseBotId), now = adds.get(key)
  if (isOpen(now) || now?.opId === opId) return
  if (past.delete(opId)) void takeBack(opId).catch(() => {})
  // Under an access that was taken away since: nothing of it is carried over but its ID.
  for (const [other, add] of [...adds]) if (add.opId === opId) adds.delete(other)
  aside.add(opId)
  put(key, { opId, mousseBotId, state: 'unknown' })
}

/** It is kept first, and sent only once that is certain. */
async function keepAndSend(where: Where, link: GroupBotsLink, key: string, made: Add, input: AddInput) {
  const { signIn, nodeId, groupId, memberId } = where, { mousseBotId } = made
  try {
    await keep({ opId: made.opId, profileId: personOf(signIn), nodeId, groupId, memberId, mousseBotId })
  } catch (reason) {
    const code = codeOf(reason)
    // One of this bot is kept from before, and was not asked about yet: that one is the one there is.
    const kept = code === 'held' && (await keptAdds(personOf(signIn)).catch(() => [])).find(one => !one.aside && one.nodeId === nodeId && one.groupId === groupId && one.memberId === memberId && one.mousseBotId === mousseBotId)
    if (adds.get(key) !== made) return
    if (kept) {
      adds.delete(key)
      return adopt(where, kept)
    }
    put(key, { ...made, state: 'unsent' })
    return
  }
  // Somebody else signed in while it was kept: it was never sent, and is not now.
  if (adds.get(key) !== made) return letGo(made.opId)
  await ask(key, made, link, 'add', () => link.add(memberId, { ...input, opId: made.opId }))
}

/** Asks about everything this person's phone still keeps for this computer, whatever the computer lists as pending. */
async function recall(signIn: string, { nodeId, grant }: OwnerComputer, link: GroupBotsLink, added: () => void) {
  const kept = (await keptAdds(personOf(signIn))).filter(one => one.nodeId === nodeId)
  if (!recalled.get(link)?.has(signIn)) return
  for (const one of kept) if (one.aside) past.set(one.opId, one)
  tell()
  await Promise.all(kept.map(async one => {
    const where = { signIn, nodeId, grant, groupId: one.groupId, memberId: one.memberId }
    if (one.aside) return recheck(where, one, link, added)
    adopt(where, one)
    const now = adds.get(keyOf(where, one.mousseBotId))
    if (now?.opId !== one.opId) return
    // Its end was taken in already, and it could not be let go of then.
    if (!isOpen(now)) return letGo(one.opId)
    if ((await check(where, one.mousseBotId, link))?.state === 'added') added()
  }))
}
/** Asks once about one that was set aside. Not known, or no answer: it stays aside. */
async function recheck(where: Where, one: KeptAdd, link: GroupBotsLink, added: () => void) {
  const answer = await link.status({ groupId: where.groupId, memberId: where.memberId, opId: one.opId }).catch(() => undefined)
  if (!answer || answer.state === 'unknown' || answer.code === 'id_conflict' || past.get(one.opId) !== one) return
  // The computer still knows it as this phone's.
  if (answer.state !== 'added' && answer.state !== 'refused') return adopt(where, one)
  past.delete(one.opId)
  tell()
  await letGo(one.opId)
  if (answer.state === 'added') added()
}
/**
 * On each new connection to a computer, also after a restart, asks how what this phone keeps ended. Draws nothing. It
 * never sends an add again. `lost`: the computers that said that this phone has no Full access any more.
 */
export function KeptAdds({ directory, lost = NONE_LOST }: { directory: Directory; lost?: readonly string[] }) {
  const gone = JSON.stringify(lost)
  useEffect(() => { for (const nodeId of JSON.parse(gone) as string[]) lose(nodeId) }, [gone])
  const computers = useOwnerComputers()
  const signIn = signInOf(directory.session)
  const { reread } = directory
  useEffect(() => {
    for (const computer of computers) {
      const { link } = computer
      const by = link && (recalled.get(link) ?? new Set<string>())
      if (!link || !by || by.has(signIn)) continue
      recalled.set(link, by.add(signIn))
      // Not to be read now: the next connection tries again, and until then nothing new can be kept either.
      void recall(signIn, computer, link, () => reread?.()).catch(() => { by.delete(signIn) })
    }
  }, [computers, signIn, reread])
  return null
}

/** How often the computer is asked where it stands, while the sheet is open and the app is in front. */
export const ASK_EVERY_MS = 4_000

/** The adds of this place, one for each bot, asked about through `link`, which is absent while the computer is away. */
export function useOwnerAdds(where: Where, link: GroupBotsLink | undefined) {
  useSyncExternalStore(watch, () => changes)
  const { signIn, nodeId, grant, groupId, memberId } = where
  const prefix = keyOf(where, '').slice(0, -3)
  const here = [...adds].flatMap(([key, add]) => (key.startsWith(prefix) ? [add] : []))
  const open = here.filter(isOpen)
  const ids = open.map(add => add.opId).join()
  useEffect(() => {
    if (!ids) return
    for (const opId of ids.split(',')) aside.delete(opId)
    if (!link) return
    const place = { signIn, nodeId, grant, groupId, memberId }
    const look = () => {
      if (document.visibilityState !== 'visible') return
      for (const [key, add] of [...adds]) if (key.startsWith(prefix)) void check(place, add.mousseBotId, link)
    }
    // At once when the sheet opens, the computer is back or the person returns. One just sent is still on its way.
    look()
    const timer = setInterval(look, ASK_EVERY_MS)
    document.addEventListener('visibilitychange', look)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', look) }
  }, [ids, link, prefix, signIn, nodeId, grant, groupId, memberId])
  return {
    adds: here,
    /** Those of this place that were set aside: how they ended isn't known. */
    past: [...past.values()].filter(one => one.profileId === personOf(signIn) && one.nodeId === nodeId && one.groupId === groupId && one.memberId === memberId),
    of: (mousseBotId: string | undefined) => (mousseBotId === undefined ? undefined : here.find(add => add.mousseBotId === mousseBotId)),
    /** By a press: asks where it stands, now, unless that is being asked already. */
    check: (mousseBotId: string) => { if (link) void check(where, mousseBotId, link) },
    /** A new add, by a press, and its ID. Never while one of this bot is not settled. */
    send(input: AddInput): string | undefined {
      const key = keyOf(where, input.mousseBotId)
      if (!link || isOpen(adds.get(key))) return undefined
      const made: Add = { opId: operationId(), mousseBotId: input.mousseBotId, state: 'sending' }
      put(key, made)
      void keepAndSend(where, link, key, made, input)
      return made.opId
    },
    adopt: (pending: Pending) => adopt(where, pending),
    /** What it said of those that ended was read. */
    forget(mousseBotId?: string) {
      for (const add of here) if (!isOpen(add) && (mousseBotId === undefined || add.mousseBotId === mousseBotId)) put(keyOf(where, add.mousseBotId))
    },
    /** The person closed the sheet: it opens again only by their own hand. */
    leave() { for (const add of open) aside.add(add.opId) },
  }
}

/** What the computer said when it turned an `add` away: only that, not how it ended. */
const TURNED: Readonly<Record<AddRefusal, (computer: string) => string>> = {
  limit: computer => `${computer} said that too many requests wait there.`,
  stale_revision: computer => `${computer} said that the Group changed since this was chosen.`,
  invalid_params: computer => `${computer} didn’t accept what was chosen.`,
  id_conflict: computer => `${computer} said that another request has this ID.`,
  not_available: computer => `${computer} said that this isn’t possible right now.`,
}

/** Where it stands, in plain words. */
export function addWords({ state, code, turned }: Pick<Add, 'state' | 'code'> & Pick<Partial<Add>, 'turned'>, bot: string, computer: string, away: boolean): string {
  if (state === 'refused') {
    switch (code) {
      case 'not_confirmed': return `This wasn’t confirmed on ${computer}, so nothing was added.`
      case 'expired': return `Nobody confirmed this on ${computer} in time, so nothing was added.`
      case 'stale_revision': return 'Something changed, so nothing was added. Look at it again.'
      case 'cannot_check': return `${computer} couldn’t check who may read this, so nothing was added.`
      case 'not_available': return 'This isn’t possible right now. Nothing was added.'
      default: return `${computer} didn’t add it.`
    }
  }
  if (state === 'unsent') return 'This couldn’t be started. Nothing was sent.'
  if (state === 'added') return `${bot} was added.`
  if (state === 'unknown' && turned) return `${TURNED[turned](computer)} It hasn’t said how this request ended, so whether ${bot} was added isn’t known yet. Nothing is sent again.`
  if (away) return `${computer} can’t be reached now. Whether ${bot} was added isn’t known yet.`
  switch (state) {
    case 'sending': return `Asking ${computer}…`
    case 'confirm_on_computer': return `Open Mousse on ${computer} and confirm it there.`
    case 'adding': return 'Adding…'
    default: return `Whether ${bot} was added isn’t known yet.`
  }
}
