// What the engine tells the person once: a computer that removed this phone or left the Mousse ID, and what an update
// asks of them. The engine keeps each until it was on screen, so one that comes while the app is away shows at the next
// return.
import { useEffect } from 'react'
import type { EngineNotice } from '../../net/engine/contract'
import { showToast } from '../toast/toastStore'

export interface NoticeSource {
  engineNotices(): readonly EngineNotice[]
  noticeSeen(id: string): void
  onPeerStatesChange(listener: () => void): () => void
}

/** Longer than other toasts: nothing else says it again. */
const NOTICE_MS = 12_000

export function EngineNotices({ source }: { source: NoticeSource }) {
  useEffect(() => {
    const shown = new Set<string>()
    const show = () => {
      if (document.visibilityState === 'hidden') return
      for (const { id, text } of source.engineNotices()) {
        if (shown.has(id)) continue
        shown.add(id)
        showToast({ key: `engine-notice-${id}`, message: text, durationMs: NOTICE_MS })
        source.noticeSeen(id)
      }
    }
    show()
    document.addEventListener('visibilitychange', show)
    const off = source.onPeerStatesChange(show)
    return () => {
      document.removeEventListener('visibilitychange', show)
      off()
    }
  }, [source])
  return null
}
