// How much of a provider's limits is left, as bars a screen reader reads as spoken percentages. Shared by a bot's About
// sheet (its provider's limits) and the home screen's Usage tab (every provider across computers).
import type { BotTalkUsage, BotUsageLimit } from '../../connection/bots'
import { limitSpeech, resetText } from './usage'
import './usage.css'

const toneOf = (left: number) => (left < 10 ? 'low' : left < 25 ? 'tight' : 'ok')

export function UsageBar({ limit, now }: { limit: BotUsageLimit; now: number }) {
  const left = Math.round(limit.left)
  return (
    <div className="usage-bar" data-tone={toneOf(limit.left)}>
      <div className="usage-bar__top">
        <span className="usage-bar__label">{limit.label}</span>
        <span className="usage-bar__left">{left}% left</span>
      </div>
      <div
        className="usage-bar__track"
        role="meter"
        aria-label={limit.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={left}
        aria-valuetext={limitSpeech(limit, now)}
      >
        <div className="usage-bar__fill" style={{ width: `${Math.min(100, Math.max(0, limit.left))}%` }} />
      </div>
      {limit.resetsAt !== undefined && <small className="usage-bar__reset">Resets {resetText(limit.resetsAt, now)}</small>}
    </div>
  )
}

/** One reading's limits and spend budget, or what its state says when it has no numbers. */
export function UsageLimits({ usage, now }: { usage: BotTalkUsage; now: number }) {
  if (usage.state === 'reading') return <p className="usage-note">Reading usage…</p>
  if (usage.state === 'no_info') return <p className="usage-note">The provider doesn’t report usage.</p>
  if (usage.state === 'read_failed') return <p className="usage-note">The computer couldn’t read usage the last time it tried.</p>
  if (usage.state === 'no_model') return <p className="usage-note">It talks on no model offered on the computer now.</p>
  if (!usage.limits.length && usage.budgetLeft === undefined) return <p className="usage-note">No usage to show.</p>
  return (
    <div className="usage-bars">
      {usage.limits.map((limit) => <UsageBar key={limit.label} limit={limit} now={now} />)}
      {usage.budgetLeft !== undefined && <UsageBar limit={{ label: 'Spend budget', left: usage.budgetLeft }} now={now} />}
    </div>
  )
}
