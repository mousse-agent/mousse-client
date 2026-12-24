// The list's panel, which keeps the rows steady when a thread is archived, hidden or brought back. The row that leaves
// slides away to the left as it fades, and the rows below it slide up into its place; a row that comes back (Undo, or a
// refused archive) slides in while they make room. The page is laid out once, straight to how it ends: the rows then
// play over it from where they were, with transforms only and only those in view, so a list of hundreds costs what a
// short one does. A tap made while the rows move opens nothing, as another row may be under the finger by then.
import { Component, createRef, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { prefersReducedMotion } from '../lib/transitions'

/** How long the rows take to close the space a row left, or to make room for one. */
export const ROWS_MS = 220
/** The leaving row is gone sooner, so the rows never slide over its words. */
const LEAVE_MS = 160
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'
const ANIMATION_ID = 'm-rows'
/** What stands in the panel's flow: thread rows, and what is between and under them. */
const PARTS = '.m-sb-swipe, .m-sb-row, .m-sb-section__toggle, .m-sb-project__head, .m-sb-more, .m-sb-empty'

/** Where each thread is: in the list, in Archived or in Hidden. */
export type ThreadPlaces = ReadonlyMap<string, 'listed' | 'archived' | 'hidden'>

interface Props {
  id: string
  labelledBy: string
  places: ThreadPlaces
  /** What the list shows (tab, search, filters): rows that come and go with it do so at once. */
  view: string
  children: ReactNode
}

type Before = Map<HTMLElement, DOMRect>

const threadOf = (part: HTMLElement) => part.dataset.thread

export class RowMotion extends Component<Props> {
  private readonly panel = createRef<HTMLDivElement>()
  private readonly leaving = createRef<HTMLDivElement>()
  /** The rows' motion, asked itself whether it still runs: on a slow phone it starts, and ends, later than a clock says. */
  private moving: Animation[] = []
  /** With reduced motion the rows jump: a tap already on its way is dropped for as long. */
  private jumpedUntil = 0
  /** Whether the finger on the screen came down while the rows moved. */
  private pressedMoving = false
  private settling?: { timer: ReturnType<typeof setTimeout>; scroller: HTMLElement }

  componentWillUnmount(): void {
    this.settle()
  }

  /** The browser may keep the scroll position again. */
  private settle(): void {
    if (!this.settling) return
    clearTimeout(this.settling.timer)
    this.settling.scroller.style.overflowAnchor = ''
    this.settling = undefined
  }

  private parts(): HTMLElement[] {
    return [...(this.panel.current?.querySelectorAll<HTMLElement>(PARTS) ?? [])].filter((part) => !this.leaving.current?.contains(part))
  }

  /** Where everything is as the person sees it now, when this update moves a thread to another place. */
  getSnapshotBeforeUpdate(before: Props): Before | null {
    const { places, view } = this.props
    if (places === before.places || view !== before.view) return null
    let moved = false
    for (const [id, place] of places) if ((before.places.get(id) ?? place) !== place) { moved = true; break }
    return moved ? new Map(this.parts().map((part) => [part, part.getBoundingClientRect()])) : null
  }

  componentDidUpdate(last: Props, _state: unknown, before: Before | null): void {
    const panel = this.panel.current
    const layer = this.leaving.current
    // Another tab or filter: a row still on its way out was not on it.
    if (last.view !== this.props.view) layer?.replaceChildren()
    if (!before || !panel || !layer) return
    if (typeof panel.animate !== 'function' || prefersReducedMotion()) {
      this.jumpedUntil = performance.now() + ROWS_MS
      return
    }

    const parts = this.parts()
    // Where a part was took in the motion still under way: this one starts from there.
    for (const part of parts) for (const running of part.getAnimations()) if (running.id === ANIMATION_ID) running.cancel()
    const scroller = panel.closest<HTMLElement>('.m-scroll') ?? panel
    // The browser would correct the scroll position on its own, after the rows were measured.
    this.settle()
    scroller.style.overflowAnchor = 'none'
    this.settling = { scroller, timer: setTimeout(() => this.settle(), ROWS_MS) }
    const frame = scroller.getBoundingClientRect()
    const inView = (top: number, height: number) => top < frame.bottom && top + height > frame.top
    const after = new Map(parts.map((part) => [part, part.getBoundingClientRect()]))
    const gone = [...before].filter(([part]) => !after.has(part) && threadOf(part) !== undefined)
    const come = [...after].filter(([part]) => !before.has(part) && threadOf(part) !== undefined)
    const scrolled = keepInPlace(scroller, frame.top, before, after, gone.map(([, rect]) => rect), come.map(([, rect]) => rect))
    // Only the rows already on their way out: one that goes from the list to an open Archived does both, out and in.
    const wayOut = new Map(([...layer.children] as HTMLElement[]).map((row) => [threadOf(row), row]))

    const origin = panel.getBoundingClientRect()
    for (const [part, rect] of gone) if (inView(rect.top, rect.height)) this.leave(part, rect, layer, origin)
    this.moving = []
    for (const [part, rect] of after) {
      const top = rect.top - scrolled
      const was = before.get(part)
      const from = (was?.top ?? top) - top
      if (!inView(top, rect.height) && !(was && inView(was.top, was.height))) continue
      if (!was) this.moving.push(this.enter(part, wayOut.get(threadOf(part))))
      else if (Math.abs(from) >= 0.5) this.moving.push(play(part, [{ transform: `translate3d(0, ${from}px, 0)` }, { transform: 'none' }], ROWS_MS))
    }
  }

  /** The row React took out plays its way out over the list, where it was, out of the flow. */
  private leave(row: HTMLElement, rect: DOMRect, layer: HTMLElement, origin: DOMRect): void {
    Object.assign(row.style, { position: 'absolute', top: `${rect.top - origin.top}px`, left: `${rect.left - origin.left}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0' })
    layer.append(row)
    const away = play(row, [{ transform: 'none', opacity: 1 }, { transform: 'translate3d(-100%, 0, 0)', opacity: 0 }], LEAVE_MS)
    away.onfinish = () => row.remove()
  }

  /** A row that comes back takes over from its own way out, if that still plays. */
  private enter(part: HTMLElement, out: HTMLElement | undefined): Animation {
    let from: Keyframe = { opacity: 0, transform: threadOf(part) === undefined ? 'none' : 'translate3d(-30%, 0, 0)' }
    if (out) {
      const left = (row: HTMLElement) => (row.querySelector('.m-sb-card') ?? row).getBoundingClientRect().left
      from = { opacity: getComputedStyle(out).opacity, transform: `translate3d(${left(out) - left(part)}px, 0, 0)` }
      out.remove()
    }
    return play(part, [from, { opacity: 1, transform: 'none' }], ROWS_MS)
  }

  private isMoving(): boolean {
    return performance.now() < this.jumpedUntil || this.moving.some((animation) => animation.playState === 'running')
  }

  private readonly press = () => { this.pressedMoving = this.isMoving() }

  private readonly tap = (event: MouseEvent) => {
    // A keyboard's or a screen reader's click (`detail` 0) names its row: nothing moved under it.
    const pressedMoving = this.pressedMoving
    this.pressedMoving = false
    if (event.detail === 0 || !(pressedMoving || this.isMoving())) return
    if (!(event.target instanceof Element) || !event.target.closest(PARTS)) return
    event.preventDefault()
    event.stopPropagation()
  }

  render(): ReactNode {
    const { id, labelledBy, children } = this.props
    return (
      <div ref={this.panel} className="m-sidebar__panel" role="tabpanel" id={id} aria-labelledby={labelledBy} onPointerDownCapture={this.press as (event: PointerEvent) => void} onClickCapture={this.tap}>
        {children}
        <div ref={this.leaving} className="m-sb-leaving" aria-hidden="true" />
      </div>
    )
  }
}

function play(part: HTMLElement, keyframes: Keyframe[], ms: number): Animation {
  const animation = part.animate(keyframes, { duration: ms, easing: EASE, fill: 'backwards' })
  animation.id = ANIMATION_ID
  return animation
}

/**
 * Scrolls a list that is not at its top so that what came or went above the view moves nothing in it: the first part
 * in view stays, but for the rows in view above it that left or came back. Returns how far it scrolled.
 */
function keepInPlace(scroller: HTMLElement, top: number, before: Before, after: ReadonlyMap<HTMLElement, DOMRect>, gone: readonly DOMRect[], come: readonly DOMRect[]): number {
  const first = [...before].find(([part, rect]) => after.has(part) && rect.bottom > top)
  const start = scroller.scrollTop
  if (!first || start <= 0) return 0
  const [part, was] = first
  const now = after.get(part)!
  const seenAbove = (rects: readonly DOMRect[], limit: number) => rects.reduce((sum, rect) => (rect.bottom > top && rect.top < limit ? sum + rect.height : sum), 0)
  const drift = now.top - (was.top - seenAbove(gone, was.top) + seenAbove(come, now.top))
  if (Math.abs(drift) >= 0.5) scroller.scrollTop = start + drift
  return scroller.scrollTop - start
}
