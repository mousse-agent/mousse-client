// "One go": the card at the foot of a thread's Changes page with the next thing to do there, and the one sheet it opens
// to commit, push and open a pull request, as far as the person picks. The run itself belongs to the computer's store
// (connection/commitRuns.ts), so the sheet can be closed, and the page left, while it goes on.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ComputerStore } from '../../connection/computerStore'
import type { CommitRun, CommitStep } from '../../connection/commitRuns'
import { MESSAGE_MAX, shownChanges, type ThreadGitApi } from '../../connection/threadGit'
import { pullRequestBadge } from '../../github/panelLogic'
import type { GitPullRequestInfo } from '../../github/types'
import { BakedBotFace } from '../bots/face/BotFace'
import { BOX_RANK, BoxAction, BoxBar, BoxRow, type BoxBarItem, type BoxRowProps } from '../components/BoxBar'
import { ArrowUp, Check, CircleAlert, GitCommit, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, Loader2, Star, X } from '../components/icons'
import { Button, IconButton, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { returnToComposer } from '../lib/composerPrefs'
import { showToast } from '../toast/toastStore'
import { useToastFloor } from '../toast/ToastHost'
import { ASK_CONFLICTS, askAgent, DOING, filesMoved, foundWords, goWords, nextStep, overtaken, plural, reaches, runProblem, runWords, STEP_NAMES, stepsTo, usualReach, type NextStep } from './commitLogic'
import { useCommitMessage } from './useCommitMessage'
import type { Working } from './useWorkingFiles'
import './commit.css'

/** What the person looks at, by thread: an end they see is not told them again by a toast. */
const looking = new Map<string, 'card' | 'sheet'>()

const PULL_REQUEST_ICONS = { Open: GitPullRequest, Draft: GitPullRequestDraft, Merged: GitMerge, Closed: GitPullRequestClosed }

/** The step the next thing to do starts with, when it is one of the three. */
const firstStep = (next: NextStep | undefined): CommitStep | undefined =>
  next?.kind === 'commit' || next?.kind === 'push' || next?.kind === 'pullRequest' ? next.kind : undefined

export interface CommitCardProps {
  store: ComputerStore
  git: ThreadGitApi
  nodeId: string
  threadId: string
  threadTitle: string
  computerName: string
  working: Working
  /** A file's diff is over the list: the card waits out of sight. */
  hidden: boolean
  onPullRequest(): void
  /** Back to the thread, whose message box now has the words for the agent. */
  onAsked(): void
}

/** The thread's commit on its way, failed, or done and not looked at. */
export function useCommitRun(store: ComputerStore, threadId: string): CommitRun | undefined {
  return useSyncExternalStore((notify) => store.commits.subscribe(notify), () => store.commits.of(threadId))
}

export function CommitCard({ store, git, nodeId, threadId, threadTitle, computerName, working, hidden, onPullRequest, onAsked }: CommitCardProps) {
  const { folder, files, pullRequest: lookup, ticking, upToDate, refresh, found } = working
  const run = useCommitRun(store, threadId)
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<CommitStep>()
  const next = folder && files ? nextStep(folder, files, lookup) : undefined
  const first = firstStep(next)
  const place = `${nodeId}\n${threadId}`
  const live = lookup?.state === 'found' && lookup.pullRequest.state === 'open' ? lookup.pullRequest : undefined

  useEffect(() => {
    if (!hidden) looking.set(place, open ? 'sheet' : 'card')
    return () => { looking.delete(place) }
  }, [place, open, hidden])

  // A commit that was refused goes back to its form, with the message as it was. Anything after it shows as steps.
  const refused = run?.state === 'failed' && run.steps[run.at] === 'commit' && first === 'commit'
  const going = run && !refused ? run : undefined
  const message = useCommitMessage(git, store.commits.drafts, threadId, folder?.branch ?? null, files, open && !run && !ticking && first === 'commit')

  const committed = run?.steps[0] === 'commit' && run.at > 0
  const { clear } = message
  useEffect(() => { if (committed) clear() }, [committed, clear])
  const opened = run?.pullRequest
  useEffect(() => { if (opened) found(opened) }, [opened, found])
  // An end nobody has open any more is over: the card says what is next.
  // So is a failure that was put right since, on the computer.
  const over = !!run && !open && (run.state === 'done' || (upToDate && folder && files && overtaken(run, folder, files, lookup)))
  useEffect(() => {
    if (!over) return
    // The commit was made after all: its message goes with it.
    if (run.steps[run.at] === 'commit') clear()
    store.commits.clear(threadId)
  }, [over, run, clear, store, threadId])
  // Done meanwhile on the computer, or nothing left: the sheet has nothing to ask.
  const nothing = open && !going && folder !== undefined && !first
  useEffect(() => { if (nothing) setOpen(false) }, [nothing])

  const show = () => {
    setPicked(undefined)
    setOpen(true)
    refresh()
  }
  const close = () => {
    setOpen(false)
    store.commits.clear(threadId)
  }
  const ask = (words: string) => {
    close()
    returnToComposer(`${nodeId}.${threadId}`, words)
    onAsked()
  }
  const ended = (end: CommitRun | undefined) => {
    const seen = looking.get(place)
    if (!end || seen) return
    const { title, detail } = runWords(end, computerName)
    if (end.state === 'done') {
      store.commits.clear(threadId)
      showToast({ message: title, detail: threadTitle, tone: 'success', key: `commit-${place}`, ...(end.pullRequest ? { action: { label: 'Look at it', run: onPullRequest } } : {}) })
    } else showToast({ message: title, detail: detail ? `${threadTitle}: ${detail}` : threadTitle, tone: 'error', key: `commit-${place}` })
  }

  let sheet: { title: string; body: ReactNode; footer?: ReactNode } | undefined
  if (going?.state === 'done') {
    const { title, detail } = runWords(going, computerName)
    // A push went into the pull request the branch has.
    const into = going.steps.includes('push') ? live : undefined
    sheet = {
      title: 'All done',
      body: (
        <div className="m-commit__done" role="status">
          <span className="m-commit__mouse"><BakedBotFace look={{ kind: 'mouse', colour: 'purple', accessory: 'none' }} state="happy" size={112} view="full" /></span>
          <b>{title}</b>
          <span>{!going.pullRequest && into ? `Pull request #${into.number} has it now.` : detail}</span>
        </div>
      ),
      footer: going.pullRequest ?? into
        ? <Button variant="primary" block onClick={() => { close(); onPullRequest() }}>Look at it</Button>
        : <Button variant="primary" block onClick={close}>Done</Button>,
    }
  } else if (going) {
    const failed = going.state === 'failed'
    sheet = {
      title: failed ? runWords(going, computerName).title : 'On its way',
      body: (
        <>
          <ol className="m-commit__steps">
            {going.steps.map((step, index) => {
              const state = index < going.at ? 'done' : index > going.at ? 'later' : failed ? 'failed' : 'now'
              return (
                <li key={step} data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
                  <span aria-hidden="true">{state === 'done' ? <Check size={20} strokeWidth={2.2} /> : state === 'now' ? <Loader2 size={20} className="m-sb-spin" /> : state === 'failed' ? <X size={20} strokeWidth={2.2} /> : null}</span>
                  {STEP_NAMES[step]}
                  {state === 'done' && <span className="m-sr-only">, done</span>}
                </li>
              )
            })}
          </ol>
          {failed
            ? <Notice><span className="m-commit__why">{runProblem(going.error)}</span></Notice>
            : <p className="m-commit__hint" role="status"><span className="m-sr-only">{DOING[going.steps[going.at]!]} </span>You can close this. It goes on without you.</p>}
        </>
      ),
      ...(failed ? {
        footer: (
          <div className="m-actions-row">
            <Button onClick={() => ask(askAgent(going))}>Ask the agent</Button>
            <Button variant="primary" onClick={() => void store.commits.retry(threadId).then(ended)}>Try again</Button>
          </div>
        ),
      } : {}),
    }
  } else if (folder && files && next && first) {
    const list = reaches(first, folder, lookup, computerName)
    const chosen = list.find((entry) => entry.step === picked && !entry.blocked)?.step
    const reach = chosen ?? usualReach(list, lookup)
    const blocked = 'blocked' in next ? next.blocked : undefined
    const steps = stepsTo(first, reach)
    const count = next.kind === 'commit' ? next.chosen : 0
    // While the pull request is looked up, how far it usually goes is not known: the button waits, or the person picks.
    const ready = !blocked && !ticking && !message.writing && (chosen !== undefined || lookup !== undefined) && (next.kind !== 'commit' || (count > 0 && message.text.trim() !== ''))
    const start = () => {
      void store.commits.start(threadId, { branch: folder.branch!, steps, message: message.text.trim(), selection: files.selection, shown: shownChanges(files) }).then(ended)
    }
    sheet = {
      title: next.kind === 'commit' ? `Commit ${plural(count, 'file')}` : next.kind === 'push' ? `Push ${plural(next.commits, 'commit')}` : 'Open a pull request',
      body: (
        <>
          {refused && <Notice><span className="m-commit__why">{runProblem(run.error)}</span></Notice>}
          {next.kind === 'commit' && (
            <div className="m-commit__message" data-writing={message.writing || undefined}>
              <textarea
                aria-label="Commit message" rows={3} maxLength={MESSAGE_MAX} value={message.text}
                placeholder={message.writing ? 'Writing a message…' : 'What did you change?'}
                onChange={(event) => message.type(event.target.value)}
              />
              {message.canWrite && (
                <IconButton label={message.text.trim() ? 'Write another message' : 'Write a message'} disabled={message.writing} aria-busy={message.writing || undefined} onClick={message.write}>
                  {message.writing ? <Loader2 size={18} className="m-sb-spin" /> : <Star size={18} />}
                </IconButton>
              )}
            </div>
          )}
          {next.kind === 'commit' && message.problem && <p className="m-commit__hint" role="status">{message.problem}</p>}
          {list.length > 1 ? (
            <div className="m-commit__reach" role="radiogroup" aria-label="How far">
              {list.map((entry) => (
                <button key={entry.step} type="button" role="radio" aria-checked={entry.step === reach} disabled={entry.blocked} onClick={() => setPicked(entry.step)}>
                  <i aria-hidden="true" />
                  <span><b>{entry.title}</b><small>{entry.detail}</small></span>
                </button>
              ))}
            </div>
          ) : <p className="m-commit__hint">{list[0]!.step === 'pullRequest' && !list[0]!.blocked ? 'The title and description come from the thread. You can change them after.' : list[0]!.detail}</p>}
          {blocked && <p className="m-commit__hint" role="status">{blocked}.</p>}
        </>
      ),
      footer: refused && !filesMoved(run.error) ? (
        // A check of the project that runs before a commit said no, most often: the agent can sort it out.
        <div className="m-actions-row">
          <Button onClick={() => ask(askAgent(run))}>Ask the agent</Button>
          <Button variant="primary" disabled={!ready} onClick={start}>{goWords(steps)}</Button>
        </div>
      ) : <Button variant="primary" block disabled={!ready} onClick={start}>{goWords(steps)}</Button>,
    }
  }
  // What was left out of a commit that just went into its pull request waits behind it, until the files are others.
  const left = files?.files.map((file) => file.path).join('\n')
  const [sentWith, setSentWith] = useState<string>()
  const sent = run?.state === 'done' && live !== undefined
  useEffect(() => { if (sent) setSentWith(left) }, [sent, left])
  const pull = live && (next?.kind === 'commit' || next?.kind === 'push') ? live : undefined
  const row = cardRow({ next, going: going?.state === 'done' ? undefined : run, branch: folder?.branch ?? null, computerName, ticking, onOpen: show, onPullRequest, onAsk: () => ask(ASK_CONFLICTS) })
  const items = [
    row && { key: 'next', rank: BOX_RANK.work, row: <BoxRow {...row} /> },
    pull && { key: 'pull', rank: !run && sentWith === left ? BOX_RANK.asks : BOX_RANK.done, row: <BoxRow {...pullRow(pull, onPullRequest)} /> },
  ]

  // The button that was pressed is gone with the form: the focus stays in the sheet.
  const inside = useRef<HTMLDivElement>(null)
  const phase = going ? `${going.state}` : 'form'
  useEffect(() => {
    if (open && document.activeElement === document.body) inside.current?.closest<HTMLElement>('[role="dialog"]')?.focus()
  }, [open, phase])

  // On its way out the sheet keeps what it showed: closing an end forgets the run.
  const last = useRef(sheet)
  if (open && sheet) last.current = sheet
  const shown = open ? sheet ?? last.current : last.current

  return (
    <>
      {!hidden && <Foot items={items} />}
      <Sheet open={open && shown !== undefined} title={shown?.title ?? ''} onClose={close} footer={shown?.footer} swipeToClose toastsAbove><div ref={inside} className="m-commit">{shown?.body}</div></Sheet>
    </>
  )
}

/** The card, which toasts cover while they show, as they do the bar above a message box. */
function Foot({ items }: { items: readonly (BoxBarItem | undefined)[] }) {
  const foot = useRef<HTMLDivElement>(null)
  useToastFloor(foot)
  if (!items.some(Boolean)) return null
  return <div ref={foot} className="m-changes__foot"><BoxBar label="What’s next" items={items} /></div>
}

function pullRow(pullRequest: GitPullRequestInfo, onPullRequest: () => void): BoxRowProps {
  const Icon = PULL_REQUEST_ICONS[pullRequestBadge(pullRequest).label]
  return {
    tone: pullRequest.state === 'open' && pullRequest.checkCounts.failed ? 'warning' : 'success', icon: <Icon size={16} />, title: `Pull request #${pullRequest.number}`, detail: foundWords(pullRequest),
    children: <BoxAction onClick={onPullRequest}>Open</BoxAction>,
  }
}

function cardRow({ next, going, branch, computerName, ticking, onOpen, onPullRequest, onAsk }: {
  next: NextStep | undefined
  going: CommitRun | undefined
  branch: string | null
  computerName: string
  ticking: boolean
  onOpen(): void
  onPullRequest(): void
  onAsk(): void
}): BoxRowProps | undefined {
  if (going) {
    const failed = going.state === 'failed'
    return {
      ...runWords(going, computerName), news: failed ? 'alert' : 'status', tone: failed ? 'danger' : 'accent',
      icon: failed ? <CircleAlert size={16} /> : <Loader2 size={16} className="m-sb-spin" />,
      children: <BoxAction onClick={onOpen}>Show</BoxAction>,
    }
  }
  if (!next) return undefined
  const on = branch ? `On ${branch}` : undefined
  switch (next.kind) {
    case 'conflicts': return {
      tone: 'warning', icon: <CircleAlert size={16} />, title: `${plural(next.files, 'file')} with conflicts`, detail: 'To sort out before a commit',
      children: <BoxAction onClick={onAsk}>Ask the agent</BoxAction>,
    }
    case 'commit': return {
      icon: <GitCommit size={16} />, title: next.chosen ? `${plural(next.chosen, 'file')} to commit` : 'No file is chosen',
      detail: next.blocked ?? (next.chosen ? on : 'Tick what goes in the commit'),
      children: <BoxAction primary disabled={!!next.blocked || !next.chosen} busy={ticking} onClick={onOpen}>Commit</BoxAction>,
    }
    case 'push': return {
      icon: <ArrowUp size={16} />, title: `${plural(next.commits, 'commit')} to push`, detail: next.blocked ?? on,
      children: <BoxAction primary disabled={!!next.blocked} onClick={onOpen}>Push</BoxAction>,
    }
    case 'pullRequest': return {
      icon: <GitPullRequest size={16} />, title: 'Pushed', detail: 'No pull request yet',
      children: <BoxAction primary onClick={onOpen}>Open one</BoxAction>,
    }
    case 'found': return pullRow(next.pullRequest, onPullRequest)
  }
}
