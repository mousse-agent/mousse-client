// One finger on the Browser screen's page, turned into input for the agent's browser (plan section 1.3 and decision 5):
//
// - Tap: lifted before the long-press, moved less than `SLOP_PX`: a click, sent at once. Real taps often last 250 to
//   400 ms, so any release before `LONG_PRESS_MS` counts.
// - Long-press: held `LONG_PRESS_MS`, moved less than `SLOP_PX`: a left button goes down then, and up on release. A
//   cancel (a second finger, a rotation, the keyboard resizing the box) always sends the up.
// - Drag: the page scrolls with the finger. `useZoomPan` says how much of each move is the page's to scroll (all of it at
//   zoom 1; at a closer zoom only what the local pan can't take at its edge); it is sent merged per animation frame as
//   `-finger / (s0 * z)` page pixels, and a short fling follows a release made while the finger still moved.
// - Two fingers: the local pinch alone, never sent.
//
// Every input names the picture under the finger when it went down, and the page point is pinned then, through the same
// draw receipt as that picture. A touch in the letterbox, or while the page isn't usable (no control, or no fresh
// picture), sends nothing; a tap while it isn't usable says why (`hint`: take control, or the page is updating). Nothing
// here ever takes control by itself.
import type { BrowserAck, BrowserInput } from '../../connection/browserInput'

/** A quick tap; any release before the long-press is a tap too. */
export const TAP_MS = 250
export const LONG_PRESS_MS = 500
export const SLOP_PX = 8
export const FLING_MS = 400
export const FLING_DECAY = 0.95
/** A fling slower than this (page pixels a frame) stops. */
const FLING_MIN = 0.5
/** A release this long after the last scroll frame is of a finger at rest: no fling. */
export const FLING_RECENT_MS = 80

type Timer = { clear(): void }

/** What the gesture reads of the picture on screen (`BrowserPageHandle`). */
export interface TouchTarget {
  pageAt(clientX: number, clientY: number): { x: number; y: number } | undefined
  frameId(): number | undefined
  /** Screen pixels per page pixel now (`s0 * z`). */
  scale(): number
}

export interface TouchSink {
  /** The person holds the browser and a fresh picture is on screen. */
  usable(): boolean
  send(input: BrowserInput, picture?: number): { done: Promise<BrowserAck> }
  /** A tap was made while the page isn't usable (no control, or no fresh picture), on it or off it: say why. */
  hint(): void
  /** A tap was sent at this screen point: show it at once, then how it went. */
  mark(clientX: number, clientY: number, done: Promise<BrowserAck>): void
}

export interface TouchClock {
  now(): number
  setTimer(fn: () => void, ms: number): Timer
  /** Runs `fn` on the next animation frame. */
  frame(fn: () => void): Timer
}

const defaultClock: TouchClock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms)
    return { clear: () => clearTimeout(timer) }
  },
  frame: (fn) => {
    if (typeof requestAnimationFrame !== 'function') {
      const timer = setTimeout(fn, 16)
      return { clear: () => clearTimeout(timer) }
    }
    const id = requestAnimationFrame(fn)
    return { clear: () => cancelAnimationFrame(id) }
  },
}

/** What the finger is doing now. */
type Phase =
  | { kind: 'idle' }
  /** Down on the page, not yet a tap, a press or a drag. */
  | { kind: 'pending'; id: number; at: number; startX: number; startY: number; x: number; y: number; picture?: number }
  /** A long-press: the button is down on the page. */
  | { kind: 'held'; id: number; x: number; y: number; picture?: number }
  /** Scrolling the page with the finger. */
  | { kind: 'drag'; id: number; x: number; y: number; picture?: number }
  /** Nothing is sent for this finger (letterbox, a second finger, the page not usable); `tap` says a short tap asks to take control. */
  | { kind: 'ignored'; id: number; at: number; startX: number; startY: number; tap: boolean }

export class PageTouch {
  private phase: Phase = { kind: 'idle' }
  private longTimer?: Timer
  private frameTimer?: Timer
  private flingTimer?: Timer
  /** Scroll made since the last frame, page pixels. */
  private pendingX = 0
  private pendingY = 0
  /** The last frame's scroll: the fling's speed. */
  private lastX = 0
  private lastY = 0

  constructor(private readonly target: TouchTarget, private readonly sink: TouchSink, private readonly clock: TouchClock = defaultClock) {}

  /** A long-press is down on the page. */
  holding(): boolean {
    return this.phase.kind === 'held'
  }

  /** A first finger went down at a screen point. */
  down(id: number, clientX: number, clientY: number): void {
    this.cancel()
    const at = this.clock.now()
    const usable = this.sink.usable()
    const point = this.target.pageAt(clientX, clientY)
    // Off the picture (the letterbox, or no picture on screen yet) a tap says how to use the page only while it can't
    // take one; a usable page's letterbox just ignores it.
    if (!point) return void (this.phase = { kind: 'ignored', id, at, startX: clientX, startY: clientY, tap: !usable })
    if (!usable) return void (this.phase = { kind: 'ignored', id, at, startX: clientX, startY: clientY, tap: true })
    const picture = this.target.frameId()
    this.phase = { kind: 'pending', id, at, startX: clientX, startY: clientY, x: point.x, y: point.y, ...(picture !== undefined ? { picture } : {}) }
    this.longTimer = this.clock.setTimer(() => this.pressed(), LONG_PRESS_MS)
  }

  /**
   * The finger moved to a screen point; `scroll` is how far (box pixels) the page itself should scroll with it, as
   * `useZoomPan` gives it: the whole move at zoom 1, what the local pan can't take when zoomed in, none in a pinch.
   */
  move(id: number, clientX: number, clientY: number, scroll?: { dx: number; dy: number }): void {
    const phase = this.phase
    if (phase.kind === 'idle' || phase.id !== id) return
    if (phase.kind === 'ignored') {
      if (Math.hypot(clientX - phase.startX, clientY - phase.startY) >= SLOP_PX) phase.tap = false
      return
    }
    if (phase.kind === 'pending') {
      if (Math.hypot(clientX - phase.startX, clientY - phase.startY) < SLOP_PX) return
      this.longTimer?.clear()
      this.phase = { kind: 'drag', id, x: phase.x, y: phase.y, ...(phase.picture !== undefined ? { picture: phase.picture } : {}) }
    }
    const now = this.phase
    if (now.kind === 'held') {
      // A press held and moved (selecting text): the button moves with the finger.
      const point = this.target.pageAt(clientX, clientY)
      if (!point) return
      // The button goes up where the finger is, on the picture it went down on.
      now.x = point.x
      now.y = point.y
      this.sink.send({ kind: 'pointer', type: 'move', x: point.x, y: point.y, button: 'left', buttons: 1 }, now.picture)
      return
    }
    if (now.kind === 'drag' && scroll && (scroll.dx || scroll.dy)) {
      const scale = this.target.scale()
      if (!(scale > 0)) return
      this.pendingX += -scroll.dx / scale
      this.pendingY += -scroll.dy / scale
      this.frameTimer ??= this.clock.frame(() => this.flushScroll())
    }
  }

  /** The finger lifted. */
  up(id: number): void {
    const phase = this.phase
    if (phase.kind === 'idle' || phase.id !== id) return
    this.longTimer?.clear()
    const elapsed = this.clock.now() - (phase.kind === 'pending' || phase.kind === 'ignored' ? phase.at : 0)
    this.phase = { kind: 'idle' }
    if (phase.kind === 'ignored') {
      if (phase.tap && elapsed < LONG_PRESS_MS) this.sink.hint()
      return
    }
    if (phase.kind === 'pending') {
      // Still pending: lifted before the long-press, within the slop. A tap, however slow.
      const sent = this.sink.send({ kind: 'click', x: phase.x, y: phase.y }, phase.picture)
      this.sink.mark(phase.startX, phase.startY, sent.done)
      return
    }
    if (phase.kind === 'held') {
      this.sink.send({ kind: 'pointer', type: 'up', x: phase.x, y: phase.y, button: 'left', buttons: 0 }, phase.picture)
      return
    }
    // A drag: what is left goes now, at this drag's own point and picture, then the fling.
    this.flingAt = { x: phase.x, y: phase.y, ...(phase.picture !== undefined ? { picture: phase.picture } : {}) }
    this.flushScroll()
    this.fling(this.flingAt)
  }

  /** A second finger, a rotation, or the keyboard resizing the box: the gesture ends, and a held button goes up. */
  cancel(): void {
    const phase = this.phase
    this.phase = { kind: 'idle' }
    this.longTimer?.clear()
    this.frameTimer?.clear()
    this.flingTimer?.clear()
    this.frameTimer = undefined
    this.flingTimer = undefined
    this.pendingX = this.pendingY = this.lastX = this.lastY = 0
    this.lastScrollAt = -Infinity
    if (phase.kind === 'held') this.sink.send({ kind: 'pointer', type: 'up', x: phase.x, y: phase.y, button: 'left', buttons: 0 }, phase.picture)
  }

  private pressed(): void {
    const phase = this.phase
    if (phase.kind !== 'pending') return
    if (!this.sink.usable()) return void (this.phase = { kind: 'ignored', id: phase.id, at: phase.at, startX: phase.startX, startY: phase.startY, tap: false })
    this.phase = { kind: 'held', id: phase.id, x: phase.x, y: phase.y, ...(phase.picture !== undefined ? { picture: phase.picture } : {}) }
    this.sink.send({ kind: 'pointer', type: 'down', x: phase.x, y: phase.y, button: 'left', buttons: 1, clicks: 1 }, phase.picture)
  }

  /** Sends the scroll made since the last frame, at the pinned point. */
  private flushScroll(): void {
    this.frameTimer?.clear()
    this.frameTimer = undefined
    const phase = this.phase
    const dx = this.pendingX
    const dy = this.pendingY
    this.pendingX = this.pendingY = 0
    if (!dx && !dy) return
    this.lastX = dx
    this.lastY = dy
    this.lastScrollAt = this.clock.now()
    const at = phase.kind === 'drag' ? phase : this.flingAt
    if (!at) return
    this.sink.send({ kind: 'scroll', x: at.x, y: at.y, deltaX: round(dx), deltaY: round(dy) }, at.picture)
  }

  private flingAt?: { x: number; y: number; picture?: number }
  private lastScrollAt = -Infinity

  /** After a drag: the page keeps scrolling a little, slowing each frame, for at most `FLING_MS`. */
  private fling(from: { x: number; y: number; picture?: number }): void {
    this.flingAt = from
    let vx = this.lastX
    let vy = this.lastY
    const until = this.clock.now() + FLING_MS
    const step = () => {
      this.flingTimer = undefined
      vx *= FLING_DECAY
      vy *= FLING_DECAY
      if (this.clock.now() > until || Math.hypot(vx, vy) < FLING_MIN || this.phase.kind !== 'idle') return
      this.sink.send({ kind: 'scroll', x: from.x, y: from.y, deltaX: round(vx), deltaY: round(vy) }, from.picture)
      this.flingTimer = this.clock.frame(step)
    }
    // A finger that rested before it lifted flings nothing.
    const moving = this.clock.now() - this.lastScrollAt <= FLING_RECENT_MS
    if (moving && Math.hypot(vx, vy) >= FLING_MIN) this.flingTimer = this.clock.frame(step)
  }
}

const round = (value: number) => Math.round(value * 100) / 100
