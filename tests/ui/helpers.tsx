import { Profiler, StrictMode, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach } from 'vitest'
import { App, type AppProps } from '../../src/ui/App'
import type { Route } from '../../src/ui/state/router'
import { createFakeConnection, type FakeConnectionOptions } from '../../src/ui/dev/fakeConnection'

// Vitest runs without globals, so Testing Library cannot register its own cleanup.
afterEach(() => cleanup())

/** jsdom has no matchMedia; the UI and the orb read it for motion and layout. Also resets saved appearance. */
export function installMatchMedia(matches: (query: string) => boolean = () => false): void {
  try { globalThis.localStorage?.clear?.() } catch { /* storage unavailable in this runtime */ }
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: matches(query),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false
    })
  })
}

/**
 * `strict` renders the app as main.tsx does, in React's StrictMode (effects run twice as they mount). `onCommit` is
 * called after each commit, with the page as that commit left it: a test reads what was on screen at every step.
 */
export function renderApp(options: FakeConnectionOptions & { routes?: Route[]; plus?: AppProps['plus']; reports?: AppProps['reports']; strict?: boolean; onCommit?: () => void } = {}) {
  const { routes, plus, reports, strict, onCommit, ...fake } = options
  const connection = createFakeConnection({ latencyMs: 0, stageDelayMs: 15, tickMs: 5, ...fake })
  const Strict = strict ? StrictMode : ({ children }: { children?: ReactNode }) => <>{children}</>
  const app = <App connection={connection} initialRoutes={routes} plus={plus} reports={reports} />
  const utils = render(<Strict>{onCommit ? <Profiler id="app" onRender={onCommit}>{app}</Profiler> : app}</Strict>)
  return { connection, ...utils }
}

/** All this phone keeps in its local storage, as an app started now would find it. */
export const savedOnPhone = (): string => Array.from({ length: localStorage.length }, (_, at) => localStorage.getItem(localStorage.key(at)!)).join('\n')

/**
 * A finger dragging a conversation's `scroller` by `dy` px (down, positive: toward earlier messages) and `dx` across,
 * in steps of 10 px, then lifted. jsdom has no Touch and does not scroll: the scroller moves with each step, as a
 * browser scrolls with the finger, when the drag is more up and down than across. A finger on a box inside that
 * scrolls on its own (`on`) moves that box instead.
 */
export function dragConversation(scroller: HTMLElement, dy: number, dx = 0, on: HTMLElement = scroller): void {
  act(() => drag(on, dy, dx))
}

function drag(scroller: HTMLElement, dy: number, dx: number): void {
  let x = 100
  let y = 300
  const fire = (type: string, lifted = false) => {
    const point = { identifier: 1, clientX: x, clientY: y, target: scroller }
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', { value: lifted ? [] : [point] })
    Object.defineProperty(event, 'changedTouches', { value: [point] })
    scroller.dispatchEvent(event)
  }
  fire('touchstart')
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 10))
  for (let step = 1; step <= steps; step += 1) {
    x += dx / steps
    y += dy / steps
    fire('touchmove')
    if (Math.abs(dy) > Math.abs(dx)) {
      scroller.scrollTop -= dy / steps
      scroller.dispatchEvent(new Event('scroll'))
    }
  }
  fire('touchend', true)
}

/** An item of the Browser screen's ⋮ menu, opened for it (the page's tools live there now). */
export function browserMenuItem(name: string, role: 'menuitem' | 'menuitemcheckbox' = 'menuitem'): HTMLElement {
  if (!screen.queryByRole('menu')) fireEvent.click(screen.getByRole('button', { name: 'More' }))
  return screen.getByRole(role, { name })
}

/** Whether the ⋮ menu offers `name`; the menu is closed again after looking. */
export function browserMenuHas(name: string): boolean {
  if (!screen.queryByRole('menu')) fireEvent.click(screen.getByRole('button', { name: 'More' }))
  const found = screen.queryByRole('menuitem', { name }) !== null
  fireEvent.click(document.querySelector('.m-browser__menu-layer')!)
  return found
}
