import { lazy, Suspense, useId, useState, type CSSProperties } from 'react'
import type { BotState } from '../../../connection/bots'
import { BOT_ACCESSORY_HEX, BOT_ACCESSORY_LABELS, BOT_COLOUR_HEX, botEyesOf, botKindOf, normalizeBotLook, type BotLook, type KnownBotLook } from '../look'
import { useMotionScale } from '../motion'
import { hexToRgb, mousseEyesWhite, wholeHeadPlace } from './facePoses'
import { bakedFaceLayers, bakedFaceUrl, type BakedFaceView } from './bakedFaces'
import { LIVE_FACES } from './liveFaces'
import { MovingBotFace } from './MovingBotFace'
import './face.css'

// The live face (with `LIVE_FACES`) loads with the renderer in a chunk of its own, never with the main bundle.
const LiveBotFace = lazy(() => import('./LiveBotFace').then((module) => ({ default: module.LiveBotFace })))

/**
 * A bot's face (Bot Phase 1 §5.12, bot-ui §4.3): its clay mouse or Mousse, whose pose shows the state.
 * `happy` is the renderer-only "done" moment. `head` shows the head (lists, header, messages: 22 to
 * 60 px); `full` the whole mouse (About, the empty page: 84 to 112 px). Faces show as baked pictures
 * (`bakedFaces.ts`) unless `LIVE_FACES` turns the live 3D renderer back on; then `still` draws the
 * pose without motion, and reduced motion does the same.
 */
export type BotFaceState = BotState | 'happy'

export interface BotFaceProps {
  look: BotLook
  state: BotFaceState
  /** CSS pixels, square. */
  size: number
  view: 'head' | 'full'
  still?: boolean
  /** Accessible name; without it the face is decorative. */
  label?: string
  className?: string
  /** Show only the picture for now: the live face is not to start yet (lists wait until it is near the screen). */
  hold?: boolean
  /**
   * With the baked pictures, the eyes move over them, as the desktop's performance mode moves them (`MovingBotFace`):
   * for the faces big enough for it (the chat's header and empty page, the bot page's bar). Others stay pictures.
   */
  moving?: boolean
  /**
   * The head stands in a circle tinted with the bot's colour (the Bots list). The `head` pictures end at a square that a
   * tilted head's ear crosses, so these are the `full` ones, placed by `face.css` so the ears fit and only the circle cuts
   * the body.
   * Always the pictures, also with `LIVE_FACES`.
   */
  round?: boolean
  /**
   * The head as a `head` face shows it, drawn from the `full` pictures: nothing ends at a square, so a tilted head's ear
   * is whole. What frames it (the glass in the chat's header) cuts the body, with a clip on `.bot-face-window`.
   * For the baked pictures; the live face does not know it.
   */
  whole?: boolean
}

export const BOT_FACE_STATES: readonly BotFaceState[] = ['idle', 'working', 'needs_you', 'stuck', 'paused', 'happy']
const DEFAULT_SIZE = 40
const MIN_SIZE = 16
const MAX_SIZE = 256

export interface NormalizedFaceProps {
  look: KnownBotLook
  state: BotFaceState
  size: number
  view: 'head' | 'full'
}

/** The face this build draws: unknown looks and states read as the defaults, sizes are whole pixels in range. */
export function normalizeFaceProps(props: Pick<BotFaceProps, 'look' | 'state' | 'size' | 'view'>): NormalizedFaceProps {
  const size = Number.isFinite(props.size) && props.size > 0 ? Math.round(Math.min(MAX_SIZE, Math.max(MIN_SIZE, props.size))) : DEFAULT_SIZE
  return {
    look: normalizeBotLook(props.look),
    state: BOT_FACE_STATES.includes(props.state) ? props.state : 'idle',
    size,
    view: props.view === 'full' ? 'full' : 'head'
  }
}

export function a11y(label: string | undefined) {
  return label ? ({ role: 'img', 'aria-label': label } as const) : ({ 'aria-hidden': true } as const)
}

export function BotFace(props: BotFaceProps) {
  if (LIVE_FACES && !props.round) return <Suspense fallback={<BakedBotFace {...props} />}><LiveBotFace {...props} /></Suspense>
  return props.moving ? <MaybeMovingFace {...props} /> : <BakedBotFace {...props} />
}

/** A `moving` face: its eyes move over its pictures (`MovingBotFace`), unless it is `still` or motion is reduced. */
function MaybeMovingFace(props: BotFaceProps) {
  const motionOff = useMotionScale() === 0
  if (motionOff || props.still) return <BakedBotFace {...props} />
  const { look, state, size, view } = normalizeFaceProps(props)
  return <MovingBotFace look={look} state={state} size={size} view={view} {...(props.whole ? { whole: true } : {})} {...(props.label ? { label: props.label } : {})} {...(props.className ? { className: props.className } : {})} />
}

/**
 * The face as its baked pictures, stacked. Nothing moves but the paused "z". A picture that fails to
 * load (a build without them) shows the flat `BotFaceStill` instead of a broken image.
 */
export function BakedBotFace(props: BotFaceProps) {
  const { look, state, size, view } = normalizeFaceProps(props)
  const [failed, setFailed] = useState(false)
  const motionOff = useMotionScale() === 0
  const box = { width: size, height: size, ...(props.round ? { '--bot-face-colour': BOT_COLOUR_HEX[look.colour] } : {}) } as CSSProperties
  if (failed) return props.round ? <span className="bot-face bot-face--round" style={box}><BotFaceStill {...props} /></span> : <BotFaceStill {...props} />
  const place = props.whole ? wholeHeadPlace(look, state, size) : undefined
  const layers = (
    <BakedLayers
      look={look}
      state={state}
      view={props.round || place ? 'full' : view}
      size={size}
      onError={() => setFailed(true)}
      {...(place ? { style: { left: place.left, top: place.top, width: place.size, height: place.size } } : {})}
    />
  )
  return (
    <span
      className={`bot-face${props.round ? ' bot-face--round' : ''}${props.className ? ` ${props.className}` : ''}`}
      style={box}
      data-state={state}
      data-view={view}
      data-colour={look.colour}
      data-accessory={look.accessory}
      data-kind={botKindOf(look)}
      data-eyes={botEyesOf(look)}
      data-still={props.still === true || motionOff ? 'true' : undefined}
      {...a11y(props.label)}
    >
      {props.round ? <span className="bot-face-clip" aria-hidden>{layers}</span> : place ? <span className="bot-face-window" aria-hidden>{layers}</span> : layers}
      {state === 'paused' && <PausedZ size={size} />}
    </span>
  )
}

/** The face's baked layers, bottom first, filling the face. */
export function BakedLayers({ look, state, view, size, style, onError }: { look: KnownBotLook; state: BotFaceState; view: BakedFaceView; size: number; style?: CSSProperties; onError(): void }) {
  return (
    <span className="bot-face-layers" style={style} aria-hidden>
      {bakedFaceLayers(look, state, view, size).map((face) => (
        <img key={face.layer.layer} className="bot-face-layer" src={bakedFaceUrl(face)} alt="" draggable={false} decoding="async" onError={onError} />
      ))}
    </span>
  )
}

export function PausedZ({ size }: { size: number }) {
  return (
    <span className="bot-face-z" style={{ fontSize: Math.max(8, Math.round(size * 0.18)) }} aria-hidden>
      z
    </span>
  )
}

/**
 * The flat fallback, for a face whose baked pictures fail to load: the mouse's round head
 * and ears, or the Mousse in its glass, in the look's colour with eyes, and a badge in the
 * accessory's colour. Unknown look values draw as the default.
 */
export function BotFaceStill(props: BotFaceProps) {
  const { look: known, state, size, view } = normalizeFaceProps(props)
  const body = BOT_COLOUR_HEX[known.colour]
  const accessory = BOT_ACCESSORY_HEX[known.accessory]
  const asleep = state === 'paused'
  const mousse = botKindOf(known) === 'mousse'
  return (
    <svg
      className={`bot-face bot-face-still${props.className ? ` ${props.className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 40 40"
      data-state={state}
      data-view={view}
      data-colour={known.colour}
      data-accessory={known.accessory}
      data-kind={botKindOf(known)}
      data-eyes={botEyesOf(known)}
      data-still="true"
      style={{ flex: 'none', opacity: asleep ? 0.6 : 1 }}
      overflow="visible"
      {...a11y(props.label)}
    >
      {mousse ? (
        <MousseStill colour={body} asleep={asleep} tall={state === 'needs_you'} />
      ) : (
        <>
          <circle cx="10" cy="11" r="7" fill={body} />
          <circle cx="30" cy="11" r="7" fill={body} />
          <circle cx="20" cy="23" r="14" fill={body} />
          {asleep ? (
            <g stroke="#1c1c1f" strokeWidth="1.6" strokeLinecap="round">
              <line x1="13.5" y1="22" x2="17" y2="22" />
              <line x1="23" y1="22" x2="26.5" y2="22" />
            </g>
          ) : (
            <g fill="#1c1c1f">
              <ellipse cx="15.5" cy="21.5" rx="1.8" ry={state === 'needs_you' ? 3 : 2.4} />
              <ellipse cx="24.5" cy="21.5" rx="1.8" ry={state === 'needs_you' ? 3 : 2.4} />
            </g>
          )}
          <circle cx="20" cy="27" r="1.3" fill="#1c1c1f" />
        </>
      )}
      {accessory && (
        <circle cx="33" cy="33" r="5" fill={accessory} stroke="#ffffff" strokeWidth="1.5">
          <title>{BOT_ACCESSORY_LABELS[known.accessory]}</title>
        </circle>
      )}
      {asleep && (
        <text className="bot-face-z-still" x="35" y="5" fontSize="10" fontWeight="700" style={{ fill: 'var(--bot-face-z, #b8a9f6)' }} aria-hidden>
          z
        </text>
      )}
    </svg>
  )
}

/** Mixes two colours given as 0 to 1 channels, into a hex colour. */
function mixRgb(a: readonly number[], b: readonly number[], t: number): string {
  return `#${a.map((v, i) => Math.round(Math.min(1, v + (b[i] - v) * t) * 255).toString(16).padStart(2, '0')).join('')}`
}

/**
 * The Mousse traced from the face shader's shape: the mousse with its curl (light at the top, deep
 * at the bottom), the glass outline and rim, and flat eyes in white or near-black.
 */
function MousseStill({ colour, asleep, tall }: { colour: string; asleep: boolean; tall: boolean }) {
  const id = useId()
  const c = hexToRgb(colour)
  const white = [1, 1, 1]
  const deep = c.map((v, i) => v * [0.3, 0.26, 0.38][i])
  const glass = mixRgb(c, [0, 0, 0], 0.24)
  const ink = mousseEyesWhite(colour) ? '#ffffff' : '#0e0b14'
  return (
    <>
      <defs>
        <linearGradient id={`${id}m`} x1="0" y1="3" x2="0" y2="36.6" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={mixRgb(c, white, 0.5)} />
          <stop offset="0.35" stopColor={mixRgb(c, white, 0.62)} />
          <stop offset="0.55" stopColor={mixRgb(c, white, 0.3)} />
          <stop offset="0.78" stopColor={mixRgb(c, [0, 0, 0], 0.14)} />
          <stop offset="1" stopColor={mixRgb(c, deep, 0.7)} />
        </linearGradient>
      </defs>
      <path
        d="M20 36.6L23.6 36.2L27 35.5L29.8 33.8L31.6 31.2L32.6 27.9L32.8 24.4L32.5 21.1L32.1 18.2L31.4 16.8L30.7 15.5L29.3 14.2L27.8 13.2L27 12.4L26.7 11.4L26.1 10.6L25.2 9.6L24.1 8.8L23.2 7.9L22.5 6.9L22.2 6.1L22.2 5.1L22.8 4.2L23.3 3.5L23 3.1L22.1 3.5L21.2 4.2L20.3 5.1L19.6 6.1L18.9 6.9L18.4 7.9L18 8.8L18 9.6L17.8 10.6L17.5 11.4L16.6 12.4L15.2 13.2L13.1 14.2L10.5 15.5L8.9 16.8L7.9 18.2L7.5 21.1L7.2 24.4L7.4 27.9L8.4 31.2L10.2 33.8L13 35.5L16.4 36.2Z"
        fill={`url(#${id}m)`}
      />
      <path
        d="M7.8 12.3L7.6 15.1L7.1 17.8L6.6 20.4L6.3 23.6L6.4 25.9L6.7 28.6L7.6 31.2L9.2 33.5L11 35.1L15.1 36.6L20 37L24.9 36.6L29 35.1L30.8 33.5L32.4 31.2L33.3 28.6L33.6 25.9L33.7 23.6L33.4 20.4L32.9 17.8L32.4 15.1L32.2 12.3"
        fill="none"
        stroke={glass}
        strokeWidth="0.9"
        strokeLinejoin="round"
      />
      <line x1="7.4" y1="12.3" x2="32.6" y2="12.3" stroke={mixRgb(c, white, 0.35)} strokeWidth="1.1" strokeLinecap="round" />
      {asleep ? (
        <g stroke={ink} strokeWidth="1.6" strokeLinecap="round">
          <line x1="15" y1="29.4" x2="18.4" y2="29.4" />
          <line x1="21.6" y1="29.4" x2="25" y2="29.4" />
        </g>
      ) : (
        <g fill={ink}>
          <ellipse cx="16.7" cy="29.2" rx="1.9" ry={tall ? 3.2 : 2.6} />
          <ellipse cx="23.3" cy="29.2" rx="1.9" ry={tall ? 3.2 : 2.6} />
        </g>
      )}
    </>
  )
}
