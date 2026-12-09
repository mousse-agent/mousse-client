import type { RunPause } from '../../connection/types'

/**
 * How a run paused by a usage limit is worded, as the desktop words it (shared/pauseDisplay.ts and
 * renderer/lib/pausedRun.ts): the provider, the window that was hit, the reset time and what happens next.
 */

/** How the pause names a provider whose limit was hit. */
const PROVIDER_LABELS: Readonly<Record<string, string>> = { claude: 'Claude', 'claude-subscription': 'Claude', codex: 'Codex', anthropic: 'Anthropic', openai: 'OpenAI', 'openai-codex': 'ChatGPT', antigravity: 'Antigravity' }

/** A run continues by itself at most this long past its reset (the computer's staleness rule). */
const AUTO_RESUME_GRACE_MS = 24 * 60 * 60 * 1000

/** The window a provider named, in words: `five_hour` is "5-hour", `seven_day_opus` is "7-day Opus". */
export function pauseWindowLabel(limitKind: string | undefined): string | undefined {
  if (!limitKind) return undefined
  const words = limitKind.split(/[_\s-]+/).filter(Boolean)
  const counts: Record<string, string> = { five: '5', seven: '7', one: '1', thirty: '30' }
  if (words.length >= 2 && (words[1] === 'hour' || words[1] === 'day' || words[1] === 'week' || words[1] === 'month')) {
    const rest = words.slice(2).map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    return [`${counts[words[0]!] ?? words[0]}-${words[1]}`, ...rest].join(' ')
  }
  return words.join(' ')
}

/** "Claude's 5-hour limit", "Claude's usage limit", "The 5-hour limit" or "The usage limit". */
export function pauseLimitName(pause: Pick<RunPause, 'provider' | 'limitKind'>): string {
  const provider = pause.provider ? PROVIDER_LABELS[pause.provider] ?? pause.provider : undefined
  const window = pauseWindowLabel(pause.limitKind)
  if (provider && window) return `${provider}'s ${window} limit`
  if (provider) return `${provider}'s usage limit`
  if (window) return `The ${window} limit`
  return 'The usage limit'
}

/** The reset time in the phone's local time; the date is added when it is not today. */
export function formatResetAt(at: number, now: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const today = new Date(now)
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
  return sameDay ? time : `${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}

/** Time left as "2h 15m", "3d 4h" or "40m"; undefined once it has passed. */
export function formatTimeLeft(at: number, now: number): string | undefined {
  if (at <= now) return undefined
  const minutes = Math.floor((at - now) / 60_000)
  if (minutes < 1) return 'under a minute'
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`
  return `${mins}m`
}

export interface PausedRunText {
  /** "Usage limit reached · resumes 3:40 PM", or "Still limited · …" when the continue turn hit it again. */
  title: string
  /** Which limit was hit, when it resets, and what happens next. */
  detail: string
}

/** The words of a paused run's notice. A reset time Mousse only guessed is not shown as a time. */
export function describePausedRun(pause: RunPause, now: number): PausedRunText {
  const head = pause.again ? 'Still limited' : 'Usage limit reached'
  const reached = `${pauseLimitName(pause)} was reached${pause.again ? ' again after resuming' : ''}.`
  if (pause.estimated) {
    return { title: `${head} · reset time unknown`, detail: `${reached} No reset time was given. Tap Try now to continue.` }
  }
  const due = pause.until <= now
  const stale = pause.stale === true || (pause.autoResume && now - pause.until > AUTO_RESUME_GRACE_MS)
  const resetAt = formatResetAt(pause.until, now)
  const left = formatTimeLeft(pause.until, now)
  let title: string
  if (due) title = `${head} · ${pause.autoResume && !stale ? 'retrying now' : 'should have reset by now'}`
  else title = `${head} · ${pause.autoResume ? 'resumes' : 'resets'} ${resetAt}`
  let next: string
  if (stale) next = "The reset passed while Mousse was off, so it won't continue by itself. Tap Try now to continue."
  else if (pause.autoResume) next = due ? 'The limit should have reset, so it continues shortly.' : `Continues by itself${left ? ` in ${left}` : ''}.`
  else next = due ? 'The limit should have reset. Tap Try now to continue.' : `It won't continue by itself. Tap Try now once it resets${left ? ` in ${left}` : ''}.`
  return { title, detail: `${reached} ${next}` }
}
