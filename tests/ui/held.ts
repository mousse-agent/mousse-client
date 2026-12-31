import { act, fireEvent, screen, within } from '@testing-library/react'
import { vi } from 'vitest'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'

/** Holds a message with one finger until its actions show. */
export function hold(target: Element) {
  vi.useFakeTimers()
  fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
  fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.click(target, { detail: 1 })
  vi.useRealTimers()
}
const pill = () => screen.getByRole('toolbar', { name: 'Message actions', hidden: true })
/** The icons over a held message. */
export const quick = () => within(pill()).getAllByRole('button', { hidden: true }).map(button => button.getAttribute('aria-label'))
/** Opens all that a held message offers, and names it. */
export function drawer(target: Element) {
  hold(target)
  fireEvent.click(within(pill()).getByRole('button', { name: 'More', hidden: true }))
  return [...document.querySelectorAll<HTMLElement>('.m-sheet:not([data-closing]) .m-option')].map(option => option.textContent!)
}
/** Holds a message and picks something of that by its name. */
export function pick(target: Element, name: string) {
  const names = drawer(target)
  const option = [...document.querySelectorAll<HTMLElement>('.m-sheet:not([data-closing]) .m-option')].find(one => one.textContent === name)
  if (!option) throw new Error(`No "${name}" among ${names.join(', ')}`)
  fireEvent.click(option)
}
/** A tap of a finger, which a row that was held before tells from the end of that press. */
export function tap(target: Element) {
  fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.click(target)
}
