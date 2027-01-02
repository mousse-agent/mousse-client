// A tiny stack router. Screens push and pop routes; the Android back button
// pops. No URL syncing: the app runs in a Capacitor webview.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { closeTopLayer, useBackLayer } from './backLayers'
import { beginThreadOpen } from '../../perf/threadOpen'
import type { GitHubTarget } from '../../connection/github'
import type { SpeechKind } from '../../connection/speech'

/** The pages of Settings. */
export type SettingsPageName = 'account' | 'devices' | 'voice' | 'models' | 'about'

/** A tab of a bot's page: what it does and owns now, its checklist, its models and usage, its settings. */
export type BotPageTab = 'now' | 'panels' | 'checklist' | 'models' | 'settings'
/** What opens over a bot's chat: a tab of its page, or its own browser (`browser`). */
export type BotPanel = BotPageTab | 'browser'

/** A panel of a thread's page (ThreadPanels.tsx), as the desktop's Add a panel. */
export type ThreadPanelKind = 'browser' | 'terminal' | 'files' | 'changes' | 'pullRequest' | 'sideChats' | 'actions'
/** What a thread's page shows: the list of panels to pick from, or one panel. */
export type ThreadPanelView = 'choose' | ThreadPanelKind
/** A pull request or issue a link in the thread names, shown in its Pull request panel in place of the thread's own. */
export type LinkedPullRequest = GitHubTarget & { url: string }

export type Route =
  | { name: 'home' }
  /**
   * A thread on its computer, with its page open over it at `panel`. In Files, `path` is the folder shown ('' or
   * absent for the thread's own) and `file` the file; each step into a folder or file is a route of its own. In Pull
   * request, `pullRequest` is one a link in the thread names, else the panel shows the thread's own, and `file` the file
   * whose diff shows; with `list` it shows the open ones of the thread's project.
   */
  | { name: 'thread'; nodeId: string; threadId: string; panel?: ThreadPanelView; path?: string; file?: string; pullRequest?: LinkedPullRequest; list?: boolean }
  /** A bot's chat on its computer, with its page open over it at `panel` (BotPage.tsx). */
  | { name: 'bot'; nodeId: string; botId: string; panel?: BotPanel }
  /** A new thread; the computer and project start as given, or as last used. */
  | { name: 'new'; nodeId?: string; projectId?: string }
  /**
   * Settings, or one of its pages. `voice` with a `nodeId` is that computer's own voice, `models` its models for
   * listening or speaking (`kind`).
   */
  | { name: 'settings'; page?: SettingsPageName; nodeId?: string; kind?: SpeechKind }
  /** What is left of each provider login's limits (UsageScreen.tsx), from the home bar's gauge. */
  | { name: 'usage' }
  /** Every version's changes, newest first (Settings, About, and "See all changes" in What's new). */
  | { name: 'changelog' }
  /** Account-free mousse-net pairing screen (QR, link + CPace, or Pair with IP). */
  | { name: 'pair' }
  /** Mousse Plus sign-in, from Settings (a phone that came in by pairing alone). */
  | { name: 'plusSignIn' }
  /** The Mousse Plus account's computers, to connect to with no pairing (AccountComputersScreen.tsx). */
  | { name: 'computers' }
  /** The Mousse ID profile (username and picture): `choose` right after a sign-in with none, else edit. */
  | { name: 'profile'; choose?: boolean }
  /** Connecting to one account computer: waiting for Allow on it, and how it ended. */
  | { name: 'accountConnect'; identity: string; computerName: string }
  /** Live connection path and MoussePerf speed diagnostics for one computer. */
  | { name: 'speed'; nodeId: string; computerName?: string }
  /** Settings › About › Your reports: the problem reports filed from this phone, with Revoke. */
  | { name: 'reports' }

interface RouterValue {
  route: Route
  stack: Route[]
  push(route: Route): void
  pop(): void
  replace(route: Route): void
  reset(route?: Route): void
  /** Takes off the routes on top for which `match` holds, then shows `next` if given. */
  unwind(match: (route: Route) => boolean, next?: Route): void
  /**
   * As `unwind`, only when `top` holds for the route on top as the stack is then: a late answer (a browser that opened)
   * closes the step it was for, never one shown since.
   */
  unwindIfTop(top: (route: Route) => boolean, match: (route: Route) => boolean): void
}

const RouterContext = createContext<RouterValue | null>(null)

/** Gives Back to the newest open thing that takes it; false when none does, so Back leaves the screen. */
export function takeBack(): boolean {
  return closeTopLayer()
}

/**
 * While `active`, the system Back runs `onBack` instead of leaving the screen (an inline panel that closes on Back).
 * It shares one stack (backLayers.ts) with sheets and viewers, so Back always closes the newest of them.
 */
export function useBackHandler(active: boolean, onBack: () => void): void {
  useBackLayer(active, onBack)
}
const ROOT: Route = { name: 'home' }

export function RouterProvider({ children, initial = [ROOT] }: { children: ReactNode; initial?: Route[] }) {
  const [stack, setStack] = useState<Route[]>(initial.length ? initial : [ROOT])

  const push = useCallback((route: Route) => {
    if (route.name === 'thread' && !route.panel) beginThreadOpen(route.threadId)
    setStack((current) => [...current, route])
  }, [])
  const pop = useCallback(() => setStack((current) => (current.length > 1 ? current.slice(0, -1) : current)), [])
  const replace = useCallback((route: Route) => {
    if (route.name === 'thread' && !route.panel) beginThreadOpen(route.threadId)
    setStack((current) => [...current.slice(0, -1), route])
  }, [])
  const reset = useCallback((route: Route = ROOT) => setStack(route.name === 'home' ? [route] : [ROOT, route]), [])
  const unwind = useCallback((match: (route: Route) => boolean, next?: Route) => {
    if (next?.name === 'thread' && !next.panel) beginThreadOpen(next.threadId)
    setStack((current) => {
    let end = current.length
    while (end > 1 && match(current[end - 1]!)) end -= 1
    return next ? [...current.slice(0, end), next] : current.slice(0, end)
    })
  }, [])

  const unwindIfTop = useCallback((top: (route: Route) => boolean, match: (route: Route) => boolean) => {
    setStack((current) => {
      if (current.length < 2 || !top(current[current.length - 1]!)) return current
      let end = current.length
      while (end > 1 && match(current[end - 1]!)) end -= 1
      return current.slice(0, end)
    })
  }, [])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    const handle = CapacitorApp.addListener('backButton', () => {
      // A sheet, panel or viewer over the page closes first, one per press.
      if (closeTopLayer()) return
      setStack((current) => {
        if (current.length > 1) return current.slice(0, -1)
        void CapacitorApp.exitApp()
        return current
      })
    })
    return () => { void handle.then((listener) => listener.remove()) }
  }, [])

  const value = useMemo<RouterValue>(() => ({ route: stack[stack.length - 1], stack, push, pop, replace, reset, unwind, unwindIfTop }), [stack, push, pop, replace, reset, unwind, unwindIfTop])
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function useRouter(): RouterValue {
  const value = useContext(RouterContext)
  if (!value) throw new Error('useRouter must be used inside <RouterProvider>.')
  return value
}
