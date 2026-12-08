import { useEffect, useRef, useState } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { botEyesOf, botKindOf, type KnownBotLook } from '../look'
import { a11y, PausedZ, type BotFaceState } from './BotFace'
import { bakedFaceLayers, bakedFaceUrl, type BakedFace, type BakedFaceView } from './bakedFaces'
import { hop } from './facePoses'

/**
 * A bot face that moves without WebGL, as the desktop's performance mode (Settings → Labs → Performance, its
 * `HybridFace.tsx`) moves one: the body is a still picture and only the eyes move over it. Here the body, whiskers and
 * accessory are the face's baked pictures (`bakedFaces.ts`) and the eyes their own baked layer, moved with CSS
 * transforms and short Web Animations: they glance about and blink when idle, read across a line when working, stay wide
 * and hop twice when it needs you, dart side to side and shudder when stuck, sleep when paused, and hop when happy.
 *
 * Each move is one short transition started by a timer, so nothing runs between moves. The timers stop while the face
 * is off screen, the page is hidden or the app is in the background; with reduced motion the face is still (the
 * desktop draws the still pose then too). What it can't do without the 3D eyes' geometry: the eyes move as one picture,
 * so they don't turn round the head or narrow at its edges, and the mouse's nose and whiskers stay put.
 */
export interface MovingBotFaceProps {
  look: KnownBotLook
  state: BotFaceState
  size: number
  view: BakedFaceView
  label?: string
  className?: string
}

export function MovingBotFace({ look, state, size, view, label, className }: MovingBotFaceProps) {
  const root = useRef<HTMLSpanElement>(null)
  const stage = useRef<HTMLSpanElement>(null)
  const eyes = useRef<HTMLSpanElement>(null)
  const blink = useRef<HTMLSpanElement>(null)
  const layers = bakedFaceLayers(look, state, view, size)
  const eyeLayer = layers.find((face) => face.layer.layer === 'eyes')
  const eyeUrl = eyeLayer ? bakedFaceUrl(eyeLayer) : undefined
  const seen = useOnScreen(root)
  const origin = useEyeLine(eyeUrl)

  useEffect(() => {
    if (!seen) return
    return direct(state, size, view, stage, eyes, blink)
  }, [seen, state, size, view])

  return (
    <span
      ref={root}
      className={`bot-face bot-face-moving${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size }}
      data-state={state}
      data-view={view}
      data-colour={look.colour}
      data-accessory={look.accessory}
      data-kind={botKindOf(look)}
      data-eyes={botEyesOf(look)}
      data-moving={seen ? 'true' : undefined}
      {...a11y(label)}
    >
      <span className="bot-face-layers bot-face-stage" ref={stage} aria-hidden>
        {layers.map((face) => face === eyeLayer
          ? (
            <span key="eyes" className="bot-face-eyes" ref={eyes}>
              <span className="bot-face-blink" ref={blink} style={{ transformOrigin: `${(origin.x * 100).toFixed(1)}% ${(origin.y * 100).toFixed(1)}%` }}>
                <LayerPicture face={face} />
              </span>
            </span>
          )
          : <LayerPicture key={face.layer.layer} face={face} />)}
      </span>
      {state === 'paused' && <PausedZ size={size} />}
    </span>
  )
}

function LayerPicture({ face }: { face: BakedFace }) {
  return <img className="bot-face-layer" src={bakedFaceUrl(face)} alt="" draggable={false} decoding="async" />
}

/** Where the eyes are, as shares of the picture: the middle of its drawn pixels, so a blink closes them in place. */
export interface EyeLine { x: number; y: number }
const DEFAULT_EYE_LINE: EyeLine = { x: 0.5, y: 0.45 }
const eyeLines = new Map<string, EyeLine>()

/** Reads (once per picture) the middle of the eyes layer's drawn pixels; the default until it is read, or where it can't be. */
function useEyeLine(url: string | undefined): EyeLine {
  const [line, setLine] = useState<EyeLine>(() => (url && eyeLines.get(url)) || DEFAULT_EYE_LINE)
  useEffect(() => {
    if (!url) return
    const known = eyeLines.get(url)
    if (known) { setLine(known); return }
    let live = true
    void measureEyeLine(url).then((measured) => {
      if (!measured) return
      eyeLines.set(url, measured)
      if (live) setLine(measured)
    })
    return () => { live = false }
  }, [url])
  return line
}

/** The middle of a picture's opaque pixels, drawn small; undefined where the picture or a 2D canvas can't be had. */
export async function measureEyeLine(url: string): Promise<EyeLine | undefined> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') return undefined
  try {
    const image = new Image()
    image.decoding = 'async'
    image.src = url
    await image.decode()
    const side = 48
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = side
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return undefined
    context.drawImage(image, 0, 0, side, side)
    const { data } = context.getImageData(0, 0, side, side)
    return eyeLineOf(data, side)
  } catch {
    return undefined
  }
}

/** The middle of the pixels more than faintly drawn in an RGBA square of `side`; undefined when none are. */
export function eyeLineOf(data: ArrayLike<number>, side: number): EyeLine | undefined {
  let top = side
  let bottom = -1
  let left = side
  let right = -1
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      if (data[(y * side + x) * 4 + 3]! < 48) continue
      if (y < top) top = y
      if (y > bottom) bottom = y
      if (x < left) left = x
      if (x > right) right = x
    }
  }
  if (bottom < 0) return undefined
  return { x: (left + right + 1) / 2 / side, y: (top + bottom + 1) / 2 / side }
}

/**
 * True while the face can be seen: on screen (an IntersectionObserver), in a visible page, and the app in the
 * foreground (Capacitor's pause and resume). Its moves stop otherwise.
 */
function useOnScreen(root: { current: HTMLElement | null }): boolean {
  const [onScreen, setOnScreen] = useState(true)
  const [shown, setShown] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  useEffect(() => {
    const element = root.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) setOnScreen(entry.isIntersecting)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [root])
  useEffect(() => {
    const onVisibility = () => setShown(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onVisibility)
    const handles = Capacitor.isNativePlatform()
      ? [CapacitorApp.addListener('pause', () => setShown(false)), CapacitorApp.addListener('resume', () => setShown(document.visibilityState !== 'hidden'))]
      : []
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      for (const handle of handles) void handle.then((listener) => listener.remove())
    }
  }, [])
  return onScreen && shown
}

type Ref = { current: HTMLElement | null }

/** How far the eyes go per unit of look, as shares of the face: across, and up or down. A full view's head is smaller. */
const LOOK_REACH: Record<BakedFaceView, { x: number; y: number }> = { head: { x: 0.07, y: 0.06 }, full: { x: 0.04, y: 0.035 } }
/** The body's world unit, as a share of the face, for hops (the desktop's `EyeGeometry.unit`). */
const BODY_UNIT: Record<BakedFaceView, number> = { head: 0.3, full: 0.2 }

/**
 * Plays a state's moves until the state changes or the face goes out of sight, as the desktop's `HybridFace.direct`
 * does: each is one short transition or animation started by a timer. Returns the stop function.
 */
export function direct(state: BotFaceState, size: number, view: BakedFaceView, stage: Ref, eyes: Ref, lids: Ref, random: () => number = Math.random): () => void {
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let stopped = false
  const later = (ms: number, run: () => void): void => {
    const id = setTimeout(() => {
      timers.delete(id)
      if (!stopped) run()
    }, ms)
    timers.add(id)
  }
  const between = (a: number, b: number): number => a + random() * (b - a)
  const play = (element: HTMLElement | null, frames: Keyframe[], duration: number): void => {
    if (!element || typeof element.animate !== 'function') return
    element.animate(frames, { duration, easing: 'linear' })
  }
  const reach = LOOK_REACH[view]
  /** The eyes look (x, y) in units of look (x right, y up), easing there over `ms`. */
  const glance = (x: number, y: number, ms: number): void => {
    const element = eyes.current
    if (!element) return
    element.style.transition = `transform ${ms}ms cubic-bezier(0.3, 0.7, 0.3, 1)`
    element.style.transform = x === 0 && y === 0 ? 'none' : `translate(${(x * reach.x * size).toFixed(2)}px, ${(-y * reach.y * size).toFixed(2)}px)`
  }
  const blink = (): void => play(lids.current, [{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.06)', offset: 0.45 }, { transform: 'scaleY(1)' }], 170)
  const blinking = (): void =>
    later(between(2200, 5000), () => {
      blink()
      if (random() < 0.2) later(260, blink)
      blinking()
    })
  /** One hop of the whole face: a crouch, a flight and a landing squash, `height` body units high. */
  const jump = (height: number, seconds: number, sway = 0): void => {
    const steps = 13
    const px = height * BODY_UNIT[view] * size
    const frames = Array.from({ length: steps + 1 }, (_, index) => {
      const [h, squash] = hop((index / steps) * 1.3)
      const turn = sway * Math.sin((2 * Math.PI * index) / steps)
      return { transform: `translateY(${(-h * px).toFixed(2)}px) rotate(${turn.toFixed(2)}deg) scaleY(${squash.toFixed(3)})`, offset: index / steps }
    })
    play(stage.current, frames, seconds * 1300)
  }

  if (state === 'idle') {
    glance(0, 0, 240)
    const wander = (): void =>
      later(between(1600, 3600), () => {
        glance(random() < 0.3 ? 0 : between(-0.7, 0.7), between(-0.1, 0.12), 260)
        wander()
      })
    wander()
    blinking()
  } else if (state === 'working') {
    // Reading: five short glances across, then back to the start of the line.
    let step = 0
    const read = (): void => {
      glance(-0.55 + (1.1 * step) / 4, -0.045, step === 0 ? 180 : 110)
      step = (step + 1) % 5
      later(step === 0 ? 420 : 340, read)
    }
    read()
    blinking()
  } else if (state === 'needs_you') {
    glance(0, 0.02, 240)
    const call = (): void => {
      jump(0.32, 0.42)
      later(600, () => jump(0.32, 0.42))
      later(3000, call)
    }
    later(200, call)
    blinking()
  } else if (state === 'stuck') {
    let way = 1
    const dart = (): void => {
      glance(0.3 * way, 0, 300)
      way = -way
      later(between(3400, 4400), dart)
    }
    dart()
    const shudder = (): void =>
      later(4500, () => {
        play(stage.current, [0, 2, -2, 1.6, -1.6, 1, -1, 0].map((turn) => ({ transform: `rotate(${turn}deg)` })), 450)
        shudder()
      })
    shudder()
    blinking()
  } else if (state === 'paused') {
    glance(0, -0.03, 300)
  } else {
    // Happy: eyes shut into arcs (its picture), and a little hop with a sway.
    glance(0, 0, 200)
    const cheer = (): void => {
      jump(0.2, 0.4, 4)
      later(1500, cheer)
    }
    cheer()
  }

  return () => {
    stopped = true
    // A move under way runs out; only its follow-ups are dropped, so a state change never snaps the face.
    for (const id of timers) clearTimeout(id)
  }
}
