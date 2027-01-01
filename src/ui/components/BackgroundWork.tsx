// A thread's background work above its message box (the desktop's strip, BackgroundWorkRow.tsx and BackgroundWorkIsland.tsx):
// one row of the bar there (BoxBar.tsx) for all of it (subagents, commands, monitors, holds, wake-ups, scheduled jobs),
// with a ring for each in its kind's colour that turns while it works; a subagent's ring holds its provider's logo. A
// tap opens a sheet that lists them all, with Open for a subagent's thread and Stop or Cancel where the computer lets
// this phone. A bot's chat reuses it with `onOpen`: a tap shows the work on the bot's page, where its Stop is, and no
// sheet opens. Swiped aside, the row is a bubble with one ring and how many there are.
import { memo, useCallback, useContext, useEffect, useState } from 'react'
import type { ComputerSession } from '../../connection/types'
import { backgroundMessage, type BackgroundJob, type BackgroundJobKind, type SubagentIdentity } from '../../connection/backgroundWork'
import { BOX_RANK, BoxRow, type BoxBarItem } from './BoxBar'
import { Activity, Bell, ChevronRight, Clock, Repeat, Stop, Subagent, Terminal, X, type IconComponent } from './icons'
import { IconButton, Notice } from './primitives'
import { ProviderIcon } from './providerIcons'
import { Sheet } from './Sheet'
import { useSubagentProviderId } from '../lib/subagentProvider'
import { LinksContext } from '../links/MousseLinks'

/** The current time every second (or `every` ms) while `enabled` and the page shows, for running times and countdowns. */
function useNow(enabled: boolean, every = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return undefined
    setNow(Date.now())
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') setNow(Date.now()) }, every)
    return () => window.clearInterval(timer)
  }, [enabled, every])
  return now
}

const NO_SUBAGENTS: SubagentIdentity[] = []

/**
 * The thread's background work as the computer tells it; none while it offers none.
 * With it, every subagent of the thread (finished ones too).
 */
export function useBackgroundJobs(session: ComputerSession, threadId: string): { jobs: BackgroundJob[]; subagents: SubagentIdentity[] } {
  const api = session.background
  const [jobs, setJobs] = useState<BackgroundJob[]>([])
  const [subagents, setSubagents] = useState<SubagentIdentity[]>(NO_SUBAGENTS)
  useEffect(() => {
    setJobs([])
    setSubagents(NO_SUBAGENTS)
    if (!api) return undefined
    let live = true
    let unwatch: (() => void) | undefined
    api.offered().then(
      (offered) => {
        if (!live || !offered) return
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
  return { jobs, subagents }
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

/** What a job is doing, for screen readers only: its ring shows it. */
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

/** The ring in the bar above the message box. */
const RING = 28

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

// ------------------------------------------------------------------------------------------------ Row

/** Its state in a word, where the ring alone does not say it: it needs an answer, is done, or waits. */
function jobDetail(job: BackgroundJob, now: number): string {
  if (job.asks) return 'Needs your answer'
  const kind = job.kindWord ?? KIND_WORDS[job.kind]
  if (job.finished) return `${kind} · finished`
  const meta = job.kind === 'schedule' && job.paused ? 'paused' : jobMeta(job, now)
  return meta ? `${kind} · ${meta}` : kind
}

/** At most this many rings beside the words of several jobs. */
const RINGS = 3

const countWords = (jobs: readonly BackgroundJob[]) => (jobs.every((job) => job.working && !job.finished) ? `${jobs.length} running` : `${jobs.length} in the background`)

/**
 * The background work as one row of the bar above the message box (BoxBar.tsx): one job by its name and time, several
 * by how many and their names. A tap opens the sheet that lists them all, or with `onOpen` the place that does.
 */
export function BackgroundRow({ jobs, threadId, onStop, onOpenThread, onOpen }: {
  jobs: readonly BackgroundJob[]
  threadId: string
  /** Stop or Cancel in the sheet; none without one (with `onOpen`, the sheet never opens). */
  onStop?(job: BackgroundJob): Promise<void>
  onOpenThread?(threadId: string): void
  /** A tap shows the work somewhere else (a bot's page), in place of the sheet. */
  onOpen?(): void
}) {
  const [open, setOpen] = useState(false)
  // Each thread starts closed.
  useEffect(() => { setOpen(false) }, [threadId])
  const now = useNow(jobs.some((job) => job.since !== undefined || job.due !== undefined))
  // Who needs an answer goes first.
  const shown = [...jobs].sort((a, b) => Number(!!b.asks) - Number(!!a.asks))
  const first = shown[0]
  if (!first) return null
  const asking = shown.filter((job) => job.asks).length
  const one = shown.length === 1
  const tap = onOpen ?? (onStop ? () => setOpen(true) : undefined)
  return (
    <>
      <BoxRow
        label="Background work"
        bare
        tone={asking ? 'warning' : 'accent'}
        icon={(
          <span className="m-box-row__rings">
            {shown.slice(0, RINGS).map((job) => <Ring key={job.key} job={job} now={now} size={RING} icon />)}
          </span>
        )}
        title={one || asking ? first.title : countWords(shown)}
        detail={one || asking === 1 ? jobDetail(first, now) : asking ? `${asking} need your answer` : shown.map((job) => job.title).join(', ')}
        {...(tap ? { onOpen: tap, openLabel: shown.map((job) => jobLabel(job, now)).join('. ') } : {})}
      />
      {!onOpen && onStop && <BackgroundSheet open={open} jobs={shown} now={now} onClose={() => setOpen(false)} onStop={onStop} {...(onOpenThread ? { onOpenThread } : {})} />}
    </>
  )
}

/**
 * What the row's bubble holds: the ring of the job that needs the person, else of one that works, and how many there
 * are when there are several. It is drawn again only when the work changes, and for a wait that runs out, as often as
 * its ring moves by a hundredth: nothing in it tells the time.
 */
const BubbleMark = memo(function BubbleMark({ jobs }: { jobs: readonly BackgroundJob[] }) {
  const job = (jobs.find((each) => each.asks) ?? jobs.find((each) => each.working && !each.finished) ?? jobs[0])!
  const wait = job.due && !job.working ? job.due.at - job.due.from : 0
  const now = useNow(wait > 0, Math.min(60_000, Math.max(1000, wait / 100)))
  return (
    <>
      <Ring job={job} now={now} size={RING} icon />
      {(jobs.length > 1 || job.asks) && <span className="m-box-bubble__count" data-asks={job.asks ? '' : undefined}>{jobs.length > 1 ? jobs.length : '!'}</span>}
    </>
  )
})

/** What the bubble stands for, in words. */
function bubbleLabel(jobs: readonly BackgroundJob[]): string {
  const asking = jobs.filter((job) => job.asks).length
  const what = jobs.length === 1 ? `${jobs[0]!.title}, ${stateWords(jobs[0]!)}` : countWords(jobs)
  return `background work: ${what}${asking && jobs.length > 1 ? `, ${asking} ${asking === 1 ? 'needs' : 'need'} your answer` : ''}`
}

/** The row's place in the bar: work that needs an answer is among what waits on the person. Undefined while none runs. */
export function backgroundItem(props: Parameters<typeof BackgroundRow>[0]): BoxBarItem | undefined {
  const { jobs } = props
  if (!jobs.length) return undefined
  return {
    key: 'background', rank: jobs.some((job) => job.asks) ? BOX_RANK.asks : BOX_RANK.work,
    row: <BackgroundRow {...props} />,
    bubble: { mark: <BubbleMark jobs={jobs} />, label: bubbleLabel(jobs) },
  }
}

// ------------------------------------------------------------------------------------------------ Sheet

function BackgroundSheet({ open, jobs, now, onClose, onStop, onOpenThread }: {
  open: boolean
  jobs: readonly BackgroundJob[]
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
          const canStop = job.childThreadId ? job.kind === 'subagent' : job.stopId !== undefined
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
                    onClick={() => { if (farThread) { onClose(); links.openOn(far, farThread, `mousse://thread/${far.computer ? `${far.computer}:${farThread}` : far.ref}`) } }}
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
    </Sheet>
  )
}
