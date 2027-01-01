import { useEffect, useMemo, useRef, useState } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { botEyesOf, botKindOf, type KnownBotLook } from '../look'
import { a11y, PausedZ, type BotFaceState } from './BotFace'
import { bakedFaceLayers, bakedFaceUrl, type BakedFace, type BakedFaceView } from './bakedFaces'
import { movingFaceGeometry, type MovingFaceGeometry } from './faceGeometry'
import { hop, wholeHeadPlace } from './facePoses'

/**
 * A bot face that moves without WebGL, as the desktop's performance mode (Settings → Labs → Performance, its
 * `HybridFace.tsx`) moves one: the body and accessory are still pictures while the eyes—and on a mouse, its nose
 * and whiskers—turn round the head together in two halves using CSS transforms and short Web Animations. They glance
 * about and blink when idle, read across a line when working, stay wide and hop twice when it needs you, dart side to
 * side and shudder when stuck, sleep when paused, and hop when happy.
 *
 * Each move is one short transition started by a timer, so nothing runs between moves. The timers stop while the face
 * is off screen, the page is hidden or the app is in the background; with reduced motion the face is still.
 */
export interface MovingBotFaceProps {
  look: KnownBotLook
  state: BotFaceState
  size: number
  view: BakedFaceView
  /** The head drawn from the `full` pictures, cut by what frames it alone (`BotFaceProps.whole`). */
  whole?: boolean
  label?: string
  className?: string
}

export function MovingBotFace({ look, state, size, view, whole, label, className }: MovingBotFaceProps) {
  const root = useRef<HTMLSpanElement>(null)
  const stage = useRef<HTMLSpanElement>(null)
  const eyes = useRef<(HTMLSpanElement | null)[]>([null, null])
  const blinks = useRef<(HTMLSpanElement | null)[]>([null, null])
  const features = useRef<HTMLSpanElement>(null)
  const halves = useRef<(HTMLSpanElement | null)[]>([null, null])
  // The pictures drawn, and their side: with `whole` larger than the face, lying over it.
  const place = whole ? wholeHeadPlace(look, state, size) : undefined
  const shown = place ? 'full' : view
  const side = place?.size ?? size
  const layers = bakedFaceLayers(look, state, shown, size)
  const eyeLayer = layers.find((face) => face.layer.layer === 'eyes')
  const noseLayer = layers.find((face) => face.layer.layer === 'nose')
  const whiskerLayer = layers.find((face) => face.layer.layer === 'whiskers')
  const featureLayers = [noseLayer, whiskerLayer].filter((face): face is BakedFace => face !== undefined)
  const seen = useOnScreen(root)
  const geometry = useMemo(
    () => movingFaceGeometry(look, state, shown, side),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [look.colour, look.accessory, look.kind, look.eyes, state, shown, side],
  )
  const live = useRef(geometry)
  live.current = geometry

  useEffect(() => {
    if (!seen) return
    return direct(state, () => live.current, stage, eyes, blinks, halves, Math.random, features)
  }, [seen, state, side, shown, look.accessory, look.kind, look.eyes])

  // It hops and leans from the same point of the face as one without `whole` (`.bot-face-stage`).
  const stageAt = place && { left: place.left, top: place.top, width: side, height: side, transformOrigin: `${size * 0.5 - place.left}px ${size * 0.92 - place.top}px` }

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
      <span className="bot-face-window" aria-hidden>
        <span className="bot-face-layers bot-face-stage" ref={stage} style={stageAt} aria-hidden>
          {layers.map((face) => {
            if (face === eyeLayer) {
              return (
                <span key="eyes" className="bot-face-eyes">
                  {([0, 1] as const).map((index) => {
                    const place = geometry.eyes[index]
                    const origin = `${place.x.toFixed(2)}px ${place.y.toFixed(2)}px`
                    return (
                      <span
                        key={index}
                        className="bot-face-eye"
                        ref={(element) => { eyes.current[index] = element }}
                        style={{
                          transformOrigin: origin,
                          clipPath: index === 0 ? `inset(0 ${(side - geometry.seam).toFixed(2)}px 0 0)` : `inset(0 0 0 ${geometry.seam.toFixed(2)}px)`,
                        }}
                      >
                        <span className="bot-face-blink" ref={(element) => { blinks.current[index] = element }} style={{ transformOrigin: origin }}>
                          <LayerPicture face={face} />
                        </span>
                      </span>
                    )
                  })}
                </span>
              )
            }
            if (face === noseLayer) {
              return (
                <span key="features" className="bot-face-features" ref={features}>
                  {([0, 1] as const).map((half) => (
                    <span
                      key={half}
                      className="bot-face-half"
                      ref={(element) => { halves.current[half] = element }}
                      style={{
                        clipPath: half === 0 ? `inset(0 ${(side - geometry.seam - 0.5).toFixed(2)}px 0 0)` : `inset(0 0 0 ${(geometry.seam - 0.5).toFixed(2)}px)`,
                      }}
                    >
                      {featureLayers.map((feature) => <LayerPicture key={feature.layer.layer} face={feature} />)}
                    </span>
                  ))}
                </span>
              )
            }
            if (face === whiskerLayer) return null
            return <LayerPicture key={face.layer.layer} face={face} />
          })}
        </span>
      </span>
      {state === 'paused' && <PausedZ size={size} />}
    </span>
  )
}

function LayerPicture({ face }: { face: BakedFace }) {
  return <img className="bot-face-layer" src={bakedFaceUrl(face)} alt="" draggable={false} decoding="async" />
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
type Elements = { current: (HTMLElement | null)[] }

/**
 * Plays a state's moves until the state changes or the face goes out of sight, as the desktop's `HybridFace.direct`
 * does: each is one short transition or animation started by a timer. Returns the stop function.
 */
export function direct(
  state: BotFaceState,
  geometry: () => MovingFaceGeometry,
  stage: Ref,
  eyes: Elements,
  lids: Elements,
  halves: Elements,
  random: () => number = Math.random,
  features?: Ref,
): () => void {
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
  /** Turns the eyes and, on a mouse, the nose and whiskers together over `ms`, with a subtle head lean. */
  const glance = (x: number, y: number, ms: number, lean = 0): void => {
    const g = geometry()
    const transition = `transform ${ms}ms cubic-bezier(0.3, 0.7, 0.3, 1)`
    eyes.current.forEach((element, index) => {
      if (!element) return
      element.style.transition = transition
      element.style.transform = g.eye(index as 0 | 1, x, y)
    })
    const moves = g.features(x, y)
    halves.current.forEach((element, index) => {
      if (!element) return
      element.style.transition = transition
      element.style.transform = moves[index]!
    })
    if (stage.current) {
      stage.current.style.transition = `transform ${Math.round(ms * 1.4)}ms cubic-bezier(0.3, 0.7, 0.3, 1)`
      stage.current.style.transform = lean === 0 ? 'none' : `rotate(${lean.toFixed(2)}deg)`
    }
  }
  const breath = (scale: number, duration: number): void =>
    play(
      stage.current,
      [
        { transform: 'scale(1, 1)' },
        { transform: `scale(${(1 - scale * 0.45).toFixed(3)}, ${(1 + scale).toFixed(3)})`, offset: 0.5 },
        { transform: 'scale(1, 1)' },
      ],
      duration,
    )
  /** Quick mouse nose-and-whisker sniff/twitch, layered on top of the current glance turn. */
  const sniff = (): void =>
    play(
      features?.current ?? null,
      [
        { transform: 'translateY(0) scaleY(1)' },
        { transform: 'translateY(-1.2px) scaleY(0.95)', offset: 0.25 },
        { transform: 'translateY(0.4px) scaleY(1.03)', offset: 0.5 },
        { transform: 'translateY(-0.9px) scaleY(0.97)', offset: 0.75 },
        { transform: 'translateY(0) scaleY(1)' },
      ],
      280,
    )
  /** Playful little wiggle or curious perk of the whole face. */
  const wiggle = (): void =>
    play(
      stage.current,
      [
        { transform: 'rotate(0deg) translateY(0)' },
        { transform: 'rotate(-3.5deg) translateY(-1.5px)', offset: 0.25 },
        { transform: 'rotate(3.5deg) translateY(-1px)', offset: 0.55 },
        { transform: 'rotate(-1.5deg) translateY(0)', offset: 0.8 },
        { transform: 'rotate(0deg) translateY(0)' },
      ],
      520,
    )
  /** Subtle nod (used when returning to the start of a reading line or thinking). */
  const nod = (double = false): void =>
    play(
      stage.current,
      double
        ? [
            { transform: 'translateY(0) scaleY(1)' },
            { transform: 'translateY(1.3px) scaleY(0.97)', offset: 0.22 },
            { transform: 'translateY(0) scaleY(1)', offset: 0.48 },
            { transform: 'translateY(1.1px) scaleY(0.98)', offset: 0.74 },
            { transform: 'translateY(0) scaleY(1)' },
          ]
        : [
            { transform: 'translateY(0) scaleY(1)' },
            { transform: 'translateY(1.4px) scaleY(0.97)', offset: 0.4 },
            { transform: 'translateY(0) scaleY(1)' },
          ],
      double ? 380 : 260,
    )
  /** Gentle upward stretch with a soft settle, like a mouse stretching. */
  const stretch = (): void =>
    play(
      stage.current,
      [
        { transform: 'translateY(0) scale(1, 1)' },
        { transform: 'translateY(-1.8px) scale(0.96, 1.06)', offset: 0.45 },
        { transform: 'translateY(0.5px) scale(1.03, 0.97)', offset: 0.78 },
        { transform: 'translateY(0) scale(1, 1)' },
      ],
      760,
    )
  /** Subtle attentive perk (much gentler than a hop). */
  const perk = (): void =>
    play(
      stage.current,
      [
        { transform: 'translateY(0) scale(1, 1)' },
        { transform: 'translateY(-2.2px) scale(0.98, 1.03)', offset: 0.4 },
        { transform: 'translateY(0) scale(1, 1)' },
      ],
      340,
    )
  /** Single-eye wink on side 0 (left) or 1 (right). */
  const wink = (side: 0 | 1): void => {
    play(lids.current[side] ?? null, [{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.06)', offset: 0.45 }, { transform: 'scaleY(1)' }], 240)
  }
  const blink = (duration = 170): void => {
    for (const element of lids.current) {
      play(element, [{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.06)', offset: 0.45 }, { transform: 'scaleY(1)' }], duration)
    }
  }
  const blinking = (): void =>
    later(between(2200, 5000), () => {
      const slow = random() < 0.18
      blink(slow ? 270 : 170)
      if (!slow && random() < 0.22) later(260, () => blink(160))
      blinking()
    })
  /** One hop of the whole face: a crouch, a flight and a landing squash, `height` body units high. */
  const jump = (height: number, seconds: number, sway = 0): void => {
    const steps = 13
    const px = height * geometry().unit
    const frames = Array.from({ length: steps + 1 }, (_, index) => {
      const [h, squash] = hop((index / steps) * 1.3)
      const turn = sway * Math.sin((2 * Math.PI * index) / steps)
      return { transform: `translateY(${(-h * px).toFixed(2)}px) rotate(${turn.toFixed(2)}deg) scaleY(${squash.toFixed(3)})`, offset: index / steps }
    })
    play(stage.current, frames, seconds * 1300)
  }

  if (state === 'idle') {
    glance(0, 0, 240, 0)
    const wander = (): void =>
      later(between(1400, 3200), () => {
        const x = random() < 0.25 ? 0 : between(-0.75, 0.75)
        const y = between(-0.12, 0.14)
        // Occasional curious head tilt when looking off to the side.
        const curious = Math.abs(x) > 0.35 && random() < 0.3
        glance(x, y, 260, x * (curious ? 5.5 : 2.8))
        wander()
      })
    wander()
    const breathe = (): void =>
      later(between(3200, 5200), () => {
        breath(0.024, 1100)
        breathe()
      })
    breathe()
    const idleExtras = (): void =>
      later(between(4200, 8200), () => {
        const pick = random()
        if (pick < 0.32) {
          sniff()
        } else if (pick < 0.56) {
          wiggle()
        } else if (pick < 0.76) {
          stretch()
        } else if (pick < 0.9) {
          const side: 0 | 1 = random() < 0.5 ? 0 : 1
          glance(side === 0 ? -0.25 : 0.25, 0.04, 180, side === 0 ? -4 : 4)
          later(120, () => wink(side))
        } else {
          // Quick curious double-take: left, right, then back to centre.
          const dir = random() < 0.5 ? 1 : -1
          glance(0.65 * dir, 0.04, 170, 4 * dir)
          later(360, () => glance(-0.65 * dir, 0.04, 190, -4 * dir))
          later(760, () => glance(0, 0, 240, 0))
        }
        idleExtras()
      })
    idleExtras()
    blinking()
  } else if (state === 'working') {
    // Reading: five short glances across with a subtle head follow, and occasional nods when starting a new line.
    let step = 0
    const read = (): void => {
      const x = -0.55 + (1.1 * step) / 4
      glance(x, -0.045, step === 0 ? 180 : 110, x * 2.2)
      if (step === 0 && random() < 0.5) nod(random() < 0.45)
      step = (step + 1) % 5
      later(step === 0 ? 420 : 340, read)
    }
    read()
    blinking()
  } else if (state === 'needs_you') {
    // One friendly hop to get attention, then attentive glances, tilts, perks, sniffs and winks without looping jumps.
    glance(0, 0.02, 240, 0)
    later(200, () => jump(0.24, 0.42))
    const attend = (): void =>
      later(between(2000, 3600), () => {
        const x = random() < 0.35 ? 0 : between(-0.45, 0.45)
        glance(x, 0.04, 240, x * 4)
        const extra = random()
        if (extra < 0.3) later(260, sniff)
        else if (extra < 0.5) later(260, perk)
        else if (extra < 0.62) later(220, () => wink(x < 0 ? 0 : 1))
        attend()
      })
    later(900, attend)
    blinking()
  } else if (state === 'stuck') {
    let way = 1
    const dart = (): void => {
      glance(0.3 * way, 0, 300, way * 2.2)
      way = -way
      later(between(3400, 4400), dart)
    }
    dart()
    const shudder = (): void =>
      later(4500, () => {
        if (random() < 0.65) {
          play(stage.current, [0, 2, -2, 1.6, -1.6, 1, -1, 0].map((turn) => ({ transform: `rotate(${turn}deg)` })), 450)
        } else {
          breath(-0.03, 900)
        }
        shudder()
      })
    shudder()
    blinking()
  } else if (state === 'paused') {
    glance(0, -0.03, 300, 0)
    const sleepBreath = (): void =>
      later(3800, () => {
        breath(0.035, 2200)
        sleepBreath()
      })
    sleepBreath()
  } else {
    // Happy: eyes shut into arcs (its picture), a cheerful hop with a sway, then a happy wiggle and sniff.
    glance(0, 0, 200, 0)
    jump(0.2, 0.4, 4)
    later(650, wiggle)
    later(1250, sniff)
  }

  return () => {
    stopped = true
    // A move under way runs out; only its follow-ups are dropped, so a state change never snaps the face.
    for (const id of timers) clearTimeout(id)
  }
}
