// The home screen's bottom bar, as the native phone app draws it (MousseBars.kt): three equal tabs, Threads, Bots and
// Usage, each an icon with no visible label, the open one on a tinted pill. Above it at the right, a square button
// makes what the open tab lists (a thread, a project or a bot); Usage has none.
import { useRef, type KeyboardEvent } from 'react'
import { Bot, CircleGauge, FolderKanban, MessageSquare, type IconComponent } from '../components/icons'
import { DOCK_TABS, dockTabOf, type DockTab, type SidebarTab } from './model'
import './homeDock.css'

/** Each list's name (read by screen readers: the bar shows icons only) and the icon its tab shows. */
export const TAB_META: Record<SidebarTab, { label: string; icon: IconComponent }> = {
  projects: { label: 'Projects', icon: FolderKanban },
  threads: { label: 'Threads', icon: MessageSquare },
  chats: { label: 'Bots', icon: Bot },
  usage: { label: 'Usage', icon: CircleGauge },
}

/** The bottom bar's tabs. Arrow keys, Home and End move between them, as in any tab list. */
export function SidebarTabs({ value, onChange }: { value: SidebarTab; onChange(tab: DockTab): void }) {
  const current = dockTabOf(value)
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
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
    onChange(next)
    refs.current[next]?.focus()
  }
  return (
    <div className="m-sidebar-tabs" role="tablist" aria-label="Home" onKeyDown={move}>
      {DOCK_TABS.map((tab) => {
        const { label, icon: Icon } = TAB_META[tab]
        const active = tab === current
        return (
          <button
            key={tab}
            ref={(element) => { refs.current[tab] = element }}
            type="button"
            role="tab"
            id={`m-sidebar-tab-${tab}`}
            aria-selected={active}
            aria-controls={`m-sidebar-panel-${value}`}
            aria-label={label}
            tabIndex={active ? 0 : -1}
            className={`m-sidebar-tab${active ? ' is-active' : ''}`}
            onClick={() => onChange(tab)}
          >
            <span className="m-sidebar-tab__pill">
              <Icon size={24} strokeWidth={1.75} />
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** What the square button makes on the open tab. */
export interface DockAction {
  label: string
  icon: IconComponent
  onClick(): void
  disabled?: boolean
}

export function HomeDock({ tab, onTab, action }: { tab: SidebarTab; onTab(tab: DockTab): void; action?: DockAction }) {
  const Icon = action?.icon
  return (
    <>
      {action && Icon && (
        <button type="button" className="m-dock__create" aria-label={action.label} disabled={action.disabled} onClick={action.onClick}>
          {/* Keyed by tab so the new icon eases in when the tab changes. */}
          <Icon key={tab} size={24} strokeWidth={1.75} className="m-dock__create-icon" />
        </button>
      )}
      <nav className="m-dock" aria-label="Home">
        <SidebarTabs value={tab} onChange={onTab} />
      </nav>
    </>
  )
}
