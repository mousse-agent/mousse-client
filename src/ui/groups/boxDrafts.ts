// What is written in the message boxes of channels and not sent: that of the channel itself, those under a message's
// replies (`repliesBox`), and those a message is changed in (`editBox`). Module scope keeps it, so leaving for the
// channel's info or the list and coming back finds it there.
import { useCallback, useEffect, useRef, useState } from 'react'
import { handedOverSince, type DictationMark, type SendResult } from '../components/Composer'
import { COMPOSER_HANDOVER_EVENT } from '../lib/composerPrefs'
import type { BotToken } from '../lib/composerText'
import { channelOf, letGoOfFiles, takeFiles } from './groupUploads'
import { setLock } from './privateStore'

const drafts = new Map<string, string>()
/** The bots picked in each draft, by where they stand in it. They count only while the draft still reads so. */
export const picks = new Map<string, BotToken[]>()
// The computers words of a draft were dictated on. Once one changes hands the draft goes, as a thread's box of that
// computer does: the words were the last person's. A draft only typed is the Groups account's, and stays.
const dictatedOn = new Map<string, DictationMark[]>()
// The marks of a draft Send could not take (one on its way, too long): back with the words it puts back in the box,
// gone with any other.
const sending = new Map<string, { text: string; marks: DictationMark[] }>()
// How many times a draft of each channel went with its dictation computer's handover, for every screen showing one.
const handedOverDrafts = new Map<string, number>()

export const editBox = (slot: string, messageId: string) => `${slot}/edit:${messageId}`
/** The boxes of a channel somebody wrote in. */
export const boxesOf = (slot: string) => [...new Set([...drafts.keys(), ...sending.keys()])].filter(box => channelOf(box) === slot)
export const draftSlots = () => [...drafts.keys()].map(channelOf)
/** Drops a box's draft, and its marks, once it holds words dictated on a computer whose phone changed hands since. */
function dropHandedOver(box: string) {
  const marks = [...(dictatedOn.get(box) ?? []), ...(sending.get(box)?.marks ?? [])]
  if (!marks.some(handedOverSince)) return
  letGoOfFiles(takeFiles(box))
  setLock(box)
  clearBox(box)
  handedOverDrafts.set(channelOf(box), (handedOverDrafts.get(channelOf(box)) ?? 0) + 1)
}
/** A box's draft, dropped first when it holds words dictated on a computer whose phone changed hands since. */
export function draftOf(box: string): string | undefined {
  dropHandedOver(box)
  return drafts.get(box)
}
export function clearBox(box: string) {
  for (const kept of [drafts, picks, dictatedOn, sending]) kept.delete(box)
}
/** Lets go of every draft, or of those of one channel. */
export function forgetDrafts(slot?: string) {
  for (const kept of [drafts, picks, dictatedOn, sending]) for (const box of [...kept.keys()]) if (slot === undefined || channelOf(box) === slot) kept.delete(box)
}
/**
 * Calls `dropped` when a handover drops a draft of the channel, as it held words dictated on the computer that changed
 * hands: every screen that shows one (the chat, the channel screen while refused) draws it again.
 */
export function useDraftHandover(slot: string, dropped: () => void) {
  const latest = useRef(dropped)
  latest.current = dropped
  useEffect(() => {
    let seen = handedOverDrafts.get(slot) ?? 0
    const take = () => {
      for (const box of boxesOf(slot)) dropHandedOver(box)
      const now = handedOverDrafts.get(slot) ?? 0
      if (now === seen) return
      seen = now
      latest.current()
    }
    window.addEventListener(COMPOSER_HANDOVER_EVENT, take)
    return () => window.removeEventListener(COMPOSER_HANDOVER_EVENT, take)
  }, [slot])
}

const fillers = new Set<(box: string, ready: boolean) => void>()
/** Puts words in a box in place of what is there. `ready`: somebody goes on writing in it. */
export function fillBox(box: string, text: string, tokens: BotToken[] = [], ready = false) {
  clearBox(box)
  if (text) drafts.set(box, text)
  if (tokens.length) picks.set(box, tokens)
  for (const fill of [...fillers]) fill(box, ready)
}

/** A box on screen. `write`: it opens ready to write in, with these words before those that are there. */
export function useBoxText(slot: string, box: string, write?: string) {
  const [text, show] = useState(() => draftOf(box) ?? '')
  // Another box takes its place each time its words come from elsewhere, so nothing of those before stays: words, quotes,
  // a recording and its Retry.
  const [turn, setTurn] = useState(0)
  const [prefill, setPrefill] = useState(() => (write === undefined ? undefined : { text: write + (draftOf(box) ?? ''), key: 0 }))
  // The box takes them once: one that opens again later (posting allowed again) starts from the draft, never from them.
  useEffect(() => { if (prefill) setPrefill(undefined) }, [prefill])
  /** Puts words in the box as it is, and the keyboard with them. */
  const put = useCallback((words: string) => setPrefill(before => ({ text: words, key: (before?.key ?? 0) + 1 })), [])
  const anew = () => {
    show(draftOf(box) ?? '')
    setTurn(count => count + 1)
  }
  useDraftHandover(slot, anew)
  useEffect(() => {
    const fill = (filled: string, ready: boolean) => {
      if (filled !== box) return
      anew()
      if (ready) put(drafts.get(box) ?? '')
    }
    fillers.add(fill)
    return () => { fillers.delete(fill) }
  }, [box, put])
  // Send refused the words it took out of the box, and puts them back (`sent` runs before the box says it is empty).
  const sendRefused = useRef(false)
  return {
    text, prefill, put,
    key: `${box}.${turn}`,
    setText(next: string) {
      const refusedSend = sendRefused.current
      sendRefused.current = false
      if (next) {
        drafts.set(box, next)
        const away = sending.get(box)
        sending.delete(box)
        if (away?.text === next && !dictatedOn.has(box)) dictatedOn.set(box, away.marks)
      } else {
        // Emptied by a send refused, which puts the words back: their marks wait for them. Emptied by a send that went,
        // or by the person, nothing dictated is left.
        const marks = dictatedOn.get(box)
        if (marks && refusedSend) sending.set(box, { text: drafts.get(box) ?? '', marks })
        drafts.delete(box)
        dictatedOn.delete(box)
      }
      show(next)
    },
    dictated(mark: DictationMark) {
      const marks = dictatedOn.get(box) ?? []
      if (!marks.some(known => known.nodeId === mark.nodeId && known.at === mark.at)) dictatedOn.set(box, [...marks, mark])
    },
    /** Told what became of a send, and gives it back. */
    sent(result: SendResult): SendResult {
      sendRefused.current = result !== true
      if (result === true) sending.delete(box)
      return result
    },
  }
}
