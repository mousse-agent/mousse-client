// Every pull request a thread came with or made, in its Pull request panel: how many there are and how they stand over the
// one that shows, and the list a tap away. They stand as the thread's row in the lists has them, so nothing is read for it.
import { useState, type ReactNode } from 'react'
import { badgeOf, byRepository, identityOf, isSamePullRequest, standing, stateCounts, type ThreadPullRequest } from '../../github/threadPullRequests'
import { Check, ChevronRight, GitPullRequest } from '../components/icons'
import { ListRow } from '../components/primitives'
import { PULL_REQUEST_ICONS } from '../components/pullRequestIcons'
import { Sheet } from '../components/Sheet'
import type { LinkedPullRequest } from '../state/router'

type Shown = { host: string; nameWithOwner: string; number: number }

/** One in a list: how it stands by its icon, `detail` under its title. */
export function PullRequestRow({ entry, detail, current = false, onPick }: { entry: ThreadPullRequest; detail: ReactNode; current?: boolean; onPick(): void }) {
  const badge = badgeOf(entry)
  const Icon = badge ? PULL_REQUEST_ICONS[badge.label] : GitPullRequest
  return (
    <ListRow
      leading={<Icon size={20} className="m-gh-pulls__icon" data-tone={badge?.tone} aria-hidden="true" />} title={entry.title ?? `Pull request #${entry.number}`}
      detail={<>#{entry.number}{detail}</>} trailing={current ? <Check size={18} aria-label="On screen" /> : undefined} onClick={onPick}
    />
  )
}

/** " · 2 failing", in its tone. */
export const checksWords = (checks: ReturnType<typeof standing>['checks']): ReactNode => checks && <> · <span data-tone={checks.tone}>{checks.words}</span></>

export function PullRequestRows({ entries, shown, onPick }: { entries: readonly ThreadPullRequest[]; shown?: Shown; onPick(picked: LinkedPullRequest, current: boolean): void }) {
  return (
    <div className="m-list m-gh-menu m-gh-pulls">
      {byRepository(entries).map(({ repository, entries: group }) => (
        <div key={repository ?? ''} role="group" aria-label={repository}>
          {repository && <p className="m-gh-pulls__repository">{repository}</p>}
          {group.map((entry) => {
            const { label, checks } = standing(entry)
            const current = shown !== undefined && isSamePullRequest(entry, shown)
            return <PullRequestRow key={entry.url} entry={entry} detail={<>{label && ` · ${label}`}{checksWords(checks)}</>} current={current} onPick={() => onPick(identityOf(entry), current)} />
          })}
        </div>
      ))}
    </div>
  )
}

/** Over the page that shows, when the thread has others. */
export function ThreadPullRequests({ entries, shown, onOpen }: { entries: readonly ThreadPullRequest[]; shown: Shown; onOpen(picked: LinkedPullRequest): void }) {
  const [open, setOpen] = useState(false)
  if (!entries.some((entry) => !isSamePullRequest(entry, shown))) return null
  const title = `${entries.length} pull ${entries.length === 1 ? 'request' : 'requests'}`
  const counts = stateCounts(entries, ' · ')
  return (
    <>
      <button type="button" className="m-gh-mine" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <GitPullRequest size={17} aria-hidden="true" />
        <span>{title} in this thread{counts && <small>{counts}</small>}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      <Sheet open={open} title={`${title} in this thread`} onClose={() => setOpen(false)} swipeToClose>
        <PullRequestRows entries={entries} shown={shown} onPick={(picked, current) => { setOpen(false); if (!current) onOpen(picked) }} />
      </Sheet>
    </>
  )
}
