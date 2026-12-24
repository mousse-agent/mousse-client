// The reminders and automations a bot set or listed, as rows under its reply, ported from
// mousse/src/renderer/components/bots/BotReminderRows.tsx and drawn as the rows on the bot's Now tab.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { BOT_CHANGE_UNCONFIRMED, isUncertainOutcome, type BotDetail, type ComputerBots } from '../../connection/bots'
import { Automations, Bell, Pause, Play, X } from '../components/icons'
import { loadBotDetail, putBotDetail, useBotDetail } from './botDetailStore'
import {
  automationRow, cancelGoing, cancelLater, cancelPending, cancelsVersion, cancelUndoing, COUNTDOWN_MS, reminderRow, rowKeyOf, rowTime,
  subscribeCancels, undoCancel, type ReminderRowCard,
} from './reminderRows'

/**
 * One list for a run of cards: each row has the reminder's words in full, its time under them (counting down within the
 * hour), and Pause or Resume (an automation) and Cancel. Cancel acts at once (a reminder is cancelled, an automation
 * paused, so neither goes off meanwhile) and says "Cancelled … Undo" for a moment; then an automation is removed. One
 * the owner made or snoozed shows with no buttons. A button that did not work says why in its row.
 */
export function BotReminderRows({ bots, botId, cards }: { bots: ComputerBots; botId: string; cards: readonly ReminderRowCard[] }) {
  const { detail, covers } = useBotDetail(bots, botId)
  useSyncExternalStore(subscribeCancels, cancelsVersion)
  return (
    <ul className="bot-own__list bot-own-rows bot-reminder-rows" aria-label="Reminders">
      {cards.map((card) => {
        const key = rowKeyOf(card)
        // Until the bot's automations and reminders are read for it, a row shows its card as it is.
        return <ReminderRowItem key={key} bots={bots} botId={botId} card={card} detail={covers.has(key) ? detail : undefined} />
      })}
    </ul>
  )
}

/** Draws the row again each second while `dueAt` is within the hour, and once when it comes within the hour. */
function useRowClock(dueAt: number | undefined): void {
  const [, setNow] = useState(0)
  useEffect(() => {
    if (dueAt === undefined) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const at = Date.now()
      setNow(at)
      const left = dueAt - at
      if (left <= 0) return
      // On the second the countdown changes; otherwise when it comes within the hour (at most a day ahead at a time).
      timer = setTimeout(tick, left <= COUNTDOWN_MS ? ((left % 1000) || 1000) + 5 : Math.min(left - COUNTDOWN_MS + 5, 86_400_000))
    }
    tick()
    return () => clearTimeout(timer)
  }, [dueAt])
}

function ReminderRowItem({ bots, botId, card, detail }: { bots: ComputerBots; botId: string; card: ReminderRowCard; detail: BotDetail | undefined }) {
  const key = `${botId}\u0000${rowKeyOf(card)}`
  const now = Date.now()
  const read = card.type === 'automation' ? automationRow(card, detail?.runs, new Date(now)) : reminderRow(card, detail?.reminders, new Date(now))
  const row = cancelGoing(key) ? { ...read, state: 'gone' as const } : read
  useRowClock(row.state === 'on' ? row.dueAt : undefined)
  const time = rowTime(row, card.type, now)
  const undoing = cancelPending(key)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string>()
  const paused = row.state === 'paused'
  const live = (row.state === 'on' || paused) && !row.readOnly
  // Cancel pressed from a keyboard or a screen reader hands the focus to Undo, as its button hides under the line.
  const item = useRef<HTMLLIElement>(null)
  const undo = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (undoing && item.current?.contains(document.activeElement)) undo.current?.focus({ preventScroll: true })
  }, [undoing])

  /** A step on the computer: what it answers shows, and when it is refused the row says why. */
  const step = (change: Promise<BotDetail>) => change.then((value) => putBotDetail(bots, botId, value), (cause: unknown) => {
    setFailed(isUncertainOutcome(cause) ? BOT_CHANGE_UNCONFIRMED : cause instanceof Error ? cause.message : 'Something went wrong.')
    void loadBotDetail(bots, botId)
    throw cause
  })
  const setPaused = (scheduleId: string, value: boolean) => step(bots.setSchedulePaused(botId, scheduleId, value))
  const togglePause = (scheduleId: string) => {
    setBusy(true)
    setFailed(undefined)
    void setPaused(scheduleId, !paused).catch(() => undefined).finally(() => setBusy(false))
  }
  const cancel = () => {
    setFailed(undefined)
    if (card.type === 'reminder') {
      cancelLater(key, {
        now: () => step(bots.cancelReminder(botId, card.reminderId)),
        undo: () => step(bots.restoreReminder(botId, card.reminderId)),
        finish: () => Promise.resolve(),
      })
      return
    }
    const scheduleId = row.scheduleId
    if (!scheduleId) return
    // Paused at once, so it doesn't run while the row says "Cancelled"; one already paused stays as it is.
    cancelLater(key, {
      now: () => (paused ? Promise.resolve() : setPaused(scheduleId, true)),
      undo: () => (paused ? Promise.resolve() : setPaused(scheduleId, false)),
      finish: () => step(bots.removeSchedule(botId, scheduleId)),
    })
  }

  const Icon = card.type === 'automation' ? Automations : Bell
  return (
    <li ref={item} className="bot-own-row bot-reminder-row" data-kind={card.type} data-state={row.state} data-undoing={undoing || undefined} data-testid="bot-reminder-row">
      <span className="bot-own-row__tile" aria-hidden="true"><Icon size={16} /></span>
      <span className="bot-own-row__body">
        <span className="bot-own-row__title">
          {row.title}
          {row.detail && <span className="bot-reminder-row__detail">{` · ${row.detail}`}</span>}
        </span>
        <span className="bot-own-row__meta">
          {time.now && <><span className="bot-own-row__when">{time.now}</span>{' · '}</>}
          {time.when}
        </span>
        {failed && <span className="bot-reminder-row__failed" role="alert">{failed}</span>}
      </span>
      {live && card.type === 'automation' && (
        <button type="button" className="bot-own-row__cancel" disabled={busy || !row.scheduleId} title={paused ? 'Resume' : 'Pause'} aria-label={`${paused ? 'Resume' : 'Pause'} ${row.title}`} onClick={() => togglePause(row.scheduleId!)}>
          {paused ? <Play size={18} aria-hidden /> : <Pause size={18} aria-hidden />}
        </button>
      )}
      {/* An automation's Cancel waits for its schedule, from the bot's automations. */}
      {live && (
        <button type="button" className="bot-own-row__cancel" disabled={busy || (card.type === 'automation' && !row.scheduleId)} title="Cancel" aria-label={`Cancel ${row.title}`} onClick={cancel}>
          <X size={18} aria-hidden />
        </button>
      )}
      {undoing && (
        <div className="bot-reminder-row__undo" role="status">
          <span>Cancelled <span className="bot-reminder-row__name">{row.title}</span></span>
          <button ref={undo} type="button" disabled={cancelUndoing(key)} onClick={() => undoCancel(key)}>Undo</button>
        </div>
      )}
    </li>
  )
}
