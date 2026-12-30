// Comments, reviews and the threads on lines of the change, each with its reactions and what can be done with it.
import { useState } from 'react'
import { isIssue } from '../../connection/github'
import { authorRole, firstWords, quoted, remarkParts, shownCode, shownName, threadPlace, type ActivityThread } from '../../github/activityLogic'
import { REACTIONS, remarkNodeId, type Reaction } from '../../github/remarks'
import type { PullRequestReviewVerdict } from '../../github/types'
import { stripHtmlComments } from '../../github/text'
import { ChevronDown, ChevronRight, CircleCheck, CircleMinus, CircleX, Copy, ExternalLink, FileText, MoreHorizontal, Pencil, Reply, Trash2, Wrench, type IconComponent } from '../components/icons'
import { Button, IconButton } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { copyText, openLink } from '../timeline/actions'
import { WebLink } from '../timeline/Markdown'
import { showToast } from '../toast/toastStore'
import { CodeLines } from './Code'
import { GitHubText } from './GitHubText'
import { Ago, Avatar, Clip, MenuSheet, type MenuItem } from './parts'
import { ignore, useViewer, type Remark, type Viewer } from './viewer'

const FACES: Record<Reaction, { face: string; name: string }> = {
  THUMBS_UP: { face: '👍', name: 'Thumbs up' }, THUMBS_DOWN: { face: '👎', name: 'Thumbs down' }, LAUGH: { face: '😄', name: 'Laugh' }, HOORAY: { face: '🎉', name: 'Hooray' },
  CONFUSED: { face: '😕', name: 'Confused' }, HEART: { face: '❤️', name: 'Heart' }, ROCKET: { face: '🚀', name: 'Rocket' }, EYES: { face: '👀', name: 'Eyes' },
}

const react = ({ page, actions }: Viewer, remark: Remark, content: Reaction) => {
  const mine = page.activity?.reactions[remark.id]?.some((held) => held.content === content && held.mine) === true
  void actions.change({ type: 'react', remark: remarkNodeId(remark), content, on: !mine }).catch(ignore)
}

function Reactions({ remark }: { remark: Remark }) {
  const viewer = useViewer()
  const counts = viewer.page.activity?.reactions[remark.id] ?? []
  if (!counts.length) return null
  return (
    <div className="m-gh-reactions">
      {counts.map(({ content, count, mine }) => (
        <button key={content} type="button" aria-pressed={mine} aria-label={`${FACES[content].name}, ${count}`} onClick={() => react(viewer, remark, content)}><span aria-hidden="true">{FACES[content].face}</span>{count}</button>
      ))}
    </div>
  )
}

const isReview = (remark: Remark): remark is Extract<Remark, { submittedAt: string | null }> => 'submittedAt' in remark

const VERDICTS: Partial<Record<PullRequestReviewVerdict, { words: string; tone: string; Icon: IconComponent }>> = {
  approved: { words: 'approved', tone: 'passing', Icon: CircleCheck },
  changes_requested: { words: 'requested changes', tone: 'failing', Icon: CircleX },
  dismissed: { words: 'review dismissed', tone: 'neutral', Icon: CircleMinus },
}

/** A remark cut past this height waits behind Show more. */
const REMARK_HEIGHT = 460

export function RemarkBody({ body, truncated, url, thread, height = REMARK_HEIGHT }: { body: string; truncated?: boolean; url: string; thread?: ActivityThread; height?: number }) {
  if (!stripHtmlComments(body).trim()) return null
  return (
    <>
      <Clip height={height} more="Show more">
        {remarkParts(body, thread ?? null).map((part, index) => (part.type === 'text'
          ? <GitHubText key={index} text={part.text} />
          : <div key={index} className="m-gh-suggestion"><p>Suggested change</p><CodeLines lines={part.lines} path={thread?.path ?? ''} /></div>))}
      </Clip>
      {truncated && <p className="m-gh-cut"><WebLink href={url}>Read the rest on GitHub</WebLink></p>}
    </>
  )
}

export function RemarkView({ remark, thread }: { remark: Remark; thread?: ActivityThread }) {
  const viewer = useViewer()
  const role = authorRole(remark, viewer.page, viewer.isBot)
  const verdict = isReview(remark) ? VERDICTS[remark.state] : undefined
  return (
    <div className="m-gh-remark">
      <div className="m-gh-remark__head">
        <Avatar name={remark.author} size={28} />
        <p>
          <strong>{shownName(remark.author)}</strong>
          {verdict ? <span className="m-gh-verdict" data-tone={verdict.tone}><verdict.Icon size={15} strokeWidth={2} aria-hidden="true" />{verdict.words}</span> : role && <span className="m-gh-role">{role}</span>}
          <small><Ago at={isReview(remark) ? remark.submittedAt : remark.createdAt} />{remark.edited ? ', edited' : ''}{isReview(remark) && remark.outdated && remark.state !== 'commented' ? ', before the newest commit' : ''}</small>
        </p>
        <IconButton label={`Actions for the comment by ${shownName(remark.author)}`} onClick={() => viewer.menu(remark, thread)}><MoreHorizontal size={18} /></IconButton>
      </div>
      <RemarkBody body={remark.body} truncated={remark.bodyTruncated} url={remark.url} {...(thread ? { thread } : {})} />
      <Reactions remark={remark} />
    </div>
  )
}

/** Answers a comment of the conversation, or in a thread on lines. */
export function replyTo({ page, actions, write }: Viewer, remark: Remark, thread: ActivityThread | undefined, words = ''): void {
  if (thread) {
    write({
      place: `reply:${thread.key}`, title: `Reply on ${threadPlace(thread)}`, placeholder: 'Write a reply', initial: words, submit: 'Reply',
      send: (body, send) => actions.change({ type: 'reply', to: thread.root.id, body, send }, { quiet: true }),
    })
  } else {
    write({ place: 'comment', title: `Comment on #${page.number}`, placeholder: 'Write a comment', initial: words || `@${shownName(remark.author)} `, submit: 'Comment', send: (body, send) => actions.change({ type: 'comment', body, send }, { quiet: true }) })
  }
}

/** `inFile`: under its line in the file's diff, which shows the code. */
export function ThreadView({ thread, inFile = false }: { thread: ActivityThread; inFile?: boolean }) {
  const viewer = useViewer()
  const resolved = thread.host?.resolved === true
  const [open, setOpen] = useState(!resolved)
  const [asking, setAsking] = useState(false)
  // Resolved here, it folds; opened again, it shows.
  const [was, setWas] = useState(resolved)
  if (was !== resolved) { setWas(resolved); setOpen(!resolved) }
  const place = threadPlace(thread)
  const count = 1 + thread.replies.length
  if (!open) {
    return (
      <button type="button" className="m-gh-thread m-gh-thread--closed" aria-expanded={false} onClick={() => setOpen(true)}>
        <CircleCheck size={17} strokeWidth={1.8} aria-hidden="true" />
        <span><strong>{inFile ? shownName(thread.root.author) : place}</strong><small>{firstWords(thread.root.body, 90)}</small></span>
        <em>Resolved</em><ChevronRight size={16} aria-hidden="true" />
      </button>
    )
  }
  const canReply = thread.host?.canReply !== false
  const canResolve = thread.host?.canResolve === true
  return (
    <section className="m-gh-thread" aria-label={`Thread on ${place}`}>
      {(!inFile || resolved || thread.outdated) && (
        <header>
          {inFile ? <span className="m-gh-thread__place" /> : (
            <button type="button" className="m-gh-thread__place" onClick={() => viewer.openFile(thread.path, thread.outdated ? undefined : thread.line ?? undefined)}>
              <FileText size={16} aria-hidden="true" /><span>{place}</span>
            </button>
          )}
          {thread.outdated && <span className="m-gh-role">Outdated</span>}
          {resolved && <button type="button" className="m-gh-role" aria-expanded onClick={() => setOpen(false)}>Resolved{thread.host?.resolvedBy ? ` by ${shownName(thread.host.resolvedBy)}` : ''}<ChevronDown size={14} aria-hidden="true" /></button>}
        </header>
      )}
      {!inFile && <CodeLines lines={shownCode(thread)} path={thread.path} />}
      <div className="m-gh-thread__remarks">{[thread.root, ...thread.replies].map((remark) => <RemarkView key={remark.id} remark={remark} thread={thread} />)}</div>
      <footer>
        {canReply && <Button icon={<Reply size={16} aria-hidden="true" />} aria-label={`Reply on ${place}, ${count} ${count === 1 ? 'comment' : 'comments'}`} onClick={() => replyTo(viewer, thread.root, thread)}>Reply</Button>}
        {canResolve && <Button icon={<CircleCheck size={16} aria-hidden="true" />} onClick={() => void viewer.actions.change({ type: 'resolve', thread: thread.host!.id, resolved: !resolved }).catch(ignore)}>{resolved ? 'Open again' : 'Resolve'}</Button>}
        {!resolved && <Button icon={<Wrench size={16} aria-hidden="true" />} busy={asking} onClick={() => { setAsking(true); void viewer.ask({ type: 'thread', thread }).finally(() => setAsking(false)) }}>Fix</Button>}
      </footer>
    </section>
  )
}

/** The sheet behind a remark's ⋯: reactions, then what can be done with it. */
export function RemarkMenu({ of, onClose }: { of?: { remark: Remark; thread?: ActivityThread }; onClose(): void }) {
  const viewer = useViewer()
  const { page, actions, write, ask } = viewer
  const [last, setLast] = useState(of)
  if (of && of !== last) setLast(of)
  const [deleting, setDeleting] = useState<Remark>()
  const { remark, thread } = last ?? {}
  if (!remark) return null
  const own = page.activity?.viewer.toLowerCase() === remark.author.toLowerCase()
  const mine = (content: Reaction) => page.activity?.reactions[remark.id]?.some((held) => held.content === content && held.mine) === true
  const words = stripHtmlComments(remark.body).trim() !== ''
  const items: MenuItem[] = [
    ...(!thread || thread.host?.canReply !== false ? [{ icon: Reply, label: words ? 'Quote in a reply' : 'Reply', onPick: () => replyTo(viewer, remark, thread, words ? quoted(remark.body) : '') }] : []),
    ...(words && !isIssue(page) ? [{ icon: Wrench, label: 'Fix in this thread', detail: 'Goes into your message box first', onPick: () => void ask({ type: 'remark', remark }) }] : []),
    ...(own && words && !remark.bodyTruncated ? [{
      icon: Pencil, label: 'Edit',
      onPick: () => write({ place: `edit:${remark.id}`, title: 'Edit comment', initial: remark.body, submit: 'Save', send: (to) => actions.change({ type: 'edit', remark: remarkNodeId(remark), from: remark.body, to }, { quiet: true }) }),
    }] : []),
    { icon: Copy, label: 'Copy link', onPick: () => void copyText(remark.url).then((ok) => { if (ok) showToast({ message: 'Link copied', tone: 'success' }) }) },
    { icon: ExternalLink, label: 'Open on GitHub', onPick: () => void openLink(remark.url) },
    ...(own && !isReview(remark) ? [{ icon: Trash2, label: 'Delete', danger: true, onPick: () => setDeleting(remark) }] : []),
  ]
  return (
    <>
      <MenuSheet open={of !== undefined} title={shownName(remark.author)} items={items} onClose={onClose}>
        {page.activity && (
          <div className="m-gh-faces" role="group" aria-label="Reactions">
            {REACTIONS.map((content) => <button key={content} type="button" aria-label={FACES[content].name} aria-pressed={mine(content)} onClick={() => { onClose(); react(viewer, remark, content) }}>{FACES[content].face}</button>)}
          </div>
        )}
      </MenuSheet>
      <Sheet open={deleting !== undefined} title="Delete this comment?" onClose={() => setDeleting(undefined)}>
        <p className="m-sheet__lead">It goes from GitHub for everyone, and can’t be brought back.</p>
        <Button variant="danger" block onClick={() => { const gone = deleting!; setDeleting(undefined); void actions.change({ type: 'delete', remark: remarkNodeId(gone) }).catch(ignore) }}>Delete</Button>
      </Sheet>
    </>
  )
}
