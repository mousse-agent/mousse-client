// Writing on a pull request or issue: a comment, a reply, an edit, a review with its comments on lines, and the merge. Words
// that were not sent stay (drafts.ts), also over a restart; sent again they arrive once.
import { useEffect, useRef, useState } from 'react'
import type { GitHubApi } from '../../connection/github'
import { panelMessage } from '../../connection/threadPanels'
import { countText } from '../../github/headerLogic'
import { MAX_REMARK, type RemarkSend, type ReviewVerdict } from '../../github/remarks'
import type { PullRequestDetail, PullRequestMergeMethod } from '../../github/types'
import { Check, CircleCheck, CircleX, Comment, Trash2 } from '../components/icons'
import { Button, IconButton, ListRow, Notice, Segmented, Spinner } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { showToast } from '../toast/toastStore'
import { draftOf, dropLineDrafts, reviewAttempt, saveDraft, saveReviewAttempt, useKept } from './drafts'
import { GitHubText } from './GitHubText'
import type { PageActions } from './usePage'

/** What is being written, and where its unsent words are kept (`place`). */
export interface Writing {
  place: string
  title: string
  placeholder?: string
  /** The words it opens with when none are kept. */
  initial?: string
  submit: string
  /** Rejects when it was refused: the words stay. */
  send(text: string, send: RemarkSend): Promise<unknown>
  /** Another way to finish, beside `submit`. */
  other?: { label: string; run(text: string): void }
}

const VIEWS: Array<{ value: 'write' | 'preview'; label: string }> = [{ value: 'write', label: 'Write' }, { value: 'preview', label: 'Preview' }]

function Words({ value, onChange, placeholder, label, disabled }: { value: string; onChange(value: string): void; placeholder?: string; label: string; disabled?: boolean }) {
  const [view, setView] = useState<'write' | 'preview'>('write')
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { field.current?.focus() }, [])
  return (
    <>
      <Segmented label="Write or preview" options={VIEWS} value={view} onChange={(next: 'write' | 'preview') => setView(next)} />
      {view === 'preview'
        ? <div className="m-gh-preview">{value.trim() ? <GitHubText text={value} /> : <p className="m-gh-none">Nothing to preview.</p>}</div>
        : <textarea ref={field} className="m-gh-field" aria-label={label} placeholder={placeholder} value={value} disabled={disabled} maxLength={MAX_REMARK} rows={6} onChange={(event) => onChange(event.target.value)} />}
    </>
  )
}

export function ComposeSheet({ writing, pageKey, onClose }: { writing?: Writing; pageKey: string; onClose(): void }) {
  const [last, setLast] = useState(writing)
  // It stays while it sends: the words on their way are cleared once they arrived, and must not be newer ones by then.
  const [busy, setBusy] = useState(false)
  if (writing && writing !== last) setLast(writing)
  return (
    <Sheet open={writing !== undefined} title={last?.title ?? ''} onClose={onClose} dismissible={!busy}>
      {last && <ComposeBody key={last.place} writing={last} pageKey={pageKey} busy={busy} setBusy={setBusy} onClose={onClose} />}
    </Sheet>
  )
}

function ComposeBody({ writing, pageKey, busy, setBusy, onClose }: { writing: Writing; pageKey: string; busy: boolean; setBusy(busy: boolean): void; onClose(): void }) {
  const { place, initial = '', submit, other } = writing
  const [text, setText] = useState(() => {
    const kept = draftOf(pageKey, place)?.text
    if (kept === undefined) return initial
    // A quote goes under what was written here before.
    return !initial.trim() || place.startsWith('edit:') || kept.includes(initial.trim()) ? kept : `${kept.trimEnd()}\n\n${initial}`
  })
  const [error, setError] = useState<string>()
  const write = (next: string) => {
    setText(next)
    saveDraft(pageKey, place, next === initial ? undefined : { text: next })
  }
  const send = async () => {
    const key = draftOf(pageKey, place)?.send ?? { key: crypto.randomUUID() }
    // Kept before it goes, so words whose answer never comes are tried again as the same send.
    saveDraft(pageKey, place, { text, send: { ...key, tried: key.tried ?? new Date().toISOString() } })
    setBusy(true)
    setError(undefined)
    try {
      await writing.send(text, key)
      saveDraft(pageKey, place, undefined)
      onClose()
    } catch (failure) {
      setError(panelMessage(failure, 'It could not be sent. Your words are kept.'))
    } finally {
      setBusy(false)
    }
  }
  const empty = !text.trim() || text === initial && place.startsWith('edit:')
  return (
    <>
      <Words value={text} onChange={write} placeholder={writing.placeholder} label={writing.title} disabled={busy} />
      {error && <Notice>{error}</Notice>}
      <div className="m-actions-row">
        {other && <Button disabled={busy || empty} onClick={() => { other.run(text); saveDraft(pageKey, place, undefined); onClose() }}>{other.label}</Button>}
        <Button variant="primary" busy={busy} disabled={empty} onClick={() => void send()}>{error ? 'Send again' : submit}</Button>
      </div>
    </>
  )
}

const VERDICTS: Array<{ value: ReviewVerdict; label: string; detail: string; icon: typeof Check }> = [
  { value: 'comment', label: 'Comment', detail: 'Without a verdict', icon: Comment },
  { value: 'approve', label: 'Approve', detail: 'It can merge', icon: CircleCheck },
  { value: 'request_changes', label: 'Request changes', detail: 'Something must change first', icon: CircleX },
]
const REVIEW = 'review'

export function ReviewSheet({ open, page, actions, onClose, onOpenFile }: { open: boolean; page: PullRequestDetail; actions: PageActions; onClose(): void; onOpenFile(path: string): void }) {
  const [busy, setBusy] = useState(false)
  return (
    <Sheet open={open} title="Review" onClose={onClose} dismissible={!busy}>
      <ReviewBody page={page} actions={actions} busy={busy} setBusy={setBusy} onClose={onClose} onOpenFile={onOpenFile} />
    </Sheet>
  )
}

function ReviewBody({ page, actions, busy, setBusy, onClose, onOpenFile }: { page: PullRequestDetail; actions: PageActions; busy: boolean; setBusy(busy: boolean): void; onClose(): void; onOpenFile(path: string): void }) {
  const kept = useKept(actions.key)
  const [verdict, setVerdict] = useState<ReviewVerdict>('comment')
  const [text, setText] = useState(() => draftOf(actions.key, REVIEW)?.text ?? '')
  const [error, setError] = useState<string>()
  // GitHub takes no verdict on one's own.
  const own = page.activity?.viewer.toLowerCase() === page.author.toLowerCase()
  const now = kept.lines.filter(({ head }) => head === page.headSha)
  const older = kept.lines.filter(({ head }) => head !== page.headSha)
  const needsWords = !text.trim() && (verdict === 'request_changes' || (verdict === 'comment' && !now.length))
  // Another verdict or another comment on a line makes it another review, so the attempt is named by all of it.
  const send = async () => {
    const of = JSON.stringify([verdict, text, now, page.headSha])
    const tried = reviewAttempt(actions.key)
    const key: RemarkSend = tried?.of === of ? tried.send : { key: crypto.randomUUID() }
    // Kept before it goes, as a comment's: closed and opened again, it is still the same review.
    saveReviewAttempt(actions.key, { of, send: { ...key, tried: key.tried ?? new Date().toISOString() } })
    setBusy(true)
    setError(undefined)
    try {
      await actions.change({ type: 'review', verdict, body: text, head: page.headSha, comments: now.map(({ id: _id, head: _head, ...comment }) => comment), send: key }, { quiet: true })
      saveDraft(actions.key, REVIEW, undefined)
      saveReviewAttempt(actions.key, undefined)
      dropLineDrafts(actions.key, now.map(({ id }) => id))
      showToast({ message: verdict === 'approve' ? `Approved #${page.number}` : 'Review sent', tone: 'success' })
      onClose()
    } catch (failure) {
      setError(panelMessage(failure, 'It could not be sent. Your review is kept.'))
    } finally {
      setBusy(false)
    }
  }
  const lines = (drafts: typeof now) => drafts.map((draft) => (
    <ListRow
      key={draft.id} className="m-gh-line-draft" disabled={busy} title={draft.body} detail={`${draft.path.slice(draft.path.lastIndexOf('/') + 1)}:${draft.startLine ? `${draft.startLine}-` : ''}${draft.line}`}
      onClick={() => { onClose(); onOpenFile(draft.path) }}
    />
  ))
  return (
    <>
      <div className="m-list" role="radiogroup" aria-label="Verdict">
        {VERDICTS.map(({ value, label, detail, icon: Icon }) => (
          <ListRow
            key={value} role="radio" aria-checked={verdict === value} active={verdict === value} disabled={busy || (own && value !== 'comment')}
            leading={<Icon size={20} aria-hidden="true" />} title={label} detail={own && value !== 'comment' ? 'Not on your own pull request' : detail}
            trailing={verdict === value ? <Check size={20} strokeWidth={2} aria-hidden="true" /> : undefined} onClick={() => setVerdict(value)}
          />
        ))}
      </div>
      <textarea className="m-gh-field" aria-label="Review" placeholder={verdict === 'request_changes' ? 'Say what must change' : now.length || verdict === 'approve' ? 'Add a summary (optional)' : 'Write your review'} rows={4} value={text} disabled={busy} maxLength={MAX_REMARK} onChange={(event) => { setText(event.target.value); saveDraft(actions.key, REVIEW, { text: event.target.value }) }} />
      {now.length > 0 && <section className="m-gh-drafts" aria-label="Comments that go with it"><h3>{countText(now.length)} {now.length === 1 ? 'comment on a line' : 'comments on lines'}</h3><div className="m-list">{lines(now)}</div></section>}
      {older.length > 0 && (
        <section className="m-gh-drafts" aria-label="Comments on older code">
          <h3>Written before the newest commits
            <IconButton label="Discard them" onClick={() => dropLineDrafts(actions.key, older.map(({ id }) => id))}><Trash2 size={17} /></IconButton>
          </h3>
          <p>These stay out of the review, as their lines may have moved. Open the file to add them again.</p>
          <div className="m-list">{lines(older)}</div>
        </section>
      )}
      {error && <Notice>{error}</Notice>}
      <Button variant="primary" block busy={busy} disabled={needsWords} onClick={() => void send()}>{error ? 'Send again' : 'Send review'}</Button>
    </>
  )
}

const METHODS: Record<PullRequestMergeMethod, string> = { merge: 'with a merge commit', squash: 'as one squashed commit', rebase: 'by rebasing its commits' }

export function MergeSheet({ open, page, api, threadId, actions, onClose }: { open: boolean; page: PullRequestDetail; api: GitHubApi; threadId: string; actions: PageActions; onClose(): void }) {
  /** `false`: the computer does not merge in that repository. */
  const [method, setMethod] = useState<PullRequestMergeMethod | null | false>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!open) return undefined
    let live = true
    setMethod(undefined)
    setError(undefined)
    setBusy(false)
    api.mergeMethod(threadId, actions.target).then((read) => { if (live) setMethod(read === undefined ? false : read) }, (failure: unknown) => { if (live) setError(panelMessage(failure, 'Couldn’t read how it is merged.')) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const merge = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await api.merge(threadId, actions.target, page.headSha, method || undefined)
      showToast({ message: `Merged #${page.number}`, tone: 'success' })
      actions.refresh()
      onClose()
    } catch (failure) {
      setError(panelMessage(failure, 'GitHub didn’t merge it.'))
      setBusy(false)
    }
  }
  const { failed, pending } = page.checkCounts
  return (
    <Sheet open={open} title={`Merge #${page.number}?`} onClose={onClose} dismissible={!busy}>
      {method === undefined && !error ? <div className="m-loading"><Spinner label="Reading how it is merged" /></div> : method === false ? (
        <Notice tone="info">It is not of this thread’s repository. Merge it on GitHub.</Notice>
      ) : (
        <>
          <p className="m-sheet__lead">{page.title}</p>
          <p className="m-sheet__lead">Into <code className="m-md-code">{page.baseRefName}</code>{method ? ` ${METHODS[method]}` : ''}.</p>
          {(failed > 0 || pending > 0) && <Notice tone="info">{failed > 0 ? `${countText(failed)} ${failed === 1 ? 'check' : 'checks'} failed.` : `${countText(pending)} ${pending === 1 ? 'check is' : 'checks are'} still running.`}</Notice>}
          {error && <Notice>{error}</Notice>}
          <Button variant="primary" block busy={busy} disabled={method === undefined} onClick={() => void merge()}>Merge</Button>
        </>
      )}
    </Sheet>
  )
}
