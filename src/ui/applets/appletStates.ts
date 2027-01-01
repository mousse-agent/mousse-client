// What a person did in each applet. It is kept on the applet's computer, so the agent can see it and the applet goes on
// where it was left on any device; the phone holds a copy for as long as the app runs. An applet used on two devices
// keeps what was done last: the phone looks at the computer's again each time the applet starts or the person comes back
// to the app, and never writes over something there it has not seen.

/** Where an applet's state is kept. */
export interface AppletPlace {
  /** Names the applet there: its computer and thread or bot, the applet and its revision. */
  key: string
  read(): Promise<unknown>
  save(state: unknown): Promise<void>
}

interface Kept {
  state: unknown
  /** What the computer had when last read or saved there, as JSON; absent while it was never reached. */
  there?: string
  /** `state` is not on the computer yet. */
  unsaved?: true
}

const MAX = 32
/** Saves of one applet are at least this far apart: a slider changes its state many times a second. */
export const APPLET_SAVE_EVERY_MS = 300
const kept = new Map<string, Kept>()
const saving = new Set<string>()
const json = (state: unknown) => JSON.stringify(state ?? null)

function put(key: string, value: Kept): void {
  kept.delete(key)
  kept.set(key, value)
  while (kept.size > MAX) kept.delete(kept.keys().next().value!)
}

/** What the applet starts from. */
export const appletState = (key: string): unknown => kept.get(key)?.state
/** Whether the phone holds what the computer had, so the applet can start before it is asked again. */
export const appletStateKnown = (key: string): boolean => kept.get(key)?.there !== undefined

/** Lets go of the states `which` names: the threads they belong to aren't shared any more. */
export function dropAppletStates(which: (key: string) => boolean): void {
  for (const key of [...kept.keys()]) if (which(key)) kept.delete(key)
}

/** The person changed something in the applet. Without a `place` it stays on this phone. */
export function changeAppletState(key: string, state: unknown, place?: AppletPlace): void {
  const there = kept.get(key)?.there
  put(key, { state, ...(there === undefined ? {} : { there }), ...(place ? { unsaved: true as const } : {}) })
  if (place) void send(place)
}

/** Reads the computer's state again. True when it is another than the phone's, so an applet running here starts again from it. */
export async function refreshAppletState(place: AppletPlace): Promise<boolean> {
  const before = kept.get(place.key)
  const state = await place.read()
  // Used or saved here meanwhile: that is the newest.
  if (kept.get(place.key) !== before) return false
  const there = json(state)
  // Not saved yet because the computer was away, and nobody changed it there since.
  if (before?.unsaved && before.there === there) {
    void send(place)
    return false
  }
  put(place.key, { state, there })
  return json(before?.state) !== there
}

/** Sends what is not on the computer yet, one at a time and the newest last. What fails goes with the next change or start. */
async function send(place: AppletPlace): Promise<void> {
  const { key } = place
  if (saving.has(key)) return
  saving.add(key)
  try {
    for (let at = kept.get(key); at?.unsaved; at = kept.get(key)) {
      // The computer was away when the applet started: what it has, nobody here has seen, so it stays.
      if (at.there === undefined && json(await place.read()) !== 'null') return
      await place.save(at.state)
      const now = kept.get(key)
      if (!now) return
      put(key, now === at ? { state: at.state, there: json(at.state) } : { ...now, there: json(at.state) })
      await new Promise((resolve) => setTimeout(resolve, APPLET_SAVE_EVERY_MS))
    }
  } catch {
    // Kept on the phone.
  } finally {
    saving.delete(key)
  }
}
