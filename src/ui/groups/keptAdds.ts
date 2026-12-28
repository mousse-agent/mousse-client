import { groupAddStorage } from '../../storage'

/**
 * The bots this phone asked a computer of its person to add, until it knows how that ended. Each is saved before it is
 * asked for, so an answer that is lost, or an app that is killed, never leaves one nobody asks about. Only the way back
 * is kept: no names, no choices and no key.
 */
export type KeptAdd = {
  opId: string
  /** Whose it is: the person, not one sign-in of theirs. Another person neither sees it nor takes it away. */
  profileId: string
  nodeId: string; groupId: string; memberId: string; mousseBotId: string
  /**
   * Asked for under a Full access that is over, so nobody can say yes to it any more. How it ended was never told, and
   * may never be. It is kept for good, and holds up no new one.
   */
  aside?: true
}
/** At most this many that wait for their end, for each person and computer. One more is not begun, and none is dropped. */
export const MOST_KEPT = 3

const FIELDS = ['opId', 'profileId', 'nodeId', 'groupId', 'memberId', 'mousseBotId'] as const
const textOf = (add: KeptAdd) => JSON.stringify({ ...Object.fromEntries(FIELDS.map(key => [key, add[key]])), ...(add.aside ? { aside: true } : {}) })
/** One that can't be made out is not one. It stays where it is: nothing says that it ended. */
function parsed(text: string | null): KeptAdd[] {
  try {
    const value = JSON.parse(text ?? 'null') as Record<string, unknown> | null
    return value && FIELDS.every(key => typeof value[key] === 'string' && value[key]) ? [value as KeptAdd] : []
  } catch { return [] }
}

/** Whether this phone can keep one safely. Where it can't (the web preview), adding is not offered. */
export const canKeep = () => groupAddStorage.isProtected()

async function read(): Promise<KeptAdd[]> {
  return (await Promise.all((await groupAddStorage.keys()).map(async opId => parsed(await groupAddStorage.get(opId))))).flat()
}
async function write(add: KeptAdd): Promise<void> {
  await groupAddStorage.set(add.opId, textOf(add))
  if (await groupAddStorage.get(add.opId) !== textOf(add)) throw { code: 'storage_unavailable' }
}

// One after the other: two at once would each find room for itself, or bring back what the other took away.
let last: Promise<unknown> = Promise.resolve()
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const done = last.then(run)
  last = done.catch(() => {})
  return done
}

/** Those of this person, with those set aside. Throws when they can't be read: that is no word that there are none. */
export const keptAdds = (profileId: string): Promise<KeptAdd[]> => inTurn(async () => (await read()).filter(add => add.profileId === profileId))

/** Saved, and read back. Throws when it is not, and then nothing may be sent (`too_many`, `held`: there is one of that bot). */
export function keep(add: KeptAdd): Promise<void> {
  return inTurn(async () => {
    const others = (await read()).filter(one => one.profileId === add.profileId && one.nodeId === add.nodeId && !one.aside)
    if (others.some(one => one.groupId === add.groupId && one.mousseBotId === add.mousseBotId)) throw { code: 'held' }
    if (others.length >= MOST_KEPT) throw { code: 'too_many' }
    try {
      await write(add)
    } catch (reason) {
      // Nothing was sent for it, so nothing is lost with it.
      await remove(add.opId)
      throw reason
    }
  })
}

/** Sets one aside, if `still` so when its turn comes. Throws when that can't be saved: then it is not. */
export const setAside = (add: KeptAdd, still: () => boolean): Promise<boolean> => inTurn(async () => {
  if (!still()) return false
  await write({ ...add, aside: true })
  return true
})
/** Every one asked of this computer, whoever's it is: this phone's Full access there is over. */
export const setAllAside = (nodeId: string): Promise<void> => inTurn(async () => {
  // One that can't be saved so stays as it is, and holds up none of the others.
  for (const add of await read()) if (add.nodeId === nodeId && !add.aside) await write({ ...add, aside: true }).catch(() => {})
})
/** The computer knows it as this phone's after all: it waits for its end again. */
export const takeBack = (opId: string): Promise<void> => inTurn(async () => {
  for (const { aside, ...add } of await read()) if (add.opId === opId && aside) await write(add)
})

/** Only for one that ended, or was never sent. If it can't be removed, it is asked about again, and that does no harm. */
export const letGo = (opId: string): Promise<void> => inTurn(() => remove(opId))
async function remove(opId: string): Promise<void> {
  try { await groupAddStorage.remove(opId) } catch { /* Asked about again. */ }
}
