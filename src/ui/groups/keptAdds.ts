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
}
/** At most this many with no end to them, for each person and computer. One more is not begun, and none is dropped. */
export const MOST_KEPT = 3

const FIELDS = ['opId', 'profileId', 'nodeId', 'groupId', 'memberId', 'mousseBotId'] as const
const textOf = (add: KeptAdd) => JSON.stringify(Object.fromEntries(FIELDS.map(key => [key, add[key]])))
/** One that can't be made out is not one. It stays where it is: nothing says that it ended. */
function parsed(text: string | null): KeptAdd[] {
  try {
    const value = JSON.parse(text ?? 'null') as Record<string, unknown> | null
    return value && FIELDS.every(key => typeof value[key] === 'string' && value[key]) ? [value as KeptAdd] : []
  } catch { return [] }
}

/** Whether this phone can keep one safely. Where it can't (the web preview), adding is not offered. */
export const canKeep = () => groupAddStorage.isProtected()

/** Those of this person. Throws when they can't be read: that is no word that there are none. */
export async function keptAdds(profileId: string): Promise<KeptAdd[]> {
  const all = await Promise.all((await groupAddStorage.keys()).map(async opId => parsed(await groupAddStorage.get(opId))))
  return all.flat().filter(add => add.profileId === profileId)
}

// One after the other: two at once would each find room for itself.
let last: Promise<unknown> = Promise.resolve()

/** Saved, and read back. Throws when it is not, and then nothing may be sent (`too_many`, `held`: there is one of that bot). */
export function keep(add: KeptAdd): Promise<void> {
  const saving = last.then(async () => {
    const others = (await keptAdds(add.profileId)).filter(one => one.nodeId === add.nodeId)
    if (others.some(one => one.groupId === add.groupId && one.mousseBotId === add.mousseBotId)) throw { code: 'held' }
    if (others.length >= MOST_KEPT) throw { code: 'too_many' }
    try {
      await groupAddStorage.set(add.opId, textOf(add))
      if (await groupAddStorage.get(add.opId) !== textOf(add)) throw { code: 'storage_unavailable' }
    } catch (reason) {
      // Nothing was sent for it, so nothing is lost with it.
      await letGo(add.opId)
      throw reason
    }
  })
  last = saving.catch(() => {})
  return saving
}

/** Only for one that ended, or was never sent. If it can't be removed, it is asked about again, and that does no harm. */
export async function letGo(opId: string): Promise<void> {
  try { await groupAddStorage.remove(opId) } catch { /* Asked about again. */ }
}
