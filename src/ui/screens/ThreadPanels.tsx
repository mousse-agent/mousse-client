// A thread's page: a full page over the thread, opened by swiping right on it (useSwipePage) or from its title bar,
// holding one panel at a time, as the desktop's "Add a panel" offers them beside a thread: Browser, Terminal, Files,
// Changes, Pull request, Side chats. With no panel picked yet it lists them to pick from. Only the panel shown is
// mounted: switching unmounts the last one, which closes its terminals, streams and reads. A swipe always opens the
// list. A panel's Back goes to the list, and the list's Back to the thread. Under the list, the app's Queue or Steer
// choice for messages sent while the agent replies, as in Settings (Steer replies).
import type { KeyboardEvent, ReactNode } from 'react'
import type { LinkedPullRequest, ThreadPanelKind, ThreadPanelView } from '../state/router'
import { ChevronLeft, ChevronRight, Folder, GitCompare, GitPullRequest, Globe, LayoutGrid, MessageSquare, MessagesSquare, Terminal, Zap, type IconComponent } from '../components/icons'
import { IconButton, TopBar } from '../components/primitives'
import { SteerRow } from '../components/SteerRow'
import type { GitHubApi } from '../../connection/github'
import type { ThreadPullRequest } from '../../github/threadPullRequests'
import type { ThreadPanelsApi } from '../../connection/threadPanels'
import { GitHubPanel } from '../github/GitHubPanel'
import { ProjectPullRequestsPage, type ListedProject } from '../github/ProjectPullRequests'
import { TerminalPanel } from './TerminalPanel'
import { FilesPanel } from './FilesPanel'
import { BrowserPanel, ChangesPanel, SideChatsPanel, type ChangesApi } from './ThreadPanelViews'
import { ActionsPanel } from './ActionsPanel'

export type { ThreadPanelKind, ThreadPanelView }

export const THREAD_PANELS: ReadonlyArray<{ kind: ThreadPanelKind; label: string; icon: IconComponent }> = [
  { kind: 'browser', label: 'Browser', icon: Globe },
  { kind: 'terminal', label: 'Terminal', icon: Terminal },
  { kind: 'files', label: 'Files', icon: Folder },
  { kind: 'changes', label: 'Changes', icon: GitCompare },
  { kind: 'pullRequest', label: 'Pull request', icon: GitPullRequest },
  { kind: 'sideChats', label: 'Side chats', icon: MessagesSquare },
  // The project's quick actions, which the desktop lists in its thread side card rather than as a panel.
  { kind: 'actions', label: 'Actions', icon: Zap },
]

export const panelLabel = (kind: ThreadPanelKind) => THREAD_PANELS.find((entry) => entry.kind === kind)!.label

/** The panels the computer has for the thread; the others are left out of the list. */
export type PanelOffers = Partial<Record<ThreadPanelKind, boolean>>

// Each opening of a linked pull request (a tap on its link) gets a panel of its own, so it reads afresh even when the
// page of the one before it is still sliding out: the route's object stands for the opening.
const openings = new WeakMap<LinkedPullRequest, number>()
let openingCount = 0
function openingOf(linked: LinkedPullRequest): number {
  let opening = openings.get(linked)
  if (opening === undefined) {
    opening = ++openingCount
    openings.set(linked, opening)
  }
  return opening
}

/** The list of panels to pick from, as the desktop's "Add a panel": an icon and a name on each row. */
function PanelChooser({ offers, onPick }: { offers: PanelOffers; onPick(kind: ThreadPanelKind): void }) {
  const rows = THREAD_PANELS.filter((entry) => offers[entry.kind])
  if (!rows.length) return <p className="m-panels__empty">This computer offers no panels to this phone.</p>
  // Up and Down (Home, End) move between the panels that can be opened.
  const onKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    if (!buttons.length) return
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : step ? (index + step + buttons.length) % buttons.length : -1
    if (next < 0) return
    event.preventDefault()
    buttons[next]!.focus()
  }
  return (
    <ul className="m-panels__list" aria-label="Panels" onKeyDown={onKey}>
      {rows.map(({ kind, label, icon: Icon }) => {
        return (
          <li key={kind}>
            <button type="button" className="m-panels__row" onClick={() => onPick(kind)}>
              <span className="m-panels__icon" aria-hidden="true"><Icon size={20} /></span>
              <span className="m-panels__name">{label}</span>
              <ChevronRight size={18} className="m-panels__chevron" aria-hidden="true" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export interface ThreadPanelPageProps {
  nodeId: string
  threadId: string
  /** The thread's name, under the list's title. */
  threadTitle: string
  /** The computer's name, where a panel names it. */
  computerName?: string
  view: ThreadPanelView
  /** In Files: the folder shown and the file; in Changes and Pull request: the file whose diff shows. */
  path?: string
  file?: string
  /** In Pull request: one, or an issue, a link in the thread names, shown in place of the thread's own. */
  pullRequest?: LinkedPullRequest
  /** Every pull request the thread came with or made, oldest first. */
  pullRequests?: readonly ThreadPullRequest[]
  /** In Pull request: the open ones of the thread's project, in place of one. */
  list?: boolean
  /** The thread's project, when it has one. */
  project?: ListedProject
  offers: PanelOffers
  /** The computer's reads behind Changes, over whichever link is open. */
  changes?: ChangesApi
  /** And behind Browser. */
  panels?: ThreadPanelsApi
  /** Its pull requests and issues. */
  github?: GitHubApi
  /** Shows a panel (or the list), in place of the one shown. */
  onShow(view: ThreadPanelView): void
  /** Back to the thread, from the list of panels. */
  onClose(): void
  /** One step back within a panel (a folder up in Files, a diff back to the list in Changes). */
  onBack(): void
  /** A step into the panel shown: a folder or file in Files, a file's diff in Changes; `replace`: in place of the last. */
  onStep(step: { path?: string; file?: string }, replace?: boolean): void
  /** Opens another thread (a side chat). */
  onOpenThread(threadId: string): void
  /** Closes the page and opens a linked pull request the computer can't show in the browser. */
  onOpenInBrowser(url: string): void
  /** Opens a link of the page over it when it is a pull request's or an issue's: false for another. */
  onPageLink(href: string): boolean
  /** Shows a pull request of the thread over the one that shows. */
  onPullRequest(picked: LinkedPullRequest): void
  /** Shows the project's open ones over the one that shows. */
  onPullRequests(): void
  /** The page is on its way out: its route closed, and it slides out. */
  closing?: boolean
}

export function ThreadPanelPage({ nodeId, threadId, threadTitle, computerName, view, path, file, pullRequest, pullRequests, list, project, offers, changes, panels, github, onShow, onClose, onBack, onStep, onOpenThread, onOpenInBrowser, onPageLink, onPullRequest, onPullRequests, closing }: ThreadPanelPageProps) {
  const toThread = <IconButton label="Back to thread" onClick={onClose}><ChevronLeft size={22} /></IconButton>
  // A panel's Back goes to the list of panels, as Android's back does; the list's Back goes to the thread.
  const toPanels = <IconButton label="Back to panels" onClick={() => onShow('choose')}><ChevronLeft size={22} /></IconButton>
  const choose = <IconButton label="Switch panel" onClick={() => onShow('choose')}><LayoutGrid size={20} /></IconButton>
  // Deeper in a panel, Back goes up a step; at its start it goes back to the list of panels.
  const stepBack = path || file ? <IconButton label="Back" onClick={onBack}><ChevronLeft size={22} /></IconButton> : toPanels
  const bar = { leading: stepBack, trailing: choose, onPanels: () => onShow('choose') }
  let content: ReactNode
  if (view === 'choose') {
    content = (
      <div className="m-screen m-panels">
        <TopBar leading={toThread} title="Panels" subtitle={threadTitle} />
        <div className="m-scroll" data-overscroll="">
          <PanelChooser offers={offers} onPick={onShow} />
          {/* Where a message sent while the agent replies goes: the same switch as in Settings. */}
          <div className="m-panels__setting"><SteerRow lead={<span className="m-panels__icon" aria-hidden="true"><MessageSquare size={20} /></span>} /></div>
        </div>
      </div>
    )
  } else if (view === 'terminal') {
    content = <TerminalPanel nodeId={nodeId} threadId={threadId} leading={toPanels} trailing={choose} onShowThread={onClose} />
  } else if (view === 'files') {
    content = <FilesPanel nodeId={nodeId} threadId={threadId} path={path} file={file} leading={stepBack} trailing={choose} onOpen={(folder, opened) => onStep({ path: folder, ...(opened ? { file: opened } : {}) })} />
  } else if (view === 'sideChats') {
    content = <SideChatsPanel nodeId={nodeId} threadId={threadId} threadTitle={threadTitle} bar={bar} onOpenThread={onOpenThread} />
  } else if (view === 'actions' && typeof offers.actions !== 'string') {
    content = <ActionsPanel nodeId={nodeId} threadId={threadId} threadTitle={threadTitle} bar={bar} closing={closing} terminals={offers.terminal === true} onOpenTerminal={() => onShow('terminal')} onOpenThread={onOpenThread} />
  } else if (changes && view === 'changes') {
    content = (
      <ChangesPanel
        panels={changes} nodeId={nodeId} threadId={threadId} threadTitle={threadTitle} computerName={computerName ?? 'your computer'} file={file} bar={bar}
        onOpen={(opened) => onStep({ file: opened })} onPullRequest={() => onShow('pullRequest')} onClose={onClose}
      />
    )
  } else if (github && view === 'pullRequest') {
    // One opened from another's page or from the list goes back to that.
    const over = { leading: <IconButton label="Back" onClick={onBack}><ChevronLeft size={22} /></IconButton>, trailing: choose }
    content = list && project ? <ProjectPullRequestsPage key="list" api={github} bar={over} nodeId={nodeId} threadId={threadId} project={project} onPick={onPullRequest} /> : (
      <GitHubPanel
        key={pullRequest ? `linked-${openingOf(pullRequest)}` : 'own'} api={github} nodeId={nodeId} threadId={threadId} file={file}
        bar={over} project={project} onList={onPullRequests}
        onFile={(opened, replace) => onStep({ file: opened }, replace)} onBack={onBack} onLink={onPageLink} onAsked={onClose} mine={pullRequests} onPullRequest={onPullRequest}
        {...(pullRequest ? { linked: pullRequest, onCantShow: onOpenInBrowser } : {})}
      />
    )
  } else if (panels && view === 'browser') {
    content = <BrowserPanel panels={panels} threadId={threadId} threadTitle={threadTitle} {...(computerName ? { computerName } : {})} bar={bar} />
  } else {
    content = (
      <div className="m-screen m-panels">
        <TopBar leading={toPanels} title={panelLabel(view)} subtitle={threadTitle} trailing={choose} />
        <p className="m-panels__empty">{typeof offers[view] === 'string' ? offers[view] : 'This computer does not offer this panel to phones.'}</p>
      </div>
    )
  }
  const label = view === 'choose' ? 'Panels' : panelLabel(view)
  return <div className="m-thread-page" role="region" aria-label={`${threadTitle}: ${label}`}>{content}</div>
}
