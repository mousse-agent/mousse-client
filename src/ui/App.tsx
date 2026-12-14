import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isEngineConnection } from '../connection/createEngineConnection'
import type { MousseConnection } from '../connection/types'
import { ConnectionProvider, useAccount, useConnection, type ConnectionProviderProps } from './hooks/connection'
import { AppearanceProvider } from './hooks/useAppearance'
import { useVisualViewport } from './hooks/useVisualViewport'
import { RouterProvider, useRouter, type Route } from './state/router'
import { useIsWide } from './hooks/useMediaQuery'
import { NAV_MS, NAV_SHIFT_PX, useEnterOnChange } from './lib/transitions'
import { useOverscrollStretch } from './lib/overscroll'
import { SignInScreen } from './screens/SignInScreen'
import { HomeScreen } from './screens/HomeScreen'
import { NewThreadScreen } from './screens/NewThreadScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { ChangelogScreen } from './changelog/ChangelogScreen'
import { WhatsNewSheet } from './changelog/WhatsNewSheet'
import { PairComputerScreen } from './screens/PairComputerScreen'
import { PlusSignInScreen } from './screens/PlusSignInScreen'
import type { PlusLinkClient } from '../plus/plusLink'
import { ConnectionSpeedScreen } from './screens/ConnectionSpeedScreen'
import { ErrorBoundary } from './components/ErrorBoundary'
import { LinkOrigin, MousseLinksProvider } from './links/MousseLinks'
import { ShareShortcuts, ShareTarget } from './share/ShareTarget'
import { ToastHost } from './toast/ToastHost'
import { LinkMenuHost } from './links/LinkMenu'
import './theme/fonts.css'
import './theme/tokens.css'
import './theme/app.css'
import './theme/timeline.css'

/**
 * Which screen a route shows, for the slide between screens. A thread's or bot's page (its panels, its tabs) is part of
 * its screen: that page slides in over the chat on its own (useSwipePage). On a wide screen a thread or bot opens
 * beside the list, so the home screen stays put.
 */
export function screenKey(route: Route, wide: boolean): string {
  switch (route.name) {
    case 'thread': return wide ? 'home' : `thread:${route.nodeId}:${route.threadId}`
    case 'bot': return wide ? 'home' : `bot:${route.nodeId}:${route.botId}`
    case 'speed': return `speed:${route.nodeId}`
    default: return route.name
  }
}

function Screen() {
  const { route, stack } = useRouter()
  const wide = useIsWide()
  const view = useRef<HTMLDivElement>(null)
  // A screen pushed slides in from the right, one popped from the left; one replaced comes forward too. A thread or bot
  // that comes back with its page open lets that page slide in alone (useSwipePage plays it as it mounts), not both.
  const depth = stack.length
  const lastDepth = useRef(depth)
  const pageOpen = (route.name === 'thread' || route.name === 'bot') && !!route.panel
  useEnterOnChange(view, screenKey(route, wide), () => (pageOpen ? null : depth < lastDepth.current ? -NAV_SHIFT_PX : NAV_SHIFT_PX), NAV_MS)
  // After the entry above has read the depth it came from.
  useLayoutEffect(() => { lastDepth.current = depth })
  // Links in a thread or bot chat name threads on that chat's computer unless they say otherwise.
  return (
    <div ref={view} className="m-route">
      <LinkOrigin.Provider value={'nodeId' in route ? route.nodeId : undefined}><RouteScreen route={route} /></LinkOrigin.Provider>
    </div>
  )
}

function RouteScreen({ route }: { route: Route }) {
  const connection = useConnection()
  const router = useRouter()
  switch (route.name) {
    case 'home': return <HomeScreen />
    case 'thread': return <HomeScreen selected={{ nodeId: route.nodeId, threadId: route.threadId, ...(route.panel ? { panel: route.panel, path: route.path, file: route.file, pullRequest: route.pullRequest } : {}) }} />
    case 'bot': return <HomeScreen selectedBot={{ nodeId: route.nodeId, botId: route.botId, ...(route.panel ? { panel: route.panel } : {}) }} />
    case 'new': return <NewThreadScreen key={`${route.nodeId ?? ''}:${route.projectId ?? ''}`} nodeId={route.nodeId} projectId={route.projectId} />
    case 'settings': return <SettingsScreen />
    case 'changelog': return <ChangelogScreen />
    case 'pair':
      return isEngineConnection(connection)
        ? <PairComputerScreen connection={connection} onPaired={() => router.reset({ name: 'home' })} onClose={router.pop} />
        : <HomeScreen />
    case 'speed':
      return isEngineConnection(connection)
        ? <ConnectionSpeedScreen connection={connection} identity={route.nodeId} name={route.computerName} onBack={router.pop} />
        : <HomeScreen />
  }
}

function Gate({ initialRoutes }: { initialRoutes?: Route[] }) {
  const connection = useConnection()
  const account = useAccount()
  const [useRelay, setUseRelay] = useState(false)
  const [entered, setEntered] = useState(false)
  // undefined while the engine is asked whether it has Plus sign-in, null when it has none.
  const [plus, setPlus] = useState<PlusLinkClient | null>()
  useEffect(() => {
    if (!isEngineConnection(connection)) return
    let live = true
    void connection.plusLink().then(async (client) => {
      // One line in the native log: CI's simulator run checks that the engine answers.
      console.info(`Mousse Plus sign-in: ${client ? 'available' : 'unavailable'}`)
      if (!live) return
      // A phone already linked to Mousse Plus goes straight in, as after a pairing.
      const linked = client ? await client.status().then((s) => s.linked, () => false) : false
      if (!live) return
      if (linked) setEntered(true)
      setPlus(client ?? null)
    })
    return () => { live = false }
  }, [connection])
  useVisualViewport()

  if (isEngineConnection(connection)) {
    const ready = entered || connection.hasPairedComputers() || account.status === 'signed-in'
    if (!ready) {
      // Mousse Plus is the main way in; pairing with a computer or a self-hosted relay sits behind a link.
      if (useRelay) return <PairComputerScreen connection={connection} onPaired={() => setEntered(true)} onClose={() => setUseRelay(false)} />
      return <PlusSignInScreen plus={plus ?? undefined} checking={plus === undefined} unavailable="build" onSignedIn={() => setEntered(true)} onUseRelay={() => setUseRelay(true)} />
    }
    return <RouterProvider initial={initialRoutes}><MousseLinksProvider><Screen /><WhatsNewSheet /><ShareTarget /><ShareShortcuts /></MousseLinksProvider></RouterProvider>
  }

  if (account.status !== 'signed-in') return <SignInScreen />
  return <RouterProvider initial={initialRoutes}><MousseLinksProvider><Screen /><WhatsNewSheet /><ShareTarget /><ShareShortcuts /></MousseLinksProvider></RouterProvider>
}

export interface AppProps {
  connection: MousseConnection
  /** Start somewhere other than the thread list (tests and screenshots). */
  initialRoutes?: Route[]
  /** Tests tune the waits of joining the computers on its own. */
  joinOptions?: ConnectionProviderProps['joinOptions']
}

/** Marks the page wide (html[data-wide]) for the split view's and sheets' styles in app.css, by the screens' own rule. */
function useWideMarker(): void {
  const wide = useIsWide()
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-wide', wide)
    return () => document.documentElement.removeAttribute('data-wide')
  }, [wide])
}

export function App({ connection, initialRoutes, joinOptions }: AppProps) {
  // Android's stretch at the ends of the lists (iOS bounces them itself).
  useOverscrollStretch()
  // A phone turned sideways keeps one pane: the styles follow the same rule as the screens.
  useWideMarker()
  return (
    <AppearanceProvider>
      <ConnectionProvider connection={connection} joinOptions={joinOptions}>
        <div className="m-app"><ErrorBoundary what="Mousse"><Gate initialRoutes={initialRoutes} /></ErrorBoundary></div>
        {/* Every screen's toasts, in one place over the page (toast/toastStore.ts: showToast). */}
        <ToastHost />
        {/* A held web link's menu (links/LinkMenu.tsx: Copy link, Open, Share), for every screen's messages. */}
        <LinkMenuHost />
      </ConnectionProvider>
    </AppearanceProvider>
  )
}
