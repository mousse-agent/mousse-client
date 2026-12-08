// A tiny stack router. Screens push and pop routes; the Android back button
// pops. No URL syncing: the app runs in a Capacitor webview.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'

/** A tab of a bot's page: what it does and owns now, its checklist, its models and usage, its settings. */
export type BotPageTab = 'now' | 'checklist' | 'models' | 'settings'

export type Route =
  | { name: 'home' }
  | { name: 'thread'; nodeId: string; threadId: string }
  /** A bot's chat on its computer, with its page open over it at `panel` (BotPage.tsx). */
  | { name: 'bot'; nodeId: string; botId: string; panel?: BotPageTab }
  /** A new thread; the computer and project start as given, or as last used. */
  | { name: 'new'; nodeId?: string; projectId?: string }
  | { name: 'settings' }
  /** The terminals of a thread on its computer. */
  | { name: 'terminal'; nodeId: string; threadId: string }
  /** A thread's folder on its computer: the folder at `path` ('' or absent for the thread's own), or the file `file`. */
  | { name: 'files'; nodeId: string; threadId: string; path?: string; file?: string }
  /** Account-free mousse-net pairing screen (QR, link + CPace, or Pair with IP). */
  | { name: 'pair' }
  /** Live connection path and MoussePerf speed diagnostics for one computer. */
  | { name: 'speed'; nodeId: string; computerName?: string }

interface RouterValue {
  route: Route
  stack: Route[]
  push(route: Route): void
  pop(): void
  replace(route: Route): void
  reset(route?: Route): void
}

const RouterContext = createContext<RouterValue | null>(null)
const ROOT: Route = { name: 'home' }

export function RouterProvider({ children, initial = [ROOT] }: { children: ReactNode; initial?: Route[] }) {
  const [stack, setStack] = useState<Route[]>(initial.length ? initial : [ROOT])

  const push = useCallback((route: Route) => setStack((current) => [...current, route]), [])
  const pop = useCallback(() => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current)), [])
  const replace = useCallback((route: Route) => setStack((current) => [...current.slice(0, -1), route]), [])
  const reset = useCallback((route: Route = ROOT) => setStack(route.name === 'home' ? [route] : [ROOT, route]), [])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    const handle = CapacitorApp.addListener('backButton', () => {
      setStack((current) => {
        if (current.length > 1) return current.slice(0, -1)
        void CapacitorApp.exitApp()
        return current
      })
    })
    return () => { void handle.then((listener) => listener.remove()) }
  }, [])

  const value = useMemo<RouterValue>(() => ({ route: stack[stack.length - 1], stack, push, pop, replace, reset }), [stack, push, pop, replace, reset])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function useRouter(): RouterValue {
  const value = useContext(RouterContext)
  if (!value) throw new Error('useRouter must be used inside <RouterProvider>.')
  return value
}
