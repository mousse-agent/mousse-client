// The pictures a thread shows that are read from its computer (a reply's picture file, a message's image sent without
// its bytes), each in one state, kept for the app's life by a key its caller makes. After the desktop's
// lib/pictureLoad.ts and lib/remotePictures.ts: a read that fails for a passing reason (the computer connecting, busy
// or slow) is read again after a wait; one that can't succeed says why, and is read again only when asked (`again`).
import { useEffect, useState } from 'react'
import { NetError } from '../../net/errors'
import type { ThreadPicture } from '../../connection/threadPictures'

/** Why a picture can't be shown. */
export type PictureFailure = 'offline' | 'busy' | 'no_answer' | 'denied' | 'update' | 'missing' | 'not_picture' | 'too_large' | 'unreadable'

/**
 * Where a picture stands: `idle`, not asked for yet; `loading`, being read (`attempt` counts the reads after the
 * first); `waiting`, the last read failed for a passing reason and is read again when the wait is over; `ready`, shown;
 * `failed`, it can't be shown, and why.
 */
export type PictureLoad =
  | { step: 'idle' }
  | { step: 'loading'; attempt: number }
  | { step: 'waiting'; reason: PictureFailure; attempt: number }
  | { step: 'ready'; url: string }
  | { step: 'failed'; reason: PictureFailure }

export type PictureEvent =
  | { type: 'start' }
  | { type: 'loaded'; url: string }
  | { type: 'failed'; reason: PictureFailure }
  | { type: 'due' }
  | { type: 'again' }

export const PICTURE_IDLE: PictureLoad = { step: 'idle' }
/** How many times a picture is read again after a passing failure, before it is given up on. */
export const PICTURE_RETRIES = 2
/** The waits before each read again after a passing failure. */
export const RETRY_DELAYS_MS = [1000, 4000]
/** Reads under way at once: the rest wait their turn instead of being refused by a busy computer. */
const AT_ONCE = 2
/** Pictures kept read when nothing shows them; past it, the oldest go and are read again if shown again. */
const KEPT_UNSHOWN = 40

const PASSING: ReadonlySet<PictureFailure> = new Set<PictureFailure>(['offline', 'busy', 'no_answer'])

/** The next state of a picture. An event that means nothing in a state leaves it as it is (the same object). */
export function nextPicture(state: PictureLoad, event: PictureEvent): PictureLoad {
  switch (state.step) {
    case 'idle':
      return event.type === 'start' || event.type === 'again' ? { step: 'loading', attempt: 0 } : state
    case 'loading':
      if (event.type === 'loaded') return { step: 'ready', url: event.url }
      if (event.type === 'failed') {
        return PASSING.has(event.reason) && state.attempt < PICTURE_RETRIES
          ? { step: 'waiting', reason: event.reason, attempt: state.attempt }
          : { step: 'failed', reason: event.reason }
      }
      return state
    case 'waiting':
      if (event.type === 'due') return { step: 'loading', attempt: state.attempt + 1 }
      if (event.type === 'again') return { step: 'loading', attempt: 0 }
      return state
    case 'ready':
      return state
    case 'failed':
      return event.type === 'again' ? { step: 'loading', attempt: 0 } : state
  }
}

const REASON_OF_CODE: Readonly<Record<string, PictureFailure>> = {
  // The computer can't be reached now, or is coming back.
  peer_offline: 'offline',
  route_unreachable: 'offline',
  authority_offline: 'offline',
  computer_offline: 'offline',
  computer_unreachable: 'offline',
  computer_connecting: 'offline',
  rate_limited: 'busy',
  budget_exhausted: 'busy',
  deadline_exceeded: 'no_answer',
  computer_slow: 'no_answer',
  // The file is not there (any more), or the reply that named it is gone.
  image_not_found: 'missing',
  thread_not_found: 'missing',
  not_found: 'missing',
  file_not_found: 'missing',
  file_unavailable: 'missing',
  stream_unknown: 'missing',
  not_an_image: 'not_picture',
  image_too_large: 'too_large',
  too_large: 'too_large',
  forbidden: 'denied',
  computer_forbidden: 'denied',
  computer_not_allowed: 'denied',
  computer_not_shared: 'denied',
  // A computer from before the call.
  unknown_method: 'update',
  computer_outdated: 'update',
  computer_needs_update: 'update',
  profile_unsupported: 'update',
}

/** Why a read failed, from its error's code (never its words). */
export function pictureFailure(error: unknown): PictureFailure {
  const code = error instanceof NetError ? error.code : (error as { code?: unknown } | undefined)?.code
  if (typeof code !== 'string') return 'unreadable'
  // An SVG, or bytes that are no picture whatever the name says; a file that changed while read can't be read.
  if (code === 'conflict') return error instanceof NetError && error.reason === 'changed' ? 'unreadable' : 'not_picture'
  return REASON_OF_CODE[code] ?? 'unreadable'
}

/** The few words a picture that can't be shown says, for the computer named `computer`. */
export function pictureFailureLine(reason: PictureFailure, computer: string, maxBytes?: number): string {
  switch (reason) {
    case 'offline':
      return `${computer} is offline`
    case 'busy':
      return `${computer} is busy`
    case 'no_answer':
      return `${computer} didn't answer`
    case 'denied':
      return `Access denied on ${computer}`
    case 'update':
      return `Update Mousse on ${computer} to show it`
    case 'missing':
      return 'File not found'
    case 'not_picture':
      return 'Not a picture'
    case 'too_large':
      return maxBytes ? `Over ${Math.round(maxBytes / (1024 * 1024))} MB: open it on ${computer}` : 'Too large to show'
    case 'unreadable':
      return 'Can’t be read'
  }
}

type Reader = () => Promise<ThreadPicture>

const states = new Map<string, PictureLoad>()
const readers = new Map<string, Reader>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()
/** Listeners told which picture changed, and to what. */
const keyedListeners = new Set<(key: string, state: PictureLoad) => void>()
/** How many mounted views show each key: a picture shown somewhere is never let go. */
const shownBy = new Map<string, number>()
/** Read pictures in the order they were read, oldest first, for letting go of the unshown ones. */
const readOrder: string[] = []
const line: { running: number; waiting: Array<() => void> } = { running: 0, waiting: [] }
/** Bumped by `resetPictures`: a read begun before keeps nothing. */
let generation = 0

export function pictureState(key: string): PictureLoad {
  return states.get(key) ?? PICTURE_IDLE
}

/** The picture's address once read. */
export function pictureUrl(key: string): string | undefined {
  const state = states.get(key)
  return state?.step === 'ready' ? state.url : undefined
}

function notify(key: string, state: PictureLoad): void {
  for (const listener of [...keyedListeners]) listener(key, state)
  for (const listener of [...listeners]) listener()
}

/** Calls `listener` with each picture that changes and its new state. Returns an unsubscribe. */
export function subscribePictures(listener: (key: string, state: PictureLoad) => void): () => void {
  keyedListeners.add(listener)
  return () => keyedListeners.delete(listener)
}

async function turn<T>(run: () => Promise<T>): Promise<T> {
  if (line.running >= AT_ONCE) await new Promise<void>((go) => line.waiting.push(go))
  const owner = generation
  line.running += 1
  try {
    return await run()
  } finally {
    if (owner === generation) {
      line.running -= 1
      line.waiting.shift()?.()
    }
  }
}

function step(key: string, event: PictureEvent): void {
  const was = pictureState(key)
  const next = nextPicture(was, event)
  if (next === was) return
  states.set(key, next)
  notify(key, next)
  if (next.step === 'loading') void read(key)
  if (next.step === 'waiting') {
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key)
        step(key, { type: 'due' })
      }, RETRY_DELAYS_MS[next.attempt] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]),
    )
  }
}

/** Frees the address of a picture made from bytes read; one kept as a `data:` address (`keepPicture`) holds nothing. */
function release(state: PictureLoad | undefined): void {
  if (state?.step === 'ready' && state.url.startsWith('blob:')) URL.revokeObjectURL(state.url)
}

/** Lets go of the oldest read pictures nothing shows now, past `KEPT_UNSHOWN`. */
function trim(): void {
  let unshown = readOrder.filter((key) => !shownBy.get(key)).length
  for (let at = 0; at < readOrder.length && unshown > KEPT_UNSHOWN; ) {
    const key = readOrder[at]
    if (shownBy.get(key)) {
      at++
      continue
    }
    readOrder.splice(at, 1)
    const state = states.get(key)
    release(state)
    states.delete(key)
    readers.delete(key)
    unshown--
    notify(key, PICTURE_IDLE)
  }
}

async function read(key: string): Promise<void> {
  const reader = readers.get(key)
  if (!reader) return
  const owner = generation
  try {
    const picture = await turn(reader)
    if (owner !== generation) return
    const url = URL.createObjectURL(new Blob([picture.bytes as BlobPart], { type: picture.mimeType }))
    step(key, { type: 'loaded', url })
    readOrder.push(key)
    trim()
  } catch (error) {
    if (owner === generation) step(key, { type: 'failed', reason: pictureFailure(error) })
  }
}

/** Asks for the picture of `key`, read with `reader`; a picture already shown, being read or given up on is left. */
export function loadPicture(key: string, reader: Reader): void {
  // The newest reader: a session made again after a reconnect reads through the new link.
  readers.set(key, reader)
  step(key, { type: 'start' })
}

/** Takes a picture this phone has already, at the address `url`, as read: nothing asks its computer for it. */
export function keepPicture(key: string, url: string): void {
  if (pictureState(key).step !== 'idle') return
  const state: PictureLoad = { step: 'ready', url }
  states.set(key, state)
  readOrder.push(key)
  trim()
  notify(key, state)
}

/** Whether a picture that can't be shown may show if read again (Retry): the computer was away, busy or unclear. */
export function mayRetry(reason: PictureFailure): boolean {
  return PASSING.has(reason) || reason === 'unreadable'
}

/** The picture of `key` is read again now, if it could not be shown. */
export function againPicture(key: string): void {
  againPictures(key, true)
}

/** The pictures whose keys start with `prefix` (or are `prefix`, when `exact`) that could not be shown are read again now. */
export function againPictures(prefix: string, exact = false): void {
  for (const [key, state] of [...states]) {
    if (!(exact ? key === prefix : key.startsWith(prefix)) || (state.step !== 'failed' && state.step !== 'waiting')) continue
    const timer = timers.get(key)
    if (timer) clearTimeout(timer)
    timers.delete(key)
    step(key, { type: 'again' })
  }
}

/**
 * The state of the picture of `key`, read with `reader` once `near` is true (the picture is in view or close to it).
 * Without a reader the picture stays idle.
 */
export function usePicture(key: string, reader: Reader | undefined, near: boolean): PictureLoad {
  const [state, setState] = useState(() => pictureState(key))
  useEffect(() => {
    const update = () => setState(pictureState(key))
    listeners.add(update)
    shownBy.set(key, (shownBy.get(key) ?? 0) + 1)
    update()
    return () => {
      listeners.delete(update)
      const count = (shownBy.get(key) ?? 1) - 1
      if (count > 0) shownBy.set(key, count)
      else shownBy.delete(key)
    }
  }, [key])
  useEffect(() => {
    if (near && reader) loadPicture(key, reader)
    // The reader is the key's: a new one for the same key reads nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, near, !reader])
  return state
}

/** Forgets every picture; tests start clean. */
export function resetPictures(): void {
  generation += 1
  for (const state of states.values()) release(state)
  for (const timer of timers.values()) clearTimeout(timer)
  const known = [...states.keys()]
  states.clear()
  readers.clear()
  timers.clear()
  shownBy.clear()
  readOrder.length = 0
  line.running = 0
  line.waiting.length = 0
  for (const key of known) notify(key, PICTURE_IDLE)
}
