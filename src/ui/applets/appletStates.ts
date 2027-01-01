// What a person did in each applet. It is kept on the applet's computer, so the agent can see it and the applet goes on
// where it was left on any device; the phone holds a copy for as long as the app runs. The phone looks at the computer's
// each time the applet starts, the person comes back to the app, the link comes back, and before it saves. What was done
// on another device since stays; only what the phone has seen is written over.

/** Where an applet's state is kept. */
export interface AppletPlace {
  /** Names the applet there: its computer and thread or bot, the applet and its revision. */
  key: string
  /** Another value once the link to the computer is back: what waited here is sent then. */
  link?: unknown
  /** Waits for the link for a while. */
  read(): Promise<unknown>
  /** Acts on a link open now, and gives up after a few seconds: by then somebody may have gone on elsewhere. */
  save(state: unknown): Promise<void>
}

interface Kept {
  state: unknown
  /** What the computer had when last read or saved there, as JSON; absent while it was never reached. */
  there?: string
  /** What was on its way there last, as JSON: when its answer is lost, it may have got there. */
  sent?: string
  /** `state` is not on the computer yet. */
  unsaved?: true
}

const MAX = 32
/** Saves of one applet are at least this far apart: a slider changes its state many times a second. */
export const APPLET_SAVE_EVERY_MS = 300
/** The most one save carries, as JSON (the computer's `REMOTE_APPLET_SAVE_BYTES`). A larger state stays on this phone. */
const SAVE_LIMIT = 40 * 1024
const kept = new Map<string, Kept>()
const syncing = new Map<string, Promise<void>>()
const followers = new Map<string, Set<() => void>>()
const json = (state: unknown) => JSON.stringify(state ?? null)

function put(key: string, value: Kept): Kept {
  kept.delete(key)
  kept.set(key, value)
  while (kept.size > MAX) kept.delete(kept.keys().next().value!)
  return value
}

/** What the applet starts from. */
export const appletState = (key: string): unknown => kept.get(key)?.state
/** Whether the phone holds what the computer had, so the applet can start before it is asked again. */
export const appletStateKnown = (key: string): boolean => kept.get(key)?.there !== undefined

/** Lets go of the states `which` names: the threads they belong to aren't shared any more. */
export function dropAppletStates(which: (key: string) => boolean): void {
  for (const key of [...kept.keys()]) if (which(key)) kept.delete(key)
}

/** Told when the computer's state takes the place of the phone's, so an applet running here starts again from it. */
export function followAppletState(key: string, changed: () => void): () => void {
  const told = followers.get(key) ?? new Set()
  followers.set(key, told.add(changed))
  return () => {
    told.delete(changed)
    if (!told.size) followers.delete(key)
  }
}

/** The person changed something in the applet. Without a `place` it stays on this phone. */
export function changeAppletState(key: string, state: unknown, place?: AppletPlace): void {
  put(key, { ...kept.get(key), state, ...(place ? { unsaved: true as const } : {}) })
  // One under way takes this along. What fails stays here, for the next change, start or link.
  if (place && !syncing.has(key)) syncAppletState(place).catch(() => undefined)
}

/** Brings the phone and the computer together, one at a time per applet; fails when the computer can't be reached. */
export function syncAppletState(place: AppletPlace): Promise<void> {
  const { key } = place
  const before = syncing.get(key)
  // The one under way may have looked already, or fail with the link it began on.
  const again = () => syncAppletState(place)
  if (before) return before.then(again, again)
  const run = sync(place).finally(() => syncing.delete(key))
  syncing.set(key, run)
  return run
}

async function sync(place: AppletPlace): Promise<void> {
  const { key } = place
  let failed = false
  for (;;) {
    const state = await place.read()
    const there = json(state)
    const at = kept.get(key)
    // Seen before, or the phone's own: never reached until now, it can only be known when nothing was done there.
    const known = at?.there === undefined ? there === 'null' : there === at.there || there === at.sent
    if (!at?.unsaved || !known) {
      put(key, { state, there })
      if (json(at?.state) !== there) followers.get(key)?.forEach((changed) => changed())
      return
    }
    const sent = json(at.state)
    if (new TextEncoder().encode(sent).length > SAVE_LIMIT) return
    const going = put(key, { ...at, there, sent })
    try {
      if (sent !== there) await place.save(at.state)
    } catch (error) {
      // Once more, from what is there now: the link dropped, and the save may have got there or not.
      if (failed) throw error
      failed = true
      continue
    }
    const now = kept.get(key)
    if (!now) return
    put(key, now === going ? { state: at.state, there: sent } : { ...now, there: sent })
    await new Promise((resolve) => setTimeout(resolve, APPLET_SAVE_EVERY_MS))
    if (!kept.get(key)?.unsaved) return
  }
}
