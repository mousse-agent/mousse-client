// A conversation that follows its end jumps up by a line, or by a message, whenever one joins it. Where that was asked
// for it glides there instead: the view goes to the end at once, as ever, and the rows are drawn where they stood and
// move up from there. Only a `translate` plays, which the compositor runs by itself: the page is laid out once.
import { prefersReducedMotion } from './transitions'

/** How long the way to the end takes, for rows `px` under their place in a column `width` wide. */
export type Way = (px: number, width: number) => { duration: number; easing: string }

/** What was asked for stands this long: the change is drawn in this frame or the next. */
const ASKED_MS = 120
/** Further than this much of the view, the rows are others altogether: they show in place. */
const FAR = 0.6

/** The chat going up by the room a message just sent needs (the desktop's GLIDE_MS, which slows down as it ends). */
export const SENT_WAY: Way = () => ({ duration: 180, easing: 'cubic-bezier(0.333, 0.667, 0.667, 1)' })

/** The text a line holds is about this many px for a character. */
const CHAR_PX = 8
/** Past this it is more than a line of text: a block that came whole. */
const LINES_PX = 48

/** The page rising under words written at `speed` characters a second: by a line in about the time a line takes. */
export const risingWay = (speed: number): Way => (px, width) =>
  px > LINES_PX
    ? { duration: 250, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
    : { duration: Math.min(1000, Math.max(90, (1150 * width) / CHAR_PX / Math.max(1, speed))), easing: 'linear' }

export class EndGlide {
  private asked: { way: Way; until: number } | undefined
  private playing: { animation: Animation; from: number } | undefined

  /** The view's next step to its end is taken this way. */
  ask(way: Way): void {
    this.asked = { way, until: performance.now() + ASKED_MS }
  }

  /** How far (px) under their place the rows are drawn now. */
  get below(): number {
    const progress = this.playing?.animation.effect?.getComputedTiming().progress
    return typeof progress === 'number' ? this.playing!.from * (1 - progress) : 0
  }

  /** The view has gone `px` further on, to its end: `rows` go on from where they stood. */
  moved(rows: HTMLElement, view: HTMLElement, px: number): void {
    const { asked } = this
    if (!asked || px < 1 || performance.now() > asked.until || typeof rows.animate !== 'function' || prefersReducedMotion()) return
    const from = this.below + px
    // Read before the last glide stops: between the two the page would be laid out without one.
    const far = from > view.clientHeight * FAR
    const width = rows.clientWidth
    this.stop()
    if (far) return
    const animation = rows.animate([{ translate: `0 ${from}px` }, { translate: '0 0' }], asked.way(from, width))
    this.playing = { animation, from }
  }

  /** Keeps the rows where they are drawn now; `false` lets them go on from there. */
  hold(on: boolean): void {
    const animation = this.playing?.animation
    if (on && animation?.playState === 'running') animation.pause()
    if (on || animation?.playState !== 'paused') return
    // One that was held as it ended would start over.
    if (this.below > 0) animation.play()
    else this.stop()
  }

  stop(): void {
    this.playing?.animation.cancel()
    this.playing = undefined
  }
}
