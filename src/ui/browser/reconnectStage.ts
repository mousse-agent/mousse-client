// A small, calm "Reconnecting…" over the page while its view stream is lost and comes back on its own (the picture on
// screen is from before). As `docs/connection.md` says: a blip under `RECONNECTING_HINT_MS` shows nothing, and after
// `QUIET_RECONNECT_MS` the chip gives way to the screen's own calm status. It goes as soon as a fresh picture shows.
import { useEffect, useState } from 'react'
import { QUIET_RECONNECT_MS, RECONNECTING_HINT_MS } from '../../connection/computerStore'

export const RECONNECTING_TEXT = 'Reconnecting…'

export function ReconnectChip({ lost }: { lost: boolean }) {
  const [stage, setStage] = useState<'quiet' | 'shown' | 'over'>('quiet')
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
  if (!lost || stage !== 'shown') return null
  return <span className="m-browser__reconnect" role="status">{RECONNECTING_TEXT}</span>
}
