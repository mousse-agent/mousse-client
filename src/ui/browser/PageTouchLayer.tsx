// The Browser screen's touch input to the page (`PageTouch`), with what the person sees of it: a mark where a tap went
// (pending, then applied or not), and a short "Tap again" when the page moved under it. A tap the page can't take calls
// `blocked`: it points to the switch, or, while the person holds the page, says the picture is updating.
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { BrowserAck } from '../../connection/browserInput'
import type { BrowserControl } from '../../connection/browserControl'
import { PageTouch, type TouchTarget } from './touchInput'
import type { TouchHooks } from './useZoomPan'

/** How long a mark stays once answered. */
export const MARK_MS = 900
/** What a screen reader hears when a tap points to the switch (sighted people see the switch wiggle). */
export const HINT_TEXT = 'Take control to use the page'
export const TAP_AGAIN_TEXT = 'Tap again'

export type MarkState = 'pending' | 'applied' | 'again' | 'refused'

export interface TapMark {
  id: number
  x: number
  y: number
  state: MarkState
}

/** What an answer to a tap shows: applied, "Tap again" when the page moved, else a quiet miss (never red). */
export function markState(ack: BrowserAck): MarkState {
  if (ack.status === 'applied' || ack.status === 'duplicate') return 'applied'
  return ack.reason === 'page-changed' ? 'again' : 'refused'
}

export interface PageTouchApi {
  hooks: MutableRefObject<TouchHooks | null>
  marks: TapMark[]
}

/**
 * Touch input for the page while `control` lets this phone use it and `ready` (a fresh picture is on screen). `target`
 * reads the picture on screen; `box` is the element the marks are placed in. A tap while the page can't take it calls
 * `blocked`.
 */
export function usePageTouch(control: BrowserControl | undefined, ready: boolean, target: MutableRefObject<TouchTarget | null>, box: MutableRefObject<HTMLElement | null>, blocked?: () => void): PageTouchApi {
  const hooks = useRef<TouchHooks | null>(null)
  const [marks, setMarks] = useState<TapMark[]>([])
  const live = useRef({ control, ready, blocked })
  live.current = { control, ready, blocked }
  const serial = useRef(0)

  const touch = useMemo(() => new PageTouch(
    {
      pageAt: (x, y) => target.current?.pageAt(x, y),
      frameId: () => target.current?.frameId(),
      scale: () => target.current?.scale() ?? 0,
    },
    {
      usable: () => Boolean(live.current.control?.current.usable && live.current.ready),
      send: (input, picture) => live.current.control?.send(input, picture) ?? { done: Promise.resolve<BrowserAck>({ seq: 0, status: 'refused', reason: 'not-held' }) },
      hint: () => live.current.blocked?.(),
      mark: (clientX, clientY, done) => {
        const rect = box.current?.getBoundingClientRect()
        const id = ++serial.current
        setMarks((now) => [...now, { id, x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0), state: 'pending' }])
        void done.then((ack) => {
          setMarks((now) => now.map((mark) => (mark.id === id ? { ...mark, state: markState(ack) } : mark)))
          window.setTimeout(() => setMarks((now) => now.filter((mark) => mark.id !== id)), MARK_MS)
        })
      },
    },
  ), [target, box])
  hooks.current = useMemo(() => ({
    down: touch.down.bind(touch),
    move: touch.move.bind(touch),
    up: touch.up.bind(touch),
    cancel: touch.cancel.bind(touch),
    holding: () => touch.holding(),
  }), [touch])
  useEffect(() => () => { touch.cancel() }, [touch])
  // Losing the page (control ended, a stale picture) ends a gesture where it is; a held press goes up while it still can.
  const usable = Boolean(control?.current.usable && ready)
  useEffect(() => {
    if (usable) return
    touch.cancel()
  }, [usable, touch])
  return { hooks, marks }
}

/** The marks over the page. */
export function TouchMarks({ marks }: { marks: TapMark[] }) {
  return (
    <>
      {marks.map((mark) => (
        <span key={mark.id} className="m-browser__mark" data-state={mark.state} style={{ left: `${mark.x}px`, top: `${mark.y}px` }} aria-hidden="true">
          {mark.state === 'again' && <span className="m-browser__mark-text">{TAP_AGAIN_TEXT}</span>}
        </span>
      ))}
      {marks.some((mark) => mark.state === 'again') && <span className="m-sr-only" role="status">{TAP_AGAIN_TEXT}</span>}
    </>
  )
}
