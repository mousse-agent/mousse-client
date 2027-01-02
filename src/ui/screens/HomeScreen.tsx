import { openBrowserFullscreen } from './ThreadPanelViews'
import { shownStatus } from '../../connection/lists'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { RECONNECTING_HINT_MS, type ComputerView } from '../../connection/computerStore'
import { deviceNetworkSignals } from '../../connection/networkSignals'
import type { ListBot } from '../../connection/bots'
import { computerSystem } from '../../connection/accountComputers'
import type { Computer, ComputerSession, ListChat, ListProject, ListThread, Project } from '../../connection/types'
import { useComputer, useComputers, useComputerViews, useConnection, useConnectionContext, useSpeech } from '../hooks/connection'
import { useHeldFor } from '../hooks/useHeldFor'
import { useIsWide } from '../hooks/useMediaQuery'
import type { ListedProject } from '../github/ProjectPullRequests'
import { useRouter, type BotPageTab, type BotPanel, type LinkedPullRequest, type Route, type ThreadPanelKind, type ThreadPanelView } from '../state/router'
import { EmptyState } from '../components/EmptyState'
import { usePlus } from '../hooks/plus'
import { AccountLine } from '../components/ProfileAvatar'
import { isEngineConnection } from '../../connection/createEngineConnection'
import { AccountComputerList } from './AccountComputersScreen'
import { SavedThreadPreview, useSavedThread } from './SavedThreadPreview'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { ChevronLeft, CircleGauge, Folder, FolderPlus, MoreHorizontal, Plus, Settings, Terminal } from '../components/icons'
import { Button, IconButton, MousseLogo, Notice, Spinner, TopBar } from '../components/primitives'
import { waysIn } from '../groups/GroupsTree'
import { KeptAdds, lostFullAccess, ownerComputer, OwnerComputers } from '../groups/ownerAdds'
import { useGroups } from '../groups/useGroups'
import { useWaitsToGo } from '../groups/sendWaiting'
import { WaitingWatch } from '../groups/Waiting'
import { listenToNotice, mayBeAsked, OPEN_GROUPS_EVENT } from '../groups/waitingNotices'
import { Sidebar, type RowComputer } from '../sidebar/Sidebar'
import { useLastThread } from '../sidebar/lastThread'
import { HomeDock, TAB_META, type DockAction } from '../sidebar/HomeDock'
import { NewProjectSheet } from '../sidebar/NewProjectSheet'
import { DOCK_TABS, dockTabOf, mergedKey, mergeLists, savedListView, saveListView, savedTab, saveTab, splitKey, type DockTab, type SidebarTab } from '../sidebar/model'
import { TAB_MS, TAB_SHIFT_PX, useEnterOnChange } from '../lib/transitions'
import { useProjectIcons } from '../sidebar/projectIcons'
import { loadLastComputer, saveLastComputer } from '../lib/composerPrefs'
import { loadLastBotComputer } from '../bots/newBotFlow'
import type { NewBotComputer } from '../bots/NewBotSheet'
import { isOffline, threadComputers } from '../lib/newThread'
import type { ThreadMenu } from '../components/ThreadComposer'
import { ThreadView } from './ThreadView'
import type { ReadingPlace } from '../lib/readingPlace'
import { ThreadPanelPage, type PanelOffers } from './ThreadPanels'
import { ThreadOptionsHost } from '../sidebar/ThreadOptionsHost'
import { useThreadBatch } from '../sidebar/ThreadBatch'
import type { ThreadOptionsResult } from '../sidebar/ThreadOptionsSheet'
import { BotHeader } from '../bots/BotHeader'
import { BotBoundary } from '../bots/BotBoundary'
import { BotThreadHeader } from '../bots/BotThreadHeader'
import { Mascot } from '../bots/Mascot'
import type { BotMenuView } from '../bots/BotMenuSheet'
import { botChatActivity, botHeaderLink, botHeaderStatus, type BotHeaderLink } from '../bots/botChatShape'
import { ConnectionNotice, connectionProblem } from '../components/ConnectionNotice'
import { useSwipePage } from '../hooks/useSwipeOpen'
import { showToast } from '../toast/toastStore'
import { MarkdownWebLinkOpener } from '../timeline/Markdown'
import { openLink } from '../timeline/actions'
import { parseGitHubPageUrl } from '../lib/pullRequestLinks'
import { plusLinked } from '../../net/engine/contract'
import { plusErrorText } from '../../plus/plusApi'
import { isLimited, mayWrite, refusalText } from '../../net/accessByPerson'

// Bot chat and its heavy sheets load on demand, keeping initial phone startup fast.
const BotChat = lazy(() => import('../bots/BotChat').then((module) => ({ default: module.BotChat })))
const BotPage = lazy(() => import('../bots/BotPage').then((module) => ({ default: module.BotPage })))
const BotBrowserPage = lazy(() => import('../bots/BotBrowserPage').then((module) => ({ default: module.BotBrowserPage })))
const BotMemorySheet = lazy(() => import('../bots/BotMemorySheet').then((module) => ({ default: module.BotMemorySheet })))
const BotMenuSheet = lazy(() => import('../bots/BotMenuSheet').then((module) => ({ default: module.BotMenuSheet })))
const NewBotSheet = lazy(() => import('../bots/NewBotSheet').then((module) => ({ default: module.NewBotSheet })))

/** How often the home screen reads the account's computers again, to notice one coming online. */
export const COMPUTERS_REFRESH_MS = 30_000
const emptyLists = mergeLists([])

/** Why the link to a computer is down, as the per-computer screen said it. */
function lostMessage(name: string, view: ComputerView): string {
  if (view.link === 'open' && view.access?.level === 'off') return `${name}: ${refusalText(view.access)}`
  if (view.link === 'error') return view.error ?? `Could not connect to ${name}.`
  if (view.link === 'open' && view.listsError) return `Could not load threads from ${name}: ${view.listsError}`
  return view.error ? `Lost the connection to ${name}: ${view.error}` : `Lost the connection to ${name}.`
}

/** The thread shown, with its page open at `panel` (ThreadPanels.tsx); in Files, at the folder `path` or the `file`. */
export interface SelectedThread { nodeId: string; threadId: string; panel?: ThreadPanelView; path?: string; file?: string; pullRequest?: LinkedPullRequest; list?: boolean }

/** Takes a chat shown beside the list off the stack, with any page open over it: wide, a chat opens in its place. */
const besideList = (route: Route) => route.name === 'thread' || route.name === 'bot'

/**
 * The home screen: one list of threads from all the user's computers, like the desktop sidebar.
 * Each row names its computer; a computer that is offline keeps its threads listed from the lists
 * saved on this phone. Opening a thread shows it on its computer, side by side at 768px and wider.
 */
export function HomeScreen({ selected, selectedBot }: { selected?: SelectedThread; selectedBot?: { nodeId: string; botId: string; panel?: BotPanel } }) {
  const router = useRouter()
  const wide = useIsWide()
  const computers = useComputers()
  const connection = useConnection()
  const plus = usePlus()
  const [tab, setTab] = useState<SidebarTab>(savedTab)
  // A tab switched slides its list in from the side of that tab in the bar; Threads and Projects (one tab) crossfade.
  const listView = useRef<HTMLDivElement>(null)
  useEnterOnChange(listView, tab, (from, to) => Math.sign(DOCK_TABS.indexOf(dockTabOf(to)) - DOCK_TABS.indexOf(dockTabOf(from))) * TAB_SHIFT_PX, TAB_MS)
  const [newBotOpen, setNewBotOpen] = useState(false)
  const [addGroup, setAddGroup] = useState(0)
  // The computer New project was opened for: the sheet stays with it, also while that computer is out of reach.
  const [newProject, setNewProject] = useState<{ open: boolean; nodeId: string }>()
  const closeNewProject = useCallback(() => setNewProject((now) => now && { ...now, open: false }), [])
  // The bot whose long-press options are open in the Chats tab (merged key).
  const [botOptionsKey, setBotOptionsKey] = useState<string>()
  // The thread whose options are open (its merged key).
  const [optionsKey, setOptionsKey] = useState<string>()
  // Opened by `/rename` in the thread: on its rename box alone.
  const [renaming, setRenaming] = useState(false)
  // What a change to threads (a swipe, the selection bar, a thread's options) did: a toast, with Undo while it can.
  const optionsResult = useCallback((result: ThreadOptionsResult | { error: string }) => {
    if ('error' in result) return showToast({ tone: 'error', message: result.error })
    return showToast({ message: result.message, ...(result.failed ? { tone: 'error' as const } : {}), ...(result.undo ? { action: { label: 'Undo', run: result.undo } } : {}) })
  }, [])
  const closeOptions = useCallback(() => setOptionsKey(undefined), [])
  const openOptions = useCallback((thread: ListThread) => { setRenaming(false); setOptionsKey(thread.id) }, [])

  const enrolled = useMemo(() => threadComputers(computers.data ?? []), [computers.data])
  const byNode = useMemo(() => new Map(enrolled.map((computer) => [computer.nodeId, computer])), [enrolled])
  // Computers reported online connect and stay connected; the others show their saved lists.
  const entries = useMemo(() => enrolled.map((computer) => ({ nodeId: computer.nodeId, connect: computer.online })), [enrolled])
  const views = useComputerViews(entries)
  const reload = computers.reload

  // Notice a computer coming online, or one that removed this phone, without a refresh button.
  useEffect(() => {
    const timer = setInterval(reload, COMPUTERS_REFRESH_MS)
    const off = deviceNetworkSignals.onChange(reload)
    const offLan = connection.onComputersChange?.(reload)
    return () => { clearInterval(timer); off(); offLan?.() }
  }, [reload, connection])
  // Which computers came through the account changes after the engine lists them: read it again then.
  const [, setAccountsSeen] = useState(0)
  useEffect(() => connection.accounts?.onChange(() => setAccountsSeen((n) => n + 1)), [connection])
  const troubled = [...views.values()].filter((view) => view.link === 'error' || view.link === 'removed').map((view) => view.nodeId).join(',')
  useEffect(() => {
    if (troubled) reload()
  }, [troubled, reload])

  const sources = useMemo(
    () => enrolled.flatMap((computer) => {
      const view = views.get(computer.nodeId)
      return view?.lists && view.link !== 'removed' ? [{ nodeId: computer.nodeId, lists: view.lists }] : []
    }),
    [enrolled, views],
  )
  const lists = useMemo(() => (sources.length ? mergeLists(sources) : undefined), [sources])
  const selectedKey = selected && mergedKey(selected.nodeId, selected.threadId)
  const lastThread = useLastThread(selectedKey, lists ?? emptyLists)
  // Discover phone Groups even when there is no computer to supply the dock.
  // The Groups tab keeps this same subscription and sheet as computer lists come and go.
  // A bot of this person's may wait for a yes, or a message of theirs to go: then Groups is read on every tab.
  const waitsToGo = useWaitsToGo()
  const directory = useGroups(tab === 'groups' || (!!computers.data && !lists) || mayBeAsked() || waitsToGo, undefined, plusLinked(plus.status))
  async function signIn() {
    if (plus.api && plusLinked(plus.status)) {
      // Plus no longer takes this link. While it is held, the sign-in screen would see it and say it is done.
      try {
        await plus.api.unlink(plus.status?.url)
      } catch (cause) {
        return showToast({ key: 'plus-sign-in', tone: 'error', message: `Couldn’t sign in: ${plusErrorText(cause)}` })
      }
      await plus.refresh()
    }
    router.push({ name: 'plusSignIn' })
  }
  const ownerComputers = useMemo(() => enrolled.flatMap((computer) => ownerComputer(computer, views.get(computer.nodeId))), [enrolled, views])
  const lostComputers = useMemo(() => enrolled.flatMap(({ nodeId }) => (lostFullAccess(views.get(nodeId)) ? [nodeId] : [])), [enrolled, views])
  const showDock = !!lists || !!directory?.session.creation
  const connected = enrolled.filter((computer) => views.get(computer.nodeId)?.link === 'open').map((computer) => computer.nodeId).join('\n')
  const storeOf = useRef(useConnectionContext().computer)
  const loadArchived = useCallback(() => {
    for (const nodeId of connected ? connected.split('\n') : []) void storeOf.current(nodeId).loadArchived().catch(() => undefined)
  }, [connected])
  // Rows name their computer when there are several, and when one can't be reached: its rows are what says so.
  const labelled = enrolled.length > 1 || enrolled.some((computer) => isOffline(computer, views.get(computer.nodeId)))
  const computerOf = useCallback((key: string): RowComputer | undefined => {
    const nodeId = splitKey(key)?.nodeId
    const computer = nodeId ? byNode.get(nodeId) : undefined
    if (!computer) return undefined
    const view = views.get(computer.nodeId)
    return { name: computer.name, system: computerSystem(computer.platform), offline: isOffline(computer, view), ...(isLimited(view?.access) ? { reads: true } : {}) }
  }, [byNode, views])

  const listHidden = !wide && !!(selected || selectedBot)
  // Archived from inside (`/archive`), a thread that fills the screen closes, back to the list, where Undo is.
  const closeArchived = (keys: readonly string[]) => { if (!wide && selectedKey && keys.includes(selectedKey)) router.pop() }
  const batch = useThreadBatch({ lists, inView: !listHidden, views, computerOf, onResult: optionsResult, onOptions: openOptions, onArchived: closeArchived })
  const stopSelecting = batch.stop
  // Leaving the list (a thread or bot opens over it on a phone; Settings unmounts it) takes back the Undo of the last
  // archive: it is offered only while the list it changed is in view.
  const withdrawUndo = batch.withdrawUndo
  useEffect(() => { if (listHidden) withdrawUndo() }, [listHidden, withdrawUndo])
  const { start: startSelecting, toggle: toggleSelected } = batch
  /** Starts selection with one thread picked: a held card, or Select in its options. */
  const selectWith = useCallback((thread: ListThread) => { startSelecting(); toggleSelected(thread) }, [startSelecting, toggleSelected])
  const changeTab = useCallback((next: SidebarTab) => {
    stopSelecting()
    setTab(next)
    saveTab(next)
    if (next === 'projects' || next === 'threads') saveListView(next)
  }, [stopSelecting])
  // What waits in Groups is opened from a toast or a notification, on whatever screen the person is.
  const openGroups = useRef(() => {})
  openGroups.current = () => {
    changeTab('groups')
    router.reset()
  }
  useEffect(() => {
    const open = () => openGroups.current()
    window.addEventListener(OPEN_GROUPS_EVENT, open)
    const stop = listenToNotice()
    return () => {
      window.removeEventListener(OPEN_GROUPS_EVENT, open)
      stop()
    }
  }, [])
  // The bar's Threads tab opens the list or the projects, whichever it showed last.
  const pickDockTab = useCallback((next: DockTab) => {
    if (next === 'threads') {
      if (tab !== 'threads' && tab !== 'projects') changeTab(savedListView())
      return
    }
    changeTab(next)
  }, [tab, changeTab])
  const swapView = useCallback(() => changeTab(tab === 'projects' ? 'threads' : 'projects'), [tab, changeTab])
  const projectIcons = useProjectIcons(lists?.projects, useCallback((nodeId: string) => {
    const view = views.get(nodeId)
    return view?.link === 'open' ? view.session : undefined
  }, [views]))

  const open = selected ?? selectedBot
  const show = useCallback((nodeId: string, threadId: string) => {
    saveLastComputer(nodeId)
    const route = { name: 'thread' as const, nodeId, threadId }
    if (open && wide) router.unwind(besideList, route)
    else router.push(route)
  }, [open, wide, router])
  const openBot = useCallback((bot: ListBot) => {
    const key = splitKey(bot.id)
    if (!key) return
    const route = { name: 'bot' as const, nodeId: key.nodeId, botId: key.id }
    if (open && wide) router.unwind(besideList, route)
    else router.push(route)
  }, [open, wide, router])
  // New bot and new project are made on the computer last used, or the first one online.
  const full = enrolled.filter((computer) => !isLimited(views.get(computer.nodeId)?.access))
  const online = full.filter((computer) => !isOffline(computer, views.get(computer.nodeId)))
  const last = loadLastComputer()
  const createComputer = online.find((computer) => computer.nodeId === last) ?? online[0]
  const projectCreated = useCallback((_project: Project) => {
    closeNewProject()
    // The project shows on the Projects tab once the computer's lists say so.
    changeTab('projects')
  }, [changeTab, closeNewProject])
  const created = useCallback((bot: ListBot, nodeId: string) => {
    setNewBotOpen(false)
    const route = { name: 'bot' as const, nodeId, botId: bot.id }
    if (open && wide) router.unwind(besideList, route)
    else router.push(route)
  }, [open, wide, router])
  // New bot's Computer step: every computer, with its bots while connected and whether it lists any.
  const botComputers = useMemo((): NewBotComputer[] => enrolled.filter((computer) => !isLimited(views.get(computer.nodeId)?.access)).map((computer) => {
    const view = views.get(computer.nodeId)
    const offline = isOffline(computer, view)
    const bots = !offline && view?.link === 'open' ? view.session?.bots : undefined
    return { nodeId: computer.nodeId, name: computer.name, offline, ...(bots ? { bots } : {}), hasBots: !!view?.lists?.bots.length }
  }), [enrolled, views])

  const openThread = useCallback((thread: ListThread) => {
    const key = splitKey(thread.id)
    if (key) show(key.nodeId, key.id)
  }, [show])
  const openChat = useCallback((chat: ListChat) => {
    const key = splitKey(chat.id)
    if (!key) return
    if (chat.network || !chat.threadId) {
      showToast({ key: 'space-chat', message: `“${chat.name}” is a Space conversation. Open it in Mousse on ${byNode.get(key.nodeId)?.name ?? 'the computer'}.` })
      return
    }
    const thread = splitKey(chat.threadId)
    if (thread) show(thread.nodeId, thread.id)
  }, [show, byNode])
  const newThreadIn = useCallback((project: ListProject) => {
    const key = splitKey(project.id)
    if (key) router.push({ name: 'new', nodeId: key.nodeId, projectId: key.id })
  }, [router])

  const pages = (
    <>
      <IconButton label="Usage limits" onClick={() => router.push({ name: 'usage' })}><CircleGauge /></IconButton>
      <IconButton label="Settings" onClick={() => router.push({ name: 'settings' })}><Settings /></IconButton>
    </>
  )
  // The dock's round button makes what the open tab lists. It stays where it is on every tab, dimmed when there is
  // nothing it can make, so the tabs never shift under a thumb.
  const actions: Record<typeof tab, DockAction> = {
    projects: { label: 'New project', icon: FolderPlus, disabled: !createComputer, onClick: () => createComputer && setNewProject({ open: true, nodeId: createComputer.nodeId }) },
    threads: { label: 'New thread', icon: Plus, disabled: !full.length, onClick: () => router.push({ name: 'new' }) },
    chats: { label: 'New bot', icon: Plus, disabled: !createComputer, onClick: () => setNewBotOpen(true) },
    groups: { label: 'Add a Group', icon: Plus, disabled: directory?.status !== 'ready' || !waysIn(directory.session).length, onClick: () => setAddGroup((taps) => taps + 1) },
  }

  const sidebar = (lists || (showDock && tab === 'groups')) && (
    <ErrorBoundary what={tab === 'chats' ? 'the Bots tab' : tab === 'projects' ? 'the Projects tab' : tab === 'groups' ? 'the Groups tab' : 'the thread list'} resetKey={tab}>
      <OwnerComputers.Provider value={ownerComputers}>{directory && <KeptAdds directory={directory} lost={lostComputers} />}<Sidebar
        lists={lists ?? emptyLists}
        directory={directory}
        tab={tab}
        selectedId={selectedKey}
        lastThread={lastThread}
        onOpenThread={openThread}
        onOpenChat={openChat}
        onNewThread={newThreadIn}
        onOpenBot={lists ? openBot : undefined}
        onBotOptions={(bot) => setBotOptionsKey(bot.id)}
        onNewBot={() => setNewBotOpen(true)}
        canMakeBots={!!createComputer}
        {...(selectedBot ? { selectedBotId: mergedKey(selectedBot.nodeId, selectedBot.botId) } : {})}
        {...(full.length ? { onArchived: loadArchived } : {})}
        order="recent"
        {...(labelled ? { computerOf } : {})}
        threadComputerOf={computerOf}
        onThreadOptions={openOptions}
        {...(batch.selection ? { selection: batch.selection } : {})}
        onToggleSelect={batch.toggle}
        onStartSelect={selectWith}
        onSwipeArchive={batch.archiveThread}
        projectIcons={projectIcons}
        onSwapView={swapView}
        addGroup={addGroup}
        {...(plus.api && plus.status && (!plusLinked(plus.status) || directory?.problem === 'signed_out') ? { onSignIn: () => void signIn() } : {})}
      /></OwnerComputers.Provider>
    </ErrorBoundary>
  )

  // Keep computer errors and retries available independently of phone Groups.
  let computerState: ReactNode = null
  if (!lists && !computers.data) {
    computerState = computers.error
      ? <><Notice>{computers.error}</Notice><Button onClick={reload}>Try again</Button></>
      : <div className="m-loading"><Spinner label="Loading" /></div>
  } else if (!sidebar && connection.accounts && plusLinked(plus.status) && enrolled.every((computer) => {
    const link = views.get(computer.nodeId)?.link
    return !computer.online && link !== 'error' && link !== 'closed' && !!connection.accounts?.has(computer.nodeId)
  })) {
    // Signed in to Mousse Plus with nothing to open yet: the account's computers, each with where reaching it stands
    // (waiting for Allow, offline) or Connect. One that is online, or whose connection failed, shows its lists or why
    // they don't come, below.
    computerState = (
      <section className="m-home-computers" aria-labelledby="home-computers-title">
        <h2 id="home-computers-title" className="m-home-computers__title">Your computers</h2>
        <AccountComputerList
          accounts={connection.accounts}
          account={<AccountLine profile={plus.profile} email={plus.status?.linkedAccount} settled={plus.profileSettled} />}
          onConnect={(identity, computerName) => router.push({ name: 'accountConnect', identity, computerName })}
          onPair={isEngineConnection(connection) ? () => router.push({ name: 'pair' }) : undefined}
        />
      </section>
    )
  } else if (!sidebar && !enrolled.length && computers.data) {
    const anyComputer = computers.data.some((computer) => computer.kind === 'computer')
    computerState = (
      <>
        {anyComputer
          ? <EmptyState title="Your threads will show here" body="They appear once this phone can open your computers." />
          : <EmptyState title="No computers yet" body="Pair a computer in Settings, and its threads show here." />}
      </>
    )
  } else if (!lists && enrolled.length) {
    // Computers this phone can open, none with lists yet: connecting, or every one failed.
    const failed = enrolled.flatMap((computer) => {
      const view = views.get(computer.nodeId)
      // A link that is up but whose lists cannot be read is a failure too, not an endless "Connecting…".
      return view && (view.link === 'error' || view.link === 'closed' || (view.link === 'open' && view.listsError))
        ? [{ computer, view }]
        : []
    })
    const shutOut = enrolled.filter((computer) => views.get(computer.nodeId)?.link === 'removed')
    const connecting = enrolled.some((computer) => {
      const link = views.get(computer.nodeId)?.link
      const view = views.get(computer.nodeId)
      return computer.online && !view?.listsError && (link === 'connecting' || link === 'idle' || link === 'open')
    })
    computerState = (
      <>
          {failed.map(({ computer, view }) => (
          <div key={computer.nodeId} className="m-form">
            <Notice>{lostMessage(computer.name, view)}</Notice>
            {view.access?.level !== 'off' && <RetryButton nodeId={computer.nodeId} />}
          </div>
        ))}
        {shutOut.length < enrolled.length && shutOut.map((computer) => (
          <Notice key={computer.nodeId}>{`${computer.name} doesn’t let this phone in. Pair it again in Settings to see its threads.`}</Notice>
        ))}
        {connecting
          ? <div className="m-loading"><Spinner label="Connecting to your computers" /><span>Connecting…</span></div>
          : shutOut.length === enrolled.length
          ? <EmptyState title={shutOut.length === 1 ? `${shutOut[0].name} doesn’t let this phone in` : 'Your computers don’t let this phone in'} body="It was removed there. Pair it again in Settings to see your threads." />
          : !failed.length && <EmptyState title="Your computers are offline" body="Open Mousse on one of them to see its threads." />}
      </>
    )
  }

  // The open thread's own options, for `/rename` and `/archive` typed in it. An agent chat's thread has none.
  const openThreadRow = selectedKey ? lists?.threads.find((thread) => thread.id === selectedKey) : undefined
  const threadMenu = openThreadRow && !lists?.chats.some((chat) => chat.threadId === selectedKey) ? {
    rename: () => { setRenaming(true); setOptionsKey(openThreadRow.id) },
    archive: () => {
      if (openThreadRow.settled) throw new Error('This thread is archived already.')
      batch.archiveThread(openThreadRow)
    },
  } : undefined
  const selectedComputer = selected ? byNode.get(selected.nodeId) : undefined
  const createComputerName = selectedBot ? byNode.get(selectedBot.nodeId)?.name : undefined
  const pane = selected
    ? <ThreadPane nodeId={selected.nodeId} threadId={selected.threadId} panel={selected.panel} path={selected.path} file={selected.file} pullRequest={selected.pullRequest} list={selected.list} name={selectedComputer?.name ?? 'Computer'} wide={wide} menu={threadMenu} />
    : selectedBot ? <ErrorBoundary what="this bot's chat" resetKey={selectedBot.botId}><BotPane nodeId={selectedBot.nodeId} botId={selectedBot.botId} panel={selectedBot.panel} name={createComputerName ?? 'Computer'} wide={wide} /></ErrorBoundary> : null
  const threadOptions = (
    <>
      <ThreadOptionsHost
        threadKey={optionsKey}
        renaming={renaming}
        views={views}
        computerOf={computerOf}
        showComputer={labelled}
        onResult={optionsResult}
        onClose={closeOptions}
        onArchive={batch.archiveThread}
        {...(tab === 'threads' ? { onSelect: (thread: ListThread) => { closeOptions(); selectWith(thread) } } : {})}
      />
      {batch.confirm}
    </>
  )
  const botOptions = botOptionsKey ? (() => {
    const key = splitKey(botOptionsKey)
    return key ? <SidebarBotMenuHost key={botOptionsKey} nodeId={key.nodeId} botId={key.id} onClose={() => setBotOptionsKey(undefined)} onOpenBot={() => { setBotOptionsKey(undefined); router.push({ name: 'bot', nodeId: key.nodeId, botId: key.id }) }} /> : null
  })() : null
  // Mounted whether or not a computer is online now, so an open New bot keeps its draft while its computer drops.
  const newBot = (
    <NewBotHost
      open={newBotOpen}
      computers={botComputers}
      existing={lists?.bots ?? []}
      onClose={() => setNewBotOpen(false)}
      onCreated={created}
    />
  )
  const newProjectOn = newProject && byNode.get(newProject.nodeId)
  const newProjectSheet = newProject && newProjectOn && (
    <NewProjectHost
      key={`project:${newProject.nodeId}`}
      open={newProject.open}
      nodeId={newProject.nodeId}
      computerName={newProjectOn.name}
      onClose={closeNewProject}
      onCreated={projectCreated}
    />
  )
  // The app's name beside its mark, the same on every tab (the desktop's title bar brand). Screen readers get the tab's
  // heading instead, as before.
  const brand = <span className="m-topbar__brand m-topbar__brand--word"><MousseLogo size={24} /><span className="m-topbar__wordmark" aria-hidden="true">Mousse</span></span>
  // The open tab's name is read, not shown: the bar's lit icon says where you are.
  const title = <span className="m-sr-only">{TAB_META[tab].label}</span>
  const home = (
    <div className="m-home" data-dock={showDock ? '' : undefined}>
      <div className="m-scroll m-home__scroll" data-overscroll="">
        <div ref={listView} className="m-content">
          {sidebar}
          {showDock && !sidebar
            ? <div role="tabpanel" id={`m-sidebar-panel-${tab}`} aria-labelledby={`m-sidebar-tab-${dockTabOf(tab)}`}>{computerState}</div>
            : computerState}
        </div>
      </div>
      {directory && tab !== 'groups' && <WaitingWatch directory={directory} />}
      {showDock && (batch.bar ?? <HomeDock tab={tab} onTab={pickDockTab} action={actions[tab]} />)}
    </div>
  )

  if (!wide) {
    // `/rename` and `/archive` in the thread ask over it.
    if (pane) return <>{pane}{threadOptions}</>
    return (
      <main className="m-screen m-home-screen">
        <TopBar leading={brand} title={title} trailing={pages} />
        {home}
        {newBot}
        {newProjectSheet}
        {threadOptions}
        {botOptions}
      </main>
    )
  }

  return (
    <main className="m-screen m-split m-home-screen">
      <aside className="m-split__list">
        <TopBar leading={brand} title={title} trailing={pages} />
        {home}
      </aside>
      <section className="m-split__detail">
        {pane ?? (
          <div className="m-split__empty">
            {tab === 'chats' ? (
              <div className="bot-empty-page">
                <Mascot size={96} />
                <h2 className="bot-empty-page__title">Talk to your bots and agents</h2>
                <p className="bot-empty-page__body">Pick a bot or chat on the left, or make a new bot.</p>
                {createComputer && <Button variant="primary" onClick={() => setNewBotOpen(true)}>New bot</Button>}
              </div>
            ) : tab === 'groups' ? (
              <EmptyState title="Pick a Group" body="Choose a Group or one of its channels on the left." />
            ) : (
              <EmptyState title="Pick a thread" body="Choose a thread or chat, or start a new one." />
            )}
          </div>
        )}
      </section>
      {newBot}
      {newProjectSheet}
      {threadOptions}
      {botOptions}
    </main>
  )
}

/** Retries only on a click: it reads the store without subscribing, since subscribing connects. */
function RetryButton({ nodeId }: { nodeId: string }) {
  const store = useConnectionContext().computer(nodeId)
  return <Button variant="ghost" onClick={() => store.retry()}>Try again</Button>
}

/**
 * Whether the computer has a thread's panel (its files, its terminals). A check that could not reach the
 * computer is asked again once the connection is back.
 */
function useOffered(panel: { supported(): Promise<boolean> } | undefined, session: ComputerSession | undefined): boolean {
  const [offered, setOffered] = useState(false)
  useEffect(() => {
    setOffered(false)
    if (!panel) return undefined
    let live = true
    let settled = false
    const check = () => {
      panel.supported().then((yes) => {
        settled = true
        if (live) setOffered(yes)
      }, () => undefined)
    }
    check()
    const off = session?.onStateChange((state) => { if (state === 'open' && !settled) check() })
    return () => {
      live = false
      off?.()
    }
  }, [panel, session])
  return offered
}

/** The panels asked about while `active` (Changes, Pull request, Browser), as the computer answers. */
function usePanelOffers(session: ComputerSession | undefined, threadId: string, active: boolean): PanelOffers {
  const [offers, setOffers] = useState<PanelOffers>({})
  const api = session?.panels
  useEffect(() => { setOffers({}) }, [api, threadId])
  useEffect(() => {
    if (!api || !active) return undefined
    let live = true
    for (const kind of ['browser', 'changes', 'pullRequest'] as const) {
      api.offer(kind).then((offer) => {
        if (live && offer) setOffers((current) => (current[kind] ? current : { ...current, [kind]: true }))
      }, () => undefined)
    }
    return () => { live = false }
  }, [api, threadId, active])
  return offers
}

/** Whether the computer offers the Actions panel (the quick actions the thread's side card shows there) once the thread's page shows. */
function useActionsOffer(session: ComputerSession | undefined, active: boolean): PanelOffers['actions'] {
  const [offer, setOffer] = useState<PanelOffers['actions']>()
  const api = session?.quickActions
  useEffect(() => { setOffer(undefined) }, [api])
  useEffect(() => {
    if (!api || !active) return undefined
    let live = true
    api.offer().then((answer) => { if (live) setOffer(answer) }, () => undefined)
    return () => { live = false }
  }, [api, active])
  return offer
}

/** One thread on its computer: the timeline and composer once connected, or why it cannot open; its page (ThreadPanels.tsx) opens over it at `panel`. */
function ThreadPane({ nodeId, threadId, panel, path, file, pullRequest, list, name, wide, menu }: { nodeId: string; threadId: string; panel?: ThreadPanelView; path?: string; file?: string; pullRequest?: LinkedPullRequest; list?: boolean; name: string; wide: boolean; menu?: ThreadMenu }) {
  const router = useRouter()
  const computer = useComputer(nodeId)
  const { link, lists, session, store } = computer
  const connection = useConnection()
  // The saved copy, the live thread and one that opens anew are one chat to the reader: each goes on where they were.
  const place = useRef<ReadingPlace>()
  // While the link is down the thread goes on from the last one, and what is written waits for the computer, as in a
  // bot's chat. A computer not reached since the app opened has not said yet what this phone may do there: its threads
  // only show.
  const threadSession = store.latestSession()
  const connecting = link === 'idle' || link === 'connecting'
  const saved = useSavedThread(connection, nodeId, threadId, !threadSession && (connecting || !!computer.unreachable))
  const connectionNotice = <ConnectionNotice name={name} view={computer} onRetry={() => store.retry()} />
  const unseen = lists?.status[threadId]?.state === 'completed'
  const runStatus = shownStatus(lists?.threads.find((thread) => thread.id === threadId), lists?.status[threadId])
  useEffect(() => {
    const menu = session?.threadMenu
    if (!menu || !unseen) return
    let live = true
    void menu.support().then((support) => {
      if (live && support.markSeen) void menu.markSeen(threadId).catch(() => undefined)
    })
    return () => { live = false }
  }, [session, threadId, unseen])
  const chat = lists?.chats.find((entry) => entry.threadId === threadId)
  const thread = [...(lists?.threads ?? []), ...(lists?.unlisted ?? [])].find((entry) => entry.id === threadId)
  const title = chat?.name ?? thread?.title ?? 'Thread'
  // Where the thread is, like the desktop title bar's path: its project, then the computer it runs on.
  const projectName = thread?.projectId ? lists?.projects.find((entry) => entry.id === thread.projectId)?.name : undefined
  const subtitle = chat ? `Chat · ${name}` : projectName ? `${projectName} · ${name}` : name
  const back = wide ? undefined : <IconButton label="Back" onClick={router.pop}><ChevronLeft size={22} /></IconButton>

  // The page is a step of its own over the thread. A panel sits on the list of panels, however it was opened (a swipe,
  // the title bar, the list, a link): Back (and Android's back) goes from a panel to the list, and from the list to the
  // thread. A panel picked takes the place of the one shown; in Files each folder and file is a step of its own, so Back
  // goes up one. A pull request a link in the thread names shows in Pull request (`linked`), in place of the thread's own.
  const pageOf = useCallback((route: Route) => route.name === 'thread' && route.nodeId === nodeId && route.threadId === threadId && Boolean(route.panel), [nodeId, threadId])
  const showPanel = useCallback((view: ThreadPanelView, linked?: LinkedPullRequest) => {
    router.unwind(pageOf, { name: 'thread', nodeId, threadId, panel: 'choose' })
    if (view === 'choose') return
    router.push({ name: 'thread', nodeId, threadId, panel: view, ...(linked ? { pullRequest: linked } : {}) })
  }, [router, pageOf, nodeId, threadId])
  const closePage = useCallback(() => router.unwind(pageOf), [router, pageOf])
  const step = useCallback((view: ThreadPanelView, at: { path?: string; file?: string }, replace?: boolean) => {
    // A file's diff is of the pull request that shows.
    const route: Route = { name: 'thread', nodeId, threadId, panel: view, ...(at.path ? { path: at.path } : {}), ...(at.file ? { file: at.file } : {}), ...(view === 'pullRequest' && pullRequest ? { pullRequest } : {}) }
    if (replace) router.replace(route)
    else router.push(route)
  }, [router, nodeId, threadId, pullRequest])
  const openThread = useCallback((other: string) => router.push({ name: 'thread', nodeId, threadId: other }), [router, nodeId, threadId])
  // A link to a GitHub pull request or issue in the thread opens in its Pull request panel, read by the thread's
  // computer, as on the desktop. In an agent chat, or while the computer is out of reach, it opens in the browser.
  const openWebLink = useCallback((href: string): boolean => {
    const linked = chat || !session?.github || session.state() !== 'open' ? undefined : parseGitHubPageUrl(href)
    if (!linked) return false
    showPanel('pullRequest', { ...linked, url: href })
    return true
  }, [chat, session, showPanel])
  // One in such a page opens over it, so Back returns to that page.
  const openPullRequest = useCallback((picked: LinkedPullRequest) => router.push({ name: 'thread', nodeId, threadId, panel: 'pullRequest', pullRequest: picked }), [router, nodeId, threadId])
  const openPullRequests = useCallback(() => router.push({ name: 'thread', nodeId, threadId, panel: 'pullRequest', list: true }), [router, nodeId, threadId])
  const openPageLink = useCallback((href: string): boolean => {
    const linked = parseGitHubPageUrl(href)
    if (linked) openPullRequest({ ...linked, url: href })
    return linked !== undefined
  }, [openPullRequest])
  // A linked pull request the computer can't show (an older Mousse, a refusal, no answer) opens in the browser, unless
  // its panel was left meanwhile. The page closes once the browser took it, and only while that opening (the route's
  // object stands for it) is still the route on top, as the stack is then: not one shown since, even by a pane mounted
  // anew. If the browser didn't take it, or a web page can't tell, the panel stays with why and its Open in browser.
  const openInBrowser = useCallback((url: string) => {
    const opening = pullRequest
    if (!opening || url !== opening.url) return
    void openLink(url).then((opened) => {
      if (opened) router.unwindIfTop((route) => route.name === 'thread' && route.pullRequest === opening, pageOf)
    })
  }, [pullRequest, router, pageOf])

  // The panels this computer offers this phone, as the desktop's panels beside a thread.
  const filesOffered = useOffered(session?.files, session)
  const terminalsOffered = useOffered(session?.terminals, session)
  const screen = useRef<HTMLElement>(null)
  // A terminal and the thread's changes go on over the next connection, so they stay through a drop as the thread does.
  const pageReady = Boolean(panel === 'terminal' || panel === 'changes' ? threadSession : session) && link !== 'removed' && mayWrite((session ?? threadSession)?.access)
  const open = useMemo(() => (panel ? { view: panel, path, file, pullRequest, list } : undefined), [panel, path, file, pullRequest, list])
  const swipePage = useSwipePage(screen, open, pageReady, () => showPanel('choose'))
  const changes = store.changes()
  // Swipe right on the thread (useSwipePage above): the page follows the finger in from the left, and opens on the
  // list of panels, whichever panel was open last.
  const shownView = swipePage.shown?.view ?? 'choose'
  // The rest are asked about only while the list of panels shows, not on every thread or panel opened: asking reads
  // the thread's changed files and its browser's tabs, and a pull request's lookup asks GitHub.
  const asked = usePanelOffers(session, threadId, swipePage.present && shownView === 'choose')
  const actionsOffer = useActionsOffer(session, swipePage.present && shownView === 'choose')
  const offers = useMemo((): PanelOffers => ({
    ...asked,
    ...(terminalsOffered ? { terminal: true } : {}),
    ...(filesOffered ? { files: true } : {}),
    // Side chats are threads of the lists: a computer that lists them offers them.
    ...(lists ? { sideChats: true } : {}),
    ...(actionsOffer !== undefined ? { actions: actionsOffer } : {}),
  }), [asked, terminalsOffered, filesOffered, lists, actionsOffer])
  // The thread's project, whose open pull requests its panel lists; how checks stand is in the rows of all threads.
  const showsPullRequests = shownView === 'pullRequest'
  const projectId = thread?.projectId
  const project = useMemo((): ListedProject | undefined => (showsPullRequests && lists && projectId && projectName !== undefined
    ? { id: projectId, name: projectName, known: [...lists.threads, ...(lists.unlisted ?? [])].flatMap((entry) => entry.pullRequests ?? []) }
    : undefined), [showsPullRequests, lists, projectId, projectName])
  const openPanel = (kind: ThreadPanelKind) => () => showPanel(kind)
  const filesButton = filesOffered
    ? <IconButton label="Files" onClick={openPanel('files')}><Folder size={20} /></IconButton>
    : undefined
  const terminalButton = terminalsOffered
    ? <IconButton label="Terminal" onClick={openPanel('terminal')}><Terminal size={20} /></IconButton>
    : undefined
  const actions = filesButton || terminalButton ? <>{filesButton}{terminalButton}</> : undefined

  const page = swipePage.present && pageReady ? (
    <div className="m-page-layer thread-page-layer" {...swipePage.layerProps}>
      <ErrorBoundary what="this panel" resetKey={shownView}>
        <ThreadPanelPage
          key={`${nodeId}/${threadId}`}
          nodeId={nodeId}
          threadId={threadId}
          threadTitle={title}
          computerName={name}
          view={shownView}
          path={swipePage.shown?.path}
          file={swipePage.shown?.file}
          pullRequest={swipePage.shown?.pullRequest}
          pullRequests={thread?.pullRequests}
          list={swipePage.shown?.list}
          project={project}
          offers={offers}
          {...(changes ? { changes } : {})}
          {...(session?.panels ? { panels: session.panels } : {})}
          {...(session?.github ? { github: session.github } : {})}
          onShow={showPanel}
          onClose={closePage}
          onBack={router.pop}
          onStep={(at, replace) => step(shownView, at, replace)}
          onOpenThread={openThread}
          onOpenInBrowser={openInBrowser}
          onPageLink={openPageLink}
          onPullRequest={openPullRequest}
          onPullRequests={openPullRequests}
          closing={!panel}
        />
      </ErrorBoundary>
    </div>
  ) : null

  // If a bot started this thread, show a breadcrumb bar back to that bot's chat (desktop BotThreadHeader).
  const launcher = lists?.bots?.find((entry) => entry.threads?.some((launched) => launched.threadId === threadId))
  const launchedThread = launcher?.threads?.find((launched) => launched.threadId === threadId)
  const botBanner = launcher ? (
    <BotThreadHeader
      bot={launcher}
      thread={launchedThread}
      onBackToBot={() => router.replace({ name: 'bot', nodeId, botId: launcher.id })}
    />
  ) : null

  let body: ReactNode
  if (link === 'removed') {
    body = (
      <div className="m-scroll"><div className="m-content">
        <Notice>{`${name} removed this phone.`}</Notice>
        <Button onClick={() => router.reset()}>Back to threads</Button>
      </div></div>
    )
  } else if (threadSession) {
    // The thread view draws the title bar itself, with the model button beside the terminal.
    body = (
      <MarkdownWebLinkOpener.Provider value={openWebLink}>
        <ThreadView place={place} key={`${nodeId}\n${threadId}\n${computer.grant ?? 0}`} session={threadSession} connected={!!session} offline={connectionProblem(name, computer) !== undefined} store={store} threadId={threadId} computerName={name} onOpenThread={openThread} {...(menu ? { menu } : {})} answers={store.answers} secrets={store.secrets} onOpenBrowser={() => { openBrowserFullscreen(threadId); showPanel('browser') }} header={{ leading: back, title, subtitle, trailing: actions, below: botBanner, notice: connectionNotice, ...(runStatus ? { status: runStatus } : {}), ...(thread?.setupFailure ? { setupFailure: thread.setupFailure } : {}) }} />
      </MarkdownWebLinkOpener.Provider>
    )
  } else if (saved?.length) {
    body = <SavedThreadPreview place={place} threadId={threadId} items={saved} computerName={name} connecting={connecting} notice={connectionNotice} />
  } else {
    body = (
      <div className="m-scroll"><div className="m-content">
        {connecting && <div className="m-loading"><Spinner label={`Connecting to ${name}`} /><span>Connecting to {name}…</span></div>}
      </div></div>
    )
  }

  const bar = threadSession && link !== 'removed' ? null : <><TopBar leading={back} title={title} subtitle={subtitle} trailing={actions} />{botBanner}{link !== 'removed' && saved?.length ? null : connectionNotice}</>
  // While the page is open the thread under it is out of reach: no taps, focus or screen reader. A page that can't show
  // (the computer's connection dropped) leaves the thread and its connection notice in reach.
  const threadLayer = <div className="thread-screen__chat" {...(panel && page ? { inert: '', 'aria-hidden': true } : {})}>{bar}{body}</div>
  if (wide) return <div className="thread-screen" ref={screen as RefObject<HTMLDivElement>}>{threadLayer}{page}</div>
  return (
    <main className="m-screen thread-screen" ref={screen}>
      {threadLayer}
      {page}
    </main>
  )
}

function NewBotHost({ open, computers, existing, onClose, onCreated }: { open: boolean; computers: readonly NewBotComputer[]; existing: readonly ListBot[]; onClose(): void; onCreated(bot: ListBot, nodeId: string): void }) {
  const [opened, setOpened] = useState(open)
  useEffect(() => { if (open) setOpened(true) }, [open])
  if (!opened && !open) return null
  return <BotBoundary resetKey={open}><Suspense fallback={null}><NewBotSheet open={open} computers={computers} existing={existing} preferred={[loadLastBotComputer(), loadLastComputer()]} onClose={onClose} onCreated={onCreated} /></Suspense></BotBoundary>
}

function NewProjectHost({ open, nodeId, computerName, onClose, onCreated }: { open: boolean; nodeId: string; computerName: string; onClose(): void; onCreated(project: Project): void }) {
  const { session, lists, ...view } = useComputer(nodeId)
  const projectPaths = useMemo(() => (lists?.projects ?? []).flatMap((project) => (project.path ? [project.path] : [])), [lists?.projects])
  const openProject = session?.openProject?.bind(session)
  const browse = useMemo(() => session?.browseFolders?.bind(session), [session])
  return (
    <NewProjectSheet
      open={open}
      computerName={computerName}
      {...(openProject ? { openProject } : {})}
      {...(browse ? { browse } : {})}
      connectionNotice={<ConnectionNotice name={computerName} view={view} onRetry={() => view.store.retry()} />}
      projectPaths={projectPaths}
      onClose={onClose}
      onCreated={onCreated}
    />
  )
}

function SidebarBotMenuHost({ nodeId, botId, onClose, onOpenBot }: { nodeId: string; botId: string; onClose(): void; onOpenBot(): void }) {
  const { session, lists } = useComputer(nodeId)
  const bot = lists?.bots?.find((entry) => entry.id === botId)
  if (!bot) return null
  return (
    <BotBoundary resetKey={botId}>
      <Suspense fallback={null}>
        <BotMenuSheet
          open
          bot={bot}
          bots={session?.bots}
          existing={lists?.bots ?? []}
          onClose={onClose}
          onAbout={onOpenBot}
        />
      </Suspense>
    </BotBoundary>
  )
}

/** One bot's chat on its computer, or why it cannot open; its page (BotPage.tsx) opens over it at `panel`. */
function BotPane({ nodeId, botId, panel, name, wide }: { nodeId: string; botId: string; panel?: BotPanel; name: string; wide: boolean }) {
  const router = useRouter()
  const computer = useComputer(nodeId)
  const { link, lists, listsState, session, store } = computer
  const speech = useSpeech(session?.speech, nodeId)
  const [memory, setMemory] = useState<{ open: boolean; focus?: string }>({ open: false })
  const [menu, setMenu] = useState<{ open: boolean; view: BotMenuView }>({ open: false, view: 'menu' })
  const [findSignal, setFindSignal] = useState(0)
  const [prefill, setPrefill] = useState<{ text: string; key: number; append?: boolean }>()
  // A change from the bot's page that did not go through (a Stop, Pause, a permission) is a toast.
  const fail = useCallback((message: string) => { showToast({ key: 'bot-page-error', tone: 'error', message }) }, [])
  const bot = lists?.bots?.find((entry) => entry.id === botId)
  // The computer's bots, the same object across reconnects: the chat stays on screen while the link comes back.
  const botsApi = store.bots()
  const linkUp = botHeaderLink(link, listsState) === 'open'
  // Back on the link, the bot's state is the saved one until live lists arrive: said only if that takes a while.
  const staleLong = useHeldFor(Boolean(botsApi) && link === 'open' && !linkUp, RECONNECTING_HINT_MS)
  // A link that was open and is coming back keeps the header as it was; only a reconnect that takes a while says so.
  const headerLink: BotHeaderLink = botsApi && link === 'connecting'
    ? (computer.reconnecting ? 'reconnecting' : 'open')
    : botsApi && link === 'open' && !linkUp
      ? (staleLong ? 'connecting' : 'open')
      : botHeaderLink(link, listsState)
  const status = botHeaderStatus(bot, botChatActivity(bot), headerLink)
  const back = wide ? undefined : <IconButton label="Back" onClick={router.pop}><ChevronLeft size={22} /></IconButton>
  const more = bot && botsApi
    ? <IconButton label="Bot menu" onClick={() => setMenu({ open: true, view: 'menu' })}><MoreHorizontal /></IconButton>
    : undefined

  // The page is a step of its own: Back (and Android's back) closes it, and its tabs replace each other.
  const openPage = useCallback((tab: BotPanel) => {
    if (panel) router.replace({ name: 'bot', nodeId, botId, panel: tab })
    else router.push({ name: 'bot', nodeId, botId, panel: tab })
  }, [router, nodeId, botId, panel])
  const closePage = useCallback(() => { if (panel) router.pop() }, [router, panel])

  // Swipe right on the chat: the page follows the finger in from the left, and opens on Now when let go far enough.
  const screen = useRef<HTMLElement>(null)
  const pageReady = Boolean(bot && botsApi)
  const swipePage = useSwipePage(screen, panel, pageReady && !menu.open && !memory.open, () => openPage('now'))

  const openThread = useCallback((threadId: string) => {
    router.push({ name: 'thread', nodeId, threadId })
  }, [router, nodeId])

  const openMemory = useCallback((focus?: string) => {
    setMemory({ open: true, ...(focus ? { focus } : {}) })
  }, [])

  const askAboutMemory = useCallback((text: string) => {
    if (panel) router.pop()
    setPrefill({ text: `"${text}"\n\n`, key: Date.now(), append: true })
  }, [panel, router])

  let body: ReactNode
  let page: ReactNode = null
  if (link === 'removed') {
    body = <div className="m-scroll"><div className="m-content"><Notice>{`${name} removed this phone.`}</Notice><Button onClick={() => router.reset()}>Back to threads</Button></div></div>
  } else if (session && lists && !bot) {
    body = <div className="m-scroll"><div className="m-content"><EmptyState title="This bot is gone" body={`It was deleted on ${name}.`} /></div></div>
  } else if (session && bot && !session.bots) {
    body = <div className="m-scroll"><div className="m-content"><Notice tone="info">{`Update Mousse on ${name} to chat with ${bot.name} from this phone.`}</Notice></div></div>
  } else if (bot && botsApi) {
    const stopWork = (workId: string) => void botsApi.stopWork(bot.id, workId).catch((failure) => fail(failure instanceof Error ? failure.message : 'Something went wrong.'))
    if (swipePage.present) {
      page = (
        <div className="m-page-layer bot-page-layer" {...swipePage.layerProps}>
          <BotBoundary resetKey={botId}>
            <Suspense fallback={<div className="m-loading"><Spinner label="Loading" /></div>}>
              {swipePage.shown === 'browser' ? (
                <BotBrowserPage key={`${nodeId}/${bot.id}`} bot={bot} bots={botsApi} computerName={name} view={computer} onRetry={() => store.retry()} onClose={closePage} />
              ) : <BotPage
                bot={bot}
                bots={botsApi}
                tab={swipePage.shown ?? 'now'}
                {...(status ? { status } : {})}
                live={linkUp}
                onTab={openPage}
                onClose={closePage}
                onError={fail}
                onStopWork={stopWork}
                onOpenThread={openThread}
                onOpenMemory={() => openMemory()}
                onRename={() => setMenu({ open: true, view: 'rename' })}
                onLook={() => setMenu({ open: true, view: 'look' })}
                onOpenBrowser={() => openPage('browser')}
              />}
            </Suspense>
          </BotBoundary>
        </div>
      )
    }
    body = <>
      <BotBoundary resetKey={botId} fallback={(retry) => (
        <div className="m-scroll"><div className="m-content"><Notice>{`Couldn't show ${bot.name}'s chat.`}</Notice><Button onClick={retry}>Try again</Button></div></div>
      )}>
        <Suspense fallback={<div className="m-scroll"><div className="m-content"><div className="m-loading"><Spinner label="Loading" /></div></div></div>}>
          <BotChat
            key={`${nodeId}/${bot.id}`}
            bot={bot}
            notice={<ConnectionNotice name={name} view={computer} onRetry={() => store.retry()} note="Showing saved messages." hint={false} />}
            allBots={lists?.bots ?? []}
            bots={botsApi}
            live={link === 'open'}
            listsCurrent={linkUp}
            outbox={store.outbox}
            speech={speech}
            computerName={name}
            nodeId={nodeId}
            onOpenBrowser={() => openPage('browser')}
            session={session}
            secrets={store.secrets}
            findSignal={findSignal}
            prefill={prefill}
            onOpenMemory={openMemory}
            onOpenThread={openThread}
            onOpenTasks={() => openPage('checklist')}
            onOpenWork={() => openPage('now')}
          />
        </Suspense>
      </BotBoundary>
      {memory.open && (
        <BotBoundary resetKey={memory.open}>
          <Suspense fallback={null}>
            <BotMemorySheet
              open={memory.open}
              bot={bot}
              bots={botsApi}
              focus={memory.focus}
              onClose={() => setMemory({ open: false })}
              onAskAbout={askAboutMemory}
            />
          </Suspense>
        </BotBoundary>
      )}
      {menu.open && (
        <BotBoundary resetKey={`${menu.open}:${menu.view}`}>
          <Suspense fallback={null}>
            <BotMenuSheet
              open={menu.open}
              initialView={menu.view}
              bot={bot}
              bots={botsApi}
              existing={lists?.bots ?? []}
              onClose={() => setMenu({ open: false, view: 'menu' })}
              onAbout={() => openPage('settings')}
              onFind={() => { closePage(); setFindSignal((value) => value + 1) }}
              onOpenTasks={() => openPage('checklist')}
            />
          </Suspense>
        </BotBoundary>
      )}
    </>
  } else {
    const failed = link === 'error' || link === 'closed'
    body = (
      <div className="m-scroll"><div className="m-content">
        {failed
          ? <ConnectionNotice name={name} view={computer} onRetry={() => store.retry()} />
          : <div className="m-loading"><Spinner label={`Connecting to ${name}`} /><span>Connecting to {name}…</span></div>}
      </div></div>
    )
  }
  const title = bot?.name ?? 'Bot'
  const header = (
    <BotHeader
      bot={bot}
      name={title}
      link={headerLink}
      leading={back}
      trailing={more}
      onAbout={pageReady ? () => openPage('settings') : undefined}
      // Saved activity from before a reconnect is old: Now opens from the status only on live lists.
      onPresence={pageReady && headerLink === 'open' ? () => openPage('now') : undefined}
    />
  )
  // While the page is open the chat under it is out of reach: no taps, focus or screen reader.
  const chat = <div className="bot-screen__chat" {...(panel ? { inert: '', 'aria-hidden': true } : {})}>{header}{body}</div>
  if (wide) return <div className="bot-screen" ref={screen as RefObject<HTMLDivElement>}>{chat}{page}</div>
  return (
    <main className="m-screen bot-screen" ref={screen}>
      {chat}
      {page}
    </main>
  )
}
