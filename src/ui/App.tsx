import type { MousseConnection } from '../connection/types'
import { ConnectionProvider, useAccount, type ConnectionProviderProps } from './hooks/connection'
import { AppearanceProvider } from './hooks/useAppearance'
import { useVisualViewport } from './hooks/useVisualViewport'
import { RouterProvider, useRouter, type Route } from './state/router'
import { SignInScreen } from './screens/SignInScreen'
import { HomeScreen } from './screens/HomeScreen'
import { NewThreadScreen } from './screens/NewThreadScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { TerminalScreen } from './screens/TerminalScreen'
import { ErrorBoundary } from './components/ErrorBoundary'
import { SelectionReplyButton } from './components/SelectionReplyButton'
import { LinkOrigin, MousseLinksProvider } from './links/MousseLinks'
import './theme/fonts.css'
import './theme/tokens.css'
import './theme/app.css'
import './theme/timeline.css'

function Screen() {
  const { route } = useRouter()
  // Links in a thread or bot chat name threads on that chat's computer unless they say otherwise.
  return <LinkOrigin.Provider value={'nodeId' in route ? route.nodeId : undefined}><RouteScreen route={route} /></LinkOrigin.Provider>
}

function RouteScreen({ route }: { route: Route }) {
  switch (route.name) {
    case 'home': return <HomeScreen />
    case 'thread': return <HomeScreen selected={{ nodeId: route.nodeId, threadId: route.threadId }} />
    case 'bot': return <HomeScreen selectedBot={{ nodeId: route.nodeId, botId: route.botId }} />
    case 'new': return <NewThreadScreen key={`${route.nodeId ?? ''}:${route.projectId ?? ''}`} nodeId={route.nodeId} projectId={route.projectId} />
    case 'settings': return <SettingsScreen />
    case 'terminal': return <TerminalScreen key={`${route.nodeId}:${route.threadId}`} nodeId={route.nodeId} threadId={route.threadId} />
  }
}

function Gate({ initialRoutes }: { initialRoutes?: Route[] }) {
  const account = useAccount()
  useVisualViewport()
  if (account.status !== 'signed-in') return <SignInScreen />
  return <RouterProvider initial={initialRoutes}><MousseLinksProvider><Screen /></MousseLinksProvider></RouterProvider>
}

export interface AppProps {
  connection: MousseConnection
  /** Start somewhere other than the thread list (tests and screenshots). */
  initialRoutes?: Route[]
  /** Tests tune the waits of joining the computers on its own. */
  joinOptions?: ConnectionProviderProps['joinOptions']
}

export function App({ connection, initialRoutes, joinOptions }: AppProps) {
  return (
    <AppearanceProvider>
      <ConnectionProvider connection={connection} joinOptions={joinOptions}>
        <div className="m-app"><ErrorBoundary what="Mousse"><Gate initialRoutes={initialRoutes} /><SelectionReplyButton /></ErrorBoundary></div>
      </ConnectionProvider>
    </AppearanceProvider>
  )
}
