// What a pull request changes: its files by folder with a tick for the ones looked at, one file's diff with the comments
// under their lines, and its commits.
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GitHubApi } from '../../connection/github'
import { panelMessage } from '../../connection/threadPanels'
import { pageThreads, shownName, threadPlace, type ActivityThread, type CodeLine } from '../../github/activityLogic'
import type { DiffPart, PullRequestCommit, PullRequestFile, PullRequestFileContent, PullRequestFiles, PullRequestFileSide } from '../../github/files'
import { isPicturePath } from '../../github/files'
import { countText } from '../../github/headerLogic'
import { MAX_REVIEW_COMMENTS } from '../../github/remarks'
import { safeWebUrl } from '../../github/text'
import type { PullRequestDetail } from '../../github/types'
import { Check, ChevronLeft, ChevronRight, CircleCheck, Comment, FileText, GitCommit, GitCompare, Pencil, TextWrap, Trash2, X } from '../components/icons'
import { Button, IconButton, SearchField, Spinner, TopBar } from '../components/primitives'
import { useFileViewPrefs } from '../lib/fileViewPrefs'
import { diffLines } from '../lib/lineDiff'
import { ImageLightbox } from '../timeline/ImageLightbox'
import { htmlLines, languageForPath, useHighlight } from '../timeline/useHighlight'
import { CodeRow, digitsOf } from './Code'
import { addLineDraft, dropLineDrafts, setViewed, useKept, type LineDraft } from './drafts'
import { GitHubText } from './GitHubText'
import { Ago, CheckIcon } from './parts'
import { ThreadView } from './Remarks'
import { useViewer } from './viewer'

const STATUS: Record<PullRequestFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', typechange: 'T', untracked: 'U' }
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export function Counts({ additions, deletions }: { additions: number; deletions: number }) {
  return <span className="m-gh-counts"><span>+{countText(additions)}</span><span>−{countText(deletions)}</span></span>
}

export interface ChangedFiles { files?: PullRequestFiles; error?: string; reload(): void }

/** The files of the pull request at `head`, or of one of its commits; read once `on`. */
export function useChangedFiles(api: GitHubApi, threadId: string, page: PullRequestDetail | undefined, commit: string | undefined, on: boolean): ChangedFiles {
  const [read, setRead] = useState<{ key: string; files?: PullRequestFiles; error?: string }>()
  const [tries, setTries] = useState(0)
  const key = page && on ? `${page.identity.nameWithOwner}#${page.number}@${commit ?? page.headSha}` : undefined
  const target = page?.identity
  useEffect(() => {
    if (!key || !target) return undefined
    let live = true
    api.files(threadId, target, { ...(commit ? { commit } : {}), ...(tries ? { force: true } : {}) }).then(
      (files) => { if (live) setRead({ key, files }) },
      (failure: unknown) => { if (live) setRead({ key, error: panelMessage(failure, 'Couldn’t read the changed files.') }) },
    )
    return () => { live = false }
    // `key` stands for the page and the commit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, threadId, key, tries])
  const reload = useCallback(() => { setRead(undefined); setTries((count) => count + 1) }, [])
  return { ...(read?.key === key ? { files: read?.files, error: read?.error } : {}), reload }
}

/** Instead of code from newer commits, which a review or merge from this page would not be about. */
const NewerCommits = ({ onShow }: { onShow(): void }) => <div className="m-files__state"><GitCommit size={28} aria-hidden="true" /><p>New commits came in since you opened this page.</p><Button onClick={onShow}>Show them</Button></div>

/** Files drawn at first. */
const FILES = 200

export function FilesList({ page, changed: { files, error, reload }, commit, onAllCommits }: { page: PullRequestDetail; changed: ChangedFiles; commit?: PullRequestCommit; onAllCommits(): void }) {
  const { actions, openFile } = useViewer()
  const { viewed, lines } = useKept(actions.key)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(FILES)
  const comments = useMemo(() => new Map(commit ? [] : pageThreads(page).map(({ path, commentCount }) => [path, commentCount])), [page, commit])
  const head = commit && (
    <div className="m-gh-card m-gh-commit-head">
      <p><strong>{commit.title}</strong><small><code>{commit.sha.slice(0, 7)}</code> {shownName(commit.author)} <Ago at={commit.committedAt} /></small></p>
      <IconButton label="Show all changes" onClick={onAllCommits}><X size={18} /></IconButton>
      {commit.body.trim() && <GitHubText text={commit.body} />}
    </div>
  )
  if (error) return <>{head}<div className="m-files__state" role="alert"><GitCompare size={28} aria-hidden="true" /><p>{error}</p><Button variant="ghost" onClick={reload}>Try again</Button></div></>
  if (!files) return <>{head}<div className="m-loading m-loading--late"><Spinner label="Reading the changed files" /></div></>
  const wanted = query.trim().toLowerCase()
  const found = files.files.filter(({ path }) => !wanted || path.toLowerCase().includes(wanted))
  const seen = files.files.filter(({ path, version }) => viewed[path] === version).length
  const total = files.files.reduce((sum, file) => ({ additions: sum.additions + file.additions, deletions: sum.deletions + file.deletions }), { additions: 0, deletions: 0 })
  return (
    <>
      {head}
      <div className="m-gh-files-head">
        <span>{countText(files.files.length)} {files.files.length === 1 ? 'file' : 'files'}{files.truncated ? ', more on GitHub' : ''}</span>
        <Counts {...total} />
        {!commit && <span className="m-gh-viewed" data-all={seen === files.files.length && seen > 0 || undefined}><CircleCheck size={15} aria-hidden="true" />{seen} viewed</span>}
      </div>
      {files.files.length > 12 && <SearchField value={query} onChange={setQuery} placeholder="Find a file" />}
      <div className="m-gh-card m-gh-files">
        {found.slice(0, limit).map((file, index) => {
          const folder = folderOf(file.path)
          const count = (comments.get(file.path) ?? 0) + (commit ? 0 : lines.filter(({ path }) => path === file.path).length)
          const isViewed = viewed[file.path] === file.version
          return (
            <Fragment key={file.path}>
              {(index === 0 || folderOf(found[index - 1]!.path) !== folder) && folder && <p className="m-gh-folder">{folder}</p>}
              <div className="m-gh-file" data-viewed={isViewed || undefined}>
                <button type="button" onClick={() => openFile(file.path)}>
                  <span className="m-diff__status" data-status={file.status} aria-label={file.status}>{STATUS[file.status]}</span>
                  <span className="m-gh-file__name">{nameOf(file.path)}{file.oldPath && <small>was {folderOf(file.oldPath) === folder ? nameOf(file.oldPath) : file.oldPath}</small>}</span>
                  {count > 0 && <span className="m-gh-file__comments" aria-label={`${count} ${count === 1 ? 'comment' : 'comments'}`}><Comment size={15} aria-hidden="true" />{count}</span>}
                  {file.binary ? <small>binary</small> : <Counts additions={file.additions} deletions={file.deletions} />}
                </button>
                {!commit && <button type="button" className="m-gh-tick" role="checkbox" aria-checked={isViewed} aria-label={`Viewed ${nameOf(file.path)}`} onClick={() => setViewed(actions.key, file.path, isViewed ? undefined : file.version)}><span>{isViewed && <Check size={15} strokeWidth={2.4} aria-hidden="true" />}</span></button>}
              </div>
            </Fragment>
          )
        })}
        {!found.length && <p className="m-gh-none">{wanted ? 'No file matches.' : 'No files changed.'}</p>}
      </div>
      {found.length > limit && <button type="button" className="m-gh-more m-gh-more--row" onClick={() => setLimit(limit + FILES)}>{countText(found.length - limit)} more files</button>}
    </>
  )
}

/** Unchanged lines kept around a change, and around a comment. */
const AROUND = 3
/** Rows drawn at first: a phone lays out a few thousand slowly. */
const ROWS = 1_000

interface Range { side: 'LEFT' | 'RIGHT'; from: number; to: number }

/** Where a line is commented on: a removed one on the old side, any other on the new one. */
const placeOf = (line: CodeLine): { side: 'LEFT' | 'RIGHT'; number: number } => (line.kind === 'removed' ? { side: 'LEFT', number: line.oldLine! } : { side: 'RIGHT', number: line.newLine! })

/** GitHub takes comments on the lines its own diff shows, and several lines only within one part of it. */
function partOf(parts: readonly DiffPart[] | undefined, side: 'LEFT' | 'RIGHT', number: number): number {
  return parts?.findIndex(([oldStart, oldLines, newStart, newLines]) => (side === 'LEFT' ? number >= oldStart && number < oldStart + oldLines : number >= newStart && number < newStart + newLines)) ?? -1
}

const textOf = (side: PullRequestFileSide) => (side && 'content' in side ? side.content : '')
const why = (side: PullRequestFileSide) => (side && 'tooLarge' in side ? 'This file is too large to show here.' : side && 'binary' in side ? 'This file is binary, so it has no diff to show.' : undefined)

export function FileView({ page, path, line, changed, moved, commit, onBack, onFile }: {
  page: PullRequestDetail
  path: string
  /** The line it opens at. */
  line?: number
  changed: ChangedFiles
  /** The files are of newer commits than the page shows. */
  moved: boolean
  commit?: PullRequestCommit
  onBack(): void
  /** Another file in place of this one. */
  onFile(path: string): void
}) {
  const { api, threadId, actions } = useViewer()
  const { viewed } = useKept(actions.key)
  const [prefs, setPrefs] = useFileViewPrefs(path)
  const [content, setContent] = useState<PullRequestFileContent>()
  const [error, setError] = useState<string>()
  const [tries, setTries] = useState(0)
  const files = changed.files?.files ?? []
  const index = files.findIndex((other) => other.path === path)
  const file = files[index]
  const headSha = changed.files?.headSha
  const known = file !== undefined
  useEffect(() => {
    if (!headSha || !known) return undefined
    let live = true
    setContent(undefined)
    setError(undefined)
    api.file(threadId, actions.target, { headSha, path, ...(commit ? { commit: commit.sha } : {}) }).then(
      (read) => { if (live) setContent(read) },
      (failure: unknown) => { if (live) setError(panelMessage(failure, 'Couldn’t read this file.')) },
    )
    return () => { live = false }
    // The page's target stays the same for as long as it shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, threadId, headSha, path, known, commit?.sha, tries])
  const threads = useMemo(() => (commit ? [] : pageThreads(page).find((group) => group.path === path)?.threads ?? []), [page, path, commit])
  const isViewed = file !== undefined && viewed[path] === file.version
  const step = (by: number) => { const next = files[index + by]; if (next) onFile(next.path) }
  const failed = error ?? changed.error
  let body
  if (moved) body = <NewerCommits onShow={actions.showNewer} />
  else if (failed) body = <div className="m-files__state" role="alert"><GitCompare size={28} aria-hidden="true" /><p>{failed}</p><Button variant="ghost" onClick={() => (error ? setTries(tries + 1) : changed.reload())}>Try again</Button></div>
  else if (changed.files && !file) body = <div className="m-gh-file-body"><p className="m-gh-none">This file is not part of the change any more.</p>{threads.map((thread) => <ThreadView key={thread.key} thread={thread} />)}</div>
  else if (!content || !file) body = <div className="m-loading m-loading--late"><Spinner label="Reading the file" /></div>
  else body = <FileBody key={`${headSha}:${path}`} file={file} content={content} threads={threads} head={headSha!} aim={line} wrap={prefs.wrap} readOnly={commit !== undefined} />
  return (
    <div className="m-screen m-panel m-gh-over" role="region" aria-label={path}>
      <TopBar
        leading={<IconButton label="Back to the files" onClick={onBack}><ChevronLeft size={22} /></IconButton>}
        title={nameOf(path)} subtitle={folderOf(path) || undefined}
        trailing={<IconButton label={prefs.wrap ? 'Don’t wrap lines' : 'Wrap lines'} aria-pressed={prefs.wrap} onClick={() => setPrefs({ wrap: !prefs.wrap })}><TextWrap size={19} /></IconButton>}
      />
      <div className="m-gh-file-scroll" data-overscroll="">{body}</div>
      {file && !moved && (
        <div className="m-gh-dock">
          <IconButton label="Previous file" disabled={index <= 0} onClick={() => step(-1)}><ChevronLeft size={22} /></IconButton>
          {commit ? <span className="m-gh-dock__where">{index + 1} of {countText(files.length)}</span> : (
            <Button
              className="m-gh-dock__viewed" aria-pressed={isViewed} icon={isViewed ? <CircleCheck size={17} aria-hidden="true" /> : undefined}
              onClick={() => { setViewed(actions.key, path, isViewed ? undefined : file.version); if (!isViewed) step(1) }}
            >{isViewed ? 'Viewed' : 'Mark as viewed'}<small>{index + 1} of {countText(files.length)}</small></Button>
          )}
          <IconButton label="Next file" disabled={index >= files.length - 1} onClick={() => step(1)}><ChevronRight size={22} /></IconButton>
        </div>
      )}
    </div>
  )
}

function Pictures({ content, name }: { content: PullRequestFileContent; name: string }) {
  const [open, setOpen] = useState<string>()
  const sides = [['Before', safeWebUrl(content.images?.original)], ['After', safeWebUrl(content.images?.modified)]] as const
  const shown = sides.flatMap(([label, address]) => (address ? [{ label, address }] : []))
  if (!shown.length) return <p className="m-gh-none">This picture can’t be shown here.</p>
  return (
    <div className="m-gh-pictures">
      {shown.map(({ label, address }) => (
        <figure key={label}>
          {shown.length > 1 && <figcaption>{label}</figcaption>}
          <button type="button" aria-label={`Open ${name}, ${label.toLowerCase()}`} onClick={() => setOpen(address)}><img src={address} alt={`${name}, ${label.toLowerCase()}`} /></button>
        </figure>
      ))}
      {open && <ImageLightbox src={open} name={name} onClose={() => setOpen(undefined)} />}
    </div>
  )
}

function FileBody({ file, content, threads, head, aim, wrap, readOnly }: { file: PullRequestFile; content: PullRequestFileContent; threads: ActivityThread[]; head: string; aim?: number; wrap: boolean; readOnly: boolean }) {
  const { actions, write } = useViewer()
  const waitingLines = useKept(actions.key).lines
  const drafts = waitingLines.filter((draft) => draft.path === file.path)
  const [picked, setPicked] = useState<Range>()
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set())
  const [limit, setLimit] = useState(ROWS)
  const box = useRef<HTMLDivElement>(null)
  const before = textOf(content.original)
  const after = textOf(content.modified)
  const reason = why(content.original) ?? why(content.modified)
  const lines = useMemo((): CodeLine[] | undefined => {
    if (reason) return []
    // The whole file, with its changes in it; what is far from one folds below.
    const parts = diffLines(before, after, Infinity)
    return parts?.flatMap((part) => part.lines.map((entry): CodeLine => ({ kind: entry.kind === '+' ? 'added' : entry.kind === '-' ? 'removed' : 'same', oldLine: entry.oldNo ?? null, newLine: entry.newNo ?? null, text: entry.text })))
  }, [before, after, reason])
  const language = languageForPath(file.path)
  const oldHtml = useHighlight(before, language)
  const newHtml = useHighlight(after, language)
  const oldLines = useMemo(() => (oldHtml === undefined ? undefined : htmlLines(oldHtml)), [oldHtml])
  const newLines = useMemo(() => (newHtml === undefined ? undefined : htmlLines(newHtml)), [newHtml])

  const under = useMemo(() => {
    const at = new Map<string, ActivityThread[]>()
    for (const thread of threads) if (!thread.outdated && thread.line !== null) at.set(`${thread.side ?? 'RIGHT'}:${thread.line}`, [...(at.get(`${thread.side ?? 'RIGHT'}:${thread.line}`) ?? []), thread])
    return at
  }, [threads])
  const draftsAt = (key: string) => drafts.filter((draft) => draft.head === head && `${draft.side}:${draft.line}` === key)
  const keyAt = (entry: CodeLine) => { const { side, number } = placeOf(entry); return `${side}:${number}` }

  const near = useMemo(() => {
    if (!lines) return undefined
    const marks = new Uint8Array(lines.length)
    lines.forEach((entry, index) => {
      if (entry.kind === 'same' && !under.has(keyAt(entry)) && entry.newLine !== aim) return
      marks.fill(1, Math.max(0, index - AROUND), index + AROUND + 1)
    })
    return marks
  }, [lines, under, aim])

  useLayoutEffect(() => {
    if (aim === undefined) return
    box.current?.querySelector(`[data-line="RIGHT:${aim}"]`)?.scrollIntoView({ block: 'center' })
  }, [aim, near])

  const placed = new Set<string>()
  const rows = []
  if (lines && near) {
    const digits = digitsOf(lines)
    let drawn = 0
    let index = 0
    for (; index < lines.length && drawn < limit; index++) {
      if (!near[index]) {
        let end = index
        while (end < lines.length && !near[end]) end++
        // A line or two are shown rather than folded.
        if (!opened.has(index) && end - index > 2) {
          const start = index
          rows.push(<button key={`gap:${start}`} type="button" className="m-gh-gap" onClick={() => setOpened(new Set(opened).add(start))}>{countText(end - start)} unchanged lines</button>)
          index = end - 1
          continue
        }
        for (let at = index; at < end; at++) rows.push(row(at))
        drawn += end - index
        index = end - 1
        continue
      }
      rows.push(row(index))
      drawn++
    }
    if (index < lines.length) rows.push(<button key="rest" type="button" className="m-gh-gap" onClick={() => setLimit(limit + ROWS)}>Show the next lines</button>)

    function row(at: number) {
      const entry = lines![at]!
      const { side, number } = placeOf(entry)
      const key = `${side}:${number}`
      const here = under.get(key) ?? []
      for (const thread of here) placed.add(thread.key)
      const waiting = draftsAt(key)
      const part = readOnly ? -1 : partOf(file.parts, side, number)
      return (
        <Fragment key={at}>
          <div data-line={key} data-aim={aim !== undefined && side === 'RIGHT' && number === aim || undefined}>
            <CodeRow
              line={entry} digits={digits} html={(entry.kind === 'removed' ? oldLines?.[entry.oldLine! - 1] : newLines?.[entry.newLine! - 1])}
              picked={picked !== undefined && picked.side === side && number >= picked.from && number <= picked.to}
              {...(part >= 0 ? { onPick: () => pick(side, number, part) } : {})}
            />
          </div>
          {here.map((thread) => <ThreadView key={thread.key} thread={thread} inFile />)}
          {waiting.map((draft) => <WaitingComment key={draft.id} draft={draft} onEdit={() => edit(draft)} onDrop={() => dropLineDrafts(actions.key, [draft.id])} />)}
        </Fragment>
      )
    }
  }

  /** One line, then a second one makes it the lines between; another tap starts again. */
  function pick(side: 'LEFT' | 'RIGHT', number: number, part: number) {
    setPicked((now) => {
      if (!now || now.side !== side || now.from !== now.to || partOf(file.parts, side, now.from) !== part) return { side, from: number, to: number }
      return now.from === number ? undefined : { side, from: Math.min(now.from, number), to: Math.max(now.from, number) }
    })
  }
  const nameRange = ({ from, to }: Pick<Range, 'from' | 'to'>) => (from === to ? `line ${from}` : `lines ${from} to ${to}`)
  const commentOn = ({ side, from, to }: Range) => {
    const at = { path: file.path, line: to, ...(from < to ? { startLine: from } : {}), side }
    write({
      place: `line:${file.path}:${side}:${from}-${to}`, title: `Comment on ${nameRange({ from, to })}`, placeholder: 'Write a comment', submit: 'Comment now',
      send: (body, send) => actions.change({ type: 'review', verdict: 'comment', body: '', head, comments: [{ ...at, body }], send }, { quiet: true }).then(() => setPicked(undefined)),
      ...(waitingLines.length < MAX_REVIEW_COMMENTS ? { other: { label: 'Add to review', run: (body: string) => { addLineDraft(actions.key, { ...at, body, head }); setPicked(undefined) } } } : {}),
    })
  }
  function edit(draft: LineDraft) {
    write({
      place: `edit:${draft.id}`, title: `Comment on ${nameRange({ from: draft.startLine ?? draft.line, to: draft.line })}`, initial: draft.body, submit: 'Save',
      send: async (body) => { const { id, ...rest } = draft; dropLineDrafts(actions.key, [id]); addLineDraft(actions.key, { ...rest, body }) },
    })
  }

  const elsewhere = threads.filter(({ key }) => !placed.has(key))
  const old = drafts.filter((draft) => draft.head !== head)
  return (
    <div ref={box} className="m-gh-file-body" data-wrap={wrap || undefined}>
      {(elsewhere.length > 0 || old.length > 0) && lines !== undefined && (
        <details className="m-gh-fold m-gh-elsewhere">
          <summary>{countText(elsewhere.length + old.length)} on code that changed since</summary>
          <div className="m-gh-fold__body">
            {elsewhere.map((thread) => <ThreadView key={thread.key} thread={thread} />)}
            {old.map((draft) => <WaitingComment key={draft.id} draft={draft} old onEdit={() => edit(draft)} onDrop={() => dropLineDrafts(actions.key, [draft.id])} />)}
          </div>
        </details>
      )}
      {isPicturePath(file.path) || content.images ? <Pictures content={content} name={nameOf(file.path)} />
        : reason ? <p className="m-gh-none">{reason}</p>
          : lines === undefined ? <p className="m-gh-none">Too many lines changed to show here.</p>
            : !lines.length ? <p className="m-gh-none">{file.oldPath ? `Moved from ${file.oldPath}, with the same text.` : 'No lines changed.'}</p>
              : <div className="m-gh-lines m-gh-lines--file">{rows}</div>}
      {picked && (
        <div className="m-gh-pick" role="status">
          <span>{picked.from === picked.to ? `Line ${picked.from}` : `Lines ${picked.from} to ${picked.to}`}<small>{picked.from === picked.to ? 'Tap another line for more than one' : `${picked.to - picked.from + 1} lines`}</small></span>
          <IconButton label="Pick no line" onClick={() => setPicked(undefined)}><X size={18} /></IconButton>
          <Button variant="primary" icon={<Comment size={16} aria-hidden="true" />} onClick={() => commentOn(picked)}>Comment</Button>
        </div>
      )}
    </div>
  )
}

/** A comment on a line that goes out with the review. */
function WaitingComment({ draft, old, onEdit, onDrop }: { draft: LineDraft; old?: boolean; onEdit(): void; onDrop(): void }) {
  return (
    <div className="m-gh-waiting">
      <header><FileText size={15} aria-hidden="true" /><span>{old ? threadPlace({ path: draft.path, line: draft.line, startLine: draft.startLine ?? null }) : 'Goes with your review'}</span>
        <IconButton label="Edit" onClick={onEdit}><Pencil size={16} /></IconButton>
        <IconButton label="Discard" onClick={onDrop}><Trash2 size={16} /></IconButton>
      </header>
      <GitHubText text={draft.body} />
    </div>
  )
}

/** `moved`: the page is at an older commit than the newest. */
export function CommitsList({ page, moved, onPick }: { page: PullRequestDetail; moved: boolean; onPick(commit: PullRequestCommit): void }) {
  const { api, threadId, actions } = useViewer()
  const [commits, setCommits] = useState<PullRequestCommit[]>()
  const [before, setBefore] = useState<string | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const read = useCallback(async (from?: string) => {
    setBusy(true)
    setError(undefined)
    try {
      const answer = await api.commits(threadId, actions.target, from)
      setCommits((now) => (from ? [...(now ?? []), ...answer.commits] : answer.commits))
      setBefore(answer.before)
    } catch (failure) {
      setError(panelMessage(failure, 'Couldn’t read the commits.'))
    }
    setBusy(false)
    // The page's target stays the same for as long as it shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, threadId, page.headSha])
  useEffect(() => { void read() }, [read])
  if (!commits) return error ? <div className="m-files__state" role="alert"><p>{error}</p><Button variant="ghost" onClick={() => void read()}>Try again</Button></div> : <div className="m-loading m-loading--late"><Spinner label="Reading the commits" /></div>
  // Newest first: the ones before the page's own came after it was opened.
  const own = commits.findIndex(({ sha }) => sha === page.headSha)
  if (moved && own < 0) return <NewerCommits onShow={actions.showNewer} />
  return (
    <>
      <div className="m-gh-card m-gh-checks">
        {commits.slice(Math.max(0, own)).map((commit) => (
          <button key={commit.sha} type="button" className="m-gh-check" onClick={() => onPick(commit)}>
            <span className="m-gh-check__name">{commit.title}<small><code>{commit.sha.slice(0, 7)}</code> {shownName(commit.author)} <Ago at={commit.committedAt} /></small></span>
            {commit.checks && <CheckIcon tone={commit.checks} />}
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        ))}
        {!commits.length && <p className="m-gh-none">No commits.</p>}
      </div>
      {error && <p className="m-gh-none">{error}</p>}
      {before && <Button busy={busy} onClick={() => void read(before)}>Older commits</Button>}
    </>
  )
}
