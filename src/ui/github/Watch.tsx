// The bell of a pull request: whether the thread's computer keeps an eye on it, and what the thread does when something
// changes. The phone is not told: no notification comes, so its words say where the news is.
import { useCallback, useEffect, useRef, useState } from 'react'
import { gitHubMessage, type GitHubApi, type GitHubTarget } from '../../connection/github'
import type { PullRequestIdentity } from '../../github/types'
import type { PullRequestWatch, PullRequestWatchEnd, PullRequestWatchMode } from '../../github/watch'
import { Bell, Check } from '../components/icons'
import { IconButton, ListRow, Notice, Spinner } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { formatDurationShort } from '../timeline/format'
import { showToast } from '../toast/toastStore'

const MODES: ReadonlyArray<{ mode: PullRequestWatchMode; label: string; detail: string }> = [
  { mode: 'off', label: 'Off', detail: 'Nothing is written in the thread' },
  { mode: 'notify', label: 'Tell me', detail: 'A line in the thread when it changes' },
  { mode: 'wake', label: 'Wake the agent', detail: 'It acts on reviews, checks and conflicts' },
]

const PAUSES = { 'rate-limited': 'GitHub’s request limit is used up', 'signed-out': 'GitHub CLI isn’t signed in' } as const

const ENDS: Record<PullRequestWatchEnd, string> = {
  merged: 'it was merged',
  closed: 'it was closed',
  id_cap: 'it has too many comments to follow',
  read_failures: 'it could not be read 8 times in a row',
  not_found: 'GitHub did not find it 3 times in a row',
  signed_out: 'GitHub CLI isn’t signed in',
  stopped: 'the thread was stopped',
  project_missing: 'the thread’s project isn’t available',
  unlinked: 'it was unlinked from this thread',
  archived: 'the thread was archived',
  trashed: 'the thread was deleted',
}

/** "Watching, next check in 40s", "Paused until 14:20: …" or "Ended: …"; undefined for a watch that is off. */
export function watchLine({ state, paused, nextCheckAt, ended }: PullRequestWatch, now: number): string | undefined {
  const next = nextCheckAt ? Date.parse(nextCheckAt) : NaN
  if (state === 'watching') return next > now ? `Watching, next check in ${formatDurationShort(next - now)}` : 'Watching, checking now'
  if (state === 'paused') {
    const until = Number.isNaN(next) ? '' : ` until ${new Date(next).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    return `Paused${until}${paused ? `: ${PAUSES[paused]}` : ''}`
  }
  // An end a newer computer names is one this phone has no words for.
  return state === 'ended' && ended ? (ENDS[ended] ? `Ended: ${ENDS[ended]}` : 'Ended') : undefined
}

const DONE: Record<PullRequestWatchMode, string> = { off: 'was turned off', notify: 'was set to Tell me', wake: 'was set to Wake the agent' }

/** What a choice did for the pull request the thread had moved to: by its repository too when that is another one. */
const movedLine = (to: PullRequestIdentity, { nameWithOwner }: GitHubTarget, mode: PullRequestWatchMode): string =>
  `The thread follows ${to.nameWithOwner.toLowerCase() === nameWithOwner.toLowerCase() ? '' : to.nameWithOwner}#${to.number} now. Its bell ${DONE[mode]}.`

/** Once a check is due the open sheet asks how it went: after this long, then twice as long each time, up to the limit. */
const ASK_AGAIN_MS = 2_000
const ASK_LIMIT_MS = 30_000

/** The thread's watch of an open pull request; undefined until it is known, and where there is none to set. */
function useWatch(api: GitHubApi, threadId: string, { host, nameWithOwner, number }: GitHubTarget, onNews: () => void) {
  const [watch, setWatch] = useState<PullRequestWatch>()
  const asked = useRef(0)
  /** Answers to what was asked up to here say what was. */
  const heard = useRef(0)
  /** The page still shows this pull request: what was asked or set for it says nothing of another. */
  const live = useRef(true)
  const news = useRef(onNews)
  news.current = onNews
  const ask = useCallback(async () => {
    const at = ++asked.current
    // One that can't be read leaves what was known: the page says itself when GitHub or the computer is out of reach.
    const next = await api.watch(threadId, { host, nameWithOwner, number }).catch(() => false as const)
    if (next === false || !live.current || at <= heard.current) return
    heard.current = at
    setWatch(next)
  }, [api, threadId, host, nameWithOwner, number])
  useEffect(() => {
    live.current = true
    void ask()
    const off = api.onWatch(threadId, (changed) => { void ask(); if (changed) news.current() })
    return () => { live.current = false; off() }
  }, [api, threadId, ask])
  const set = useCallback(async (mode: PullRequestWatchMode) => {
    const target = { host, nameWithOwner, number }
    const next = await api.setWatch(threadId, target, mode)
    // Said on whatever shows by now: it is not what was chosen.
    if (!next) showToast({ message: 'This thread is linked to another pull request now, so nothing was changed.' })
    else if (next.instead) showToast({ message: movedLine(next.instead, target, mode) })
    if (!live.current) return
    heard.current = asked.current
    setWatch(next)
    // Whether this one can still be watched from here is not in that answer.
    if (next?.instead) void ask()
  }, [api, threadId, host, nameWithOwner, number, ask])
  return { watch, ask, set }
}

interface WatchButtonProps {
  api: GitHubApi
  threadId: string
  target: GitHubTarget
  /** The watch saw something change on GitHub. */
  onNews(): void
}

/** Each pull request has a bell of its own: the page can turn to another one while the sheet is open or a choice is sent. */
export function WatchButton(props: WatchButtonProps) {
  const { host, nameWithOwner, number } = props.target
  return <PullRequestBell key={`${props.threadId} ${host}/${nameWithOwner}#${number}`} {...props} />
}

function PullRequestBell({ api, threadId, target, onNews }: WatchButtonProps) {
  const { watch, ask, set } = useWatch(api, threadId, target, onNews)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<PullRequestWatchMode>()
  const [error, setError] = useState<string>()
  const [now, setNow] = useState(() => Date.now())
  // Open, the line counts down, and says when the next check is once this one is done.
  const due = watch?.nextCheckAt ? Date.parse(watch.nextCheckAt) : undefined
  useEffect(() => {
    if (!open || due === undefined) return undefined
    let askAt = due
    let wait = ASK_AGAIN_MS
    const look = () => {
      if (document.visibilityState === 'hidden') return
      const at = Date.now()
      setNow(at)
      if (at < askAt) return
      askAt = Infinity
      // Answered with another time to check at, this starts over.
      void ask().then(() => { askAt = Date.now() + wait; wait = Math.min(wait * 2, ASK_LIMIT_MS) })
    }
    setNow(Date.now())
    const timer = setInterval(look, 1000)
    return () => clearInterval(timer)
  }, [open, due, ask])
  if (!watch) return null

  const { mode, other } = watch
  const on = mode !== 'off'
  const line = watchLine(watch, now)
  const choose = async (next: PullRequestWatchMode) => {
    if (busy || next === mode) return
    setBusy(next)
    setError(undefined)
    try {
      await set(next)
      setNow(Date.now())
    } catch (failure) {
      setError(gitHubMessage(failure, 'The watch could not be changed.'))
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <>
      <IconButton
        label={on ? `Watching: ${mode === 'wake' ? 'wakes the agent' : 'tells you'} when it changes` : 'Watch this pull request'} tone={on ? 'accent' : 'plain'}
        aria-haspopup="dialog" onClick={() => { setError(undefined); setOpen(true) }}
      ><Bell size={20} /></IconButton>
      <Sheet open={open} title="Watch this pull request" onClose={() => setOpen(false)} swipeToClose>
        <div className="m-list" role="radiogroup" aria-label="Watch this pull request">
          {MODES.map((item) => (
            <ListRow
              key={item.mode} role="radio" aria-checked={item.mode === mode} active={item.mode === mode} aria-disabled={busy !== undefined || undefined} title={item.label} detail={item.detail}
              trailing={item.mode === busy ? <Spinner /> : item.mode === mode ? <Check size={20} strokeWidth={2} aria-hidden="true" /> : undefined} onClick={() => void choose(item.mode)}
            />
          ))}
        </div>
        {error && <Notice>{error}</Notice>}
        {(line || other) && <p className="m-gh-watch">{line ?? `This thread watches #${other} now. Watching this one stops that.`}</p>}
        <p className="m-gh-watch">This phone gets no notification. What changed is in the thread when you open it.</p>
      </Sheet>
    </>
  )
}
