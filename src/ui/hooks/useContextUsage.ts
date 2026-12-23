import { useEffect, useState } from 'react'
import type { ComputerSession, ContextUsage } from '../../connection/types'

const USAGE_POLL_MS = 5_000

/**
 * The context a thread has in use, read only while something shows it (`enabled`): when it opens, when its model
 * changes (`choiceKey`), and regularly while a turn runs (`active`), as the desktop polls its context ring.
 */
export function useContextUsage(session: ComputerSession, threadId: string, enabled: boolean, active: boolean, choiceKey?: string): ContextUsage | undefined {
  const [usage, setUsage] = useState<ContextUsage>()
  useEffect(() => setUsage(undefined), [session, threadId])
  useEffect(() => {
    if (!enabled) return undefined
    let live = true
    const read = () => {
      session.contextUsage(threadId).then((value) => {
        if (!live || !value) return
        // A read that finds the same usage changes nothing, so the thread does not render again while a turn runs.
        setUsage((current) => current && JSON.stringify(current) === JSON.stringify(value) ? current : value)
      }, () => undefined)
    }
    read()
    const timer = active ? setInterval(read, USAGE_POLL_MS) : undefined
    return () => {
      live = false
      if (timer) clearInterval(timer)
    }
  }, [session, threadId, enabled, active, choiceKey])
  return usage
}
