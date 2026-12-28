import { useEffect, useRef, useState } from 'react'
import { botMention, type BotToken } from '../lib/composerText'
import { messageText, operationId, type GroupInfo } from './contract'
import type { PrivateDraft, PrivateDraftBody, PrivateDraftEdit } from './groupPrivateDrafts'
import { settled, useRead, type Features } from './permissionCalls'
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
/** Changes with a sign-out: an answer from before says nothing now. */
let era = 0
export function forgetDraftSync() {
  era++
  steps.clear()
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

/** Where the bots a draft names stand in its words: it keeps whom, not where. One whose name is not there is not named. */
export function draftPicks(body: Pick<PrivateDraftBody, 'text' | 'mentions'>, bots: GroupInfo['bots']): BotToken[] {
  const found: BotToken[] = []
  for (const id of body.mentions) {
    const name = bots.find(bot => bot.botId === id)?.name
    if (!name) continue
    const word = botMention(name)
    for (let start = body.text.indexOf(word); start >= 0; start = body.text.indexOf(word, start + 1)) {
      const end = start + word.length
      if (found.some(token => start < token.end && end > token.start) || (start && !/[\s([{"']/u.test(body.text[start - 1]!)) || /^[\p{L}\p{N}\p{M}_-]/u.test(body.text.slice(end))) continue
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
  const now = useRef({ body, empty, take, request: directory?.session.request, put: read.put })
  now.current = { body, empty, take, request: directory?.session.request, put: read.put }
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
          const { drafts } = await now.current.request!('groups.private.drafts.save', op)
          if (since !== era) return
          steps.set(slot, op.draft ? { kept: { id: op.opId, same: sameOf(op.draft) } } : {})
          if (live.current) now.current.put(drafts)
          attempt = 0
        } catch (reason) {
          if (since !== era) return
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
    const all = read.value.filter(({ draft }) => mine(draft))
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
    others,
    /** Another device's draft into this box, once nothing here would be lost. */
    open({ id, draft }: PrivateDraft) {
      if (!now.current.empty) return
      steps.set(slot, { kept: { id, same: sameOf(draft) } })
      setOthers(list => list.filter(one => one.id !== id))
      now.current.take(draft)
    },
    async remove({ id }: PrivateDraft) {
      const op: PrivateDraftEdit = { groupId, channelId, opId: operationId(), replaces: id, draft: null }
      await now.current.request?.('groups.private.drafts.save', op).then(({ drafts }) => { if (live.current) read.put(drafts) }, () => read.again())
    },
  }
}
