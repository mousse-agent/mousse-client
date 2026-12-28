import type { BotToken } from '../lib/composerText'
import type { GroupAudience, PrivateWith } from './groupPermissions'

/**
 * What the person writes privately, by box: a channel's, or a private conversation's. In memory only, and gone with a
 * sign-out. A lock says who the next message of a channel's box is for; without one it goes to everyone there.
 */
export type Lock = PrivateWith & { /** The message it is about. */ under?: string }
export type PrivateInput = PrivateWith & { clientMessageId: string; text: string; mentions: string[]; audienceVersion: number; under?: string }
/**
 * A private message taken out of its box. `sending`; `maybe`: no answer, it may have gone, and Retry sends the same one
 * again; `changed`: others would read it now, and nothing was sent; `failed`: nothing was sent. `why`: what the card says
 * of a `failed` one beyond that, gone with it, and with a sign-out.
 */
export type PrivateSending = { input: PrivateInput; /** Who would read it when it was written, people and bots. */ audience: Pick<GroupAudience, 'readers' | 'bots'>; state: 'sending' | 'maybe' | 'changed' | 'failed'; /** Its first try had no answer. */ tried?: boolean; /** The draft it was kept as for the other devices, until it went. */ draftId?: string; why?: 'readers_not_ready' }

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
  if (next) sendings.set(slot, next)
  else if (!sendings.delete(slot)) return
  tell()
}
/** On sign-out, or another person signing in. */
export function forgetPrivate() {
  written.clear()
  locks.clear()
  sendings.clear()
  tell()
}
