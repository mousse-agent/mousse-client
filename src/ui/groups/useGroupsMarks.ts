import { useEffect, useRef, useState } from 'react'
import type { ComputerView } from '../../connection/computerStore'
import type { MousseConnection } from '../../connection/types'
import { lookForGroups } from './native'

/** The mark last heard from each computer on each link, while the app runs: a screen that comes back has not heard it anew. */
const heard = new WeakMap<MousseConnection, Map<string, string>>()

/**
 * Looks for the account's Groups when one of its computers says that they changed (`ComputerLists.groups`), also while
 * this phone was away. The mark names no Group and gives no access: Plus still says which Groups there are. Only a
 * computer in the device list of the account signed in to now (`link`: its Plus URL and account) is heard. While that
 * list is read again nobody is; a mark that moved meanwhile is heard once it is known.
 */
export function useGroupsMarks(connection: MousseConnection, views: ReadonlyMap<string, ComputerView>, link: string | undefined) {
  const { accounts } = connection
  const [known, setKnown] = useState<{ link: string; computers: ReadonlySet<string> }>()
  // The list that counts, set at once: lists can come in before the screen next draws.
  const valid = useRef<typeof known>()
  useEffect(() => {
    valid.current = undefined
    setKnown(undefined)
    if (link === undefined || !accounts) return
    let latest = 0
    const read = () => {
      const now = ++latest
      valid.current = undefined
      setKnown(undefined)
      void accounts.devices().then((devices) => {
        if (now !== latest) return
        valid.current = { link, computers: new Set(devices.filter((device) => device.kind === 'computer').map((device) => device.identity.toLowerCase())) }
        setKnown(valid.current)
      }, () => {})
    }
    read()
    const stop = accounts.onChange(read)
    return () => { latest = -1; valid.current = undefined; stop() }
  }, [accounts, link])

  useEffect(() => {
    if (!known || known !== valid.current || known.link !== link) return
    const marks = heard.get(connection) ?? new Map<string, string>()
    heard.set(connection, marks)
    let moved = false
    for (const { nodeId, link: connected, listsState, lists } of views.values()) {
      const computer = nodeId.toLowerCase()
      // Saved lists tell nothing new: they only say what was heard before.
      if (connected !== 'open' || listsState !== 'live' || !lists?.groups || !known.computers.has(computer)) continue
      const key = JSON.stringify([link, computer])
      if (marks.get(key) === lists.groups) continue
      marks.set(key, lists.groups)
      moved = true
    }
    if (moved) lookForGroups()
  }, [connection, known, link, views])
}
