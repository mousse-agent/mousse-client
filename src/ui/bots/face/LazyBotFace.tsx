import { lazy, Suspense } from 'react'
import { BotFace, type BotFaceProps } from './BotFace'
import { LIVE_FACES } from './liveFaces'

const LiveLazyBotFace = lazy(() => import('./LiveBotFace').then((module) => ({ default: module.LiveLazyBotFace })))

/**
 * A face for lists (the Bots row, Recent, a chat's messages) that never slows the screen it is on.
 * With baked faces (the default) it is the face's pictures, like any `BotFace`. With `LIVE_FACES` it
 * shows the face's picture at once, and starts the live face (`LiveLazyBotFace`, loaded with the
 * renderer in a chunk of its own) only when the renderer is ready and the face is near the screen.
 */
export function LazyBotFace(props: BotFaceProps) {
  return LIVE_FACES && !props.round ? <Suspense fallback={<BotFace {...props} />}><LiveLazyBotFace {...props} /></Suspense> : <BotFace {...props} />
}
