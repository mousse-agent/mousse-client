import { lazy, Suspense, useEffect, useState } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { BotFace, type BotFaceProps } from './BotFace'

/**
 * The bot page's big face, drawn live in 3D as on the desktop's About panel, while every other face keeps its baked
 * pictures. Its renderer code loads only here (`LiveBotFace.tsx`, a chunk of its own); until it has loaded, and
 * until the first live frame, the face shows its picture, so nothing flashes. The renderer itself draws only faces on
 * screen in a visible page (an IntersectionObserver and `visibilitychange`), at most 2x the pixel ratio and on 30 a
 * second ticks (15 when idle); while the app is in the background the face holds its picture and its canvas goes.
 * No WebGL, a failed compile or a lost context keep the picture; with reduced motion it draws one still frame, as the
 * desktop does.
 */
let liveModule: Promise<typeof import('./LiveBotFace')> | null = null
const loadLive = () => (liveModule ??= import('./LiveBotFace'))
const LiveBotFace = lazy(() => loadLive().then((module) => ({ default: module.LiveBotFace })))

export function BotPageFace(props: BotFaceProps) {
  const away = useAppAway()
  return (
    <Suspense fallback={<BotFace {...props} />}>
      <LiveBotFace {...props} hold={away || props.hold} />
    </Suspense>
  )
}

/** Frees the live face's WebGL context now, if it was ever loaded and no face shows: the bot page calls it when it closes. */
export function releasePageFace(): void {
  if (liveModule) void liveModule.then((module) => module.releaseLiveFaces(), () => undefined)
}

/** True while the app is in the background (Capacitor's pause, until resume) or its page is hidden. */
function useAppAway(): boolean {
  const [away, setAway] = useState(() => typeof document !== 'undefined' && document.visibilityState === 'hidden')
  useEffect(() => {
    const onVisibility = () => setAway(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', onVisibility)
    const handles = Capacitor.isNativePlatform()
      ? [CapacitorApp.addListener('pause', () => setAway(true)), CapacitorApp.addListener('resume', () => setAway(document.visibilityState === 'hidden'))]
      : []
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      for (const handle of handles) void handle.then((listener) => listener.remove())
    }
  }, [])
  return away
}
