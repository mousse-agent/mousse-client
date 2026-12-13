import { useCallback, useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'

/** How long a finger rests on a row before its options open, as on Android. */
export const LONG_PRESS_MS = 500
/** How long a finger rests on a thread row before selection starts with it picked. */
export const SELECT_PRESS_MS = 450
/** How far the finger may drift, in CSS pixels, before the press counts as a scroll and is let go. */
export const LONG_PRESS_SLOP_PX = 10

/** A light tick when a hold takes, where the device can vibrate. */
function tick(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(10)
  } catch {
    // No vibration is fine.
  }
}

/** How long after the finger lifts the click it makes can still arrive. */
const LIFT_CLICK_MS = 400

/**
 * After a hold opened something, the click and the system menu that the lift makes are dropped wherever they land:
 * by then the options sheet lies under the finger, and a click on its backdrop would close it again.
 */
function swallowLiftClick(): void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    window.removeEventListener('click', onClick, true)
    window.removeEventListener('contextmenu', onMenu, true)
    window.removeEventListener('pointerup', onLift, true)
    window.removeEventListener('pointercancel', onLift, true)
  }
  const onClick = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    stop()
  }
  const onMenu = (event: Event) => event.preventDefault()
  const onLift = () => {
    clearTimeout(timer)
    timer = setTimeout(stop, LIFT_CLICK_MS)
  }
  window.addEventListener('click', onClick, true)
  window.addEventListener('contextmenu', onMenu, true)
  window.addEventListener('pointerup', onLift, true)
  window.addEventListener('pointercancel', onLift, true)
  // A finger that never lifts (the app went to the background) lets go of the guard too.
  timer = setTimeout(stop, 10_000)
}

export interface LongPressHandlers {
  onPointerDown(event: PointerEvent<HTMLElement>): void
  onPointerMove(event: PointerEvent<HTMLElement>): void
  onPointerUp(): void
  onPointerCancel(): void
  onPointerLeave(): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
  onKeyDown(event: KeyboardEvent<HTMLElement>): void
  /** Only with `ownLift`: drops the click of the lift that ended a hold, on this element alone. */
  onClickCapture?(event: MouseEvent<HTMLElement>): void
}

export interface LongPressOptions {
  /** How long the finger rests first; `LONG_PRESS_MS` by default. */
  ms?: number
  /**
   * What a mouse's right-click, the context-menu key and Shift+F10 do, when that differs from a held finger (a held
   * thread row starts selection, while those open its options). `onHold` by default.
   */
  onMenu?: () => void
  /**
   * The click of the lift that ends a hold is dropped only on this element, for a hold that leaves it where it was (a
   * button that shows its name): a tap elsewhere right after still works. By default it is dropped wherever it lands,
   * since a hold that opens a sheet puts the sheet under the finger.
   */
  ownLift?: boolean
}

/**
 * Press and hold on a row: `onHold` runs after `ms` unless the finger moved (a scroll) or lifted first. The tap that
 * ends a hold does not also activate the row, unless `onHold` returns `false` to decline the hold. A right-click, the context-menu key and Shift+F10 run `onMenu` (or the
 * same `onHold`), and the system's own long-press menu (text selection, link preview) never shows. Without `onHold`
 * the handlers do nothing, so a row can spread them unconditionally.
 */
export function useLongPress(onHold: (() => void | boolean) | undefined, { ms = LONG_PRESS_MS, onMenu, ownLift = false }: LongPressOptions = {}): LongPressHandlers {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const start = useRef<{ x: number; y: number }>(undefined)
  /** This press already ran its hold. */
  const held = useRef(false)
  const hold = useRef(onHold)
  hold.current = onHold
  const menu = useRef(onMenu)
  menu.current = onMenu
  /** `ownLift`: a hold ended in a lift whose click this element still drops, until `LIFT_CLICK_MS` after the lift. */
  const dropClick = useRef(false)
  const dropTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const keepClick = useCallback(() => {
    clearTimeout(dropTimer.current)
    dropClick.current = false
  }, [])

  const cancel = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = undefined
    start.current = undefined
  }, [])
  useEffect(() => () => { cancel(); keepClick() }, [cancel, keepClick])
  /** The press ended: a hold's lift click may still come, for a moment. */
  const lift = useCallback(() => {
    cancel()
    if (!dropClick.current) return
    clearTimeout(dropTimer.current)
    dropTimer.current = setTimeout(keepClick, LIFT_CLICK_MS)
  }, [cancel, keepClick])

  const fire = useCallback(() => {
    // Only a press still down has a lift to come; a right-click has none.
    const pressing = start.current !== undefined
    cancel()
    if (!hold.current) return
    held.current = true
    // Declined (the press belongs to something else by now): no tick, and the lift's click does what a tap would.
    if (hold.current() === false) return
    if (pressing && ownLift) dropClick.current = true
    else if (pressing) swallowLiftClick()
    tick()
  }, [cancel, ownLift])

  return {
    onPointerDown(event) {
      held.current = false
      keepClick()
      if (!hold.current || event.isPrimary === false || (event.pointerType === 'mouse' && event.button !== 0)) return
      cancel()
      start.current = { x: event.clientX, y: event.clientY }
      timer.current = setTimeout(fire, ms)
    },
    onPointerMove(event) {
      const from = start.current
      if (from && Math.hypot(event.clientX - from.x, event.clientY - from.y) > LONG_PRESS_SLOP_PX) cancel()
    },
    onPointerUp: lift,
    // The browser took the touch for a scroll.
    onPointerCancel: lift,
    onPointerLeave: lift,
    onContextMenu(event) {
      if (!hold.current) return
      event.preventDefault()
      // A mouse's right-click opens the menu; Android sends this for its own long press too, which is the hold, once.
      const mouse = (event.nativeEvent as Partial<globalThis.PointerEvent>).pointerType === 'mouse'
      if (mouse && menu.current && start.current === undefined) {
        held.current = false
        menu.current()
        return
      }
      if (!held.current) fire()
    },
    onKeyDown(event) {
      if (!hold.current) return
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault()
        held.current = false
        ;(menu.current ?? hold.current)()
      }
    },
    ...(ownLift ? {
      onClickCapture(event: MouseEvent<HTMLElement>) {
        if (!dropClick.current) return
        event.preventDefault()
        event.stopPropagation()
        keepClick()
      },
    } : {}),
  }
}
