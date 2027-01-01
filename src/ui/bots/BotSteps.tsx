// What a bot did for a reply, opened from the time in its foot ("13s ›"), ported from
// mousse/src/renderer/components/bots/BotSteps.tsx and BotBubbleParts.tsx: the steps in the order they happened, down a
// thin line, each with its icon. What the desktop says on a step's hover (what was sent to a thread, the model it used)
// and a finished command's own words open under that step on a tap.
import { useState, type ReactNode } from 'react'
import type { BotChip, BotChipIcon, BotWatcherCard } from '../../connection/bots'
import { GlideFold } from '../components/GlideFold'
import { AlertTriangle, Brain, ChevronDown, ChevronRight, CircleHelp, Clock, FileText, Globe, MessageSquare, Pencil, Search, Terminal, User, Wrench, type IconComponent } from '../components/icons'
import { formatSpanShort, formatWorkedFor } from '../timeline/format'
import { stepWords } from './botChatShape'

/** A step's icon on the line; one about a thread it can open takes the thread's instead. */
const STEP_ICONS: Readonly<Record<BotChipIcon, IconComponent>> = {
  search: Search, web: Globe, read: FileText, edit: Pencil, schedule: Clock, memory: Brain, ask: CircleHelp, think: Wrench, name: User, warning: AlertTriangle,
}

/**
 * "13s ›", in a reply's foot: how long the bot worked for it. A tap opens its steps under it. `brief` is false under a
 * reply's reminders, where a bare time would say nothing: "Worked for 13s", which a screen reader always hears.
 */
export function WorkedToggle({ ms, open, brief, onToggle }: { ms?: number; open: boolean; brief: boolean; onToggle(): void }) {
  const label = ms === undefined ? 'Steps' : formatWorkedFor(ms)
  return (
    <button type="button" className="bot-worked" aria-label={label} aria-expanded={open} onClick={onToggle}>
      {brief && ms !== undefined ? formatSpanShort(ms) : label}
      <ChevronRight size={13} className="bot-worked__chevron" aria-hidden />
    </button>
  )
}

/** One step. `more`: what a tap on it opens under it. */
function Step({ Icon, text, highlight, note, more, children }: { Icon: IconComponent; text: string; highlight?: string; note?: string; more?: ReactNode; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const words = (
    <>
      <span className="bot-rail__icon"><Icon size={12} aria-hidden /></span>
      <span className="bot-rail__text">
        {text}{highlight && <>{' '}<b>{highlight}</b></>}
        {note && <span className="bot-rail__note">{note}</span>}
      </span>
    </>
  )
  return (
    <li>
      <div className="bot-rail__line">
        {more
          ? <button type="button" className="bot-rail__step" aria-expanded={open} onClick={() => setOpen((was) => !was)}>{words}<ChevronDown size={14} className="bot-reminders-chevron" aria-hidden /></button>
          : <div className="bot-rail__step">{words}</div>}
        {children}
      </div>
      {more && <GlideFold open={open}><div className="bot-rail__more">{more}</div></GlideFold>}
    </li>
  )
}

export function BotSteps({ chips, commands = [], onOpenThread }: {
  chips: readonly BotChip[]
  /** The background commands that ended with this reply (`endedCommand`): its last steps. */
  commands?: readonly BotWatcherCard[]
  onOpenThread?(threadId: string): void
}) {
  if (!chips.length && !commands.length) return null
  return (
    <ul className="bot-rail">
      {chips.map((chip, index) => {
        const more = chip.said ? `Sent: ${chip.said}` : chip.title
        return (
          <Step key={`${index}:${chip.icon}:${chip.text}`} Icon={chip.thread ? MessageSquare : STEP_ICONS[chip.icon] ?? Wrench} {...stepWords(chip)}
            {...(more ? { more: <p>{more}</p> } : {})}>
            {chip.thread && onOpenThread && (
              <button type="button" className="bot-step-open" onClick={() => onOpenThread(chip.thread!)}>Open</button>
            )}
          </Step>
        )
      })}
      {commands.map(({ watcherId, title, command, result }) => (
        <Step key={watcherId} Icon={Terminal} text="Ran in the background" highlight={title}
          {...(result ? { note: result.status.charAt(0).toUpperCase() + result.status.slice(1) } : {})}
          {...(command || result?.tail ? { more: <>
            {command && <pre aria-label="Command"><code>{command}</code></pre>}
            {result?.tail && <><p>Last output</p><pre aria-label="Last output">{result.tail}</pre></>}
          </> } : {})} />
      ))}
    </ul>
  )
}
