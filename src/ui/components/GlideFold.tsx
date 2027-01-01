// A fold in a conversation that opens and closes without laying the conversation out on every frame, so it keeps a
// 120 Hz screen's pace. The page is laid out once, as it is in the end; then only transforms and opacity play, which the
// compositor runs by itself: a clip uncovers the content from its top while what stands below glides along with its
// edge, and the whole conversation glides when the view follows its end. `Collapse` animates a height instead.
import { Component, createRef, type ReactNode } from 'react'
import { prefersReducedMotion } from '../lib/transitions'
import { FOLD_OPEN_EVENT } from './FoldedText'

/** How long the fold takes, as `Collapse`. */
export const GLIDE_MS = 200
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'
/** Room (px) kept above what was pressed when a tall fold opens from it. */
const PRESS_ROOM = 48

interface Props { open: boolean; children: ReactNode }
/** Where the fold's top stood on screen, and how much of it showed, before the change. */
interface Before { top: number; shown: number }

const shiftOf = (element: Element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).m42
const glides = (element: HTMLElement) => typeof element.animate === 'function' && !prefersReducedMotion()

/** The fold playing now: another one that starts puts it at its end first, as both move the same rows. */
let playing: GlideFold | undefined

/** Whether a fold moves rows of `view` now: they can stand past its end, which makes its scroll height longer. */
export const glidesIn = (view: Element): boolean => !!playing?.moves(view)

export class GlideFold extends Component<Props, { drawn: boolean }> {
  // Drawn while open, and while it folds away.
  state = { drawn: this.props.open }
  private readonly root = createRef<HTMLDivElement>()
  private animations: Animation[] = []
  private observer?: ResizeObserver

  static getDerivedStateFromProps({ open }: Props, { drawn }: { drawn: boolean }) {
    return open && !drawn ? { drawn: true } : null
  }

  // Read before the change is drawn, while the page is still laid out.
  getSnapshotBeforeUpdate(previous: Props): Before | null {
    const root = this.root.current
    if (previous.open === this.props.open || !root) return null
    if (playing !== this) playing?.end()
    const clip = root.firstElementChild
    // Turned round on the way, it goes on from what shows now.
    const shown = !clip ? 0 : this.animations.length ? Math.max(0, clip.clientHeight + shiftOf(clip)) : previous.open ? clip.clientHeight : 0
    return { top: root.getBoundingClientRect().top, shown }
  }

  componentDidUpdate(previous: Props, _state: unknown, before: Before | null) {
    const root = this.root.current
    if (!before || !root) return
    this.stop()
    // Two that change at once: the first is put at its end, and this one plays.
    playing?.end()
    if (typeof ResizeObserver === 'undefined' || (!this.props.open && !glides(root))) return this.end()
    playing = this
    // It clips only while it plays: settled, a fold inside it slides what stands past its new edge.
    root.toggleAttribute('data-playing', true)
    // Called once the change is laid out and the view has landed where it goes (useFollowEnd's observer is older, so it
    // runs first), before anything is painted.
    this.observer = new ResizeObserver(() => {
      this.observer?.disconnect()
      this.play(root, before)
    })
    this.observer.observe(root)
  }

  componentWillUnmount() {
    this.stop()
  }

  moves(view: Element): boolean {
    return this.animations.length > 0 && view.contains(this.root.current)
  }

  private stop() {
    this.observer?.disconnect()
    for (const animation of this.animations.splice(0)) animation.cancel()
    this.root.current?.removeAttribute('data-playing')
    if (playing === this) playing = undefined
  }

  /** Everything is where it ends. What folded away keeps its last frame until it is gone. */
  private end() {
    if (this.props.open) this.stop()
    else this.setState({ drawn: false }, () => { if (!this.props.open) this.stop() })
  }

  private play(root: HTMLElement, before: Before) {
    const { open } = this.props
    const clip = root.firstElementChild
    const scroller = root.closest<HTMLElement>('.m-thread__scroll')
    if (open && scroller) keepPressInView(root, scroller, before.top)
    if (!clip || !glides(root)) return this.end()
    const height = clip.clientHeight
    const shown = open ? height : 0
    const grown = before.shown - shown
    const moved = before.top - root.getBoundingClientRect().top
    const play = (element: Element, frames: Keyframe[], easing = EASE) => {
      const animation = element.animate(frames, { duration: GLIDE_MS, easing, fill: 'both' })
      this.animations.push(animation)
      return animation
    }
    const slide = (element: Element, from: number, to: number) => {
      if (from !== to) play(element, [{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }])
    }
    // What stands below the fold, as far as it shows before or after, in each box around it up to the whole conversation.
    const bottom = scroller?.getBoundingClientRect().bottom ?? window.innerHeight
    // (Each is a block or an inline block: a transform does nothing to plain inline text.)
    const below: Element[] = []
    let box: Element = root
    for (; box.parentElement && box.parentElement !== scroller && box !== document.body; box = box.parentElement) {
      for (let next = box.nextElementSibling; next; next = next.nextElementSibling) {
        const { top } = next.getBoundingClientRect()
        if (Math.min(top, top + grown + moved) > bottom) break
        below.push(next)
      }
    }
    slide(box, moved, 0)
    for (const element of below) slide(element, grown, 0)
    // The clip's edge goes with them, and its content stands still behind it.
    slide(clip, before.shown - height, shown - height)
    const content = clip.firstElementChild!
    slide(content, height - before.shown, height - shown)
    play(content, [{ opacity: height > 0 ? before.shown / height : 0 }, { opacity: open ? 1 : 0 }], 'ease').onfinish = () => this.end()
  }

  render() {
    const { open, children } = this.props
    const { drawn } = this.state
    // Closed it stays as an empty box: where it will open is read from it.
    return (
      <div ref={this.root} className="m-glide" {...(drawn && !open ? { 'data-closing': '', 'aria-hidden': true, inert: '' } : {})}>
        {drawn && <div className="m-glide__clip"><div>{children}</div></div>}
      </div>
    )
  }
}

/**
 * A view that follows the end scrolls as a fold opens (`before`: where the fold stood). A tall one would take what was
 * pressed off the top: the view stays where that shows instead, and no longer follows.
 */
function keepPressInView(root: HTMLElement, scroller: HTMLElement, before: number) {
  const { top } = root.getBoundingClientRect()
  const header = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0
  const above = Math.min(before, scroller.getBoundingClientRect().top + header + PRESS_ROOM) - top
  if (above < 1) return
  scroller.scrollTop -= above
  scroller.dispatchEvent(new Event(FOLD_OPEN_EVENT))
}
