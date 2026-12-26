import { useCallback, useEffect, useRef, useState } from 'react'
import { isLinkDown, isUnreachable } from '../../connection/types'
import { VoiceLearningError, type VoiceLearning, type VoiceLearningChange } from '../../connection/voiceLearning'
import { useComputer } from './connection'
import { errorMessage } from './useAsync'

/**
 * Voice Learning as one computer has it. The computer keeps the setting; the phone shows it and changes it, and reads it
 * again whenever it may have changed there: when the link opens and when the app comes back on screen. An answer older
 * than one already shown (a lower revision) is dropped, so a late read never undoes a newer choice.
 *
 * Only the owner's own devices may see it. When this phone loses access (the computer refuses it as not the owner's,
 * removes this phone, or its grant changes), everything known of the setting is forgotten at once, and no answer to a
 * read or change started before shows anything. Nothing of it is kept on the phone.
 */
export type VoiceLearningView =
  | { status: 'loading' }
  /** An older Mousse on the computer: no row. */
  | { status: 'unsupported' }
  /** The computer keeps it for its owner's own devices, and this phone is not one: no row. */
  | { status: 'notOwner' }
  /** The computer removed this phone: no row. */
  | { status: 'removed' }
  | { status: 'offline' }
  | { status: 'failed'; message: string }
  | {
      status: 'ready'
      state: VoiceLearning
      /** The access this was read under: a change made from it goes only while that access lasts. */
      access: number
      /** The change on its way, shown in place of what it changes until the computer answers. */
      pending?: VoiceLearningChange
      /** This phone may see the setting but not change it. */
      readOnly: boolean
      /** Why the last change did not go through as asked. */
      message?: string
    }

export const STALE_TEXT = 'Voice Learning was changed on another device. This is how it is set now.'
export const READ_ONLY_TEXT = 'This phone can’t change Voice Learning on this computer.'
export const UNREACHABLE_TEXT = 'Couldn’t reach the computer. Try again.'

/**
 * `offline`: the link to the computer failed for real (not a quiet reconnect); what is shown is its last known setting,
 * and changes wait for it.
 */
export function useVoiceLearning(nodeId: string): { view: VoiceLearningView; offline: boolean; change(change: VoiceLearningChange): void } {
  const { store, link, grant } = useComputer(nodeId)
  const [view, setView] = useState<VoiceLearningView>({ status: 'loading' })
  const newest = useRef<VoiceLearning | null>(null)
  /** The change on its way, by its number, so a change from before a loss of access never settles a newer one. */
  const saving = useRef(0)
  const changes = useRef(0)
  /** Reads started so far, and how many had started when a change was last refused: only a later read lifts that. */
  const reads = useRef(0)
  const refusedAfter = useRef(0)
  /** How many reads had started when access was last lost: any answer to them, coming late, does nothing. */
  const lostAfter = useRef(0)
  /** Which access this is: it moves on each loss, and a change started under an earlier one is answered into nothing. */
  const access = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  /** Access is gone or replaced: forget the setting and everything asked before, so nothing of it shows again by itself. */
  const forget = useCallback((status: 'notOwner' | 'removed' | 'loading') => {
    lostAfter.current = reads.current
    access.current++
    newest.current = null
    saving.current = 0
    setView({ status })
  }, [])

  /** Takes `state` unless a newer one is already shown. */
  const accept = (state: VoiceLearning | undefined): boolean => {
    if (!state || (newest.current && state.revision < newest.current.revision)) return false
    newest.current = state
    return true
  }

  const read = useCallback(async () => {
    const speech = store.speech()
    // The store keeps its session's speech through reconnects, and a writer's session always has it: none means a device
    // that may only read the computer, which never sees Voice Learning. What it showed before (access changed in place)
    // is forgotten.
    if (!speech) return forget('notOwner')
    if (!speech.learning) return setView({ status: 'unsupported' })
    const started = ++reads.current
    const late = () => !alive.current || started <= lostAfter.current
    try {
      const state = await speech.learning()
      if (late() || !accept(state)) return
      const lifts = started > refusedAfter.current
      const now = access.current
      // A good read lets this phone try a change again (the computer may allow it now), and the link is back.
      setView((prev) => prev.status === 'ready'
        ? { state, access: now, pending: prev.pending, readOnly: prev.readOnly && !lifts, status: 'ready', ...(prev.message && prev.message !== UNREACHABLE_TEXT ? { message: prev.message } : {}) }
        : { status: 'ready', state, access: now, readOnly: false })
    } catch (error) {
      if (late()) return
      if (error instanceof VoiceLearningError && error.code === 'notOwner') return forget('notOwner')
      if (error instanceof VoiceLearningError && error.code === 'unsupported') return setView({ status: 'unsupported' })
      // What is shown stays: it is the computer's last known setting, and a change says so if it cannot go.
      setView((prev) => prev.status === 'ready' ? prev
        : isLinkDown(error) || isUnreachable(error) ? { status: 'offline' } : { status: 'failed', message: errorMessage(error) })
    }
  }, [store, forget])

  // A removal, or a grant that ended (a new pairing), is a loss of access: what the old access read is not shown.
  const firstGrant = useRef(grant)
  useEffect(() => {
    if (link === 'removed') forget('removed')
    else if (grant !== firstGrant.current) {
      firstGrant.current = grant
      forget('loading')
    }
  }, [link, grant, forget])

  const open = link === 'open'
  useEffect(() => {
    if (open) void read()
    else if (link === 'closed' || link === 'error') setView((prev) => prev.status === 'loading' ? { status: 'offline' } : prev)
  }, [open, link, grant, read])

  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible' && open) void read() }
    document.addEventListener('visibilitychange', again)
    return () => document.removeEventListener('visibilitychange', again)
  }, [open, read])

  // A change goes at the revision on screen, never at a newer one read but not shown yet: what the person saw is what
  // they changed, and a newer setting refuses it as stale. It goes only under the access it was read under.
  const shownRevision = view.status === 'ready' ? view.state.revision : undefined
  const shownAccess = view.status === 'ready' ? view.access : undefined
  const change = useCallback((next: VoiceLearningChange) => {
    const speech = store.speech()
    if (shownRevision === undefined || shownAccess !== access.current || !speech?.setLearning || saving.current) return
    const mine = ++changes.current
    saving.current = mine
    setView((prev) => prev.status === 'ready' ? { ...prev, pending: next, message: undefined } : prev)
    /** The answer belongs to an access that is over, or to a change no longer on its way: it does nothing. */
    const over = () => access.current !== shownAccess || saving.current !== mine
    const settle = (patch: { message?: string; readOnly?: boolean }) => {
      saving.current = 0
      if (!alive.current) return
      setView((prev) => prev.status === 'ready'
        ? { status: 'ready', state: newest.current ?? prev.state, access: prev.access, readOnly: patch.readOnly ?? prev.readOnly, ...(patch.message ? { message: patch.message } : {}) }
        : prev)
    }
    speech.setLearning(shownRevision, next).then(
      (state) => {
        if (over()) return
        accept(state)
        settle({ readOnly: false })
      },
      (error: unknown) => {
        if (over()) return
        if (error instanceof VoiceLearningError) {
          if (error.code === 'stale') {
            if (!accept(error.state)) void read()
            return settle({ message: STALE_TEXT })
          }
          if (error.code === 'notOwner') return alive.current ? forget('notOwner') : undefined
          if (error.code === 'forbidden') {
            refusedAfter.current = reads.current
            return settle({ readOnly: true })
          }
          if (error.code === 'invalid') void read()
          return settle({ message: error.message })
        }
        settle({ message: isLinkDown(error) || isUnreachable(error) ? UNREACHABLE_TEXT : errorMessage(error) })
      },
    )
  }, [store, read, forget, shownRevision, shownAccess])

  return { view, offline: link === 'closed' || link === 'error', change }
}
