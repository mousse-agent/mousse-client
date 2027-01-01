// The top of a bot's chat: the bot's own face in a glass circle with its activity sticker, its name
// in a pill under it with a small status icon at the pill's start (tapping it opens work/threads
// when active) and a small dropdown arrow after the name when tapping it opens About, and Back and
// Menu as round glass buttons at the sides. The checklist pill floats above the composer
// (BotChat.tsx) so the header stays symmetrical around the bot.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ListBot } from '../../connection/bots'
import { ChevronDown, CircleAlert, Loader2, Plug, WifiOff, type IconComponent } from '../components/icons'
import { BotBoundary } from './BotBoundary'
import { BotActivitySticker } from './BotPresenceSheet'
import { botChatActivity, botHeaderStatus, launchedGroups, type BotHeaderLink, type BotHeaderStatusKind } from './botChatShape'
import { BotFace, type BotFaceState } from './face/BotFace'
import './bots.css'

const FACE = 60
/** How long a bot that just finished a good run looks happy (the desktop's BOT_HAPPY_MS). */
export const BOT_HAPPY_MS = 2500

/**
 * The face's pose, as on the desktop: the bot's state, and "happy" for a moment when it goes from
 * working to idle after a run that went well.
 */
export function useBotPose(bot: ListBot | undefined): BotFaceState {
  const [happy, setHappy] = useState(false)
  const previous = useRef(bot?.state)
  useEffect(() => {
    const before = previous.current
    previous.current = bot?.state
    if (!bot || before !== 'working' || bot.state !== 'idle' || bot.lastOutcome !== 'ok') return
    setHappy(true)
    const timer = window.setTimeout(() => setHappy(false), BOT_HAPPY_MS)
    return () => window.clearTimeout(timer)
  }, [bot?.state, bot?.lastOutcome, bot])
  if (!bot) return 'idle'
  return happy && bot.state === 'idle' ? 'happy' : bot.state
}

/**
 * The header floats over the chat with no band behind it, so the screen under it needs its height:
 * this keeps `--bot-header-h` on the parent in step with the header's own height (the safe-area
 * inset and the name's font size change it).
 */
function useFloatingHeaderHeight() {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const header = ref.current
    const screen = header?.parentElement
    if (!header || !screen) return
    const update = () => screen.style.setProperty('--bot-header-h', `${header.offsetHeight}px`)
    update()
    if (typeof ResizeObserver === 'undefined') return () => screen.style.removeProperty('--bot-header-h')
    const observer = new ResizeObserver(update)
    // Border box: the safe-area inset is padding, and a padding-only change must still re-measure.
    observer.observe(header, { box: 'border-box' })
    return () => {
      observer.disconnect()
      screen.style.removeProperty('--bot-header-h')
    }
  }, [])
  return ref
}

/**
 * The glyph of each status that needs one. The rest are a coloured dot: busy, typing and paused
 * already show their glyph on the face's sticker, and a second one beside it would only repeat it.
 */
const STATUS_ICONS: Record<BotHeaderStatusKind, IconComponent | undefined> = {
  free: undefined,
  busy: undefined,
  typing: undefined,
  needs: CircleAlert,
  paused: undefined,
  offline: WifiOff,
  connecting: Loader2,
  disconnected: Plug,
}

/**
 * The status icon at the start of the name pill. It sits beside the About button rather than in it,
 * so that with work or threads to show it can be its own Activity button; otherwise a tap on it opens
 * About like the rest of the name. Screen readers get the status from the header's live line instead.
 */
function BotHeaderStatus({ kind, label, onActivity, onAbout }: { kind: BotHeaderStatusKind; label: string; onActivity?(): void; onAbout?(): void }) {
  const Icon = STATUS_ICONS[kind]
  const glyph = Icon ? <Icon size={11} strokeWidth={2.2} aria-hidden /> : <span className="bot-header__status-dot" aria-hidden="true" />
  if (onActivity) {
    return (
      <button type="button" className="bot-header__status is-button" data-kind={kind} aria-label={`Activity: ${label}`} title={label} onClick={onActivity}>
        {glyph}
      </button>
    )
  }
  return <span className="bot-header__status" data-kind={kind} aria-hidden="true" title={label} onClick={onAbout}>{glyph}</span>
}

export function BotHeader({
  bot,
  name,
  link,
  leading,
  trailing,
  onAbout,
  onPresence,
}: {
  bot?: ListBot
  name: string
  /** Whether the bot's computer is reachable; a bot on a lost computer never shows as free. */
  link?: BotHeaderLink
  leading?: ReactNode
  trailing?: ReactNode
  onAbout?(): void
  onPresence?(): void
}) {
  const pose = useBotPose(bot)
  const { typing, offline } = botChatActivity(bot)
  const status = botHeaderStatus(bot, { typing, offline }, link)
  const launched = launchedGroups(bot?.threads ?? [], Date.now())
  const hasActivity = Boolean(
    bot &&
      ((bot.work?.length ?? 0) > 0 ||
        (bot.watchers?.length ?? 0) > 0 ||
        launched.going.length > 0 ||
        launched.ended.length > 0),
  )

  const headerRef = useFloatingHeaderHeight()

  return (
    <header ref={headerRef} className="bot-header">
      <div className="bot-header__side">{leading}</div>
      <div className="bot-header__who">
        <div className="bot-header__plate" data-status={status?.kind}>
          <button
            type="button"
            className="bot-header__identity"
            aria-label={bot ? `About ${name}` : name}
            disabled={!onAbout}
            onClick={onAbout}
          >
            <span className="bot-header__glass" aria-hidden="true">
              {bot && (
                <BotBoundary resetKey={bot.id} fallback={null}>
                  <BotFace look={bot.look} state={pose} size={FACE} view="head" whole moving />
                </BotBoundary>
              )}
              {bot && (link ?? 'open') === 'open' && <BotActivitySticker bot={bot} typing={typing} offline={offline} />}
            </span>
            <h1 className="bot-header__name">
              <span className="bot-header__name-text">{name}</span>
              {onAbout && <ChevronDown className="bot-header__chevron" size={12} strokeWidth={2.4} aria-hidden />}
            </h1>
          </button>
          {status && (
            <BotHeaderStatus
              kind={status.kind}
              label={status.label}
              {...(hasActivity && onPresence ? { onActivity: onPresence } : {})}
              {...(onAbout ? { onAbout } : {})}
            />
          )}
        </div>
        {status && <span className="m-sr-only" role="status">{`${name}: ${status.label}`}</span>}
      </div>
      <div className="bot-header__side bot-header__side--end">
        {trailing}
      </div>
    </header>
  )
}
