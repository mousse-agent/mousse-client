// Whether the page's view stream is coming back on its own (the picture on screen is from before), for the address's
// status dot: amber and pulsing while it reconnects. As `docs/connection.md` says: a blip under `RECONNECTING_HINT_MS`
// shows nothing, and after `QUIET_RECONNECT_MS` the dot gives way to the screen's own calm status. It ends as soon as a
// fresh picture shows.
import { useEffect, useState } from 'react'
import { QUIET_RECONNECT_MS, RECONNECTING_HINT_MS } from '../../connection/computerStore'

export const RECONNECTING_TEXT = 'Reconnecting…'

/** Where a lost view stream is: `quiet` (not lost, or a blip so far), `shown` (reconnecting), `over` (past the window). */
export type ReconnectStage = 'quiet' | 'shown' | 'over'

export function useReconnectStage(lost: boolean): ReconnectStage {
  const [stage, setStage] = useState<ReconnectStage>('quiet')
  useEffect(() => {
    setStage('quiet')
    if (!lost) return undefined
    const show = window.setTimeout(() => setStage('shown'), RECONNECTING_HINT_MS)
    const over = window.setTimeout(() => setStage('over'), QUIET_RECONNECT_MS)
    return () => {
      window.clearTimeout(show)
      window.clearTimeout(over)
    }
  }, [lost])
  return lost ? stage : 'quiet'
}
