// What happened on a pull request or issue, in one list: comments, reviews with their threads under them, pushes, labels
// and states. Bots' remarks wait behind the filter.
import { useMemo, useState, type ReactNode } from 'react'
import { isIssue } from '../../connection/github'
import { DEFAULT_FILTER, activityEntries, filterActivity, foldActivity, shownName, threadRuns, type ActivityFilter, type ActivityRow, type ActivityThread } from '../../github/activityLogic'
import { countText } from '../../github/headerLogic'
import type { PageEvent } from '../../github/remarks'
import { ArrowUpDown, Bot, Check, CircleAlert, CircleCheck, ChevronDown, Filter, GitCommit, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, MessageSquare, Tag, type IconComponent } from '../components/icons'
import { IconButton, ListRow } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { WebLink } from '../timeline/Markdown'
import { Ago, LabelChip } from './parts'
import { RemarkView, ThreadView } from './Remarks'
import { useViewer } from './viewer'

const ORDER_KEY = 'mousse.github.newestFirst'
const keptOrder = () => { try { return globalThis.localStorage?.getItem(ORDER_KEY) === '1' } catch { return false } }
const keepOrder = (newest: boolean) => { try { globalThis.localStorage?.setItem(ORDER_KEY, newest ? '1' : '0') } catch { /* It holds until the page closes. */ } }

/** Rows drawn at first, the newest ones; the rest a tap away. */
const ROWS = 40

const FILTERS: Array<{ key: keyof ActivityFilter; label: string; icon: IconComponent }> = [
  { key: 'remarks', label: 'Comments and reviews', icon: MessageSquare },
  { key: 'commits', label: 'Commits', icon: GitCommit },
  { key: 'resolved', label: 'Resolved threads', icon: CircleCheck },
  { key: 'bots', label: 'Bots', icon: Bot },
]

export function Timeline() {
  const { page, isBot } = useViewer()
  const [filter, setFilter] = useState(DEFAULT_FILTER)
  const [filtering, setFiltering] = useState(false)
  const [newest, setNewest] = useState(keptOrder)
  const [limit, setLimit] = useState(ROWS)
  const entries = useMemo(() => activityEntries(page), [page])
  const found = useMemo(() => filterActivity(entries, filter, isBot), [entries, filter, isBot])
  const rows = useMemo(() => foldActivity(found.entries), [found])
  const shown = rows.slice(-limit)
  const left = rows.length - shown.length
  const more = left > 0 && <button type="button" className="m-gh-more m-gh-more--row" onClick={() => setLimit(limit + ROWS)}>{countText(left)} older<ChevronDown size={16} aria-hidden="true" /></button>
  const bots = !filter.bots && found.bots > 0 && found.hidden > 0
  const lineError = !isIssue(page) && page.lineCommentsError
  return (
    <section className="m-gh-section" aria-label="Activity">
      <header>
        <h3>Activity</h3>
        <span className="m-gh-sum">{found.count > 0 && countText(found.count)}</span>
        <IconButton label={newest ? 'Newest first. Show oldest first' : 'Oldest first. Show newest first'} onClick={() => { setNewest(!newest); keepOrder(!newest) }}><ArrowUpDown size={18} data-flipped={newest || undefined} /></IconButton>
        <IconButton label="What the list shows" onClick={() => setFiltering(true)}><Filter size={18} /></IconButton>
      </header>
      {lineError && <p className="m-gh-none">The comments on lines could not be read.</p>}
      {!newest && more}
      <div className="m-gh-timeline">
        {(newest ? [...shown].reverse() : shown).map((row) => <Row key={row.key} row={row} />)}
        {!rows.length && <p className="m-gh-none">{found.hidden ? 'Nothing of what the list shows.' : 'No comments yet.'}</p>}
      </div>
      {newest && more}
      {bots && <button type="button" className="m-gh-more m-gh-more--row" onClick={() => setFilter({ ...filter, bots: true })}>Show {countText(found.bots)} from bots</button>}
      <Sheet open={filtering} title="Show in the list" onClose={() => setFiltering(false)} swipeToClose>
        <div className="m-list">
          {FILTERS.map(({ key, label, icon: Icon }) => (
            <ListRow
              key={key} role="checkbox" aria-checked={filter[key]} leading={<Icon size={20} aria-hidden="true" />}
              title={label} detail={key === 'bots' && found.bots ? countText(found.bots) : key === 'resolved' && found.resolved ? countText(found.resolved) : undefined}
              trailing={filter[key] ? <Check size={20} strokeWidth={2} aria-hidden="true" /> : undefined} onClick={() => setFilter({ ...filter, [key]: !filter[key] })}
            />
          ))}
        </div>
      </Sheet>
    </section>
  )
}

function Event({ icon: Icon, tone, at, children, under }: { icon: IconComponent; tone?: string; at: string; children: ReactNode; under?: ReactNode }) {
  return <div className="m-gh-event" data-tone={tone}><Icon size={16} strokeWidth={1.8} aria-hidden="true" /><div>{children} <Ago at={at} />{under}</div></div>
}

const STATES: Record<Extract<PageEvent, { type: 'state' }>['to'], { words: string; icon: IconComponent; tone?: string }> = {
  merged: { words: 'merged this', icon: GitMerge, tone: 'done' },
  closed: { words: 'closed this', icon: GitPullRequestClosed, tone: 'failing' },
  reopened: { words: 'opened this again', icon: GitPullRequest, tone: 'passing' },
  ready: { words: 'marked this ready for review', icon: GitPullRequest },
  draft: { words: 'made this a draft', icon: GitPullRequestDraft },
}
/** Resolved threads in a row that show as one row. */
const RESOLVED = 3

function Threads({ threads }: { threads: ActivityThread[] }) {
  const [open, setOpen] = useState(false)
  if (open || threads.length < RESOLVED) return <>{threads.map((thread) => <ThreadView key={thread.key} thread={thread} />)}</>
  return <button type="button" className="m-gh-more m-gh-more--row" onClick={() => setOpen(true)}><CircleCheck size={16} aria-hidden="true" />{countText(threads.length)} resolved threads<ChevronDown size={16} aria-hidden="true" /></button>
}

/** Commits of one push named at first. */
const COMMITS = 3

function Row({ row }: { row: ActivityRow }) {
  const { page } = useViewer()
  const [open, setOpen] = useState(false)
  switch (row.type) {
    case 'comment': return <div className="m-gh-card"><RemarkView remark={row.comment} /></div>
    case 'threads': return <Threads threads={row.threads} />
    case 'review': return (
      <div className="m-gh-review">
        <div className="m-gh-card"><RemarkView remark={row.review} /></div>
        {threadRuns(row.threads).map((run) => <Threads key={run[0].key} threads={run} />)}
      </div>
    )
    case 'comments': return open
      ? <>{row.comments.map((comment) => <div key={comment.id} className="m-gh-card"><RemarkView remark={comment} /></div>)}</>
      : <button type="button" className="m-gh-more m-gh-more--row" onClick={() => setOpen(true)}>{countText(row.comments.length)} comments{row.people > 1 ? ` from ${row.people} people` : ''}<ChevronDown size={16} aria-hidden="true" /></button>
    case 'commits': {
      const shown = open ? row.commits : row.commits.slice(-COMMITS)
      const older = row.commits.length - shown.length
      return (
        <Event icon={GitCommit} at={row.at} under={(
          <ul>
            {older > 0 && <li><button type="button" className="m-gh-do" onClick={() => setOpen(true)}>{countText(older)} earlier</button></li>}
            {shown.map(({ sha, title }) => <li key={sha}><WebLink href={`https://${page.identity.host}/${page.identity.nameWithOwner}/commit/${sha}`}><code>{sha.slice(0, 7)}</code></WebLink>{title}</li>)}
          </ul>
        )}>
          <strong>{row.actors.map(shownName).join(', ')}</strong> pushed {row.commits.length === 1 ? 'a commit' : `${countText(row.commits.length)} commits`}
        </Event>
      )
    }
    case 'labels': {
      const of = (added: boolean) => row.events.filter((event) => event.added === added).map((event) => <LabelChip key={event.id} label={event} />)
      const added = of(true)
      const removed = of(false)
      return <Event icon={Tag} at={row.at}><strong>{shownName(row.actor)}</strong> {added.length > 0 && <>added {added}</>}{added.length > 0 && removed.length > 0 && ' and '}{removed.length > 0 && <>removed {removed}</>}</Event>
    }
    case 'event': {
      const { event } = row
      if (event.type === 'force-push') return <Event icon={GitCommit} at={row.at}><strong>{shownName(event.actor)}</strong> replaced the commits, now at <code>{event.sha.slice(0, 7)}</code></Event>
      const { words, icon, tone } = STATES[event.to]
      const issue = isIssue(page)
      const reason = event.reason === 'not_planned' ? ' as not planned' : event.reason === 'duplicate' ? ' as a duplicate' : ''
      return <Event icon={issue ? (event.to === 'closed' ? CircleCheck : CircleAlert) : icon} tone={issue && event.to === 'closed' ? 'done' : tone} at={row.at}><strong>{shownName(event.actor)}</strong> {words}{reason}</Event>
    }
  }
}

