import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isEngineConnection } from '../connection/createEngineConnection'
import { NO_ENGINE_MESSAGE } from '../connection/noEngine'
import type { MousseConnection } from '../connection/types'
import { ConnectionProvider, useConnection } from './hooks/connection'
import { PlusProvider, usePlus } from './hooks/plus'
import type { PlusProfile } from '../net/engine/contract'
import type { PlusApi } from '../plus/plusApi'
import { AppearanceProvider } from './hooks/useAppearance'
import { useVisualViewport } from './hooks/useVisualViewport'
import { RouterProvider, useRouter, type Route } from './state/router'
import { useIsWide } from './hooks/useMediaQuery'
import { NAV_MS, NAV_SHIFT_PX, useEnterOnChange } from './lib/transitions'
import { useOverscrollStretch } from './lib/overscroll'
import { PlusSignInScreen } from './screens/PlusSignInScreen'
import { GroupsScreen } from './groups/GroupsScreen'
import { JOIN_WITH_LINK, joinWanted, OPENING, useJoinWithLink } from './groups/GroupsTree'
import { useGroupsEntry } from './groups/useGroups'
import { HomeScreen } from './screens/HomeScreen'
import { NewThreadScreen } from './screens/NewThreadScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { ChangelogScreen } from './changelog/ChangelogScreen'
import { UsageScreen } from './usage/UsageScreen'
import { WhatsNewSheet } from './changelog/WhatsNewSheet'
import { PairComputerScreen } from './screens/PairComputerScreen'
import { ConnectionSpeedScreen, type SpeedEngine } from './screens/ConnectionSpeedScreen'
import { MousseIdProfileScreen } from './screens/MousseIdProfileScreen'
import { AccountLine } from './components/ProfileAvatar'
import { suggestUsername } from '../plus/profile'
import { AccountComputersScreen, AccountConnectScreen } from './screens/AccountComputersScreen'
import { ErrorBoundary } from './components/ErrorBoundary'
import { FileViewerHost } from './components/FileViewer'
import { LinkOrigin, MousseLinksProvider } from './links/MousseLinks'
import { listenForPairLinks, usePendingPairLink } from './links/pairLinks'
import { Capacitor } from '@capacitor/core'
import { ShareShortcuts, ShareTarget } from './share/ShareTarget'
import { Button, MousseLogo, Notice } from './components/primitives'
import { ToastHost } from './toast/ToastHost'
import { VoicePillSheet } from './speech/VoicePillSheet'
import { LinkMenuHost } from './links/LinkMenu'
import { ReportHost } from './reports/ReportSheet'
import { ReportsProvider } from './reports/reportsContext'
import { YourReportsScreen } from './reports/YourReportsScreen'
import type { Reports } from '../reports/filedReports'
import './theme/fonts.css'
import './theme/tokens.css'
import './theme/app.css'
import './theme/timeline.css'
import { plusLinked } from '../net/engine/contract'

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
    case 'accountConnect': return `accountConnect:${route.identity}`
    case 'settings': return ['settings', route.page, route.nodeId, route.kind].filter(Boolean).join(':')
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
    case 'thread': return <HomeScreen selected={{ nodeId: route.nodeId, threadId: route.threadId, ...(route.panel ? { panel: route.panel, path: route.path, file: route.file, pullRequest: route.pullRequest, list: route.list } : {}) }} />
    case 'bot': return <HomeScreen selectedBot={{ nodeId: route.nodeId, botId: route.botId, ...(route.panel ? { panel: route.panel } : {}) }} />
    case 'new': return <NewThreadScreen key={`${route.nodeId ?? ''}:${route.projectId ?? ''}`} nodeId={route.nodeId} projectId={route.projectId} />
    case 'settings': return <SettingsScreen page={route.page} nodeId={route.nodeId} kind={route.kind} />
    case 'usage': return <UsageScreen />
    case 'changelog': return <ChangelogScreen />
    case 'pair':
      return isEngineConnection(connection)
        ? <PairComputerScreen connection={connection} onPaired={() => router.reset({ name: 'home' })} onClose={router.pop} />
        : <HomeScreen />
    case 'plusSignIn':
      return <PlusSignInRoute onClose={router.pop} />
    case 'profile':
      return <ProfileRoute choose={!!route.choose} />
    case 'computers':
      return <AccountComputersRoute />
    case 'accountConnect':
      return connection.accounts
        ? <AccountConnectScreen
            accounts={connection.accounts}
            identity={route.identity}
            name={route.computerName}
            onDone={() => router.reset({ name: 'home' })}
            onBack={router.pop}
          />
        : <HomeScreen />
    case 'reports': return <YourReportsScreen onBack={router.pop} />
    case 'speed': {
      // The demo build has no engine: it brings made-up data for this screen instead.
      const speed: SpeedEngine | undefined = isEngineConnection(connection) ? connection : (connection as { speedDemo?: SpeedEngine }).speedDemo
      return speed
        ? <ConnectionSpeedScreen connection={speed} identity={route.nodeId} name={route.computerName} onBack={router.pop} />
        : <HomeScreen />
    }
  }
}

/** Settings › Sign in with Mousse ID: the browser sign-in at once; Back, Cancel and Continue return to Settings. */
function PlusSignInRoute({ onClose }: { onClose(): void }) {
  const plus = usePlus()
  const router = useRouter()
  // Continue reads the status and profile before it moves on: once only, and never after this screen has closed
  // (Android Back meanwhile), so it can't pop or replace a screen opened since.
  const open = useRef(false)
  const continuing = useRef(false)
  useEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])
  if (!plus.api || !plus.status) return <HomeScreen />
  const done = () => {
    if (continuing.current) return
    continuing.current = true
    // The status first, so the profile is read for the new link even if the provider hadn't seen it yet.
    void plus.refresh().then(() => plus.refreshProfile()).then((profile) => {
      if (!open.current) return
      // No Mousse ID yet: choose one now (or later, from Settings).
      if (profile && !profile.username) router.replace({ name: 'profile', choose: true })
      else onClose()
    }, () => { if (open.current) onClose() })
  }
  return <PlusSignInScreen api={plus.api} status={plus.status} autoStart onClose={onClose} onDone={done} />
}

/** The Mousse ID profile: Choose your Mousse ID after a sign-in from Settings, or Settings › Mousse ID. */
function ProfileRoute({ choose }: { choose: boolean }) {
  const plus = usePlus()
  const router = useRouter()
  if (!plus.api || !plus.profile) return <SettingsScreen />
  const link = plus.link
  return (
    <MousseIdProfileScreen
      // Another link (Mousse ID address or account) starts the editor afresh, and a save the old one finishes then is
      // kept for the link it was made for, which is no longer shown.
      key={link ?? ''}
      api={plus.api}
      profile={plus.profile}
      mode={choose ? 'choose' : 'edit'}
      suggestion={suggestUsername(plus.status?.linkedAccount)}
      {...(plus.status?.url ? { url: plus.status.url } : {})}
      onSaved={(saved) => plus.acceptProfile(saved, link)}
      onDone={router.pop}
      onLeave={router.pop}
    />
  )
}

/** Settings › Your computers: the account's computers, with Connect on each. */
function AccountComputersRoute() {
  const connection = useConnection()
  const router = useRouter()
  const plus = usePlus()
  if (!connection.accounts) return <HomeScreen />
  return (
    <AccountComputersScreen
      accounts={connection.accounts}
      account={<AccountLine profile={plus.profile} email={plus.status?.linkedAccount} settled={plus.profileSettled} />}
      onConnect={(identity, computerName) => router.push({ name: 'accountConnect', identity, computerName })}
      onPair={isEngineConnection(connection) ? () => router.push({ name: 'pair' }) : undefined}
      onBack={router.pop}
    />
  )
}

/** A pairing link opened from outside the app, once the app is open: the pairing screen comes up and takes it. */
function PairLinkOpener() {
  const connection = useConnection()
  const router = useRouter()
  const link = usePendingPairLink()
  const onPairScreen = router.route.name === 'pair'
  useEffect(() => {
    if (link && !onPairScreen && isEngineConnection(connection)) router.push({ name: 'pair' })
  }, [link, onPairScreen, connection, router])
  return null
}

/** A paired computer or a linked account admits Home. Groups has its own opt-in screen. */
function Gate({ initialRoutes }: { initialRoutes?: Route[] }) {
  const connection = useConnection()
  const plus = usePlus()
  const [entered, setEntered] = useState(false)
  // A sign-in under way keeps its screen up, through "Linked to …", until Continue.
  const [signingIn, setSigningIn] = useState(false)
  const [pairing, setPairing] = useState(false)
  // Signed in with no Mousse ID yet: Choose your Mousse ID comes before the app.
  const [choosing, setChoosing] = useState(false)
  const continuing = useRef(false)
  useVisualViewport()

  const linked = plusLinked(plus.status)
  // Signed out in Settings: back to the first screen, unless a paired computer keeps the app open.
  const wasLinked = useRef(linked)
  useEffect(() => {
    if (wasLinked.current && !linked) {
      setEntered(false)
      setPairing(false)
      setChoosing(false)
    }
    wasLinked.current = linked
  }, [linked])

  const app = <RouterProvider initial={initialRoutes}><MousseLinksProvider><Screen /><FileViewerHost /><WhatsNewSheet /><ShareTarget /><ShareShortcuts /><PairLinkOpener /></MousseLinksProvider></RouterProvider>
  const engine = isEngineConnection(connection)
  const plusApi = plus.status === null ? undefined : plus.api

  const admitted = entered || connection.hasPairedComputers() || (linked && !signingIn)
  // A pairing link opened before the app is open: the pairing screen takes it, in place of the sign-in screen.
  const pairLink = usePendingPairLink()
  useEffect(() => {
    if (pairLink && engine && !admitted) setPairing(true)
  }, [pairLink, engine, admitted])
  const checking = !!plusApi && plus.status === undefined
  const { entry, directory } = useGroupsEntry(!admitted && !checking)
  // A fresh install has no Groups of its own to open, but a link to one: that opens them, and then the join sheet.
  const link = useJoinWithLink()
  const { arrived } = link
  useEffect(() => {
    if (!entry) return
    const go = joinWanted() && !pairing && !signingIn
    arrived(!go)
    if (go) entry.open()
  }, [entry, pairing, signingIn, arrived])
  const groupsButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (!restoreFocus.current || directory) return
    const cancel = () => { restoreFocus.current = false }
    if (admitted || pairing || signingIn || document.activeElement !== document.body) return cancel()
    if (groupsButton.current) {
      cancel()
      groupsButton.current.focus()
      return
    }
    // Back can precede the foreground identity reply that restores the button.
    document.addEventListener('focusin', cancel, { once: true })
    return () => document.removeEventListener('focusin', cancel)
  }, [directory, entry, admitted, pairing, signingIn])

  // Share Android Back handling and the viewer of opened files. No app routes, computer views or link handlers.
  if (entry && directory) {
    const back = () => {
      restoreFocus.current = true
      entry.close()
    }
    return <RouterProvider><GroupsScreen directory={directory} onBack={back} /><FileViewerHost /></RouterProvider>
  }
  if (choosing && linked && plus.api && plus.profile) {
    // The editor is keyed by its link, so a save it finishes is kept only for that link.
    const chooseLink = plus.link
    return (
      <MousseIdProfileScreen
        key={chooseLink ?? ''}
        api={plus.api}
        profile={plus.profile}
        mode="choose"
        suggestion={suggestUsername(plus.status?.linkedAccount)}
        {...(plus.status?.url ? { url: plus.status.url } : {})}
        onSaved={(saved) => plus.acceptProfile(saved, chooseLink)}
        onDone={() => setChoosing(false)}
        onLeave={() => setChoosing(false)}
      />
    )
  }
  if (admitted) return app
  if (checking) return <main className="m-screen" aria-busy="true" />
  const joins = link.offered || link.opening || !!link.trouble
  const groupsEntry = (entry || joins) && !pairing && !signingIn && (
    <div className="m-plus__text">
      {!entry && link.trouble && <Notice>{link.trouble}</Notice>}
      {!entry && link.opening ? <p role="status">{OPENING}</p> : (entry || link.offered) && (
        <>
          <Button block ref={groupsButton} aria-describedby="groups-hint" onClick={entry ? entry.open : link.open}>{entry ? 'Open Groups' : JOIN_WITH_LINK}</Button>
          <p id="groups-hint">Use your own server without signing in.</p>
        </>
      )}
    </div>
  )
  if (plusApi && !pairing) {
    return (
      <PlusSignInScreen
        api={plusApi}
        status={plus.status}
        groupsEntry={groupsEntry}
        onBusy={setSigningIn}
        onPair={engine ? () => setPairing(true) : undefined}
        onDone={() => {
          // Once: a second Continue while the profile is read queues nothing more.
          if (continuing.current) return
          continuing.current = true
          let link: string | undefined
          const enter = (profile?: PlusProfile | null) => {
            continuing.current = false
            // Signed out (or another link) while the profile was read: this sign-in no longer lets the app in.
            if (!link || plus.currentLink() !== link) return
            if (profile && !profile.username) setChoosing(true)
            setSigningIn(false)
            setEntered(true)
          }
          // The shared status first (Settings shows the account even if no event came), then the profile for that
          // new link. No Mousse ID yet: choose one first (Not now goes on into the app; Settings offers it later).
          plus.refresh().then(() => {
            link = plus.currentLink()
            return plus.refreshProfile()
          }).then(enter, () => enter())
        }}
      />
    )
  }
  if (engine) {
    return (
      <PairComputerScreen
        connection={connection}
        groupsEntry={groupsEntry}
        onPaired={() => setEntered(true)}
        onClose={plusApi ? () => setPairing(false) : undefined}
      />
    )
  }

  if (groupsEntry) {
    return (
      <main className="m-screen m-pair">
        <div className="m-pair__panel">
          <div className="m-pair__brand"><MousseLogo size={64} /><h1>Mousse</h1></div>
          {groupsEntry}
        </div>
      </main>
    )
  }
  return <main className="m-screen m-pair"><p className="m-muted">{NO_ENGINE_MESSAGE}</p></main>
}

export interface AppProps {
  connection: MousseConnection
  /** Start somewhere other than the thread list (tests and screenshots). */
  initialRoutes?: Route[]
  /** Mousse Plus calls; the engine's own by default. The demo build and tests pass a fake. */
  plus?: PlusApi
  /** The problem reports filed from here, through Plus; the app's own by default. The demo build and tests pass a fake. */
  reports?: Reports
}

/** Marks the page wide (html[data-wide]) for the split view's and sheets' styles in app.css, by the screens' own rule. */
function useWideMarker(): void {
  const wide = useIsWide()
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-wide', wide)
    return () => document.documentElement.removeAttribute('data-wide')
  }, [wide])
}

export function App({ connection, initialRoutes, plus, reports }: AppProps) {
  // Android's stretch at the ends of the lists (iOS bounces them itself).
  useOverscrollStretch()
  // Pairing links opened from outside the app, whichever screen is up (links/pairLinks.ts).
  useEffect(() => (Capacitor.isNativePlatform() ? listenForPairLinks() : undefined), [])
  // A phone turned sideways keeps one pane: the styles follow the same rule as the screens.
  useWideMarker()
  return (
    <AppearanceProvider>
      <ConnectionProvider connection={connection}>
        <ReportsProvider reports={reports}>
          <PlusProvider api={plus ?? (isEngineConnection(connection) ? connection.plus : undefined)}>
            <div className="m-app"><ErrorBoundary what="Mousse"><Gate initialRoutes={initialRoutes} /></ErrorBoundary></div>
          </PlusProvider>
          {/* Every screen's toasts, in one place over the page (toast/toastStore.ts: showToast). */}
          <ToastHost />
          <VoicePillSheet />
          {/* A held web link's menu (links/LinkMenu.tsx: Copy link, Open, Share), for every screen's messages. */}
          <LinkMenuHost />
          {/* The problem report (reports/ReportSheet.tsx), outside the app's error boundary so a failed screen can be reported. */}
          <ReportHost />
        </ReportsProvider>
      </ConnectionProvider>
    </AppearanceProvider>
  )
}
