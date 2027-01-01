import { useEffect, useRef, useState } from 'react'
import { botMention, type BotToken } from '../lib/composerText'
import { messageText, operationId, type GroupInfo, type Session } from './contract'
import { nameable } from './groupNames'
import type { PrivateDraft, PrivateDraftBody, PrivateDraftEdit } from './groupPrivateDrafts'
import { settled, useRead, type Features } from './permissionCalls'
import { sendingOf } from './privateStore'
import { codeOf } from './problems'
import type { Directory } from './useGroups'

/**
 * Locked drafts follow a person to their other devices, as on the desktop. Only those: what is written in the open stays
 * in this phone's memory. Each device names the version it changed, so a draft changed on two devices is kept twice and
 * never joined: the two may be for different people. A box takes over what another device wrote only when nothing here
 * would be lost by it.
 */
type Kept = { id: string; same: string }
type Step = {
  /** The version this box shows, as last saved or taken over. */
  kept?: Kept
  /** Sent and never answered: finished exactly as it was sent before anything else is. */
  op?: PrivateDraftEdit
}
const steps = new Map<string, Step>()
/** The edit of a box on its way now: what comes after it waits for it. */
const underway = new Map<string, Promise<unknown>>()
/** Drafts whose message went, or was removed, until the service has taken them away: no box takes them in. */
const over = new Set<string>()
/** One of those the service was not yet heard to have taken away. Always the same edit, however often it is sent. */
type Leaving = { op: PrivateDraftEdit; session: Session; busy: boolean; tries: number; timer?: ReturnType<typeof setTimeout> }
const leaving = new Map<string, Leaving>()
/** By sign-in: the session of its newest list. One of an older list may no longer change anything. */
const newest = new Map<string, Session>()
const signInOf = ({ profileId, sessionId }: Session) => JSON.stringify([profileId, sessionId])
/** Changes with a sign-out: an answer from before says nothing now. */
let era = 0
export function forgetDraftSync() {
  era++
  steps.clear()
  underway.clear()
  over.clear()
  for (const one of leaving.values()) clearTimeout(one.timer)
  leaving.clear()
  newest.clear()
}

/**
 * The words of a box leave it as a message. The draft they were kept as goes along, and stays with the other devices
 * until the message is known to have gone. The box starts anew: nothing that becomes of the message touches it.
 */
export function takeDraft(slot: string): string | undefined {
  const step = steps.get(slot)
  steps.delete(slot)
  return step?.op?.draft ? step.op.opId : step?.kept?.id
}
/** The words are back in the box: the draft is this box's again. */
export function giveDraft(slot: string, id?: string) {
  if (id) steps.set(slot, { kept: { id, same: '' } })
}
/**
 * The message went, or was removed: its draft goes from every device, also when no screen shows it any more. Until the
 * service says so it is asked again, by the newest list of the same sign-in (`leaveThrough`), and never by another.
 */
export async function dropDraft(session: Session, place: { groupId: string; channelId: string }, slot: string, id?: string) {
  if (!id || leaving.has(id)) return
  over.add(id)
  const one: Leaving = { op: { ...place, opId: operationId(), replaces: id, draft: null }, session, busy: true, tries: 0 }
  leaving.set(id, one)
  // Not before the edit that made it: or it would come after.
  await underway.get(slot)?.catch(() => {})
  one.busy = false
  await leave(id, one)
}
async function leave(id: string, one: Leaving): Promise<void> {
  // Forgotten with a sign-out, or on its way.
  if (leaving.get(id) !== one || one.busy) return
  clearTimeout(one.timer)
  one.busy = true
  const through = () => newest.get(signInOf(one.session)) ?? one.session
  const session = through()
  const code = await session.request('groups.private.drafts.save', one.op).then(() => undefined, codeOf)
  one.busy = false
  if (leaving.get(id) !== one) return
  if (code === undefined || code === 'not_found' || code === 'not_available') return void leaving.delete(id)
  // A newer list came meanwhile: nothing else would ask again.
  if (through() !== session) return leave(id, one)
  // Anything but a lost answer waits for the next list.
  if (lost(code) && one.tries < RETRY_MS.length) one.timer = setTimeout(() => void leave(id, one), RETRY_MS[one.tries++])
}
/** A list was read whole, or the connection is back: what this sign-in still has to take away goes through it. */
export function leaveThrough(session: Session) {
  const signIn = signInOf(session)
  newest.set(signIn, session)
  for (const [id, one] of leaving) {
    if (signInOf(one.session) !== signIn) continue
    one.tries = 0
    void leave(id, one)
  }
}

const SAVE_AFTER_MS = 700
const RETRY_MS = [1000, 4000, 15000]
const sameOf = (body: PrivateDraftBody | null) => JSON.stringify(body)
const lost = (code: string) => ['timeout', 'unavailable', 'unknown', 'offline', 'cancelled'].includes(code)

/** What is kept of a box: nothing while it is empty, open or too long. */
export function draftBody(input: { text: string; mentions: string[]; lock?: { memberIds: string[]; botIds: string[]; under?: string }; conversationId?: string }): PrivateDraftBody | null {
  const { text, mentions, lock, conversationId } = input
  if ((!lock && !conversationId) || !messageText(text)) return null
  return {
    locked: true, text, mentions: [...mentions].sort(), memberIds: [...lock?.memberIds ?? []].sort(), botIds: [...lock?.botIds ?? []].sort(),
    // The readers are asked for again wherever it is opened.
    audienceVersion: 0, ...(conversationId ? { conversationId } : lock?.under ? { under: lock.under } : {}),
  }
}

/** Where those a draft names stand in its words: it keeps whom, not where. One whose name is not there is not named. */
export function draftPicks(text: string, ids: readonly string[], people: Pick<GroupInfo, 'bots' | 'members'>): BotToken[] {
  const found: BotToken[] = []
  // The longest first: `@Ann` begins `@Ann Lee` too.
  for (const { id, name } of nameable(people).filter(one => ids.includes(one.id)).sort((a, b) => b.name.length - a.name.length)) {
    const word = botMention(name)
    for (let start = text.indexOf(word); start >= 0; start = text.indexOf(word, start + 1)) {
      const end = start + word.length
      if (found.some(token => start < token.end && end > token.start) || (start && !/[\s([{"']/u.test(text[start - 1]!)) || /^[\p{L}\p{N}\p{M}_-]/u.test(text.slice(end))) continue
      found.push({ id, name, start, end })
      break
    }
  }
  return found.sort((a, b) => a.start - b.start)
}

/** `body`: what the box holds now. `take`: puts another device's draft in the box, or empties it. */
export function useLockedDraft({ directory, features, groupId, channelId, conversationId, slot, body, empty, take }: {
  directory?: Directory; features?: Features; groupId: string; channelId: string; conversationId?: string; slot: string
  body: PrivateDraftBody | null
  /** Nothing at all is written in the box, open or locked. */
  empty: boolean
  take(body: PrivateDraftBody | null): void
}) {
  const on = !!directory && !!features?.has('groups.private.drafts.list') && !!features.has('groups.private.drafts.save')
  const read = useRead(directory, on ? JSON.stringify([groupId, channelId]) : undefined, async () => (await directory!.session.request('groups.private.drafts.list', { groupId, channelId })).drafts,
    { keep: true, ready: !!directory && settled(directory, groupId) })
  const [others, setOthers] = useState<PrivateDraft[]>([])
  const now = useRef({ body, empty, take, session: directory?.session, mark: read.mark, accept: read.accept })
  now.current = { body, empty, take, session: directory?.session, mark: read.mark, accept: read.accept }
  const running = useRef(false)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const mine = (draft: PrivateDraftBody) => draft.conversationId === conversationId

  /** Tells what the box holds, one edit after the other, until what is kept is what it holds. */
  const save = useRef(async () => {})
  save.current = async () => {
    if (running.current || !on) return
    running.current = true
    const since = era
    try {
      for (let attempt = 0; ;) {
        const step = steps.get(slot) ?? {}
        let { op } = step
        if (!op) {
          const wanted = now.current.body
          if (wanted ? sameOf(wanted) === step.kept?.same : !step.kept) return
          op = { groupId, channelId, opId: operationId(), replaces: step.kept?.id ?? null, draft: wanted }
          steps.set(slot, { kept: step.kept, op })
        }
        try {
          const began = now.current.mark()
          const asked = now.current.session!.request('groups.private.drafts.save', op)
          underway.set(slot, asked)
          const { drafts } = await asked.finally(() => { if (underway.get(slot) === asked) underway.delete(slot) })
          if (since !== era) return
          // Its words left the box meanwhile: the draft is the message's now, and the box is another.
          if (steps.get(slot)?.op !== op) continue
          steps.set(slot, op.draft ? { kept: { id: op.opId, same: sameOf(op.draft) } } : {})
          if (live.current) now.current.accept(began, drafts)
          attempt = 0
        } catch (reason) {
          if (since !== era) return
          if (steps.get(slot)?.op !== op) continue
          if (!lost(codeOf(reason))) {
            // Not taken. The words stay in the box, and what is kept is read again.
            steps.set(slot, { kept: step.kept })
            return
          }
          if (attempt >= RETRY_MS.length || !live.current) return
          await new Promise(resolve => setTimeout(resolve, RETRY_MS[attempt++]))
          if (since !== era) return
        }
      }
    } finally {
      running.current = false
    }
  }
  const held = sameOf(body)
  useEffect(() => {
    if (!on) return
    const timer = setTimeout(() => void save.current(), SAVE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [on, held, directory?.version])
  // Left before the wait was over: it is told now.
  useEffect(() => () => { void save.current() }, [slot])

  // What is kept, seen from this box.
  useEffect(() => {
    if (!read.value || read.failed) return
    // One that is a message by now is no draft of any box here.
    const all = read.value.filter(({ id, draft }) => mine(draft) && !over.has(id) && id !== sendingOf(slot)?.draftId)
    const step = steps.get(slot) ?? {}
    // An edit on its way decides first.
    if (step.op) return
    const { body, empty, take } = now.current
    const kept = step.kept && all.some(one => one.id === step.kept!.id)
    const untouched = step.kept ? sameOf(body) === step.kept.same : empty
    const rest = all.filter(one => one.id !== step.kept?.id)
    if (!kept && untouched && rest.length === 1) {
      const [{ id, draft }] = rest as [PrivateDraft]
      steps.set(slot, { kept: { id, same: sameOf(draft) } })
      take(draft)
      return setOthers([])
    }
    if (step.kept && !kept) {
      // Sent or removed on another device. What was changed here since stays, as a draft of its own.
      steps.delete(slot)
      if (untouched) take(null)
    }
    setOthers(rest)
  }, [read.value, read.failed, slot])

  return {
    // Nothing of other devices shows once the Group no longer keeps drafts.
    others: on ? others : [],
    /** Another device's draft into this box, once nothing here would be lost. */
    open({ id, draft }: PrivateDraft) {
      if (!now.current.empty) return
      steps.set(slot, { kept: { id, same: sameOf(draft) } })
      setOthers(list => list.filter(one => one.id !== id))
      now.current.take(draft)
    },
    async remove({ id }: PrivateDraft) {
      setOthers(list => list.filter(one => one.id !== id))
      if (now.current.session) await dropDraft(now.current.session, { groupId, channelId }, slot, id)
      if (live.current) void read.again()
    },
  }
}
