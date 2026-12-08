import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from 'react'
import { BOT_COLOUR_HEX, botEyesOf, botKindOf } from '../look'
import { useMotionScale } from '../motion'
import { BotBoundary } from '../BotBoundary'
import { a11y, BakedBotFace, BakedLayers, normalizeFaceProps, PausedZ, type BotFaceProps } from './BotFace'
import { facePixelRatio, releaseSharedFaceRendererNow, sharedFaceRenderer, sharedFaceRendererStatus, stillFrameKey, subscribeSharedFaceRenderer, type FaceHandle, type FaceSpec } from './faceRenderer'
import { faceGuardWaiting, faceMode } from './faceGuard'
import { faceShot } from './faceShots'

// The live 3D face: the shared WebGL renderer (`faceRenderer.ts`) draws it into its own canvas. Its own module, so the
// renderer, its shader and its guard load only where a live face shows (the bot page's big face, `BotPageFace.tsx`;
// every face with `LIVE_FACES`), never with the app's main bundle.

/**
 * How a face shows right now:
 * - `live`: the WebGL renderer is compiling (in the background) or ready; the canvas is mounted and
 *   fades in on its first frame.
 * - `waiting`: the live face will come (the guard is saving its mark, or `hold`); the loader moves.
 * - `off`: no 3D faces on this phone (no WebGL, a failed or stalled renderer, or turned off in Settings).
 * Until the live face draws, the face shows its saved picture from an earlier visit, or its baked
 * picture. On failure or when off, it shows the saved picture if there is one, otherwise the baked one.
 */
type FaceShow = 'live' | 'waiting' | 'off'

function useFaceShow(hold: boolean | undefined): FaceShow {
  const status = useSyncExternalStore(subscribeSharedFaceRenderer, sharedFaceRendererStatus, () => 'unavailable' as const)
  const guardWaiting = useSyncExternalStore(subscribeSharedFaceRenderer, faceGuardWaiting, () => false)
  // Turned off in Settings: faces already live stop too, not only ones made from now on.
  const off = useSyncExternalStore(subscribeSharedFaceRenderer, faceMode, () => 'live' as const) === 'still'
  if (off) return 'off'
  if (status === 'pending' || status === 'ready') return hold ? 'waiting' : 'live'
  if (guardWaiting) return 'waiting'
  return 'off'
}

export function LiveBotFace(props: BotFaceProps) {
  const { look, state, size, view } = normalizeFaceProps(props)
  const show = useFaceShow(props.hold)
  const [broken, setBroken] = useState(false)
  const [drawn, setDrawn] = useState(false)
  const motionOff = useMotionScale() === 0
  const still = props.still === true || motionOff
  const ratio = facePixelRatio(typeof window === 'undefined' ? 1 : window.devicePixelRatio)
  // The renderer saves each face's still pose under this key (its look, pose, view, size and canvas side).
  const shot = faceShot(stillFrameKey({ look, state, view, size }, Math.max(1, Math.round(size * ratio))))
  const live = show === 'live' && !broken
  const off = show === 'off' || broken
  // A face that goes back to waiting (a lost context) shows its picture until it draws again.
  if (!live && drawn) setDrawn(false)
  if (off && !shot) return <BakedBotFace {...props} />
  return (
    <span
      className={`bot-face${props.className ? ` ${props.className}` : ''}`}
      style={{ width: size, height: size, ['--bot-face-colour' as string]: BOT_COLOUR_HEX[look.colour] } as CSSProperties}
      data-state={state}
      data-view={view}
      data-colour={look.colour}
      data-accessory={look.accessory}
      data-kind={botKindOf(look)}
      data-eyes={botEyesOf(look)}
      data-still={still ? 'true' : undefined}
      data-drawn={live && drawn ? 'true' : undefined}
      {...a11y(props.label)}
    >
      {!(live && drawn) && (shot
        ? <img className="bot-face-shot" src={shot} alt="" aria-hidden draggable={false} />
        : <BakedLayers look={look} state={state} view={view} size={size} onError={() => {}} />)}
      {live && (
        // A live face that throws (a lost context, a driver quirk) falls back to the picture or still face, never a blank app.
        <BotBoundary fallback={<OnBroken onBroken={() => setBroken(true)} />}>
          <BotFaceCanvas spec={{ look, state, size, view, still }} onDrawn={() => setDrawn(true)} onBroken={() => setBroken(true)} />
        </BotBoundary>
      )}
      {state === 'paused' && <PausedZ size={size} />}
    </span>
  )
}

function OnBroken({ onBroken }: { onBroken(): void }) {
  useLayoutEffect(onBroken, [onBroken])
  return null
}

/** The canvas the shared WebGL renderer draws this face into. */
function BotFaceCanvas({ spec, onDrawn, onBroken }: { spec: FaceSpec; onDrawn(): void; onBroken(): void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const handleRef = useRef<FaceHandle | null>(null)
  const specRef = useRef(spec)
  specRef.current = spec
  const onDrawnRef = useRef(onDrawn)
  onDrawnRef.current = onDrawn

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const handle = canvas
      ? sharedFaceRenderer()?.register(canvas, specRef.current, { onDrawn: () => onDrawnRef.current() }) ?? null
      : null
    if (!handle) {
      onBroken()
      return
    }
    handleRef.current = handle
    return () => {
      handle.dispose()
      handleRef.current = null
    }
    // Registered once per mount; changes go through update() below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const { look, state, size, view, still } = spec
  useLayoutEffect(() => {
    handleRef.current?.update(specRef.current)
  }, [look.colour, look.accessory, look.kind, look.eyes, state, size, view, still])

  return <canvas ref={canvasRef} className="bot-face-canvas" aria-hidden />
}

/** Lets the renderer's WebGL context (and Worker) go now if no face shows, instead of after `IDLE_RELEASE_MS`. */
export function releaseLiveFaces(): void {
  releaseSharedFaceRendererNow()
}

/**
 * A face for lists with `LIVE_FACES` (`LazyBotFace`): its picture at once, and the live face only when both are true:
 * - the face renderer is ready: it starts after the screen has painted, off the render path, so
 *   opening the Chats tab never waits for the WebGL shader to compile;
 * - the face is on screen or close to it.
 * A face that went live stays live while it is mounted.
 */
export function LiveLazyBotFace(props: BotFaceProps) {
  const ready = useRendererReady()
  const [ref, near] = useNearScreen<HTMLSpanElement>()
  const go = ready && near
  return (
    <span ref={ref} className={`bot-face-lazy${props.className ? ` ${props.className}` : ''}`} style={{ display: 'inline-flex', flex: 'none', width: props.size, height: props.size }}>
      <LiveBotFace {...props} className={undefined} hold={!go} />
    </span>
  )
}

// The renderer is warmed once per app run, when the browser is next idle after a lazy face mounts.
let warm = false
let warming = false
const warmListeners = new Set<() => void>()

function startWarming(): void {
  if (warm || warming) return
  warming = true
  const run = () => {
    warm = true
    warming = false
    // Making the renderer here (not during a render) starts the shader compile in the background.
    sharedFaceRendererStatus()
    for (const listener of [...warmListeners]) listener()
  }
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number }).requestIdleCallback
  // Two frames first, so the still faces are painted before any GPU work starts.
  requestAnimationFrame(() => requestAnimationFrame(() => (idle ? idle(run, { timeout: 600 }) : setTimeout(run, 120))))
}

function subscribeReady(listener: () => void): () => void {
  // Only once warm: subscribing holds the renderer open, which a still face should not do.
  let unsubscribe = warm ? subscribeSharedFaceRenderer(listener) : null
  const onWarm = () => {
    unsubscribe ??= subscribeSharedFaceRenderer(listener)
    listener()
  }
  if (!warm) warmListeners.add(onWarm)
  return () => {
    warmListeners.delete(onWarm)
    unsubscribe?.()
  }
}

function readyNow(): boolean {
  return warm && sharedFaceRendererStatus() === 'ready'
}

function useRendererReady(): boolean {
  useEffect(startWarming, [])
  return useSyncExternalStore(subscribeReady, readyNow, () => false)
}

/** True once the element is on screen or within a screen's height of it; it stays true after. */
function useNearScreen<T extends Element>(): [RefObject<T>, boolean] {
  const [near, setNear] = useState(false)
  const ref = useRef<T>(null)
  useEffect(() => {
    const node = ref.current
    if (near || !node) return
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true)
    }, { rootMargin: '100% 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [near])
  return [ref, near]
}

/** For tests: the next lazy face warms the renderer again. */
export function resetLazyFaces(): void {
  warm = false
  warming = false
}
