// The open pull requests of the thread's project, in its Pull request panel: in place while the thread's branch has none,
// and as a step of its own from a page's menu. One that is picked opens over the list, and Back returns to it as it was.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { OPEN_PULL_REQUESTS, type GitHubApi } from '../../connection/github'
import { shownName } from '../../github/activityLogic'
import { findPullRequests, identityOf, standing, withKnownChecks, type OpenPullRequest, type ThreadPullRequest } from '../../github/threadPullRequests'
import { GitPullRequest, RefreshCw } from '../components/icons'
import { Button, IconButton, Notice, SearchField, Spinner, TopBar } from '../components/primitives'
import type { LinkedPullRequest } from '../state/router'
import { agoWords } from '../usage/usage'
import { checksWords, PullRequestRow } from './ThreadPullRequests'
import { useOpenPullRequests, type OpenPullRequests } from './useOpenPullRequests'

export interface ListedProject {
  id: string
  name: string
  /** The pull requests of the computer's threads, as their rows have them: how the checks of those stand. */
  known: readonly ThreadPullRequest[]
}

interface Listing {
  nodeId: string
  threadId: string
  project: ListedProject
  onPick(picked: LinkedPullRequest): void
}

/** From this many on there is a search field. It stays while it holds words, so they can be cleared. */
const SEARCH_FROM = 9

/** Where the list was left for the one picked in it. */
let left: { place: string; query: string; top: number } | undefined

const words = ({ isDraft, author, updatedAt, ...entry }: OpenPullRequest): ReactNode => {
  const at = Date.parse(updatedAt)
  return <>{[isDraft ? 'Draft' : '', shownName(author), at ? agoWords(at) : ''].filter(Boolean).map((word) => ` · ${word}`).join('')}{checksWords(standing(entry).checks)}</>
}

function Listed({ open: { list, at, problem, refresh }, nodeId, threadId, project, onPick }: Listing & { open: OpenPullRequests }) {
  const place = `${nodeId}/${threadId}/${project.id}`
  const box = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState(() => (left?.place === place ? left.query : ''))
  const all = useMemo(() => list && withKnownChecks(list, project.known), [list, project.known])
  const scroller = () => box.current!.closest('[data-overscroll]')!
  useLayoutEffect(() => {
    if (left?.place !== place) return
    scroller().scrollTop = left.top
    left = undefined
  }, [place])

  const pick = (entry: OpenPullRequest) => {
    left = { place, query, top: scroller().scrollTop }
    onPick(identityOf(entry))
  }
  let content: ReactNode
  if (!all) {
    content = problem
      ? <div className="m-files__state" role="alert"><GitPullRequest size={28} aria-hidden="true" /><p>{problem}</p><Button variant="ghost" onClick={refresh}>Try again</Button></div>
      : <div className="m-loading m-loading--late"><Spinner label="Loading the pull requests" /></div>
  } else {
    const found = findPullRequests(all, query)
    content = <>
      {problem && <Notice tone="info">{problem} This list was read {agoWords(at!)}.</Notice>}
      {(all.length >= SEARCH_FROM || query) && <SearchField value={query} onChange={setQuery} placeholder="Find by title, number or author" aria-label="Find a pull request" />}
      {found.length > 0
        ? <div className="m-list m-gh-menu m-gh-pulls">{found.map((entry) => <PullRequestRow key={entry.url} entry={entry} detail={words(entry)} onPick={() => pick(entry)} />)}</div>
        : <div className="m-files__state"><GitPullRequest size={28} aria-hidden="true" /><p>{all.length ? 'Nothing matches.' : 'No open pull requests.'}</p></div>}
      {all.length >= OPEN_PULL_REQUESTS && <p className="m-gh-none">These are the newest {OPEN_PULL_REQUESTS}. Older ones are on GitHub.</p>}
    </>
  }
  return <div ref={box} className="m-gh-open">{content}</div>
}

function Refresh({ open: { busy, refresh } }: { open: OpenPullRequests }) {
  return <IconButton label="Refresh the list" disabled={busy} onClick={refresh}>{busy ? <Spinner size={18} /> : <RefreshCw size={18} />}</IconButton>
}

/** The list under what the panel says of a thread without a pull request. */
export function ProjectPullRequestsSection({ api, ...listing }: Listing & { api: GitHubApi }) {
  const open = useOpenPullRequests(api, listing.nodeId, listing.project.id)
  const title = `Open in ${listing.project.name}`
  return (
    <section className="m-gh-others" aria-label={title}>
      <header><h2>{title}</h2><Refresh open={open} /></header>
      <Listed open={open} {...listing} />
    </section>
  )
}

/** The list as a page of the panel. */
export function ProjectPullRequestsPage({ api, bar, ...listing }: Listing & { api: GitHubApi; bar: { leading: ReactNode; trailing: ReactNode } }) {
  const open = useOpenPullRequests(api, listing.nodeId, listing.project.id)
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Open pull requests" subtitle={listing.project.name} trailing={<><Refresh open={open} />{bar.trailing}</>} />
      <div className="m-files__body" data-overscroll=""><Listed open={open} {...listing} /></div>
    </div>
  )
}
