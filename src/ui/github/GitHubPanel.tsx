// The Pull request panel of a thread's page: a pull request or issue as the desktop's GitHub tab shows it, read and
// changed by the thread's computer. Overview has its description, checks and what happened; Files and Commits what it
// changes. What goes to the thread's agent lands in the thread's message box, where the person sends it.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isIssue, type GitHubApi } from '../../connection/github'
import { panelMessage } from '../../connection/threadPanels'
import { botTest, newCommitsLine, type ActivityThread } from '../../github/activityLogic'
import { askText, jobsToRead, openItems, type AskSubject } from '../../github/ask'
import type { PullRequestCommit } from '../../github/files'
import { countText } from '../../github/headerLogic'
import { asShown, type ThreadPullRequest } from '../../github/threadPullRequests'
import type { PullRequestCheckLog } from '../../github/types'
import { CircleCheck, CircleX, Comment, ExternalLink, Eye, GitBranch, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, Link2, MoreVertical, Pencil, RefreshCw, Terminal, Wrench } from '../components/icons'
import { Button, IconButton, Notice, Segmented, Spinner, TopBar } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { returnToComposer } from '../lib/composerPrefs'
import type { LinkedPullRequest } from '../state/router'
import { copyText, openLink, opensLinksLater } from '../timeline/actions'
import { MarkdownWebLinkOpener } from '../timeline/Markdown'
import { showToast } from '../toast/toastStore'
import { Checks } from './Checks'
import { ComposeSheet, MergeSheet, ReviewSheet, type Writing } from './Compose'
import { draftOf, dropSent, saveDraft, useKept } from './drafts'
import { CommitsList, FilesList, FileView, useChangedFiles } from './Files'
import { RemarkPageContext } from './GitHubText'
import { Head, MergeStrip, PickerSheet, type Picker } from './Head'
import { MenuSheet, PhotosContext, type MenuItem } from './parts'
import { RemarkBody, RemarkMenu } from './Remarks'
import { Timeline } from './Timeline'
import { PullRequestRows, ThreadPullRequests } from './ThreadPullRequests'
import { ProjectPullRequestsSection, type ListedProject } from './ProjectPullRequests'
import { useListsOpen } from './useOpenPullRequests'
import { usePage, type PageActions } from './usePage'
import { ignore, ViewerContext, type Remark, type Viewer } from './viewer'
import { WatchButton } from './Watch'
import '../theme/github.css'

/**
 * The linked pages already handed to the browser on their own, by opening (the route's object): a panel mounted again for
 * the same opening (the connection came back) does not hand it over again without a tap.
 */
const handedOver = new WeakSet<LinkedPullRequest>()

export interface GitHubPanelProps {
  api: GitHubApi
  nodeId: string
  threadId: string
  /** The page's own buttons for the title bar: Back, and Switch panel. */
  bar: { leading: ReactNode; trailing: ReactNode }
  /** One a link names; without it, the pull request of the thread's branch. */
  linked?: LinkedPullRequest
  /** Every pull request the thread came with or made, oldest first. */
  mine?: readonly ThreadPullRequest[]
  /** Shows one of them, over the one that shows. */
  onPullRequest?(picked: LinkedPullRequest): void
  /** The thread's project, whose open pull requests show where the thread has none, and from a page's menu by `onList`. */
  project?: ListedProject
  onList?(): void
  /** The file whose diff shows. */
  file?: string
  /** Shows a file's diff: a step of its own, or in place of the one that shows. */
  onFile(path: string, replace?: boolean): void
  onBack(): void
  /** A link in the page: true when it opens here. */
  onLink?(href: string): boolean
  /** Hands a linked page the computer can't show to the browser, which closes the panel once it took it. */
  onCantShow?(url: string): void
  /** Something for the agent is in the message box: shows the thread. */
  onAsked(): void
}

type Tab = 'overview' | 'files' | 'commits'

export function GitHubPanel({ api, nodeId, threadId, bar, linked, mine, onPullRequest, project, onList, file, onFile, onBack, onLink, onCantShow, onAsked }: GitHubPanelProps) {
  const { read, actions } = usePage(api, nodeId, threadId, linked)
  const lists = useListsOpen(api) && project !== undefined
  // One the computer never showed goes to the browser, once per opening. Where a link can't open without a tap, or the
  // browser didn't take it, the panel says why and offers it.
  const failed = read.state === 'failed'
  useEffect(() => {
    if (!linked || !onCantShow || !failed || handedOver.has(linked) || !opensLinksLater()) return
    handedOver.add(linked)
    onCantShow(linked.url)
  }, [linked, onCantShow, failed])
  if (read.state === 'ready' && actions) {
    return (
      <MarkdownWebLinkOpener.Provider value={onLink}>
        <Page {...{ api, nodeId, threadId, bar, mine, onPullRequest, file, onFile, onBack, onAsked, read, actions }} {...(lists && onList ? { project, onList } : {})} />
      </MarkdownWebLinkOpener.Provider>
    )
  }
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title={linked ? `#${linked.number}` : 'Pull request'} subtitle={linked?.nameWithOwner} trailing={bar.trailing} />
      <div className="m-files__body" data-overscroll="">
        {read.state === 'loading' ? <div className="m-loading m-loading--late"><Spinner label="Loading the page" /></div> : <>
          <div className="m-files__state" role={failed ? 'alert' : undefined}>
            <GitPullRequest size={28} aria-hidden="true" />
            <p>{read.state === 'failed' ? read.message : read.state === 'none' ? read.why : ''}</p>
            {linked && <Button icon={<ExternalLink size={16} />} onClick={() => (onCantShow ? onCantShow(linked.url) : void openLink(linked.url))}>Open in browser</Button>}
            {read.state !== 'ready' && <Button variant="ghost" onClick={read.retry}>{read.state === 'none' ? 'Look again' : 'Try again'}</Button>}
          </div>
          {!linked && onPullRequest && mine?.length ? <section className="m-gh-others" aria-label="From this thread"><h2>From this thread</h2><PullRequestRows entries={mine} onPick={onPullRequest} /></section> : null}
          {lists && onPullRequest && read.state === 'none' && <ProjectPullRequestsSection api={api} nodeId={nodeId} threadId={threadId} project={project} onPick={(picked) => { read.leave(); onPullRequest(picked) }} />}
        </>}
      </div>
    </div>
  )
}

function Page({ api, nodeId, threadId, bar, mine, onPullRequest, project, onList, file, onFile, onBack, onAsked, read, actions }: Omit<GitHubPanelProps, 'linked' | 'onCantShow' | 'onLink'> & { read: Extract<ReturnType<typeof usePage>['read'], { state: 'ready' }>; actions: PageActions }) {
  const { page, newer, stale } = read
  const pull = isIssue(page) ? undefined : page
  const [tab, setTab] = useState<Tab>('overview')
  const [commit, setCommit] = useState<PullRequestCommit>()
  const [aim, setAim] = useState<{ path: string; line?: number }>()
  const [picker, setPicker] = useState<Picker>()
  const [writing, setWriting] = useState<Writing>()
  const [remark, setRemark] = useState<{ remark: Remark; thread?: ActivityThread }>()
  const [sheet, setSheet] = useState<'menu' | 'review' | 'merge' | 'edit'>()
  const close = useCallback(() => setSheet(undefined), [])
  const kept = useKept(actions.key)
  const changed = useChangedFiles(api, threadId, pull, commit?.sha, pull !== undefined && (tab === 'files' || file !== undefined))

  // The computer reads the files of the newest commit: with another one shown, the page says there are newer ones.
  const filesMoved = pull !== undefined && !commit && changed.files !== undefined && changed.files.headSha !== pull.headSha
  const unknown = filesMoved && !newer
  const { refresh } = actions
  useEffect(() => { if (unknown) refresh() }, [unknown, refresh])

  const ask = async (subject: AskSubject) => {
    if (!pull) return
    const logs = new Map<string, PullRequestCheckLog>()
    // One whose log can't be read goes without it.
    await Promise.all(jobsToRead(pull, subject).map((job) => api.checkLog(threadId, actions.target, job).then((log) => logs.set(job, log), ignore)))
    returnToComposer(`${nodeId}.${threadId}`, askText(pull, subject, logs))
    showToast({ message: 'It’s in your message box, ready to send', tone: 'success' })
    onAsked()
  }
  const openFile = (path: string, line?: number) => {
    setAim({ path, ...(line ? { line } : {}) })
    onFile(path)
  }
  const isBot = useMemo(() => botTest(page.activity), [page.activity])
  const viewer: Viewer = { page, actions, api, threadId, isBot, ask, openFile, write: setWriting, menu: (of, thread) => setRemark({ remark: of, ...(thread ? { thread } : {}) }) }
  const ref = pull?.headSha ?? 'HEAD'
  const remarks = useMemo(() => ({
    page: { url: page.url, repository: page.identity.nameWithOwner, ref }, ...(page.imageProxies ? { copies: page.imageProxies } : {}), renew: refresh,
  }), [page.url, page.identity.nameWithOwner, page.imageProxies, ref, refresh])

  const written = Boolean(kept.drafts.comment)
  const waiting = kept.lines.length
  const comment = () => setWriting({ place: 'comment', title: `Comment on #${page.number}`, placeholder: 'Write a comment', submit: 'Comment', send: (body, send) => actions.change({ type: 'comment', body, send }, { quiet: true }) })
  const top = useRef<HTMLDivElement>(null)
  // Past the head, a tab starts at its top: what it lists is what one came for.
  const pickTab = (next: Tab) => {
    setTab(next)
    const at = top.current
    if (at && (next !== 'overview' || at.parentElement!.scrollTop > at.offsetTop)) at.parentElement!.scrollTop = at.offsetTop
  }
  const tabs: Array<{ value: Tab; label: ReactNode }> = [
    { value: 'overview', label: 'Overview' },
    { value: 'files', label: pull?.changedFiles ? <>Files <small>{countText(pull.changedFiles)}</small></> : 'Files' },
    { value: 'commits', label: pull?.commitCount ? <>Commits <small>{countText(pull.commitCount)}</small></> : 'Commits' },
  ]

  return (
    <ViewerContext.Provider value={viewer}>
      <PhotosContext.Provider value={page.activity?.photos ?? {}}>
        <RemarkPageContext.Provider value={remarks}>
          <div className="m-screen m-panel m-gh" {...(file ? { inert: '' } : {})}>
            <TopBar leading={bar.leading} title={`#${page.number}`} subtitle={page.identity.nameWithOwner} trailing={<>{pull?.state === 'open' && <WatchButton api={api} threadId={threadId} target={actions.target} onNews={refresh} />}<IconButton label="More" onClick={() => setSheet('menu')}><MoreVertical size={20} /></IconButton>{bar.trailing}</>} />
            <div className="m-gh-scroll" data-overscroll="">
              {mine && onPullRequest && <ThreadPullRequests entries={pull ? asShown(mine, pull) : mine} shown={{ ...page.identity, number: page.number }} onOpen={onPullRequest} />}
              <Head page={page} onPick={setPicker} />
              {newer && <div className="m-gh-newer"><span>{newCommitsLine(pull!, newer)}</span><Button onClick={() => { setCommit(undefined); actions.showNewer() }}>Show</Button></div>}
              {stale && <Notice tone="info">{stale}</Notice>}
              {pull && <MergeStrip page={pull} actions={actions} onMerge={() => setSheet('merge')} onAsk={ask} />}
              {/* Where the tabs are when they don't stick. */}
              <div ref={top} />
              {pull && <div className="m-gh-tabs"><Segmented label="Pull request" options={tabs} value={tab} onChange={pickTab} /></div>}
              <div className="m-gh-body">
                {tab === 'overview' || !pull ? (
                  <>
                    <section className="m-gh-card m-gh-about" aria-label="Description">
                      {page.body.trim() ? <RemarkBody body={page.body} truncated={page.bodyTruncated} url={page.url} height={360} /> : <p className="m-gh-none">No description.</p>}
                    </section>
                    {pull && <Checks page={pull} />}
                    <Timeline />
                  </>
                ) : tab === 'files'
                  ? <FilesList page={pull} changed={changed} {...(commit ? { commit } : {})} onAllCommits={() => setCommit(undefined)} />
                  : <CommitsList page={pull} moved={newer !== undefined} onPick={(picked) => { setCommit(picked); pickTab('files') }} />}
              </div>
            </div>
            <div className="m-gh-dock">
              <button type="button" className="m-gh-dock__comment" data-written={written || undefined} onClick={comment}><Comment size={17} aria-hidden="true" />{written ? 'Go on with your comment' : 'Comment'}</button>
              {pull && <Button icon={<Eye size={17} aria-hidden="true" />} onClick={() => setSheet('review')}>Review{waiting > 0 && <em aria-label={`${waiting} waiting`}>{waiting}</em>}</Button>}
            </div>
          </div>
          {pull && file && (
            <FileView
              page={pull} path={file} line={aim?.path === file ? aim.line : undefined} changed={changed} moved={filesMoved} {...(commit ? { commit } : {})}
              onBack={onBack} onFile={(path) => { setAim(undefined); onFile(path, true) }}
            />
          )}
          <PickerSheet picker={picker} page={page} api={api} threadId={threadId} actions={actions} onClose={() => setPicker(undefined)} />
          <ComposeSheet writing={writing} pageKey={actions.key} onClose={() => setWriting(undefined)} />
          <RemarkMenu of={remark} onClose={() => setRemark(undefined)} />
          <PageMenu open={sheet === 'menu'} viewer={viewer} onEdit={() => setSheet('edit')} {...(project && onList ? { list: { name: project.name, show: onList } } : {})} onClose={close} />
          <EditSheet open={sheet === 'edit'} viewer={viewer} onClose={close} />
          {pull && <ReviewSheet open={sheet === 'review'} page={pull} actions={actions} onClose={close} onOpenFile={openFile} />}
          {pull && <MergeSheet open={sheet === 'merge'} page={pull} api={api} threadId={threadId} actions={actions} onClose={close} />}
        </RemarkPageContext.Provider>
      </PhotosContext.Provider>
    </ViewerContext.Provider>
  )
}

function copy(text: string, what: string): void {
  void copyText(text).then((ok) => showToast(ok ? { message: `${what} copied`, tone: 'success' } : { message: 'It could not be copied', tone: 'error' }))
}

function PageMenu({ open, viewer: { page, actions, ask }, list, onEdit, onClose }: { open: boolean; viewer: Viewer; list?: { name: string; show(): void }; onEdit(): void; onClose(): void }) {
  const pull = isIssue(page) ? undefined : page
  const activity = page.activity
  const may = activity !== undefined && (activity.canWrite || activity.viewer.toLowerCase() === page.author.toLowerCase())
  const change = (asked: Parameters<PageActions['change']>[0]) => () => void actions.change(asked).catch(ignore)
  const todo = pull && pull.state === 'open' ? openItems(pull) : undefined
  const count = todo ? todo.checks.length + todo.reviews.length + todo.threads.length : 0
  const items: MenuItem[] = [
    { icon: RefreshCw, label: 'Refresh', onPick: actions.refresh },
    ...(count > 1 ? [{ icon: Wrench, label: `Fix all ${count} open things in this thread`, onPick: () => void ask({ type: 'open' }) }] : []),
    ...(list ? [{ icon: GitPullRequest, label: 'All open pull requests', detail: list.name, onPick: list.show }] : []),
    { icon: ExternalLink, label: 'Open on GitHub', onPick: () => void openLink(page.url) },
    { icon: Link2, label: 'Copy link', onPick: () => copy(page.url, 'Link') },
    ...(pull ? [
      { icon: GitBranch, label: 'Copy branch name', detail: pull.headRefName, onPick: () => copy(pull.headRefName, 'Branch name') },
      { icon: Terminal, label: 'Copy checkout command', detail: `gh pr checkout ${pull.number}`, onPick: () => copy(`gh pr checkout ${pull.number}`, 'Command') },
    ] : []),
    ...(may ? [{ icon: Pencil, label: 'Edit title and description', onPick: onEdit }] : []),
    ...(may && pull?.state === 'open' ? [pull.isDraft ? { icon: GitPullRequest, label: 'Ready for review', onPick: change({ type: 'draft', draft: false }) } : { icon: GitPullRequestDraft, label: 'Make it a draft', onPick: change({ type: 'draft', draft: true }) }] : []),
    ...(may && pull?.state === 'open' ? [{ icon: GitPullRequestClosed, label: 'Close without merging', danger: true, onPick: change({ type: 'state', open: false }) }] : []),
    ...(may && !pull && page.state === 'open' ? [
      { icon: CircleCheck, label: 'Close as completed', onPick: change({ type: 'state', open: false, reason: 'completed' }) },
      { icon: CircleX, label: 'Close as not planned', onPick: change({ type: 'state', open: false, reason: 'not_planned' }) },
    ] : []),
    ...(may && page.state === 'closed' ? [{ icon: GitPullRequest, label: 'Open it again', onPick: change({ type: 'state', open: true }) }] : []),
  ]
  return <MenuSheet open={open} title={`#${page.number}`} items={items} onClose={onClose} />
}

/** The title and the description, each sent only when it changed. */
function EditSheet({ open, viewer, onClose }: { open: boolean; viewer: Viewer; onClose(): void }) {
  const [busy, setBusy] = useState(false)
  return <Sheet open={open} title="Edit" onClose={onClose} dismissible={!busy}><EditBody viewer={viewer} busy={busy} setBusy={setBusy} onClose={onClose} /></Sheet>
}

function EditBody({ viewer: { page, actions }, busy, setBusy, onClose }: { viewer: Viewer; busy: boolean; setBusy(busy: boolean): void; onClose(): void }) {
  // What the person started from: the page may be read again meanwhile, and GitHub is asked whether it still is that.
  const [from] = useState({ title: page.title, body: page.body })
  const [title, setTitle] = useState(from.title)
  const [body, setBody] = useState(() => draftOf(actions.key, 'body')?.text ?? from.body)
  const [error, setError] = useState<string>()
  const change = { ...(title.trim() && title !== from.title ? { title: { from: from.title, to: title.trim() } } : {}), ...(body !== from.body ? { body: { from: from.body, to: body } } : {}) }
  const save = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await actions.change({ type: 'text', ...change }, { quiet: true })
      dropSent(actions.key, 'body', body)
      onClose()
    } catch (failure) {
      setError(panelMessage(failure, 'It could not be saved.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <textarea className="m-gh-field m-gh-field--title" aria-label="Title" rows={2} value={title} disabled={busy} onChange={(event) => setTitle(event.target.value.replace(/\n/g, ' '))} />
      {page.bodyTruncated
        ? <Notice tone="info">The description is too long to edit here. Edit it on GitHub.</Notice>
        : <textarea className="m-gh-field" aria-label="Description" rows={10} value={body} disabled={busy} onChange={(event) => { setBody(event.target.value); saveDraft(actions.key, 'body', event.target.value === from.body ? undefined : { text: event.target.value }) }} />}
      {error && <Notice>{error}</Notice>}
      <Button variant="primary" block busy={busy} disabled={!Object.keys(change).length} onClick={() => void save()}>Save</Button>
    </>
  )
}
