import { shownCode, shownName, threadPlace, activityEntries, type ActivityThread } from './activityLogic'
import { summarizeReviewers } from './panelLogic'
import { stripHtmlComments } from './text'
import type { PullRequestCheck, PullRequestCheckLog, PullRequestComment, PullRequestDetail, PullRequestReview } from './types'

/**
 * What a thread's agent is asked about a pull request, as the desktop's pullRequestAskLogic.ts words it: the task, then what
 * it is about as quotes that say who wrote them. It goes into the thread's message box, where the person reads and sends it.
 */

export type AskSubject =
  | { type: 'check'; check: PullRequestCheck }
  | { type: 'thread'; thread: ActivityThread }
  | { type: 'remark'; remark: PullRequestComment | PullRequestReview }
  /** Everything that is open: failed checks, reviews that ask for changes and threads nobody resolved. */
  | { type: 'open' }
  | { type: 'conflicts' }

/** Logs read for one message; the other failed checks go without theirs. */
const MAX_LOGS = 5
const MAX_CHARS = 24_000

/** What is still to do on a pull request. */
export function openItems(page: PullRequestDetail): { checks: PullRequestCheck[]; reviews: PullRequestReview[]; threads: ActivityThread[] } {
  return {
    checks: page.checkRuns.filter(({ state }) => state === 'failing'),
    // The words of a review on lines are in its threads.
    reviews: summarizeReviewers(page.reviews).filter(({ verdict }) => verdict === 'changes_requested').map(({ decidedBy }) => decidedBy).filter(({ body }) => stripHtmlComments(body).trim() !== ''),
    threads: activityEntries(page)
      .flatMap((entry) => (entry.type === 'review' ? entry.threads : entry.type === 'thread' ? [entry.thread] : []))
      // Where the host did not say what is resolved, a thread whose code is gone is taken as done.
      .filter((thread) => (thread.host ? !thread.host.resolved : !thread.outdated)),
  }
}

/** The jobs whose log a message about `subject` has. */
export function jobsToRead(page: PullRequestDetail, subject: AskSubject): string[] {
  const checks = subject.type === 'check' ? [subject.check] : subject.type === 'open' ? openItems(page).checks : []
  return checks.flatMap(({ job, state }) => (job !== undefined && state === 'failing' ? job : [])).slice(0, MAX_LOGS)
}

/** Every line prefixed, so that quoted text never reads as the message's own, and none looks like a marker of Mousse's. */
const quote = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\[(\/?Mousse )/g, '[ $1').trim().split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')
const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most).trimEnd()}…` : text)
const wordsOf = (body: string, most: number) => cut(stripHtmlComments(body).trim(), most)
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
const sentence = (parts: readonly string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

function checkQuote(check: PullRequestCheck, log: PullRequestCheckLog | undefined, room: number): string {
  const name = check.workflowName && check.workflowName !== check.name ? `${check.workflowName} / ${check.name}` : check.name
  const end = log?.lines.length ? `\n\n${log.step ? `Failed step: ${log.step}\n` : ''}${log.lines.join('\n').slice(-room)}` : ''
  return quote(`${name}${check.url ? `\n${check.url}` : ''}${end}`)
}

const MARKS = { same: ' ', added: '+', removed: '-' } as const

function threadQuote(thread: ActivityThread, room: number): string {
  const remarks = [thread.root, ...thread.replies]
  const code = shownCode(thread).slice(-20).map(({ kind, text }) => `${MARKS[kind]}${text}`).join('\n')
  return quote([
    `${threadPlace(thread, true)}${thread.outdated ? ' (the code changed since)' : ''}\n${thread.root.url}`,
    ...(code ? [code] : []),
    ...remarks.map((remark) => `@${shownName(remark.author)}: ${wordsOf(remark.body, Math.max(300, Math.floor(room / remarks.length)))}`),
  ].join('\n\n'))
}

const remarkQuote = (remark: PullRequestComment | PullRequestReview, room: number) => quote(`@${shownName(remark.author)}\n${remark.url}\n\n${wordsOf(remark.body, room)}`)

export function askText(page: PullRequestDetail, subject: AskSubject, logs: ReadonlyMap<string, PullRequestCheckLog> = new Map()): string {
  const name = `pull request #${page.number}`
  const logOf = (check: PullRequestCheck) => (check.job ? logs.get(check.job) : undefined)
  switch (subject.type) {
    case 'check': return `Fix the failing check below, from ${name}. Reproduce the failure first, then fix what causes it.\n\n${checkQuote(subject.check, logOf(subject.check), 7_500)}`
    case 'thread': return `Look at the review thread below, from ${name}, and fix what it points out.\n\n${threadQuote(subject.thread, 6_000)}`
    case 'remark': return `Look at the ${'submittedAt' in subject.remark ? 'review' : 'comment'} below, from ${name}, and fix what it points out.\n\n${remarkQuote(subject.remark, 6_000)}`
    case 'conflicts':
      return `Pull request #${page.number} (${page.headRefName}) conflicts with its base branch, ${page.baseRefName}. Merge the newest base branch into this one, resolve the conflicts so that both sides keep working, and test what they touch.`
    case 'open': {
      const { checks, reviews, threads } = openItems(page)
      const parts = [
        ...(checks.length ? [plural(checks.length, 'failing check', 'failing checks')] : []),
        ...(reviews.length ? [plural(reviews.length, 'review that asks for changes', 'reviews that ask for changes')] : []),
        ...(threads.length ? [plural(threads.length, 'open review thread', 'open review threads')] : []),
      ]
      const all = [...checks.map((check) => checkQuote(check, logOf(check), 2_000)), ...reviews.map((review) => remarkQuote(review, 1_500)), ...threads.map((thread) => threadQuote(thread, 1_500))]
      const fits: string[] = []
      let chars = 0
      for (const one of all) {
        if (fits.length && chars + one.length > MAX_CHARS) break
        fits.push(one)
        chars += one.length
      }
      const left = all.length - fits.length
      return [
        `Fix what is open on ${name}: ${sentence(parts)}, listed below.${checks.length ? ' Reproduce each failing check before you fix it.' : ''}`,
        ...fits,
        ...(left ? [`${left} more did not fit here: ${page.url}`] : []),
      ].join('\n\n')
    }
  }
}
