import { Profiler, StrictMode, type ReactNode } from 'react'
import { cleanup, render } from '@testing-library/react'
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
export function renderApp(options: FakeConnectionOptions & { routes?: Route[]; joinOptions?: AppProps['joinOptions']; strict?: boolean; onCommit?: () => void } = {}) {
  const { routes, joinOptions, strict, onCommit, ...fake } = options
  const connection = createFakeConnection({ latencyMs: 0, stageDelayMs: 15, tickMs: 5, ...fake })
  const Strict = strict ? StrictMode : ({ children }: { children?: ReactNode }) => <>{children}</>
  const app = <App connection={connection} initialRoutes={routes} joinOptions={joinOptions} />
  const utils = render(<Strict>{onCommit ? <Profiler id="app" onRender={onCommit}>{app}</Profiler> : app}</Strict>)
  return { connection, ...utils }
}
