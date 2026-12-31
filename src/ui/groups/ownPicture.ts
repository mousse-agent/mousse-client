import { useSyncExternalStore } from 'react'
import { operationId, type GroupSummary, type Session } from './contract'
import type { GroupsCacheScope } from '../../connection/groupsCache'
import { askAgain, keepPicture, ownNow, picturesOf, setOwn, signedIn, subscribe, tell, urlOf } from './groupPictures'
import type { MainPicture } from './mousseIdPicture'
import { codeOf } from './problems'

/** What a person makes their picture in one Group: another one there alone, the one of their Mousse ID again, or none. */
export type OwnGroupPicture = { data: string } | 'main' | 'none'
/** What a Group says of this person's own picture. */
type Row = { groupId: string; revision: string; picture?: string; follows?: string }
type Put = { data: string; follows?: string } | null

/** After the Groups were read. What is on screen goes first. */
const PAUSE_MS = 3_000
/** So often a Group that changed meanwhile is read and asked again. */
const TRIES = 5

/** As the Mousse ID last said. Undefined until it said anything. */
let main: MainPicture | undefined
/** The Groups that have the Mousse ID's picture as it is now, or are to be left alone. */
let done = new Set<string>()
/** Groups of a server from before pictures. Asked again at the next return to the app. */
const without = new Set<string>()
/** Mousse ID is to be asked anew. */
let unsure = true
let there: string[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let running = false
/** Something came up during a round: another one is due. */
let due = false
let choices: Promise<unknown> = Promise.resolve()

/** Whether the picture there is to become that of the Mousse ID. One chosen for that Group, or that follows another Mousse ID, stays. */
function isBehind(own: Row, now: MainPicture) {
  if (own.picture !== undefined && own.follows !== now.mark) return false
  return own.picture !== now.picture
}

async function ownRow({ request }: Session, groupId: string): Promise<Row> {
  const { revision, myMemberId, members } = await request('groups.info', { groupId })
  const { picture, follows } = members.find(member => member.memberId === myMemberId) ?? {}
  return { groupId, revision, picture, follows }
}

async function put({ request }: Session, { groupId, revision }: Row, picture: Put) {
  const set = await request('groups.picture.set', { groupId, opId: operationId(), expectedRevision: revision, picture })
  if (picture && set.picture) keepPicture(groupId, set.picture, picture.data)
  return set
}

/** The picture of the Mousse ID, to put into a Group. */
async function ofId({ mousseId }: Session, now: MainPicture): Promise<Put> {
  return now.picture === undefined ? null : { data: await mousseId!.bytes(now), follows: now.mark }
}

/** Asks Mousse ID. Undefined when it gives no answer, or somebody else signed in meanwhile. */
async function askMain(): Promise<MainPicture | undefined> {
  const from = signedIn(), now = await from?.mousseId?.now().catch(() => undefined)
  if (!now || signedIn()?.sessionId !== from!.sessionId) return
  // A round that is under way goes by the picture from before, and says so of the old set.
  if (JSON.stringify(now) !== JSON.stringify(main)) done = new Set()
  main = now
  tell()
  return now
}
/** What is known of it. `null`: these Groups belong to no Mousse ID. */
export const useMain = () => useSyncExternalStore(subscribe, () => (signedIn()?.mousseId ? main : null))
/** One's own card opens: what can be done there is known, and Mousse ID's picture is at hand. */
export async function lookAtMain() {
  const from = signedIn(), now = await askMain()
  if (now) await ofId(from!, now).catch(() => {})
}

/** The sign-in whose Groups these are, again at each return to the app. */
export function picturesFor(session?: Session, account?: string, scope?: GroupsCacheScope) {
  if (picturesOf(session, account, scope)) {
    main = undefined
    done = new Set()
    there = []
  }
  without.clear()
  askMousseId()
}
/** The Mousse ID may have another picture now. */
export function askMousseId() {
  unsure = true
  wake()
}
/** The Groups were read. */
export function picturesIn(groups: readonly GroupSummary[]) {
  there = groups.filter(group => !group.discovered && !group.unreachable).map(group => group.groupId)
  askAgain()
  wake()
}

const left = () => there.filter(groupId => !done.has(groupId) && !without.has(groupId))
function wake() {
  if (!signedIn()?.mousseId || !there.length || (!unsure && !left().length)) return
  due = true
  if (running) return
  timer ??= setTimeout(() => {
    timer = undefined
    due = false
    running = true
    void follow().catch(() => {}).finally(() => {
      running = false
      if (due) wake()
    })
  }, PAUSE_MS)
}

/**
 * This person's picture is that of their Mousse ID in every Group, unless they chose another one there. Each of their
 * devices sees to that by itself, and none undoes what another did: it only changes the state it just read, and only
 * from what Mousse ID says then. It never answers a change of the Group's picture.
 */
async function follow() {
  const from = signedIn()!, still = () => signedIn()?.sessionId === from.sessionId
  const known = unsure ? await askMain() : main
  if (!known) return
  unsure = false
  const asked = done
  let rest = left()
  for (let tries = 0; rest.length && tries < TRIES && still(); tries++) {
    const behind: Row[] = []
    for (const groupId of rest) {
      const own = await ownRow(from, groupId).catch(() => undefined)
      if (!own || !still()) continue
      if (!isBehind(own, known)) asked.add(groupId)
      else {
        const { methods } = await from.request('groups.features', { groupId }).catch(() => ({ methods: undefined }))
        if ((methods as string[] | undefined)?.includes('groups.picture.set')) behind.push(own)
        else if (methods) without.add(groupId)
      }
    }
    rest = []
    if (!behind.length) return
    // Asked after the Groups were read: another device can have changed both since this one last heard of it.
    const now = await askMain()
    if (!now) return void (unsure = true)
    // The others were compared with one that is outdated.
    if (done !== asked) due = true
    const picture = behind.some(own => isBehind(own, now)) ? await ofId(from, now) : null
    for (const own of behind) {
      if (!still()) return
      const code = isBehind(own, now) ? await put(from, own, picture).then(() => undefined, codeOf) : undefined
      if (code === 'stale_revision') rest.push(own.groupId)
      // It would refuse this picture again.
      else if (code === undefined || code === 'limit' || code === 'invalid_request') done.add(own.groupId)
    }
  }
}

/**
 * What this person pressed, whatever is there now. It shows at once wherever they have a face in that Group. If the
 * Group does not take it, what was there is back.
 */
export async function choose(groupId: string, picture: OwnGroupPicture): Promise<void> {
  const from = signedIn()
  if (!from) throw { code: 'closed' }
  const data = typeof picture === 'object' ? picture.data : picture === 'main' && main ? (await ofId(from, main).catch(() => null))?.data : undefined
  const chosen = { main: picture === 'main', ...(data === undefined ? {} : { url: urlOf(data) }) }
  if (data !== undefined || picture === 'none') setOwn(groupId, chosen)
  // Another one may be chosen meanwhile. They go out in their order, and the last one shows.
  const end = (own?: Parameters<typeof setOwn>[1]) => { if (ownNow(groupId) === chosen) setOwn(groupId, own) }
  const set = choices.then(async () => {
    for (let tries = 1; ; tries++) {
      const own = await ownRow(from, groupId)
      let wanted: Put = typeof picture === 'object' ? picture : null
      if (picture === 'main') {
        const now = await askMain()
        if (!now) throw { code: 'unreachable' }
        wanted = await ofId(from, now)
      }
      try {
        return { ...await put(from, own, wanted), data: wanted?.data }
      } catch (reason) {
        if (codeOf(reason) !== 'stale_revision' || tries === TRIES) throw reason
      }
    }
  })
  choices = set.catch(() => {})
  try {
    const { revision, data } = await set
    end({ main: chosen.main, revision, ...(data === undefined ? {} : { url: urlOf(data) }) })
  } catch (reason) {
    end()
    throw reason
  }
}
