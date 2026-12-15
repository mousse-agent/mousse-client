// The Browser screen's touch input to the page (`PageTouch`), with what the person sees of it: a mark where a tap went
// (pending, then applied or not), a short "Tap again" when the page moved under it, and a calm hint to take control
// when the page isn't theirs to use. A tap that opened a dropdown hands its list to the picker sheet.
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { BrowserAck, BrowserInput, BrowserSelectPicker } from '../../connection/browserInput'
import type { BrowserControl } from '../../connection/browserControl'
import { PageTouch, type TouchTarget } from './touchInput'
import type { TouchHooks } from './useZoomPan'

/** How long a mark stays once answered, and the hint stays. */
export const MARK_MS = 900
export const HINT_MS = 2500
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
  hint: boolean
  /** Says how to use the page (take control), as a tap on it does while it isn't the person's. */
  showHint(): void
  picker?: BrowserSelectPicker
  closePicker(): void
  pick(index: number, label: string): void
}

/**
 * Touch input for the page while `control` lets this phone use it and `ready` (a fresh picture is on screen). `target`
 * reads the picture on screen; `box` is the element the marks are placed in.
 */
export function usePageTouch(control: BrowserControl | undefined, ready: boolean, target: MutableRefObject<TouchTarget | null>, box: MutableRefObject<HTMLElement | null>, page?: string): PageTouchApi {
  const hooks = useRef<TouchHooks | null>(null)
  const [marks, setMarks] = useState<TapMark[]>([])
  const [hint, setHint] = useState(false)
  const [picker, setPicker] = useState<BrowserSelectPicker>()
  // The interaction a dropdown's list belongs to: a new touch, the end of control or another page starts a new one, and
  // a list answering an older one never shows.
  const interaction = useRef(0)
  const live = useRef({ control, ready })
  live.current = { control, ready }
  const serial = useRef(0)
  const hintTimer = useRef<number | undefined>(undefined)
  // Only where this phone may take control at all: a view-only phone is never told to.
  const showHint = useRef(() => {
    if (!live.current.control) return
    setHint(true)
    window.clearTimeout(hintTimer.current)
    hintTimer.current = window.setTimeout(() => setHint(false), HINT_MS)
  })

  const touch = useMemo(() => {
    const send = (input: BrowserInput, picture?: number) => {
      const sent = live.current.control?.send(input, picture) ?? { done: Promise.resolve<BrowserAck>({ seq: 0, status: 'refused', reason: 'not-held' }) }
      // A press that opened a dropdown: its list is drawn here (a browser without a window never draws it).
      const mine = interaction.current
      void sent.done.then((ack) => { if (ack.picker && interaction.current === mine) setPicker(ack.picker) })
      return sent
    }
    return new PageTouch(
      {
        pageAt: (x, y) => target.current?.pageAt(x, y),
        frameId: () => target.current?.frameId(),
        scale: () => target.current?.scale() ?? 0,
      },
      {
        usable: () => Boolean(live.current.control?.current.usable && live.current.ready),
        send,
        hint: () => showHint.current(),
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
    )
  }, [target, box])
  // A finger down starts a new interaction.
  hooks.current = useMemo(() => ({
    down: (id: number, x: number, y: number) => {
      interaction.current += 1
      touch.down(id, x, y)
    },
    move: touch.move.bind(touch),
    up: touch.up.bind(touch),
    cancel: touch.cancel.bind(touch),
    holding: () => touch.holding(),
  }), [touch])
  useEffect(() => () => {
    touch.cancel()
    window.clearTimeout(hintTimer.current)
  }, [touch])
  // Losing the page (control ended, a stale picture) ends a gesture where it is; a held press goes up while it still can.
  const usable = Boolean(control?.current.usable && ready)
  useEffect(() => {
    if (usable) return
    touch.cancel()
  }, [usable, touch])
  // Control ended, the page stopped being usable, or the page changed: an open list is of the past, and never goes
  // through a later hold.
  useEffect(() => {
    interaction.current += 1
    setPicker(undefined)
  }, [usable, page])

  return {
    hooks,
    marks,
    hint,
    showHint: () => showHint.current(),
    ...(picker ? { picker } : {}),
    closePicker: () => setPicker(undefined),
    pick: (index, label) => {
      setPicker(undefined)
      // Only while the list is of now: its page, under this hold.
      if (!picker || !live.current.control?.current.usable) return
      live.current.control.send({ kind: 'pick', index, label })
    },
  }
}

/** The marks and the hint, over the page. */
export function TouchMarks({ marks, hint }: { marks: TapMark[]; hint: boolean }) {
  return (
    <>
      {marks.map((mark) => (
        <span key={mark.id} className="m-browser__mark" data-state={mark.state} style={{ left: `${mark.x}px`, top: `${mark.y}px` }} aria-hidden="true">
          {mark.state === 'again' && <span className="m-browser__mark-text">{TAP_AGAIN_TEXT}</span>}
        </span>
      ))}
      {marks.some((mark) => mark.state === 'again') && <span className="m-sr-only" role="status">{TAP_AGAIN_TEXT}</span>}
      {hint && <p className="m-browser__hint" role="status">{HINT_TEXT}</p>}
    </>
  )
}
