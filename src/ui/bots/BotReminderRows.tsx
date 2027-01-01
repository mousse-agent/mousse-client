// The reminders and automations a bot set, changed, removed or listed in a reply, ported from
// mousse/src/renderer/components/bots/BotReminderRows.tsx: one quiet line in the reply's foot, which opens a row for each.
// Closed, a line holds no timer, listener or read, so a long chat of them costs nothing while it scrolls.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BOT_CHANGE_UNCONFIRMED, isUncertainOutcome, type BotDetail, type ComputerBots } from '../../connection/bots'
import { GlideFold } from '../components/GlideFold'
import { ChevronDown, Clock, Pause, Play, X } from '../components/icons'
import { loadBotDetail, showBotChange, useBotDetail } from './botDetailStore'
import {
  cancelLater, cancelStage, changeText, COUNTDOWN_MS, reminderSummary, rowKeyOf, rowOf, rowTime, saysEachChange, subscribeCancels, undoCancel,
  type ReminderEntry, type ReminderRow,
} from './reminderRows'

/** "◷ 3 reminders set ⌄", in a reply's foot: opens its reminders under it (`BotReminderRows`). */
export function BotRemindersToggle({ entries, open, onToggle }: { entries: readonly ReminderEntry[]; open: boolean; onToggle(): void }) {
  return (
    <button type="button" className="bot-reminders-toggle" aria-expanded={open} onClick={onToggle}>
      <Clock size={14} aria-hidden />
      {reminderSummary(entries)}
      <ChevronDown size={14} className="bot-reminders-chevron" aria-hidden />
    </button>
  )
}

/**
 * A reply's reminders, opened from its line: each one's name and, under it, its time (counting down within the hour),
 * with what the bot did to it when it did not do the same to all. A name opens the rest of its words, with Pause or Resume
 * (an automation) and Cancel. Cancel acts at once (a reminder is cancelled, an automation paused, so neither goes off
 * meanwhile) and says "Cancelled … Undo" for a moment; then an automation is removed. One the owner made or snoozed has no
 * buttons. A button that did not work says why in its row.
 */
export function BotReminderRows({ bots, botId, entries }: { bots: ComputerBots; botId: string; entries: readonly ReminderEntry[] }) {
  const keys = useMemo(() => entries.map((entry) => rowKeyOf(entry.card)), [entries])
  const { detail, covers } = useBotDetail(bots, botId, keys)
  const each = saysEachChange(entries)
  return (
    <ul className="bot-reminder-rows" aria-label="Reminders">
      {entries.map((entry, index) => (
        // Until the bot's automations and reminders are read for it, a row shows its card as it is.
        <ReminderRowItem key={keys[index]} bots={bots} botId={botId} entry={entry} each={each} detail={covers.has(keys[index]!) ? detail : undefined} />
      ))}
    </ul>
  )
}

/** Draws again each second while `dueAt` is within the hour, and once when it comes within the hour. */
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

/** What was done to a reminder and its time. The countdown draws only this line again, never its row. */
function RowMeta({ entry, row, each }: { entry: ReminderEntry; row: ReminderRow; each: boolean }) {
  useRowClock(row.state === 'on' ? row.dueAt : undefined)
  const now = Date.now()
  const change = changeText(entry, row, each, new Date(now))
  const time = rowTime(row, entry.card.type, now, entry.change === 'removed')
  return (
    <span className="bot-reminder-row__meta">
      {change && `${change} `}
      {time.now && <><span className="bot-reminder-row__now">{time.now}</span>{' · '}</>}
      {time.when}
    </span>
  )
}

const ReminderRowItem = memo(function ReminderRowItem({ bots, botId, entry, each, detail }: {
  bots: ComputerBots
  botId: string
  entry: ReminderEntry
  each: boolean
  detail: BotDetail | undefined
}) {
  const { card } = entry
  const key = `${botId}\u0000${rowKeyOf(card)}`
  const stage = useSyncExternalStore(subscribeCancels, () => cancelStage(key))
  const read = rowOf(card, detail, new Date())
  const row = stage === 'going' ? { ...read, state: 'gone' as const } : read
  const undoing = stage === 'undo' || stage === 'undoing'
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string>()
  const paused = row.state === 'paused'
  const live = (row.state === 'on' || paused) && !row.readOnly
  // Cancel pressed from a keyboard or a screen reader hands the focus to Undo, as its button folds away under the line.
  const item = useRef<HTMLLIElement>(null)
  const undo = useRef<HTMLButtonElement>(null)
  const pressed = useRef(false)
  useLayoutEffect(() => {
    // The same reminder's row under another reply folds away too: nothing acts on it while it can still be undone.
    if (undoing) setOpen(false)
    if (undoing && pressed.current) undo.current?.focus({ preventScroll: true })
    pressed.current = false
  }, [undoing])

  /** A step on the computer: what it answers shows, and when it is refused the row says why. */
  const step = (change: Promise<BotDetail>) => showBotChange(bots, botId, change).catch((cause: unknown) => {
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
    pressed.current = item.current?.contains(document.activeElement) ?? false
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

  const opens = live || row.detail !== undefined
  const words = (
    <span className="bot-reminder-row__words">
      <span className="bot-reminder-row__name">{row.title}</span>
      <RowMeta entry={entry} row={row} each={each} />
    </span>
  )
  return (
    <li ref={item} className="bot-reminder-row" data-state={row.state} data-undoing={undoing || undefined} data-testid="bot-reminder-row">
      <div className="bot-reminder-row__line">
        {opens
          ? (
            <button type="button" className="bot-reminder-row__open" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
              {words}
              <ChevronDown size={16} className="bot-reminders-chevron" aria-hidden />
            </button>
          )
          : <div className="bot-reminder-row__open">{words}</div>}
        {undoing && (
          <div className="bot-reminder-row__undo" role="status">
            <span>Cancelled <span className="bot-reminder-row__name">{row.title}</span></span>
            <button ref={undo} type="button" disabled={stage === 'undoing'} onClick={() => undoCancel(key)}>Undo</button>
          </div>
        )}
      </div>
      {failed && <p className="bot-reminder-row__failed" role="alert">{failed}</p>}
      {opens && (
        <GlideFold open={open}>
          <div className="bot-reminder-row__more">
            {row.detail && <p className="bot-reminder-row__detail">{row.detail}</p>}
            {live && (
              <div className="bot-reminder-row__actions">
                {card.type === 'automation' && (
                  <button type="button" disabled={busy || undoing || !row.scheduleId} aria-label={`${paused ? 'Resume' : 'Pause'} ${row.title}`} onClick={() => togglePause(row.scheduleId!)}>
                    {paused ? <Play size={16} aria-hidden /> : <Pause size={16} aria-hidden />}{paused ? 'Resume' : 'Pause'}
                  </button>
                )}
                {/* An automation's Cancel waits for its schedule, from the bot's automations. */}
                <button type="button" disabled={busy || undoing || (card.type === 'automation' && !row.scheduleId)} aria-label={`Cancel reminder: ${row.title}`} onClick={cancel}>
                  <X size={16} aria-hidden />Cancel reminder
                </button>
              </div>
            )}
          </div>
        </GlideFold>
      )}
    </li>
  )
})
