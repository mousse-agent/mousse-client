import type { BotToken } from '../lib/composerText'
import type { GroupAudience, PrivateWith } from './groupPermissions'
import { dropPrivate, savePrivate } from './unsentStore'

/**
 * What the person writes privately, by box: a channel's, or a private conversation's. Gone with a sign-out. In memory
 * only, but for what was sent and has not arrived (`unsentStore.ts`). A lock says who the next message of a channel's box
 * is for; without one it goes to everyone there.
 */
export type Lock = PrivateWith & { /** The message it is about. */ under?: string }
export type PrivateInput = PrivateWith & { clientMessageId: string; text: string; mentions: string[]; audienceVersion: number; under?: string }
/**
 * A private message taken out of its box. `sending`; `maybe`: no answer, it may have gone, and Retry sends the same one
 * again; `changed`: others would read it now, and nothing was sent; `failed`: nothing was sent. `why`: what the card says
 * of a `failed` one beyond that, gone with it, and with a sign-out. `waits`: the app was closed before its answer came, and
 * now it goes by itself (`sendWaiting.ts`).
 */
export type PrivateSending = { input: PrivateInput; /** Who would read it when it was written, people and bots. */ audience: Pick<GroupAudience, 'readers' | 'bots'>; state: 'sending' | 'maybe' | 'changed' | 'failed'; /** Its first try had no answer. */ tried?: boolean; /** The draft it was kept as for the other devices, until it went. */ draftId?: string; why?: 'readers_not_ready'; waits?: true }

/** What is written in each private conversation's box, and the bots picked in it. */
export const written = new Map<string, { text: string; picks: BotToken[] }>()
const locks = new Map<string, Lock>()
const sendings = new Map<string, PrivateSending>()
const listeners = new Set<() => void>()
const tell = () => { for (const listener of [...listeners]) listener() }

export const watchPrivate = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export const lockOf = (slot: string) => locks.get(slot)
export function setLock(slot: string, lock?: Lock) {
  if (lock) locks.set(slot, lock)
  else if (!locks.delete(slot)) return
  tell()
}
export const sendingOf = (slot: string) => sendings.get(slot)
export function setSending(slot: string, next?: PrivateSending) {
  const before = sendings.get(slot)?.input.clientMessageId
  if (before !== undefined && before !== next?.input.clientMessageId) dropPrivate(before)
  if (next) {
    sendings.set(slot, next)
    savePrivate(slot, next)
  } else if (!sendings.delete(slot)) return
  tell()
}
/** What the phone kept of an earlier start. One whose sending was cut off may have gone. */
export function restorePrivate(slot: string, one: PrivateSending) {
  if (sendings.has(slot)) return
  sendings.set(slot, one.state === 'sending' ? { ...one, tried: true, waits: true } : one)
  tell()
}
export const allSendings = () => [...sendings]
/** On sign-out, or another person signing in. */
export function forgetPrivate() {
  written.clear()
  locks.clear()
  sendings.clear()
  tell()
}
