// The head of the page: what it is, who and what is on it (each a tap from being changed), and whether it can merge.
import { useEffect, useMemo, useState } from 'react'
import { isIssue, type GitHubApi, type GitHubPage } from '../../connection/github'
import { panelMessage } from '../../connection/threadPanels'
import { shownName } from '../../github/activityLogic'
import type { AskSubject } from '../../github/ask'
import { openItems } from '../../github/ask'
import type { PullRequestChoices } from '../../github/changes'
import { countText, reviewersOf, sameName } from '../../github/headerLogic'
import type { PullRequestDetail } from '../../github/types'
import { mergeStrip } from '../../github/waits'
import { AlertTriangle, ArrowRight, Check, ChevronRight, CircleCheck, CircleX, Clock, GitPullRequestDraft, RefreshCw, Tag, Wrench } from '../components/icons'
import { Button, ListRow, Notice, SearchField, Spinner } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { WebLink } from '../timeline/Markdown'
import { Counts } from './Files'
import { Ago, Avatar, LabelChip, StateChip } from './parts'
import type { PageActions } from './usePage'
import { ignore } from './viewer'

export type Picker = 'labels' | 'reviewers' | 'assignees'

/** Shown on a row at first; the rest are in its sheet. */
const SHOWN = { labels: 6, people: 4 }

const More = ({ of, shown }: { of: number; shown: number }) => (of > shown ? <em>{of - shown} more</em> : null)

const MARKS = { approved: CircleCheck, changes: CircleX, waiting: Clock }

export function Head({ page, onPick }: { page: GitHubPage; onPick(picker: Picker): void }) {
  const pull = isIssue(page) ? null : page
  const reviewers = pull ? reviewersOf(pull) : []
  const others = isIssue(page) ? page.pullRequests : page.closingIssues
  return (
    <header className="m-gh-head">
      <p className="m-gh-line">
        <StateChip page={page} />
        {pull && (
          <span className="m-gh-branches">
            <span>{pull.isCrossRepository && pull.headRepository ? `${pull.headRepository.split('/')[0]}:` : ''}{pull.headRefName}</span>
            <ArrowRight size={14} aria-label="into" />
            <span>{pull.baseRefName}</span>
          </span>
        )}
      </p>
      <h2>{page.title}</h2>
      <p className="m-gh-line"><Avatar name={page.author} size={20} /><strong>{shownName(page.author)}</strong><Ago at={page.createdAt} />{pull && <Counts additions={pull.additions} deletions={pull.deletions} />}</p>
      <div className="m-gh-facts">
        <button type="button" onClick={() => onPick('labels')}>
          <span className="m-gh-facts__name">Labels</span>
          <span className="m-gh-facts__value">{page.labels.slice(0, SHOWN.labels).map((label) => <LabelChip key={label.name} label={label} />)}<More of={page.labels.length} shown={SHOWN.labels} />{!page.labels.length && <em>None</em>}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
        {pull && (
          <button type="button" onClick={() => onPick('reviewers')}>
            <span className="m-gh-facts__name">Reviewers</span>
            <span className="m-gh-facts__value">
              {reviewers.slice(0, SHOWN.people).map(({ name, mark, words }) => {
                const Mark = mark && MARKS[mark]
                return <span key={name} className="m-gh-person" title={words}><Avatar name={name} size={20} />{shownName(name)}{Mark && <Mark size={15} strokeWidth={2} data-mark={mark} aria-label={words} />}</span>
              })}
              <More of={reviewers.length} shown={SHOWN.people} />
              {!reviewers.length && <em>None</em>}
            </span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        )}
        <button type="button" onClick={() => onPick('assignees')}>
          <span className="m-gh-facts__name">Assignees</span>
          <span className="m-gh-facts__value">{page.assignees.slice(0, SHOWN.people).map((name) => <span key={name} className="m-gh-person"><Avatar name={name} size={20} />{shownName(name)}</span>)}<More of={page.assignees.length} shown={SHOWN.people} />{!page.assignees.length && <em>None</em>}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
        {isIssue(page) && page.milestone && <div><span className="m-gh-facts__name">Milestone</span><span className="m-gh-facts__value">{page.milestone}</span></div>}
        {others.length > 0 && (
          <div>
            <span className="m-gh-facts__name">{pull ? 'Closes' : page.state === 'open' ? 'Linked' : 'Closed by'}</span>
            <span className="m-gh-facts__value">{others.map(({ number, url, repository }) => <WebLink key={url} href={url}>{sameName(repository, page.identity.nameWithOwner) ? '' : repository}#{number}</WebLink>)}</span>
          </div>
        )}
      </div>
    </header>
  )
}

const STRIP_ICONS = { ready: CircleCheck, blocked: CircleX, conflict: AlertTriangle, waiting: Clock, draft: GitPullRequestDraft, behind: RefreshCw }

/** Whether it can merge, in one line, with what moves it on. */
export function MergeStrip({ page, actions, onMerge, onAsk }: { page: PullRequestDetail; actions: PageActions; onMerge(): void; onAsk(subject: AskSubject): Promise<void> }) {
  const strip = mergeStrip(page)
  const open = useMemo(() => openItems(page), [page])
  const [asking, setAsking] = useState(false)
  if (!strip) return null
  const Icon = STRIP_ICONS[strip.tone]
  const canWrite = page.activity?.canWrite === true
  const count = open.checks.length + open.reviews.length + open.threads.length
  const ask = (subject: AskSubject) => { setAsking(true); void onAsk(subject).finally(() => setAsking(false)) }
  return (
    <div className="m-gh-strip" data-tone={strip.tone}>
      <p><Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span>{strip.lead ? `${strip.lead} ` : ''}{strip.text}{strip.note ? <small>{strip.note}</small> : null}</span></p>
      <div className="m-gh-strip__do">
        {strip.action === 'update-branch' && canWrite && <Button onClick={() => void actions.change({ type: 'update-branch', method: 'merge' }).catch(ignore)}>Update branch</Button>}
        {strip.action === 'ready' && <Button onClick={() => void actions.change({ type: 'draft', draft: false }).catch(ignore)}>Ready for review</Button>}
        {strip.tone === 'conflict' ? <Button busy={asking} icon={<Wrench size={16} aria-hidden="true" />} onClick={() => ask({ type: 'conflicts' })}>Fix conflicts</Button>
          : count > 0 && <Button busy={asking} icon={<Wrench size={16} aria-hidden="true" />} onClick={() => ask({ type: 'open' })}>{count === 1 ? 'Fix it' : `Fix all ${count}`}</Button>}
        {canWrite && !page.isDraft && strip.tone !== 'conflict' && page.mergeState !== 'blocked' && page.mergeState !== 'behind' && (
          <Button variant={strip.tone === 'ready' ? 'primary' : 'secondary'} onClick={onMerge}>Merge</Button>
        )}
      </div>
    </div>
  )
}

const TITLES: Record<Picker, string> = { labels: 'Labels', reviewers: 'Reviewers', assignees: 'Assignees' }

/** Ticks what is on the page; Save sends it as one change. */
export function PickerSheet({ picker, page, api, threadId, actions, onClose }: { picker?: Picker; page: GitHubPage; api: GitHubApi; threadId: string; actions: PageActions; onClose(): void }) {
  // What it shows stays while the sheet slides away.
  const [last, setLast] = useState<Picker>('labels')
  if (picker && picker !== last) setLast(picker)
  const [choices, setChoices] = useState<PullRequestChoices>()
  const [error, setError] = useState<string>()
  const [query, setQuery] = useState('')
  const [ticked, setTicked] = useState<ReadonlyMap<string, boolean>>(new Map())
  const what = last === 'labels' ? 'labels' : 'people'
  useEffect(() => {
    if (!picker) return undefined
    let live = true
    setChoices(undefined)
    setError(undefined)
    setQuery('')
    setTicked(new Map())
    api.choices(threadId, actions.target, what).then((read) => { if (live) setChoices(read) }, (failure: unknown) => { if (live) setError(panelMessage(failure, 'Couldn’t read the choices.')) })
    return () => { live = false }
    // Asked for once each time the sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picker])

  const now = last === 'labels' ? page.labels.map(({ name }) => name) : last === 'assignees' ? page.assignees : isIssue(page) ? [] : page.reviewRequests ?? []
  const has = (name: string) => now.some((other) => sameName(other, name))
  const names = last === 'labels'
    ? [...page.labels, ...(choices?.labels ?? [])].map(({ name }) => name)
    // Nobody is asked to review their own.
    : [...now, ...(choices?.people ?? [])].filter((name) => last === 'assignees' || !sameName(name, page.author))
  const wanted = query.trim().toLowerCase()
  const shown = names.filter((name, index) => names.findIndex((other) => sameName(other, name)) === index && (!wanted || name.toLowerCase().includes(wanted)))
  const add = [...ticked].flatMap(([name, on]) => (on && !has(name) ? name : []))
  const remove = [...ticked].flatMap(([name, on]) => (!on && has(name) ? name : []))
  const count = add.length + remove.length
  const locked = choices?.canChange === false
  const save = () => {
    onClose()
    void actions.change({ type: last, add, remove }, { labels: choices?.labels ?? [] }).catch(ignore)
  }
  return (
    <Sheet
      open={picker !== undefined} title={TITLES[last]} onClose={onClose} swipeToClose
      footer={choices && !locked ? <Button variant="primary" block disabled={!count} onClick={save}>{count ? `Save ${count === 1 ? '1 change' : `${count} changes`}` : 'Save'}</Button> : undefined}
    >
      {error ? <Notice>{error}</Notice> : !choices ? <div className="m-loading"><Spinner label="Reading the choices" /></div> : (
        <>
          {locked && <Notice tone="info">Your GitHub account can’t change this here.</Notice>}
          {names.length > 8 && <SearchField value={query} onChange={setQuery} placeholder={last === 'labels' ? 'Find a label' : 'Find a person'} />}
          <div className="m-list m-gh-picker" role="group" aria-label={TITLES[last]}>
            {shown.map((name) => {
              const on = ticked.get(name) ?? has(name)
              const label = last === 'labels' ? choices.labels.find((other) => sameName(other.name, name)) ?? page.labels.find((other) => sameName(other.name, name)) : undefined
              return (
                <ListRow
                  key={name} role="checkbox" aria-checked={on} disabled={locked}
                  leading={label ? <Tag size={18} aria-hidden="true" style={label.color ? { color: `#${label.color}` } : undefined} /> : <Avatar name={name} size={32} />}
                  title={shownName(name)} detail={label?.description || undefined}
                  trailing={on ? <Check size={20} strokeWidth={2} aria-hidden="true" /> : undefined}
                  onClick={() => setTicked((all) => new Map(all).set(name, !on))}
                />
              )
            })}
            {!shown.length && <p className="m-gh-none">{names.length ? 'Nothing matches.' : last === 'labels' ? 'This repository has no labels.' : 'Nobody can be picked.'}</p>}
          </div>
          {choices.truncated && <p className="m-gh-none">There are more on GitHub than are listed here ({countText(names.length)}).</p>}
        </>
      )}
    </Sheet>
  )
}
