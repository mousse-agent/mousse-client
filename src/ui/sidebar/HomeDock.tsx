// The home screen's dock, floating over the bottom of the list: one raised full-width bar holding the icon-only tabs
// Threads, Bots and Groups (no tab name is shown; the open one is a tinted pill behind an accent icon), and at its
// right end a round accent button that makes what the open tab lists (a thread, a project, a bot or a Group). It is on
// every tab, dimmed when there is nothing it can make, so the tabs keep their places.
import { useRef, type ComponentType, useState, type KeyboardEvent } from 'react'
import { Bot, BotActive, FolderKanban, MessageSquare, Users, type IconComponent, type MascotIconProps } from '../components/icons'
import { useToastFloor } from '../toast/ToastHost'
import { useWaitingCount } from '../groups/waitingNotices'
import { DOCK_TABS, dockTabOf, type DockTab, type SidebarTab } from './model'
import './homeDock.css'

/** Each list's name (read by screen readers: the bar shows icons only) and the icon its tab shows. */
export const TAB_META: Record<SidebarTab, { label: string; icon: IconComponent; activeIcon?: ComponentType<MascotIconProps> }> = {
  projects: { label: 'Projects', icon: FolderKanban },
  threads: { label: 'Threads', icon: MessageSquare },
  chats: { label: 'Bots', icon: Bot, activeIcon: BotActive },
  groups: { label: 'Groups', icon: Users },
}

/** The dock's tabs. Arrow keys, Home and End move between them, as in any tab list. */
export function SidebarTabs({ value, onChange, waiting = 0 }: { value: SidebarTab; onChange(tab: DockTab): void; /** What waits for this person in Groups. */ waiting?: number }) {
  const current = dockTabOf(value)
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  // The tab the person last picked: its active icon plays its happy wiggle once. Nothing plays on first load.
  const [picked, setPicked] = useState<DockTab>()
  const pick = (tab: DockTab) => {
    if (tab !== current) setPicked(tab)
    onChange(tab)
  }
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = DOCK_TABS.indexOf(current)
    const next =
      event.key === 'ArrowRight' ? DOCK_TABS[(index + 1) % DOCK_TABS.length]
      : event.key === 'ArrowLeft' ? DOCK_TABS[(index + DOCK_TABS.length - 1) % DOCK_TABS.length]
      : event.key === 'Home' ? DOCK_TABS[0]
      : event.key === 'End' ? DOCK_TABS[DOCK_TABS.length - 1]
      : undefined
    if (!next) return
    event.preventDefault()
    pick(next)
    refs.current[next]?.focus()
  }
  return (
    <div className="m-sidebar-tabs" role="tablist" aria-label="Home" onKeyDown={move}>
      {DOCK_TABS.map((tab) => {
        const { label, icon: Icon, activeIcon } = TAB_META[tab]
        const active = tab === current
        const ActiveIcon = active ? activeIcon : undefined
        return (
          <button
            key={tab}
            ref={(element) => { refs.current[tab] = element }}
            type="button"
            role="tab"
            id={`m-sidebar-tab-${tab}`}
            aria-selected={active}
            aria-controls={`m-sidebar-panel-${value}`}
            aria-label={tab === 'groups' && waiting ? `${label}, ${waiting} waiting for you` : label}
            tabIndex={active ? 0 : -1}
            className={`m-sidebar-tab${active ? ' is-active' : ''}`}
            onClick={() => pick(tab)}
          >
            {ActiveIcon
              ? <ActiveIcon size={24} strokeWidth={1.75} cheer={picked === tab} />
              : <Icon size={24} strokeWidth={1.75} />}
            {tab === 'groups' && waiting > 0 && <span className="m-sidebar-tab__mark" aria-hidden="true" />}
          </button>
        )
      })}
    </div>
  )
}

/** What the round button makes on the open tab. */
export interface DockAction {
  label: string
  icon: IconComponent
  onClick(): void
  disabled?: boolean
}

export function HomeDock({ tab, onTab, action }: { tab: SidebarTab; onTab(tab: DockTab): void; action?: DockAction }) {
  const Icon = action?.icon
  // Toasts sit just above the dock; it steps away while the keyboard is up, and they sit on the keyboard then.
  const dock = useRef<HTMLElement>(null)
  useToastFloor(dock, { hideWithKeyboard: true })
  return (
    <nav ref={dock} className="m-dock" aria-label="Home">
      <div className="m-dock__bar">
      <SidebarTabs value={tab} onChange={onTab} waiting={useWaitingCount()} />
      {action && Icon && (
        <button type="button" className="m-dock__create" aria-label={action.label} disabled={action.disabled} onClick={action.onClick}>
          {/* Keyed by tab so the new icon eases in when the tab changes. */}
          <Icon key={tab} size={24} strokeWidth={2} className="m-dock__create-icon" />
        </button>
      )}
      </div>
    </nav>
  )
}
