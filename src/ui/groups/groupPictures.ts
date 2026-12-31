import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import { isOfGroup, pictureKey, type GroupsCacheScope } from '../../connection/groupsCache'
import type { GroupInfo, Session } from './contract'

/** Whose picture, and which one they have. */
type PictureOf = { groupId: string; memberId: string; picture: string }
export type PeopleOfGroup = Pick<GroupInfo, 'groupId' | 'myMemberId' | 'revision' | 'members' | 'bots'>
/** This person's own picture as they just made it. Without `url` none. `revision`: the Group's details say it from there on. */
type Own = { url?: string; main: boolean; revision?: string }

/** So far out of sight a face is asked for already, so that it is there when somebody scrolls. */
const CLOSE = '400px'
/** Those shown last stay in memory. The others are on the phone. */
const KEPT = 400
/** So many are read from the phone when the app starts, those shown last: a channel opens with its faces. */
const AHEAD = 40
/** An address that is drawn in the same frame it is put on the page. */
export const urlOf = (data: string) => 'data:image/webp;base64,' + data

let signIn = ''
let session: Session | undefined
/** What the phone keeps of them, sealed. */
let saved: GroupsCacheScope['pictures']
const urls = new Map<string, string>()
const own = new Map<string, Own>()
/** What each person's face showed last, until their new picture is there. */
const last = new Map<string, string>()
/** The faces on the page without their picture. */
const wanted = new Map<Element, PictureOf>()
/** Those of them that are in sight or close to it, and since when: what somebody looks at now is asked for first. */
const near = new Map<Element, number>()
/** `looks`: whether the phone has it. `missing`: only the Group does. */
const asked = new Map<string, 'looks' | 'missing' | 'reads' | 'failed'>()
/** By Group, the pictures its people had when its copies were last gone through. */
const checked = new Map<string, string>()
let looks = 0
let reading = false
let watch: IntersectionObserver | undefined

const listeners = new Set<() => void>()
export const tell = () => { for (const listener of [...listeners]) listener() }
export const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** The sign-in whose Groups these are, or none any more. True when it is another person's: those of the one before are forgotten. */
export function picturesOf(next?: Session, account = '', scope?: GroupsCacheScope): boolean {
  const who = next ? JSON.stringify([account, next.profileId]) : '', another = who !== signIn
  if (another) for (const map of [urls, own, last, asked, checked]) map.clear()
  signIn = who
  session = next
  saved = scope?.pictures
  tell()
  if (another) void saved?.recent(AHEAD).then(keys => {
    for (const [, groupId, picture] of keys.map(key => JSON.parse(key) as [string, string, string])) void look({ groupId, picture })
  }).catch(() => {})
  return another
}
export const signedIn = () => session

/** A picture as its Group has it. `since`: nothing took that Group away meanwhile. */
export function keepPicture(groupId: string, picture: string, data: string, since?: () => boolean) {
  saved?.write(pictureKey(groupId, picture), { data, savedAt: Date.now() }, since)
  put(picture, data)
}
function put(picture: string, data: string) {
  urls.set(picture, urlOf(data))
  asked.delete(picture)
  if (urls.size > KEPT) urls.delete(urls.keys().next().value!)
  tell()
}

/** The phone's own copy, or else it is missing. */
async function look({ groupId, picture }: Omit<PictureOf, 'memberId'>) {
  const from = session
  asked.set(picture, 'looks')
  const kept = await saved?.read(pictureKey(groupId, picture)).catch(() => undefined)
  if (session?.profileId !== from?.profileId) return
  if (kept) return put(picture, kept.data)
  asked.set(picture, 'missing')
  void read()
}

/** One at a time, and of those in sight the one seen last: the Group's client puts them behind everything else. */
async function read() {
  if (reading || !session) return
  let first: { of: PictureOf; since: number } | undefined
  for (const [face, since] of near) {
    const of = wanted.get(face)!
    if (asked.get(of.picture) === 'missing' && since > (first?.since ?? 0)) first = { of, since }
  }
  if (!first) return
  const { of } = first, { groupId, picture } = of, from = session, valid = saved?.mark(pictureKey(groupId, picture))
  reading = true
  asked.set(picture, 'reads')
  try {
    const { data } = await from.request('groups.picture.read', of)
    if (session?.profileId === from.profileId) keepPicture(groupId, picture, data, valid)
  } catch {
    if (session?.profileId === from.profileId) asked.set(picture, 'failed')
  } finally {
    reading = false
    void read()
  }
}

function seen(faces: IntersectionObserverEntry[]) {
  looks++
  for (const { target, isIntersecting } of faces) {
    const of = wanted.get(target)
    if (!isIntersecting || !of) { near.delete(target); continue }
    near.set(target, looks)
    if (!asked.has(of.picture)) void look(of)
  }
  void read()
}

/** This face on the page needs a picture, once it is seen. Returns what to call when it does not any more. */
function want(of: PictureOf, face: Element) {
  watch ??= new IntersectionObserver(seen, { scrollMargin: CLOSE } as IntersectionObserverInit)
  wanted.set(face, of)
  watch.observe(face)
  return () => {
    watch!.unobserve(face)
    wanted.delete(face)
    near.delete(face)
  }
}

/** The Groups were read: a picture that could not be read before may be there now. */
export function askAgain() {
  for (const [picture, how] of asked) if (how === 'failed') asked.set(picture, 'missing')
  void read()
}

/** Who is in the Group on screen: the phone forgets the pictures that nobody there has any more. */
export function checkPictures({ groupId, members }: PeopleOfGroup) {
  const now = members.flatMap(member => member.picture ?? [])
  const key = now.join()
  if (checked.get(groupId) === key) return
  checked.set(groupId, key)
  const theirs = new Set(now.map(picture => pictureKey(groupId, picture)))
  void saved?.retain(key => !isOfGroup(groupId, key) || theirs.has(key))
}

export function setOwn(groupId: string, picture?: Own) {
  if (picture) own.set(groupId, picture)
  else own.delete(groupId)
  tell()
}
export const ownNow = (groupId: string) => own.get(groupId)

/** What this person just made of their own picture in a Group, until the Group's details say it. */
export function useOwnChoice({ groupId, revision }: PeopleOfGroup): Own | undefined {
  const now = useSyncExternalStore(subscribe, () => own.get(groupId))
  return now?.revision !== undefined && BigInt(revision) >= BigInt(now.revision) ? undefined : now
}

const NOBODY: PeopleOfGroup = { groupId: '', myMemberId: '', revision: '0', members: [], bots: [] }
/** The picture of somebody in a Group, for the face at `ref`. Until a new one is there it is the one from before, and undefined is their letter. */
export function usePicture(memberId: string, group = NOBODY): { url?: string; ref: RefObject<HTMLSpanElement> } {
  const ref = useRef<HTMLSpanElement>(null)
  const { groupId, myMemberId, members } = group, at = `${groupId}/${memberId}`
  const picture = members.find(member => member.memberId === memberId)?.picture
  const url = useSyncExternalStore(subscribe, () => (picture === undefined ? undefined : urls.get(picture)))
  const missing = picture !== undefined && url === undefined
  useEffect(() => {
    if (missing) return want({ groupId, memberId, picture }, ref.current!)
    if (url) last.set(at, url)
    else last.delete(at)
  }, [missing, groupId, memberId, picture, url, at])
  const choice = useOwnChoice(group)
  return { ref, url: choice && memberId === myMemberId ? choice.url : missing ? last.get(at) : url }
}
