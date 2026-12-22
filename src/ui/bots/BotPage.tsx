// A bot's page: a full page over its chat, with four tabs under its title bar, as the native app's BotPanel.kt
// (Now · Limits · Settings · About) and the desktop's About panel hold them. Now: what it is doing and owns (work and
// background commands with Stop, its threads, automations, reminders). Checklist. Models: Runs on (pick each row's
// model and effort), usage left, context and cache. Settings: its face and name, what it can use, memory, Pause. The
// tabs are icons; the title names the open one. Opened from the chat's header or by swiping right on the chat.
import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { ComputerBots, ListBot } from '../../connection/bots'
import { Activity, ChevronLeft, Cpu, LayoutGrid, RowTodo, Settings, type IconComponent } from '../components/icons'
import { IconButton, TopBar } from '../components/primitives'
import {
  BotAutomationsSection,
  BotContextSection,
  BotHero,
  BotLimitsSection,
  BotMemoryRow,
  BotPauseButton,
  BotPermissionsSection,
  BotRemindersSection,
  PageSection,
  PermissionSwitch,
  useBotAbout,
} from './BotAboutSections'
import { BotSecretsSection } from './BotSecretsSection'
import { BotPresenceList } from './BotPresenceSheet'
import { BotSystemInstructions } from './BotSystemInstructions'
import { useBotSandbox } from './botSandboxStore'
import { BotRunsOn } from './BotRunsOn'
import { BotTasksList } from './BotTasksSheet'
import { useBotPose } from './BotHeader'
import { BotFace } from './face/BotFace'
import { setBotChecklistHidden, useBotChecklistHidden } from './botChecklistSetting'
import type { BotHeaderStatusKind } from './botChatShape'
import type { BotPageTab } from '../state/router'
import { BotPanelsTab } from './BotPanelsTab'

export type { BotPageTab }

export const BOT_PAGE_TABS: ReadonlyArray<{ tab: BotPageTab; label: string; icon: IconComponent }> = [
  { tab: 'now', label: 'Now', icon: Activity },
  { tab: 'panels', label: 'Panels', icon: LayoutGrid },
  { tab: 'checklist', label: 'Checklist', icon: RowTodo },
  { tab: 'models', label: 'Models and usage', icon: Cpu },
  { tab: 'settings', label: 'Settings', icon: Settings },
]

export const isBotPageTab = (value: unknown): value is BotPageTab => BOT_PAGE_TABS.some((entry) => entry.tab === value)

export interface BotPageProps {
  bot: ListBot
  bots: ComputerBots
  tab: BotPageTab
  /** The chat header's status: Now and the face's line say the same. */
  status?: { kind: BotHeaderStatusKind; label: string }
  /** Live lists: what the bot does now can be shown (saved lists from before a reconnect are old). */
  live: boolean
  onTab(tab: BotPageTab): void
  onClose(): void
  onError(message: string): void
  onStopWork(workId: string): void
  onOpenThread?(threadId: string): void
  onOpenMemory(): void
  onRename?(): void
  onLook?(): void
  /** Opens the bot's browser full screen (the Panels tab's card). */
  onOpenBrowser?(): void
}

export function BotPage({ bot, bots, tab, status, live, onTab, onClose, onError, onStopWork, onOpenThread, onOpenMemory, onRename, onLook, onOpenBrowser }: BotPageProps) {
  const about = useBotAbout(bot, bots, onError)
  const pose = useBotPose(bot)
  const tabs = useRef<Array<HTMLButtonElement | null>>([])
  const current = BOT_PAGE_TABS.find((entry) => entry.tab === tab) ?? BOT_PAGE_TABS[0]!
  const checklistHidden = useBotChecklistHidden(bot.id)
  // A phone at Use reads no sandbox there, nor the system instructions: both need Full control.
  const needsFull = Boolean(useBotSandbox(bots, bot.id).needsFull)

  // Arrow keys move between the tabs, as a tab list's do.
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = BOT_PAGE_TABS.findIndex((entry) => entry.tab === tab)
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? BOT_PAGE_TABS.length - 1 : step ? (index + step + BOT_PAGE_TABS.length) % BOT_PAGE_TABS.length : -1
    if (next < 0) return
    event.preventDefault()
    onTab(BOT_PAGE_TABS[next]!.tab)
    tabs.current[next]?.focus()
  }

  let body: ReactNode
  if (tab === 'now') {
    body = (
      <>
        {live
          ? <BotPresenceList
              bot={bot}
              {...(status?.kind === 'needs'
                ? { request: { text: status.label, stuck: bot.state === 'stuck' || Boolean(bot.error) }, onShowInChat: onClose }
                : status && status.kind !== 'free' ? { status: status.label } : {})}
              onStopWork={onStopWork}
              {...(onOpenThread ? { onOpenThread } : {})}
            />
          : <p className="bot-about__empty">Connecting… What it is doing shows once the computer answers.</p>}
        <BotAutomationsSection bot={bot} bots={bots} about={about} />
        <BotRemindersSection bot={bot} bots={bots} about={about} />
      </>
    )
  } else if (tab === 'panels') {
    body = <BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => onOpenBrowser?.()} />
  } else if (tab === 'checklist') {
    body = (
      <>
        <BotTasksList tasks={bot.tasks} />
        <PageSection icon={RowTodo} title="In the chat">
          <div className="bot-about__row">
            <span>
              <span className="bot-about__title-line">Show above the composer</span>
              <small>A small pill with how many tasks are open, while any are.</small>
            </span>
            <div className="bot-about__controls">
              <PermissionSwitch label="Show the checklist above the composer" checked={!checklistHidden} onChange={(shown) => setBotChecklistHidden(bot.id, !shown)} />
            </div>
          </div>
        </PageSection>
      </>
    )
  } else if (tab === 'models') {
    body = (
      <>
        <BotRunsOn bot={bot} bots={bots} read={about.models} onSaved={about.reload} />
        <BotLimitsSection limits={about.limits} now={about.now} />
        <BotContextSection detail={about.detail} now={about.now} />
        {!about.models && !about.limits && !about.detail?.context && !about.detail?.usage && (
          <p className="bot-about__empty">{about.detail ? 'The computer tells nothing about its models and usage.' : 'Loading…'}</p>
        )}
      </>
    )
  } else {
    body = (
      <>
        <BotHero bot={bot} status={status} now={about.now} canEdit={Boolean(bots.update)} onRename={onRename} onLook={onLook}>
          <BotSystemInstructions bot={bot} bots={bots} needsFull={needsFull} />
        </BotHero>
        <BotPermissionsSection bot={bot} bots={bots} about={about} onError={onError} />
        <BotSecretsSection bot={bot} bots={bots} onError={onError} />
        <BotMemoryRow about={about} onOpen={onOpenMemory} />
        <BotPauseButton bot={bot} bots={bots} onError={onError} />
      </>
    )
  }

  return (
    <div className="bot-page" aria-label={`${bot.name}: ${current.label}`} role="region">
      <TopBar
        leading={<IconButton label="Back to chat" onClick={onClose}><ChevronLeft size={22} /></IconButton>}
        title={current.label}
        subtitle={bot.name}
        // The bot itself, its eyes moving as in the chat's header (the Settings tab's big face is a still picture).
        trailing={<span className="bot-page__face"><BotFace look={bot.look} state={pose} size={40} view="head" moving /></span>}
      />
      <div className="m-scroll bot-page__scroll" data-overscroll="">
        <div className="bot-about bot-page__panel" id="bot-page-panel" role="tabpanel" aria-labelledby={`bot-page-tab-${tab}`}>
          {body}
        </div>
      </div>
      <div className="bot-page__tabs" role="tablist" aria-label={`${bot.name}’s page`} onKeyDown={onKey}>
        {BOT_PAGE_TABS.map((entry, index) => {
          const Icon = entry.icon
          const selected = entry.tab === tab
          return (
            <button
              key={entry.tab}
              ref={(element) => { tabs.current[index] = element }}
              type="button"
              role="tab"
              id={`bot-page-tab-${entry.tab}`}
              aria-label={entry.label}
              title={entry.label}
              aria-selected={selected}
              aria-controls="bot-page-panel"
              tabIndex={selected ? 0 : -1}
              className={`bot-page__tab${selected ? ' is-selected' : ''}`}
              onClick={() => onTab(entry.tab)}
            >
              <Icon size={24} aria-hidden />
            </button>
          )
        })}
      </div>
    </div>
  )
}
