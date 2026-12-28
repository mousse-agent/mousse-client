import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { ComputerView } from '../../connection/computerStore'
import type { Computer } from '../../connection/types'
import { operationId, type Session } from './contract'
import type { AddCode, AddInput, AddState, GroupBotsLink, Place } from './ownerComputer'
import { codeOf } from './problems'

/** One of this person's own computers. `link`: how it is asked, while it is connected. `grant`: another one is another access. */
export type OwnerComputer = { nodeId: string; name: string; grant: number; link?: GroupBotsLink }
const NONE: readonly OwnerComputer[] = []
/** This person's computers, where the app has any. Without a provider there are none, and nothing is offered. */
export const OwnerComputers = createContext<readonly OwnerComputer[]>(NONE)

/** `[]` for a computer that is somebody else's, or lets this phone only read. */
export function ownerComputer({ nodeId, name }: Pick<Computer, 'nodeId' | 'name'>, view: ComputerView | undefined): OwnerComputer[] {
  if (!view || view.link === 'removed' || view.access?.level !== 'full' || !view.access.isMe) return []
  const link = view.link === 'open' ? view.session?.groupBots : undefined
  return [{ nodeId, name, grant: view.grant ?? 0, ...(link ? { link } : {}) }]
}

// In memory, for all screens: a screen opened again asks no connection a second time.
const watchers = new Set<() => void>()
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }
const tell = () => { for (const watcher of [...watchers]) watcher() }
let offers: ReadonlyMap<string, { link: GroupBotsLink; offered: boolean }> = new Map()
let asked = new WeakSet<GroupBotsLink>()
const access = ({ nodeId, grant }: OwnerComputer) => JSON.stringify([nodeId, grant])

/** Those that offer it, or did a moment ago: then without `link` while they are away. Each connection is asked once. */
export function useOwnerComputers(): readonly OwnerComputer[] {
  const computers = useContext(OwnerComputers)
  const said = useSyncExternalStore(watch, () => offers)
  useEffect(() => {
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

/** An add that was asked for. `input`: only while this phone still has it, so not after a restart. */
export type Add = {
  opId: string
  mousseBotId: string
  input?: AddInput
  /** `sending`: not answered yet. `refused` and `added` are the end of it; any other state is not. */
  state: 'sending' | AddState['state']
  code?: AddCode
  /** The computer has said of it that it knows it. From then on only where it stands is asked for. */
  heard?: true
  /** Asked about right now. */
  busy: boolean
}
export const isOpen = (add: Add | undefined) => !!add && add.state !== 'added' && add.state !== 'refused'

// By sign-in, computer, Group and member. Kept beside the screens, in memory only: closed and opened again, the sheet
// still knows what is not settled. After a restart the computer's list says so (`pending`).
const adds = new Map<string, Add>()
/** By `opId`: those whose sheet the person closed themselves. */
const aside = new Set<string>()
function put(key: string, add?: Add) {
  if (add) adds.set(key, add)
  else adds.delete(key)
  tell()
}
/** For tests: as after a restart. */
export function forgetOwnerAdds() {
  adds.clear()
  aside.clear()
  offers = new Map()
  asked = new WeakSet()
  tell()
}

export const signInOf = ({ profileId, sessionId }: Pick<Session, 'profileId' | 'sessionId'>) => JSON.stringify([profileId, sessionId])
/**
 * The computer that is still asked for a bot of this place. A return to the app opens Group info anew, and so this too:
 * the person may just come from confirming it. Not once they closed it.
 */
export function askedComputer(signIn: string, { groupId, memberId }: Place): string | undefined {
  for (const [key, add] of adds) {
    const [who, nodeId, , group, member] = JSON.parse(key) as [string, string, number, string, string]
    if (who === signIn && group === groupId && member === memberId && isOpen(add) && !aside.has(add.opId)) return nodeId
  }
}

/** Refused, so nothing was added. On a second try only what is said once the computer looked for its ID: it had none. */
const REFUSED_FIRST: readonly string[] = ['stale_revision', 'id_conflict', 'expired', 'not_confirmed', 'not_available']
const REFUSED_AGAIN: readonly string[] = ['stale_revision', 'id_conflict', 'expired', 'not_confirmed']

async function ask(key: string, add: Add, call: () => Promise<AddState>, refusals: readonly string[] = []) {
  const mine: Add = { ...add, busy: true }
  put(key, mine)
  let next: Add
  try {
    const answer = await call()
    // `unknown` to a question about one whose own answer was lost: maybe it never came there. Then it may go once more.
    next = { ...mine, ...answer, busy: false, ...(refusals.length || answer.state !== 'unknown' ? { heard: true as const } : {}) }
  } catch (reason) {
    const code = codeOf(reason)
    // Not known what became of it: an answer that is lost, or none, never says that it was added or not.
    next = refusals.includes(code) ? { ...mine, state: 'refused', code: code as AddCode, busy: false } : { ...mine, state: mine.state === 'sending' ? 'unknown' : mine.state, busy: false }
  }
  // Forgotten meanwhile: somebody else signed in.
  if (adds.get(key) === mine) put(key, next)
}

/** How often the computer is asked where it stands, while the sheet is open and the app is in front. */
export const ASK_EVERY_MS = 4_000

/** The one add under way at this place, asked through `link`, which is absent while the computer is away. */
export function useOwnerAdd(signIn: string, nodeId: string, grant: number, place: Place, link: GroupBotsLink | undefined) {
  const { groupId, memberId } = place
  const key = JSON.stringify([signIn, nodeId, grant, groupId, memberId])
  const add = useSyncExternalStore(watch, () => adds.get(key))
  // Nothing of a sign-in before stays.
  useEffect(() => { for (const other of [...adds.keys()]) if ((JSON.parse(other) as string[])[0] !== signIn) put(other) }, [signIn])
  const check = useCallback(async () => {
    const now = adds.get(key)
    if (!link || !now || now.busy || !isOpen(now)) return
    await ask(key, now, () => link.status({ groupId, memberId, opId: now.opId }))
  }, [key, link, groupId, memberId])
  const open = isOpen(add)
  const opId = add?.opId
  useEffect(() => {
    if (!open) return
    aside.delete(opId!)
    if (!link) return
    const look = () => { if (document.visibilityState === 'visible') void check() }
    // At once when the sheet opens, the computer is back or the person returns. One just sent is still on its way.
    look()
    const timer = setInterval(look, ASK_EVERY_MS)
    document.addEventListener('visibilitychange', look)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', look) }
  }, [open, opId, link, check])
  return {
    add, open, check,
    /** A new add, by a press. Never while another is not settled. */
    send(input: AddInput) {
      if (!link || isOpen(adds.get(key))) return
      const made: Add = { opId: operationId(), mousseBotId: input.mousseBotId, input, state: 'sending', busy: true }
      void ask(key, made, () => link.add(memberId, { ...input, opId: made.opId }), REFUSED_FIRST)
    },
    /** The very same again, for one that maybe never reached the computer. */
    again() {
      const now = adds.get(key)
      if (!link || !now?.input || now.heard || now.busy || !isOpen(now)) return
      const { input, opId } = now
      void ask(key, now, () => link.add(memberId, { ...input, opId }), REFUSED_AGAIN)
    },
    /** One of this phone that the computer still knows of, from before a restart. Only where it stands can be asked. */
    adopt(pending: { opId: string; mousseBotId: string }) {
      const now = adds.get(key)
      if (!isOpen(now) && now?.opId !== pending.opId) put(key, { ...pending, state: 'unknown', heard: true, busy: false })
    },
    forget() { put(key) },
    /** The person closed the sheet: it opens again only by their own hand. */
    leave() { const now = adds.get(key); if (now) aside.add(now.opId) },
  }
}

/** Where it stands, in plain words. */
export function addWords({ state, code }: Pick<Add, 'state' | 'code'>, bot: string, computer: string, away: boolean): string {
  if (state === 'refused') {
    switch (code) {
      case 'not_confirmed': return `This wasn’t confirmed on ${computer}, so nothing was added.`
      case 'expired': return `Nobody confirmed this on ${computer} in time, so nothing was added.`
      case 'stale_revision': return 'Something changed, so nothing was added. Look at it again.'
      case 'id_conflict': return `${computer} was already asked something else, so nothing was added. Look at it again.`
      case 'cannot_check': return `${computer} couldn’t check who may read this, so nothing was added.`
      case 'not_available': return 'This isn’t possible right now. Nothing was added.'
      default: return `${computer} didn’t add it.`
    }
  }
  if (state === 'added') return `${bot} was added.`
  if (away) return `${computer} can’t be reached now. Whether ${bot} was added isn’t known yet.`
  switch (state) {
    case 'sending': return `Asking ${computer}…`
    case 'confirm_on_computer': return `Open Mousse on ${computer} and confirm it there.`
    case 'adding': return 'Adding…'
    default: return `Whether ${bot} was added isn’t known yet.`
  }
}
