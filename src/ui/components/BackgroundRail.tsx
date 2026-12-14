// A thread's background work above its composer (the desktop's strip, BackgroundWorkRow.tsx and BackgroundWorkIsland.tsx):
// a row of small pills that scrolls sideways, one per job (subagents, commands, monitors, holds, wake-ups, scheduled
// jobs), each with a ring in its kind's colour that turns while it works, its title and its time; a subagent's ring holds
// its provider's logo. A tap opens a sheet that lists them all, with Open for a subagent's thread and Stop or Cancel
// where the computer lets this phone. A bot's chat reuses the rail with `onOpen`: a tap shows the work on the bot's page,
// where its Stop is, and no sheet opens.
import { useCallback, useContext, useEffect, useState } from 'react'
import type { ComputerSession } from '../../connection/types'
import { backgroundMessage, type BackgroundAccess, type BackgroundJob, type BackgroundJobKind, type SubagentIdentity } from '../../connection/backgroundWork'
import { Activity, Bell, ChevronRight, Clock, Globe, HelpCircle, Key, Pause, Repeat, Shield, Stop, Subagent, Terminal, X, type IconComponent } from './icons'
import { NEEDS_YOU_ACTION, type NeedsYou, type NeedsYouKind } from './needsYou'
import { IconButton, Notice } from './primitives'
import { ProviderIcon } from './providerIcons'
import { Sheet } from './Sheet'
import { useMotionScale } from '../bots/motion'
import { useSubagentProviderId } from '../lib/subagentProvider'
import { LinksContext } from '../links/MousseLinks'

/** The current time every second while `enabled` and the page shows, for running times and countdowns. */
function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return undefined
    setNow(Date.now())
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') setNow(Date.now()) }, 1000)
    return () => window.clearInterval(timer)
  }, [enabled])
  return now
}

const NO_SUBAGENTS: SubagentIdentity[] = []

/**
 * The thread's background work as the computer tells it, and what this phone may do with it; none while it offers none.
 * With it, every subagent of the thread (finished ones too).
 */
export function useBackgroundJobs(session: ComputerSession, threadId: string): { jobs: BackgroundJob[]; subagents: SubagentIdentity[]; access?: BackgroundAccess } {
  const api = session.background
  const [access, setAccess] = useState<BackgroundAccess>()
  const [jobs, setJobs] = useState<BackgroundJob[]>([])
  const [subagents, setSubagents] = useState<SubagentIdentity[]>(NO_SUBAGENTS)
  useEffect(() => {
    setJobs([])
    setSubagents(NO_SUBAGENTS)
    if (!api) return undefined
    let live = true
    let unwatch: (() => void) | undefined
    api.access().then(
      (granted) => {
        if (!live || !granted) return
        setAccess(granted)
        // The watch gives the same list of subagents again while none of them changes.
        unwatch = api.watch(threadId, (next, all) => {
          if (!live) return
          setJobs(next)
          setSubagents(all)
        })
      },
      () => undefined,
    )
    return () => {
      live = false
      unwatch?.()
    }
  }, [api, threadId])
  return { jobs, subagents, ...(access ? { access } : {}) }
}

// ------------------------------------------------------------------------------------------------ Words and times

const KIND_WORDS: Record<BackgroundJobKind, string> = {
  subagent: 'Subagent',
  command: 'Command',
  monitor: 'Monitor',
  waiting: 'Waiting',
  wake: 'Wake-up',
  schedule: 'Scheduled job',
}

const KIND_ICONS: Record<BackgroundJobKind, IconComponent> = {
  subagent: Subagent,
  command: Terminal,
  monitor: Activity,
  waiting: Clock,
  wake: Bell,
  schedule: Repeat,
}

/** The ring's colour: the desktop island's tones (work that needs you, a hold that waits as a monitor does). */
function toneOf(job: BackgroundJob): string {
  if (job.asks) return 'attention'
  if (job.kind === 'subagent') return 'agent'
  if (job.kind === 'waiting') return 'monitor'
  return job.kind
}

/** "14s", "2m 14s", "1h 05m": how long it has run (the desktop's `formatElapsed`). */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** "in 38m", "in 2h 05m": how long until a wake-up is due (the desktop's `dueIn`). */
export function dueIn(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000))
  if (minutes < 60) return `in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `in ${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `in ${Math.round(hours / 24)}d`
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The short time or wait a job shows: how long it ran, when it wakes, what it waits for, or a job's next run. */
export function jobMeta(job: BackgroundJob, now: number): string {
  if (job.since !== undefined) return elapsed(now - job.since)
  if (job.due) return dueIn(job.due.at - now)
  if (job.waitsFor) return job.waitsFor
  if (job.kind === 'schedule' && job.nextRunAt && !job.paused) return `next ${clock(job.nextRunAt)}`
  return ''
}

/** What a job is doing, for screen readers only: the rail shows it by its ring. */
function stateWords(job: BackgroundJob): string {
  if (job.finished) return 'finished, not read yet'
  if (job.stateWord) return job.stateWord
  if (job.asks) return 'needs input'
  if (job.kind === 'schedule') return job.paused ? 'paused' : 'scheduled'
  if (job.kind === 'wake') return 'waiting to wake'
  if (job.kind === 'subagent' && !job.working) return job.state === 'paused' ? 'paused' : 'waiting'
  return 'running'
}

export function jobLabel(job: BackgroundJob, now: number): string {
  // A state and a wait that say the same ("queued") are said once.
  return [`${job.kindWord ?? KIND_WORDS[job.kind]}: ${job.title}`, stateWords(job), jobMeta(job, now)].filter((part, index, all) => part && all.indexOf(part) === index).join(', ')
}

/** The share of a timed wake-up's wait already gone, 0 to 1. */
const waited = (job: BackgroundJob, now: number) => (job.due ? Math.min(1, Math.max(0, (now - job.due.from) / (job.due.at - job.due.from))) : undefined)

// ------------------------------------------------------------------------------------------------ Ring

/** The rail's ring: a small one, or a larger one around a subagent's logo (the desktop island's provider ring). */
const PILL_RING = 14
const PILL_LOGO_RING = 24

/**
 * What a job's ring holds, as the desktop island's mark: a subagent's provider logo (the provider it runs on, else its
 * thread's, else the generic mark), or its kind's icon.
 */
function JobMark({ job, size }: { job: BackgroundJob; size: number }) {
  // A subagent on another computer is drawn from its own instance id only (or the generic mark), never from this one's.
  const providerId = useSubagentProviderId(job.provider, job.computer !== undefined)
  if (job.kind === 'subagent') return <ProviderIcon providerId={providerId} size={size} />
  const Icon = KIND_ICONS[job.kind]
  return <Icon size={size} aria-hidden="true" />
}

/**
 * A job's ring in its kind's colour: an arc turning while it works, a still ring while nothing of it runs (a wake-up, a
 * job, a subagent that waits), or a timed wake-up's wait still to go. `icon` puts its mark inside: its kind's icon, or a
 * subagent's provider logo.
 */
function Ring({ job, now, size, icon }: { job: BackgroundJob; now: number; size: number; icon?: boolean }) {
  const turning = job.working && !job.finished
  const gone = waited(job, now)
  const r = 8
  const round = 2 * Math.PI * r
  return (
    <span className="m-bg-ring" data-tone={toneOf(job)} data-turning={turning || undefined} style={{ width: size, height: size }} aria-hidden="true">
      <svg className="m-bg-ring__svg" viewBox="0 0 20 20" width={size} height={size}>
        <circle className="m-bg-ring__track" cx="10" cy="10" r={r} />
        <circle
          className="m-bg-ring__arc"
          cx="10"
          cy="10"
          r={r}
          strokeDasharray={turning ? `${round * 0.3} ${round}` : gone !== undefined ? `${round * (1 - gone)} ${round}` : undefined}
        />
      </svg>
      {icon && <span className="m-bg-ring__icon"><JobMark job={job} size={Math.round(size * 0.5)} /></span>}
    </span>
  )
}

// ------------------------------------------------------------------------------------------------ Rail

/**
 * The rail above the composer: hidden while nothing runs, it slides in when work starts and out when the last ends
 * (at once with reduced motion).
 */
const NEEDS_ICON: Record<NeedsYouKind, IconComponent> = { page: Globe, question: HelpCircle, approval: Shield, secret: Key }

export function BackgroundRail({ jobs, access, threadId, onStop, onOpenThread, onOpen, needs = [] }: {
  jobs: readonly BackgroundJob[]
  /** What waits on the person: chips of their own, first, most urgent first (`needsYou.ts`). */
  needs?: readonly NeedsYou[]
  access?: BackgroundAccess
  threadId: string
  /** Stop or Cancel in the sheet; none without one (with `onOpen`, the sheet never opens). */
  onStop?(job: BackgroundJob): Promise<void>
  onOpenThread?(threadId: string): void
  /** A tap shows the job somewhere else (a bot's page), in place of the sheet. */
  onOpen?(job: BackgroundJob): void
}) {
  const still = useMotionScale() === 0
  const [shown, setShown] = useState<readonly BackgroundJob[]>(jobs)
  const [leaving, setLeaving] = useState(false)
  const [entering, setEntering] = useState(false)
  const [open, setOpen] = useState(false)
  if (jobs.length && (shown !== jobs || leaving)) {
    if (!shown.length && !still) setEntering(true)
    setShown(jobs)
    setLeaving(false)
  } else if (!jobs.length && shown.length && !leaving) {
    // The rail stays while something still waits on the person: only the work's chips go.
    if (still || needs.length) setShown(jobs)
    else setLeaving(true)
  }
  // Each thread starts closed.
  useEffect(() => { setOpen(false) }, [threadId])
  // The sheet closes once nothing is left in it.
  useEffect(() => { if (!jobs.length) setOpen(false) }, [jobs.length])
  // In case the slide never ends (a hidden page runs none).
  useEffect(() => {
    if (!leaving) return undefined
    const timer = window.setTimeout(() => { setShown([]); setLeaving(false) }, 400)
    return () => window.clearTimeout(timer)
  }, [leaving])
  const timed = shown.some((job) => job.since !== undefined || job.due !== undefined)
  const now = useNow(timed && !leaving)

  return (
    <>
      {(shown.length > 0 || needs.length > 0) && (
        <section
          className="m-bg-rail"
          aria-label="Background work"
          data-state={leaving ? 'leaving' : undefined}
          data-enter={entering || undefined}
          {...(leaving ? { inert: '' } : {})}
          onAnimationEnd={(event) => {
            if (event.target !== event.currentTarget) return
            if (leaving) { setShown([]); setLeaving(false) }
            setEntering(false)
          }}
        >
          <ul className="m-bg-rail__list">
            {needs.map((need) => {
              const Icon = NEEDS_ICON[need.kind]
              const action = NEEDS_YOU_ACTION[need.kind]
              return (
                <li key={`needs:${need.key}`}>
                  <button type="button" className="m-bg-pill" data-needs-you={need.kind} aria-label={`${need.title}. ${action}`} onClick={need.open}>
                    <span className="m-bg-pill__face" data-tone="agent" data-needs-you="">
                      <Icon size={16} aria-hidden="true" className="m-bg-pill__needs-icon" />
                      <span className="m-bg-pill__title">{need.title}</span>
                      <span className="m-bg-pill__action">{action}</span>
                    </span>
                  </button>
                </li>
              )
            })}
            {shown.map((job) => {
              const meta = jobMeta(job, now)
              // A subagent's pill leads with its provider's logo in its ring.
              const logo = job.kind === 'subagent'
              return (
                <li key={job.key}>
                  <button type="button" className="m-bg-pill" aria-label={jobLabel(job, now)} {...(onOpen ? {} : { 'aria-haspopup': 'dialog' as const })} onClick={() => (onOpen ? onOpen(job) : setOpen(true))}>
                    <span className="m-bg-pill__face" data-tone={toneOf(job)} data-logo={logo || undefined}>
                      <Ring job={job} now={now} size={logo ? PILL_LOGO_RING : PILL_RING} icon={logo} />
                      <span className="m-bg-pill__title">{job.title}</span>
                      {job.kind === 'schedule' && job.paused && <Pause size={12} aria-hidden="true" className="m-bg-pill__paused" />}
                      {meta && <span className="m-bg-pill__meta">{meta}</span>}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {!onOpen && onStop && <BackgroundSheet open={open} jobs={shown} access={access} now={now} onClose={() => setOpen(false)} onStop={onStop} {...(onOpenThread ? { onOpenThread } : {})} />}
    </>
  )
}

// ------------------------------------------------------------------------------------------------ Sheet

function BackgroundSheet({ open, jobs, access, now, onClose, onStop, onOpenThread }: {
  open: boolean
  jobs: readonly BackgroundJob[]
  access?: BackgroundAccess
  now: number
  onClose(): void
  onStop(job: BackgroundJob): Promise<void>
  onOpenThread?(threadId: string): void
}) {
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  // A subagent on another computer opens its thread there when this phone pairs with that computer and reaches it,
  // else a note says why it can't open here.
  const links = useContext(LinksContext)
  useEffect(() => { if (!open) setError(undefined) }, [open])
  const act = access?.act === true
  const stop = useCallback((job: BackgroundJob) => {
    setBusy(job.key)
    setError(undefined)
    onStop(job).then(
      () => setBusy(undefined),
      (failure: unknown) => {
        setBusy(undefined)
        setError(backgroundMessage(failure, job.kind === 'wake' ? 'Couldn’t cancel it.' : 'Couldn’t stop it.'))
      },
    )
  }, [onStop])
  return (
    <Sheet open={open} title="Background work" onClose={onClose}>
      {error && <Notice>{error}</Notice>}
      <ul className="m-bg-list" aria-label="What runs in the background">
        {jobs.map((job) => {
          const detail = job.detail ?? job.latest
          const time = jobMeta(job, now)
          // A wake-up on an event says what it waits for under its title already: not twice.
          const meta = time === detail ? '' : time
          const gone = waited(job, now)
          const canStop = act && (job.childThreadId ? job.kind === 'subagent' : job.stopId !== undefined)
          const verb = job.kind === 'wake' ? 'Cancel' : 'Stop'
          const far = job.computer
          // Its thread there (`<node>:<id>`), once that computer has made it; until then there is nothing to open.
          const farThread = far?.ref?.slice(far.ref.indexOf(':') + 1) || undefined
          return (
            <li key={job.key} className="m-bg-row" data-tone={toneOf(job)}>
              <Ring job={job} now={now} size={32} icon />
              <div className="m-bg-row__body">
                <span className="m-bg-row__title">
                  <span className="m-sr-only">{`${KIND_WORDS[job.kind]}: `}</span>
                  {job.title}
                  <span className="m-sr-only">{`, ${stateWords(job)}`}</span>
                </span>
                {/* What a wake-up waits for shows whole here, on as many lines as it takes: the pill cuts it short. */}
                {detail && <span className="m-bg-row__detail" data-wrap={(job.waitsFor !== undefined && detail === job.waitsFor) || undefined}>{detail}</span>}
                {far && <span className="m-bg-row__detail">{farThread ? `On ${far.name}` : `Starting on ${far.name}`}</span>}
                {job.command && job.command !== job.title && <code className="m-bg-row__command">{job.command}</code>}
                {gone !== undefined && (
                  <span className="m-bg-row__progress" role="progressbar" aria-label={`${job.title}: time waited`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(gone * 100)}>
                    <span style={{ width: `${gone * 100}%` }} />
                  </span>
                )}
              </div>
              {meta && <span className="m-bg-row__meta">{meta}</span>}
              <span className="m-bg-row__actions">
                {far ? links && (
                  <IconButton
                    label={farThread ? `Open ${job.title} on ${far.name}` : `Open ${job.title}: not started on ${far.name} yet`}
                    disabled={!farThread}
                    onClick={() => { if (farThread) { onClose(); links.openOn(far, farThread, `mousse://thread/${far.ref}`) } }}
                  >
                    <ChevronRight size={18} />
                  </IconButton>
                ) : job.childThreadId && onOpenThread && (
                  <IconButton label={`Open ${job.title}`} onClick={() => { onClose(); onOpenThread(job.childThreadId!) }}>
                    <ChevronRight size={18} />
                  </IconButton>
                )}
                {canStop && (
                  <IconButton label={`${verb} ${job.title}`} className="m-bg-row__stop" disabled={busy === job.key} onClick={() => stop(job)}>
                    {verb === 'Cancel' ? <X size={18} /> : <Stop size={16} />}
                  </IconButton>
                )}
              </span>
            </li>
          )
        })}
      </ul>
      {!act && access && jobs.some((job) => job.stopId || job.childThreadId) && (
        <p className="m-bg-note">This computer lets this phone view its threads only, so stop work on the computer.</p>
      )}
    </Sheet>
  )
}
