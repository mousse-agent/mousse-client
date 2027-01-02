// Pull requests and an issue for the fake connection: the dev preview and UI tests show them without a desktop. People and
// words are made up. A change sticks until the page is loaded again.
import type { GitHubApi, GitHubPage, GitHubTarget } from '../../connection/github'
import { isIssue } from '../../connection/github'
import { NetError } from '../../net/errors'
import type { PullRequestChange, PullRequestChanged, PullRequestChoiceKind, PullRequestChoices } from '../../github/changes'
import type { PullRequestCommit, PullRequestCommits, PullRequestFile, PullRequestFileContent, PullRequestFiles } from '../../github/files'
import { withPullRequestAnswer } from '../../github/headerLogic'
import type { IssueDetail, IssueLabel } from '../../github/issues'
import type { PageActivity, RemarkCode, RemarkThread } from '../../github/remarks'
import type { GitPullRequestLookup, PullRequestCheck, PullRequestCheckLog, PullRequestComment, PullRequestDetail, PullRequestMergeMethod, PullRequestReview } from '../../github/types'
import { openPullRequestsOf, type OpenPullRequest, type ThreadPullRequest } from '../../github/threadPullRequests'
import type { PullRequestWatch, PullRequestWatchMode } from '../../github/watch'
import { diffLines } from '../lib/lineDiff'

const REPOSITORY = 'mousse-agent/mousse-client'
const HOST = 'github.com'
const VIEWER = 'lena-fischer'
const AUTHOR = 'sam-okafor'
const PULL = `https://${HOST}/${REPOSITORY}/pull/412`
const HEAD = 'b41f7c20d9e84a5b8f0c6e2d7a913f45c8e06b12'

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const HOUR = 60
const DAY = 24 * HOUR

const LABELS: IssueLabel[] = [
  ['feature', 'a2eeef', 'Something new'], ['phone', '1d76db', 'The phone app'], ['bug', 'd73a4a', 'Something does not work'], ['needs design', 'fbca04', 'A person should look at how it feels'],
  ['good first issue', '7057ff', 'Small, and well described'], ['performance', '0e8a16', 'Speed and memory'], ['android', '3ddc84', ''], ['ios', '6e7681', ''], ['documentation', '0075ca', 'Words for people'], ['breaking', 'b60205', 'Changes how something works now'],
  ['blocked', 'e99695', 'Waits for something else'], ['release', 'c5def5', 'Goes in the next release'],
].map(([name, color, description]) => ({ name: name!, color: color!, description: description! }))
const PEOPLE = [AUTHOR, VIEWER, 'priya-nair', 'tomas-berg', 'jun-park', 'amara-diallo', 'noah-lindqvist', 'ines-moreau', 'kofi-mensah', 'yuki-tanaka', 'marek-novak', 'sofia-ricci']
const label = (name: string) => LABELS.find((entry) => entry.name === name)!

const SWIPE_BEFORE = `import { useEffect, useRef } from 'react'

const OPEN_PX = 80

/** A swipe right on the thread opens its page. */
export function useSwipeOpen(root: RefObject<HTMLElement>, onOpen: () => void) {
  const start = useRef<number>()
  useEffect(() => {
    const element = root.current
    if (!element) return
    const onStart = (event: TouchEvent) => { start.current = event.touches[0].clientX }
    const onEnd = (event: TouchEvent) => {
      const dx = event.changedTouches[0].clientX - (start.current ?? 0)
      if (dx > OPEN_PX) onOpen()
    }
    element.addEventListener('touchstart', onStart)
    element.addEventListener('touchend', onEnd)
    return () => {
      element.removeEventListener('touchstart', onStart)
      element.removeEventListener('touchend', onEnd)
    }
  }, [root, onOpen])
}

/** Whether a touch began in something that scrolls sideways. */
export function scrollsSideways(target: EventTarget | null): boolean {
  let node = target instanceof Element ? target : null
  while (node) {
    if (node.scrollWidth > node.clientWidth + 1) return true
    node = node.parentElement
  }
  return false
}
`
const SWIPE_AFTER = SWIPE_BEFORE
  .replace("import { useEffect, useRef } from 'react'", "import { useEffect, useRef, type RefObject } from 'react'\nimport { useMotionScale } from './useMotionScale'")
  .replace('const OPEN_PX = 80\n', 'const OPEN_PX = 64\n/** Faster than this (px per ms), a shorter swipe opens too. */\nconst FLICK = 0.45\n')
  .replace('  const start = useRef<number>()\n', '  const start = useRef<{ x: number; at: number }>()\n  const still = useMotionScale() === 0\n')
  .replace('{ start.current = event.touches[0].clientX }', "{\n      if (scrollsSideways(event.target)) return\n      start.current = { x: event.touches[0].clientX, at: event.timeStamp }\n    }")
  .replace("      const dx = event.changedTouches[0].clientX - (start.current ?? 0)\n      if (dx > OPEN_PX) onOpen()\n", "      if (!start.current) return\n      const dx = event.changedTouches[0].clientX - start.current.x\n      const speed = dx / (event.timeStamp - start.current.at)\n      start.current = undefined\n      if (dx > OPEN_PX || speed > FLICK) onOpen()\n")

const source = (name: string, lines: number, changed: boolean) => Array.from({ length: lines }, (_, index) => (changed && index % 9 === 4 ? `export const ${name}${index} = read('${name}', ${index}) ?? fallback` : `export const ${name}${index} = read('${name}', ${index})`)).join('\n') + '\n'

interface DemoFile { path: string; status?: PullRequestFile['status']; oldPath?: string; before: string | null; after: string | null; picture?: { before?: string; after: string } }
const FILES: DemoFile[] = [
  { path: 'CHANGELOG.md', before: '# Changelog\n\n## Unreleased\n\n- Groups show in every build.\n', after: '# Changelog\n\n## Unreleased\n\n- Swipe right in a thread to open its panels.\n- Groups show in every build.\n' },
  { path: 'docs/media/panels.png', status: 'added', before: null, after: null, picture: { after: 'https://raw.githubusercontent.com/demo/panels.png' } },
  { path: 'src/connection/threadPanels.ts', before: source('panel', 34, false), after: source('panel', 40, true) },
  { path: 'src/ui/hooks/useMotionScale.ts', status: 'added', before: null, after: "import { useMediaQuery } from './useMediaQuery'\n\n/** 0 when the person asked for less motion. */\nexport const useMotionScale = () => (useMediaQuery('(prefers-reduced-motion: reduce)') ? 0 : 1)\n" },
  { path: 'src/ui/hooks/useSwipeOpen.ts', before: SWIPE_BEFORE, after: SWIPE_AFTER },
  { path: 'src/ui/screens/ThreadPanelViews.tsx', status: 'added', before: null, after: source('view', 48, false) },
  { path: 'src/ui/screens/ThreadPanels.tsx', status: 'added', before: null, after: source('page', 62, false) },
  { path: 'src/ui/screens/ThreadScreen.tsx', before: source('screen', 80, false), after: source('screen', 80, true) },
  { path: 'src/ui/screens/ToolsMenu.tsx', status: 'deleted', before: source('menu', 21, false), after: null },
  { path: 'src/ui/state/router.tsx', before: source('route', 30, false), after: source('route', 30, true) },
  { path: 'src/ui/theme/app.css', before: '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 10;\n}\n', after: '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 20;\n  will-change: transform;\n}\n' },
  { path: 'tests/ui/panels.test.tsx', status: 'renamed', oldPath: 'tests/ui/tools.test.tsx', before: source('test', 26, false), after: source('test', 30, true) },
  { path: 'tests/ui/swipeOpen.test.tsx', status: 'added', before: null, after: source('swipe', 44, false) },
]

/** The parts GitHub's own diff would show of a file, with its size. */
function listed({ path, status = 'modified', oldPath, before, after, picture }: DemoFile): PullRequestFile {
  const parts = picture ? [] : diffLines(before ?? '', after ?? '') ?? []
  const lines = parts.flatMap((part) => part.lines)
  return {
    path, status, ...(oldPath ? { oldPath } : {}), binary: picture !== undefined, version: `${path}@1`,
    additions: lines.filter(({ kind }) => kind === '+').length, deletions: lines.filter(({ kind }) => kind === '-').length,
    parts: parts.map((part) => [part.oldStart, part.lines.filter(({ kind }) => kind !== '+').length, part.newStart, part.lines.filter(({ kind }) => kind !== '-').length] as const),
  }
}
const LISTED = FILES.map(listed)

/** The code GitHub quotes over a thread: the diff up to its line. */
function codeAt(path: string, line: number): RemarkCode {
  const file = FILES.find((entry) => entry.path === path)!
  const lines = (diffLines(file.before ?? '', file.after ?? '') ?? []).flatMap((part) => part.lines)
  const end = lines.findIndex(({ newNo }) => newNo === line)
  const shown = lines.slice(Math.max(0, end - 6), end + 1)
  return { lines: shown.map(({ kind, text }) => `${kind}${text}`), oldStart: shown.find(({ oldNo }) => oldNo)?.oldNo ?? 1, newStart: shown.find(({ newNo }) => newNo)?.newNo ?? 1 }
}

const SWIPE = 'src/ui/hooks/useSwipeOpen.ts'
let made = 0
function comment(author: string, minutes: number, body: string, more: Partial<PullRequestComment> = {}): PullRequestComment {
  const id = more.id ?? `c${++made}`
  return {
    author, body, id, authorAssociation: author === AUTHOR ? 'CONTRIBUTOR' : 'MEMBER', bodyTruncated: false, createdAt: ago(minutes), edited: false, url: `${PULL}#issuecomment-${id}`,
    path: null, line: null, startLine: null, side: null, inReplyTo: null, ...more,
  }
}
const onLine = (id: string, author: string, minutes: number, path: string, line: number, body: string, more: Partial<PullRequestComment> = {}) =>
  comment(author, minutes, body, { id, path, line, side: 'RIGHT', code: codeAt(path, line), ...more })

const PULL_COMMENTS = (): PullRequestComment[] => [
  comment('tomas-berg', 2 * DAY, 'Does a swipe that starts on a wide table still scroll the table?'),
  comment(AUTHOR, 2 * DAY - 40, 'It does now, the swipe leaves anything that scrolls sideways alone. Here is a table under the finger:\n\nhttps://github.com/user-attachments/assets/7d1f0a4c-7c2e-4a53-9a43-3f1f0f0a1c11'),
  comment('review-helper[bot]', 2 * DAY - 60, '**Summary**\n\nThree files changed how a swipe is read. Nothing else stood out.'),
  onLine('l1', 'tomas-berg', 26 * HOUR, SWIPE, 14, 'The start can come from a second finger. Read the touch that began the swipe instead?\n\n```suggestion\n      const touch = event.changedTouches[0]\n```'),
  onLine('l2', AUTHOR, 25 * HOUR, SWIPE, 14, 'Good catch, I will take it.', { inReplyTo: 'l1' }),
  onLine('l3', 'priya-nair', 24 * HOUR, 'src/ui/theme/app.css', 4, 'Is 20 still under the sheets?'),
  onLine('l4', AUTHOR, 23 * HOUR, 'src/ui/theme/app.css', 4, 'Yes, sheets are at 40.', { inReplyTo: 'l3' }),
  onLine('l5', 'tomas-berg', 26 * HOUR, 'src/ui/state/router.tsx', 14, 'This falls back without a word. Should it say why?', { line: null }),
  comment('priya-nair', 5 * HOUR, 'Tried it on an older phone. It keeps up, and **Back** goes where I expect.'),
  comment(VIEWER, 3 * HOUR, 'I will merge this once the tests pass.'),
]
const PULL_REVIEWS = (): PullRequestReview[] => [
  { id: 'r1', author: 'tomas-berg', authorAssociation: 'MEMBER', state: 'changes_requested', body: 'The gesture feels right. One thing about the second finger before it goes in.', bodyTruncated: false, submittedAt: ago(26 * HOUR), outdated: false, edited: false, url: `${PULL}#pullrequestreview-1` },
  { id: 'r2', author: 'priya-nair', authorAssociation: 'MEMBER', state: 'approved', body: 'Works well on my phone.', bodyTruncated: false, submittedAt: ago(5 * HOUR), outdated: false, edited: false, url: `${PULL}#pullrequestreview-2` },
]
const thread = (id: string, more: Partial<RemarkThread> = {}): RemarkThread => ({ id: `t-${id}`, reviewId: null, resolved: false, resolvedBy: null, outdated: false, canResolve: true, canReply: true, ...more })

const COMMITS: Array<[string, string, number, PullRequestCommit['checks']]> = [
  ['9c2e51a7f0', 'List the panels of a thread', 3 * DAY, 'passing'], ['41d7be02c8', 'Open them with a swipe right', 3 * DAY - 90, 'passing'], ['e85a30f194', 'Leave sideways scrolling alone', 2 * DAY - 50, 'failing'],
  ['7f19c6d2b3', 'Take the old tools menu out', 25 * HOUR, 'passing'], [HEAD.slice(0, 10), 'Open on a short, fast swipe too', 4 * HOUR, 'failing'],
]
const shaOf = (short: string) => (HEAD.startsWith(short) ? HEAD : short.padEnd(40, '0'))

const check = (name: string, state: PullRequestCheck['state'], minutes = 0): PullRequestCheck => ({
  name, state, workflowName: 'CI', url: `${PULL}/checks`, job: `job-${name}`, run: 'run-1', ...(minutes ? { startedAt: ago(230), completedAt: ago(230 - minutes) } : {}),
})
const CHECKS = [check('unit tests', 'failing', 3), check('android build', 'pending'), check('typecheck', 'passing'), check('lint', 'passing'), check('web build', 'passing'), check('licences', 'passing'), check('ios build', 'skipped')]
/** As a computer counts them: one that was skipped is among the passed. */
const countsOf = (checks: readonly PullRequestCheck[]) => {
  const count = (state: PullRequestCheck['state']) => checks.filter((entry) => entry.state === state).length
  return { passed: count('passing') + count('skipped'), failed: count('failing'), pending: count('pending'), waiting: 0, total: checks.length }
}
/** The two pages with files and commits of their own number; the others have a few. */
const isLong = ({ number }: GitHubTarget) => number === 412 || number === 2931

const BODY = `Swipe right in a thread to open its panels: files, changes, terminal and the pull request, as they sit beside a thread on the computer.

![The panels of a thread](https://user-images.githubusercontent.com/1/panels.gif)

## What changed

- [x] A swipe right opens the list, and **Back** closes it
- [x] Anything that scrolls sideways keeps its own swipe
- [ ] The same swipe in a bot's chat, in #418

| Swipe | Before | After |
| --- | --- | --- |
| Slow, 64 px | nothing | opens |
| Short and fast | nothing | opens |
| On a wide table | opens | scrolls the table |

> [!NOTE]
> With reduced motion the page opens at once.

<details><summary>How it was tested</summary>

On two phones, with and without a keyboard open:

\`\`\`sh
npm test -- tests/ui/swipeOpen.test.tsx
\`\`\`

</details>

Closes #398.`

const pull = (): PullRequestDetail => ({
  identity: { host: HOST, nameWithOwner: REPOSITORY, number: 412 }, number: 412, title: 'Thread panels on the phone', url: PULL, state: 'open', isDraft: false,
  headRefName: 'thread-panels', baseRefName: 'main', headSha: HEAD, headRepository: REPOSITORY, baseRepository: REPOSITORY, isCrossRepository: false,
  checks: 'failing', checkCounts: countsOf(CHECKS), checkRuns: CHECKS, body: BODY, author: AUTHOR, authorAssociation: 'CONTRIBUTOR', reviewDecision: 'changes_requested',
  reviews: PULL_REVIEWS(), reviewRequests: ['jun-park'], assignees: [AUTHOR], labels: [label('feature'), label('phone'), label('needs design')],
  additions: LISTED.reduce((sum, { additions }) => sum + additions, 0), deletions: LISTED.reduce((sum, { deletions }) => sum + deletions, 0), changedFiles: LISTED.length, commitCount: COMMITS.length,
  closingIssues: [{ number: 398, url: `https://${HOST}/${REPOSITORY}/issues/398`, repository: REPOSITORY }], comments: PULL_COMMENTS(), commentsTruncated: false,
  createdAt: ago(3 * DAY), updatedAt: ago(20), mergedAt: null, closedAt: null, mergeState: 'blocked',
  activity: {
    viewer: VIEWER, canWrite: true, behind: 2, waitingRuns: [], photos: {}, bots: ['review-helper'], eventsTruncated: false,
    events: [
      ...COMMITS.map(([sha, title, minutes]) => ({ id: `e-${sha}`, type: 'commit' as const, at: ago(minutes), actor: AUTHOR, sha: shaOf(sha), title })),
      { id: 'e-l1', type: 'label', at: ago(3 * DAY - 100), actor: VIEWER, added: true, name: 'feature', color: 'a2eeef' }, { id: 'e-l2', type: 'label', at: ago(3 * DAY - 100), actor: VIEWER, added: true, name: 'phone', color: '1d76db' },
      { id: 'e-r', type: 'state', at: ago(2 * DAY + 60), actor: AUTHOR, to: 'ready' },
    ].sort((a, b) => a.at.localeCompare(b.at)) as PageActivity['events'],
    threads: { l1: thread('l1', { reviewId: 'r1' }), l3: thread('l3', { resolved: true, resolvedBy: 'priya-nair' }), l5: thread('l5', { reviewId: 'r1', outdated: true }) },
    reactions: { c1: [{ content: 'THUMBS_UP', count: 2, mine: false }], r2: [{ content: 'ROCKET', count: 3, mine: true }, { content: 'HEART', count: 1, mine: false }] },
  },
  imageProxies: { 'https://github.com/user-attachments/assets/7d1f0a4c-7c2e-4a53-9a43-3f1f0f0a1c11': 'https://private-user-images.githubusercontent.com/1/swipe.webm' },
})

/** The pull requests of the demo threads, as their rows list them. */
export function fakeThreadPullRequests(threadId: string): ThreadPullRequest[] | undefined {
  const entry = (number: number, title: string, state: ThreadPullRequest['state'], failed = 0, pending = 0, over: Partial<ThreadPullRequest> = {}): ThreadPullRequest => ({
    number, url: `https://${HOST}/${over.nameWithOwner ?? REPOSITORY}/pull/${number}`, nameWithOwner: REPOSITORY, title, ...(state ? { state } : {}), checkCounts: { passed: 4 - failed - pending, failed, pending, waiting: 0, total: 4 }, ...over,
  })
  switch (threadId) {
    case 't-redesign': return [entry(2931, 'Open pull request links in the Pull request panel', 'merged', 0, 0, { nameWithOwner: 'mousse-agent/mousse' }), entry(409, 'A list of panels over the thread', 'merged'), entry(412, 'Thread panels on the phone', 'open', 1), entry(415, 'Panels: bigger touch targets', 'open', 0, 0, { isDraft: true })]
    case 't-relay': return [entry(2950, 'Wait longer between tries after a dropped link', 'open', 0, 2, { nameWithOwner: 'mousse-agent/mousse' })]
    case 't-voices': return [entry(2938, 'Fetch a voice when it is first picked', 'open', 0, 0, { nameWithOwner: 'mousse-agent/mousse' })]
    case 't-landing': return [entry(87, 'Shorter words on the landing page', 'merged', 0, 0, { nameWithOwner: 'mousse-agent/website' }), entry(88, 'A bolder headline', 'closed', 0, 0, { nameWithOwner: 'mousse-agent/website' })]
    default: return undefined
  }
}

/** Where the demo projects are on GitHub. */
const REPOSITORIES: Record<string, string> = { 'p-client': REPOSITORY, 'p-mousse': 'mousse-agent/mousse', 'p-site': 'mousse-agent/website' }

/** Open ones no demo thread made, newest change first: the project's list has them too. */
const OTHERS: ReadonlyArray<[repository: string, number: number, title: string, author: string, branch: string, minutes: number, isDraft?: boolean]> = [
  [REPOSITORY, 423, 'Keep the reading place when a thread is opened again', 'priya-nair', 'keep-reading-place', 48],
  [REPOSITORY, 421, 'Update the icon set to 1.24', 'update-helper[bot]', 'deps/icon-set-1.24', 3 * HOUR],
  [REPOSITORY, 420, 'A quieter haptic on long press', 'jun-park', 'quiet-haptic', 5 * HOUR],
  [REPOSITORY, 419, 'Try a two-pane layout on tablets and on phones held sideways', 'amara-diallo', 'two-panes', 9 * HOUR, true],
  [REPOSITORY, 417, 'Show when a computer was last seen', 'noah-lindqvist', 'last-seen', DAY],
  [REPOSITORY, 416, 'Read the changelog without a connection', VIEWER, 'offline-changelog', 2 * DAY],
  [REPOSITORY, 411, 'Fewer redraws while a reply streams', 'tomas-berg', 'stream-redraws', 4 * DAY],
  [REPOSITORY, 405, 'Larger text in the message box', 'sofia-ricci', 'box-text-size', 9 * DAY],
  [REPOSITORY, 396, 'Spanish words for the settings pages', 'marek-novak', 'settings-es', 31 * DAY, true],
  ['mousse-agent/mousse', 2957, 'Say why a build was skipped', 'kofi-mensah', 'skipped-builds', 70],
  ['mousse-agent/mousse', 2944, 'Sort the model list by what was used last', 'yuki-tanaka', 'models-by-use', 2 * DAY],
]

/** The page of one that a demo thread lists: short, and written by the viewer. */
function listedPage({ number, url, nameWithOwner, title = '', state = 'open', isDraft, checkCounts }: ThreadPullRequest): PullRequestDetail {
  const counts = checkCounts!
  const checks = ['typecheck', 'test', 'build', 'rules'].map((name, index) => check(name, index < counts.failed ? 'failing' : index < counts.failed + counts.pending ? 'pending' : 'passing'))
  return {
    ...pull(), identity: { host: HOST, nameWithOwner, number }, number, title, url, state, isDraft: isDraft === true, body: `${title}, and nothing else.`, headRefName: `change-${number}`, headRepository: nameWithOwner, baseRepository: nameWithOwner,
    checks: counts.failed ? 'failing' : counts.pending ? 'pending' : 'passing', checkCounts: countsOf(checks), checkRuns: checks, author: VIEWER, reviewDecision: null, reviews: [], reviewRequests: [], assignees: [], labels: [], comments: [], closingIssues: [],
    additions: 31, deletions: 3, changedFiles: 3, commitCount: 1, createdAt: ago(2 * DAY), updatedAt: ago(DAY), ...(state === 'merged' ? { mergedAt: ago(DAY) } : {}), ...(state === 'open' ? {} : { mergeState: 'unknown' as const }),
    activity: { viewer: VIEWER, canWrite: true, behind: 0, waitingRuns: [], photos: {}, bots: [], events: [], eventsTruncated: false, threads: {}, reactions: {} },
  }
}

/** A pull request of another repository that a message of the demo thread links (fakeConnection.ts). */
const linked = (): PullRequestDetail => {
  const url = `https://${HOST}/mousse-agent/mousse/pull/2931`
  const checks = [check('typecheck', 'passing'), check('test', 'passing')]
  return {
    ...pull(), identity: { host: HOST, nameWithOwner: 'mousse-agent/mousse', number: 2931 }, number: 2931, title: 'Open pull request links in the Pull request panel', url, state: 'merged',
    headRefName: 'pr-links-in-panel', headRepository: 'mousse-agent/mousse', baseRepository: 'mousse-agent/mousse', checks: 'passing', checkCounts: countsOf(checks), checkRuns: checks,
    body: 'A GitHub pull request link in a thread opens in the Pull request panel instead of the browser.', reviewDecision: 'approved', reviewRequests: [], labels: [label('feature')], comments: [], closingIssues: [],
    reviews: [{ id: 'r3', author: 'priya-nair', authorAssociation: 'MEMBER', state: 'approved', body: 'Works on a thread of another computer too.', bodyTruncated: false, submittedAt: ago(9 * DAY), outdated: false, edited: false, url: `${url}#r3` }],
    createdAt: ago(10 * DAY), mergedAt: ago(9 * DAY), mergeState: 'unknown',
    activity: { viewer: VIEWER, canWrite: true, behind: null, waitingRuns: [], photos: {}, bots: [], events: [{ id: 'm1', type: 'state', at: ago(9 * DAY - 5), actor: VIEWER, to: 'merged' }], eventsTruncated: false, threads: {}, reactions: {} },
  }
}

const issue = (): IssueDetail => {
  const url = `https://${HOST}/${REPOSITORY}/issues/398`
  return {
    identity: { host: HOST, nameWithOwner: REPOSITORY, number: 398 }, number: 398, title: 'Reach a thread’s files and terminal without leaving it', url, state: 'open', stateReason: null, author: 'ines-moreau',
    labels: [label('feature'), label('phone')], assignees: [AUTHOR], milestone: 'Phone 0.9', body: 'On the computer they sit beside the thread. On the phone I go back, find the project and lose my place.\n\nA swipe would do.',
    comments: [comment(VIEWER, 6 * DAY, 'Agreed. A list of panels over the thread, so Back returns to where you were.', { url: `${url}#c1` })], pullRequests: [{ number: 412, url: PULL, repository: REPOSITORY }],
    createdAt: ago(8 * DAY), updatedAt: ago(3 * DAY), closedAt: null,
    activity: { viewer: VIEWER, canWrite: true, behind: null, waitingRuns: [], photos: {}, bots: [], events: [{ id: 'i1', type: 'label', at: ago(7 * DAY), actor: VIEWER, added: true, name: 'phone', color: '1d76db' }], eventsTruncated: false, threads: {}, reactions: {} },
  }
}

const LOG = [
  '> mousse-client@0.8.0 test', '> vitest run', '', ' ✓ tests/ui/router.test.tsx (14 tests) 212ms', ' ✓ tests/ui/panels.test.tsx (22 tests) 1840ms', ' ❯ tests/ui/swipeOpen.test.tsx (9 tests | 1 failed) 640ms',
  '   × opens on a short, fast swipe', '     → expected "onOpen" to be called 1 times, but got 0 times', '', ' FAIL  tests/ui/swipeOpen.test.tsx > opens on a short, fast swipe', 'AssertionError: expected "onOpen" to be called 1 times, but got 0 times',
  ' ❯ tests/ui/swipeOpen.test.tsx:88:20', '', ' Test Files  1 failed | 211 passed (212)', '      Tests  1 failed | 2318 passed (2319)',
]

/** A switch of the demo's address (demoRoutes.ts); off in tests. */
const demoFlag = (name: string) => typeof location !== 'undefined' && new URLSearchParams(location.search).has(name)

/** `?prFails=…`: why this computer can't read GitHub, in its words. */
function demoProblem(): { reason: 'unauthenticated' | 'gh-missing' | 'not-github' | 'rate-limited' | 'error'; message: string; resetAt?: string } | undefined {
  switch (typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('prFails')) {
    case 'signedOut': return { reason: 'unauthenticated', message: 'GitHub CLI is not signed in.' }
    case 'noCli': return { reason: 'gh-missing', message: 'GitHub CLI is not installed.' }
    case 'noRepository': return { reason: 'error', message: 'fatal: not a git repository (or any of the parent directories): .git' }
    case 'limit': return { reason: 'rate-limited', message: 'GitHub’s request limit is used up.', resetAt: ago(-25) }
    case 'noAnswer': return { reason: 'error', message: 'GitHub did not answer in time.' }
    default: return undefined
  }
}

/** `?prReady`: everything passed and nothing is asked. */
function ready(page: PullRequestDetail): PullRequestDetail {
  const checkRuns = CHECKS.map((entry) => (entry.state === 'skipped' ? entry : check(entry.name, 'passing')))
  return { ...page, checkRuns, checks: 'passing', checkCounts: countsOf(checkRuns), mergeState: 'clean', reviewDecision: 'approved', reviewRequests: [], reviews: page.reviews.slice(1), comments: page.comments.filter(({ path }) => path === null), activity: { ...page.activity!, behind: 0 } }
}

/** `?prBig`: far more of everything than fits a phone. */
function big(page: PullRequestDetail): PullRequestDetail {
  const checkRuns = [...Array.from({ length: 14 }, (_, index) => check(`shard ${index + 1} of 48`, 'failing', index + 1)), ...Array.from({ length: 34 }, (_, index) => check(`shard ${index + 15} of 48`, 'passing'))]
  const talk = Array.from({ length: 120 }, (_, index) => comment(PEOPLE[index % PEOPLE.length]!, 3 * DAY - index * 30, `Note ${index + 1}. ${'It keeps up on this phone too. '.repeat((index % 5) + 1)}`))
  return { ...page, checkRuns, checkCounts: countsOf(checkRuns), labels: LABELS, assignees: PEOPLE, reviewRequests: PEOPLE.slice(4), comments: [...talk, ...page.comments], changedFiles: LISTED.length * 24 }
}

export class FakeGitHub implements GitHubApi {
  /** Every call, for tests. */
  readonly calls: Array<{ method: string; threadId: string; change?: PullRequestChange }> = []
  private readonly pages: GitHubPage[] = [demoFlag('prReady') ? ready(pull()) : demoFlag('prBig') ? big(pull()) : pull(), linked(), issue()]
  /** The other ones the threads' rows list, by their thread. */
  private readonly listed = new Map(['t-redesign', 't-relay', 't-voices', 't-landing'].map((id) => [id, fakeThreadPullRequests(id)!.filter(({ number }) => number !== 412 && number !== 2931).map(listedPage)]))
  private sent = 0
  /** The pull requests the other threads opened (fakeThreadGit.ts). */
  private readonly opened = new Map<string, PullRequestDetail>()
  /** The open ones no thread made. */
  private readonly others: PullRequestDetail[] = OTHERS.map(([nameWithOwner, number, title, author, headRefName, minutes, isDraft]) => ({
    ...listedPage({ number, url: `https://${HOST}/${nameWithOwner}/pull/${number}`, nameWithOwner, title, state: 'open', ...(isDraft ? { isDraft } : {}), checkCounts: { passed: 4, failed: 0, pending: 0, waiting: 0, total: 4 } }),
    author, headRefName, updatedAt: ago(minutes),
  }))
  /** What each thread is linked to and how it is watched: one a thread made is linked from the start. */
  private readonly watches = new Map<string, { number?: number; mode: PullRequestWatchMode; nextAt: number }>([['t-redesign', 412], ['t-relay', 2950], ['t-voices', 2938]].map(([id, number]) => [id as string, { number: number as number, mode: 'off', nextAt: 0 }]))
  private readonly watchers = new Set<{ threadId: string; listener: (news: boolean) => void }>()
  /** Writes the line of a watch that tells the thread (fakeConnection.ts). */
  tell?: (threadId: string, line: string) => void

  constructor(private readonly latencyMs = 0) {}

  /** One that a thread opens: its checks start to run. */
  open(threadId: string, branch: string, { title, body }: { title: string; body: string }): PullRequestDetail {
    const number = 424 + this.opened.size
    const checks = [check('typecheck', 'pending'), check('test', 'pending')]
    const url = `https://${HOST}/${REPOSITORY}/pull/${number}`
    const page: PullRequestDetail = {
      ...pull(), identity: { host: HOST, nameWithOwner: REPOSITORY, number }, number, title, url, body, headRefName: branch, checks: 'pending', checkCounts: countsOf(checks), checkRuns: checks, author: VIEWER,
      reviewDecision: null, reviews: [], reviewRequests: [], assignees: [], labels: [], comments: [], closingIssues: [], additions: 31, deletions: 3, changedFiles: 3, commitCount: 1, createdAt: ago(0), updatedAt: ago(0),
      activity: { viewer: VIEWER, canWrite: true, behind: 0, waitingRuns: [], photos: {}, bots: [], events: [], eventsTruncated: false, threads: {}, reactions: {} },
    }
    this.opened.set(threadId, page)
    return page
  }

  private ofThread(threadId: string): PullRequestDetail | undefined {
    return threadId === 't-redesign' ? this.pages[0] as PullRequestDetail : this.opened.get(threadId)
  }

  private async answer<T>(method: string, threadId: string, value: () => T, change?: PullRequestChange): Promise<T> {
    this.calls.push({ method, threadId, ...(change ? { change } : {}) })
    await new Promise((resolve) => setTimeout(resolve, this.latencyMs))
    return value()
  }

  /** As the thread's computer: only what the thread links, or its own repository has. */
  private page(threadId: string, { host, nameWithOwner, number }: GitHubTarget): GitHubPage {
    const pages = [...(threadId === 't-redesign' ? this.pages : [...this.opened].flatMap(([thread, page]) => (thread === threadId ? [page] : []))), ...(this.listed.get(threadId) ?? []), ...this.others]
    const page = host === HOST ? pages.find((entry) => entry.number === number && entry.identity.nameWithOwner === nameWithOwner.toLowerCase()) : undefined
    if (!page) throw new NetError('pull_request_not_linked', 'No message of that thread links this pull request.')
    return page
  }

  private put(threadId: string, page: GitHubPage, next: GitHubPage): void {
    for (const pages of [this.pages, this.listed.get(threadId) ?? [], this.others] as GitHubPage[][]) if (pages.includes(page)) pages[pages.indexOf(page)] = next
    if (this.opened.get(threadId) === page) this.opened.set(threadId, next as PullRequestDetail)
  }

  find(threadId: string): Promise<GitPullRequestLookup> {
    return this.answer('find', threadId, () => {
      const problem = demoProblem()
      if (problem) return { state: 'unavailable', ...problem }
      const pullRequest = this.ofThread(threadId)
      return pullRequest ? { state: 'found', pullRequest } : { state: 'none', isDefaultBranch: false }
    })
  }

  own(threadId: string): Promise<PullRequestDetail> {
    return this.answer('own', threadId, () => this.ofThread(threadId) ?? this.pages[0] as PullRequestDetail)
  }

  read(threadId: string, target: GitHubTarget): Promise<GitHubPage> {
    return this.answer('read', threadId, () => this.page(threadId, target))
  }

  choices(threadId: string, _target: GitHubTarget, what: PullRequestChoiceKind): Promise<PullRequestChoices> {
    return this.answer('choices', threadId, () => ({ labels: what === 'labels' ? LABELS : [], people: what === 'people' ? PEOPLE : [], photos: {}, truncated: false, canChange: true }))
  }

  change(threadId: string, target: GitHubTarget, change: PullRequestChange): Promise<PullRequestChanged> {
    return this.answer('change', threadId, () => {
      const page = this.page(threadId, target)
      const id = `s${++this.sent}`
      const at = change.type === 'reply' ? page.comments.find((entry) => entry.id === change.to) : undefined
      const added = change.type === 'comment' ? comment(VIEWER, 0, change.body, { id }) : change.type === 'reply' && at ? comment(VIEWER, 0, change.body, { id, path: at.path, line: at.line, side: at.side, inReplyTo: at.id }) : undefined
      const text = change.type === 'text' ? { ...(change.title ? { title: change.title.to } : {}), ...(change.body ? { body: change.body.to } : {}) } : {}
      const changed: PullRequestChanged = { ...text, ...(added ? { added } : {}) }
      let next = withPullRequestAnswer(page, change, changed)
      if (change.type === 'labels') next = { ...next, labels: next.labels.map((entry) => label(entry.name)) }
      if (change.type === 'review' && !isIssue(next)) {
        const comments = change.comments.map((entry, index) => comment(VIEWER, 0, entry.body, { id: `${id}-${index}`, path: entry.path, line: entry.line, startLine: entry.startLine ?? null, side: entry.side, code: codeAt(entry.path, entry.line) }))
        const state = change.verdict === 'approve' ? 'approved' : change.verdict === 'request_changes' ? 'changes_requested' : 'commented'
        next = {
          ...next, comments: [...next.comments, ...comments],
          reviews: [...next.reviews, { id, author: VIEWER, authorAssociation: 'MEMBER', state, body: change.body, bodyTruncated: false, submittedAt: ago(0), outdated: false, edited: false, url: next.url }],
          activity: { ...next.activity!, threads: { ...next.activity!.threads, ...Object.fromEntries(comments.map((entry) => [entry.id, thread(entry.id, { reviewId: id })])) } },
        }
      }
      this.put(threadId, page, next)
      return changed
    }, change)
  }

  /** `?prOlder`: a computer from before the list and the watch. */
  async listsOpen(): Promise<boolean> {
    return !demoFlag('prOlder')
  }

  openPullRequests(projectId: string): Promise<OpenPullRequest[]> {
    return this.answer('openPullRequests', projectId, () => {
      const problem = demoProblem()
      if (problem) throw new NetError('pull_request_unavailable', problem.message, { details: { ...problem } })
      const all = [...this.pages, ...[...this.listed.values()].flat(), ...this.opened.values(), ...this.others]
      // As the computer: without how the checks stand.
      return openPullRequestsOf(all.flatMap((page) => (!isIssue(page) && page.state === 'open' && page.identity.nameWithOwner === REPOSITORIES[projectId]
        ? [{ number: page.number, title: page.title, url: page.url, isDraft: page.isDraft, author: page.author, headRefName: page.headRefName, updatedAt: page.updatedAt }] : [])).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    })
  }

  private watchOf(threadId: string, { number }: GitHubTarget): PullRequestWatch {
    const watch = this.watches.get(threadId)
    const on = watch !== undefined && watch.mode !== 'off'
    if (watch?.number !== number) return { mode: 'off', state: 'off', linked: false, ...(on ? { other: watch.number } : {}) }
    if (on && watch.nextAt <= Date.now()) watch.nextAt = Date.now() + 60_000
    return { mode: watch.mode, state: on ? 'watching' : 'off', linked: true, ...(on ? { nextCheckAt: new Date(watch.nextAt).toISOString() } : {}) }
  }

  watch(threadId: string, target: GitHubTarget): Promise<PullRequestWatch | undefined> {
    return this.answer('watch', threadId, () => (demoFlag('prOlder') ? undefined : this.watchOf(threadId, target)))
  }

  setWatch(threadId: string, target: GitHubTarget, mode: PullRequestWatchMode): Promise<PullRequestWatch> {
    return this.answer('setWatch', threadId, () => {
      this.watches.set(threadId, { number: target.number, mode, nextAt: Date.now() + 40_000 })
      // A person is not there to comment, so one does a little later. Tests have no time to pass.
      if (mode === 'notify' && this.latencyMs > 0) setTimeout(() => this.remark(threadId, target), 8_000)
      return this.watchOf(threadId, target)
    })
  }

  /** Someone comments on a pull request the thread watches. */
  private remark(threadId: string, target: GitHubTarget): void {
    const watch = this.watches.get(threadId)
    if (watch?.mode !== 'notify' || watch.number !== target.number) return
    const page = this.page(threadId, target)
    this.put(threadId, page, { ...page, comments: [...page.comments, comment('priya-nair', 0, 'Tried it on a small phone too, and it feels right.', { id: `s${++this.sent}` })] })
    this.tell?.(threadId, `Pull request #${target.number}: priya-nair commented`)
    for (const entry of [...this.watchers]) if (entry.threadId === threadId) entry.listener(true)
  }

  onWatch(threadId: string, listener: (news: boolean) => void): () => void {
    const entry = { threadId, listener }
    this.watchers.add(entry)
    return () => { this.watchers.delete(entry) }
  }

  mergeMethod(threadId: string, target: GitHubTarget): Promise<PullRequestMergeMethod | undefined> {
    return this.answer('mergeMethod', threadId, () => (target.nameWithOwner === REPOSITORY ? 'squash' : undefined))
  }

  merge(threadId: string, target: GitHubTarget): Promise<void> {
    return this.answer('merge', threadId, () => {
      const page = this.page(threadId, target)
      this.put(threadId, page, { ...(page as PullRequestDetail), state: 'merged', mergedAt: ago(0) })
    })
  }

  checkLog(threadId: string): Promise<PullRequestCheckLog> {
    return this.answer('checkLog', threadId, () => ({ step: 'Run npm test', lines: LOG, truncated: true, none: null }))
  }

  files(threadId: string, target: GitHubTarget, { commit }: { commit?: string } = {}): Promise<PullRequestFiles> {
    return this.answer('files', threadId, () => ({ headSha: HEAD, files: commit ? LISTED.slice(3, 6) : !isLong(target) ? LISTED.slice(0, 3) : demoFlag('prBig') ? Array.from({ length: 24 }, (_, copy) => LISTED.map((file) => ({ ...file, path: `packages/part-${copy + 1}/${file.path}` }))).flat() : LISTED, truncated: false }))
  }

  file(threadId: string, _target: GitHubTarget, { path }: { path: string }): Promise<PullRequestFileContent> {
    return this.answer('file', threadId, () => {
      const found = FILES.find((entry) => path.endsWith(entry.path))
      if (!found) throw new NetError('not_found', 'This file is gone.')
      const side = (text: string | null) => (text === null ? null : { content: text, size: text.length })
      if (found.picture) return { original: null, modified: { binary: true, size: 48_000 }, images: { original: null, modified: found.picture.after } }
      return { original: side(found.before), modified: side(found.after) }
    })
  }

  commits(threadId: string, target?: GitHubTarget): Promise<PullRequestCommits> {
    const own = !target || isLong(target) ? COMMITS : COMMITS.slice(0, 1)
    return this.answer('commits', threadId, () => ({
      commits: own.map(([sha, title, minutes, checks]) => ({ sha: shaOf(sha), title, body: title.startsWith('Leave') ? 'A wide table or a code block keeps its own swipe.' : '', author: AUTHOR, committedAt: ago(minutes), checks })).reverse(), total: own.length, before: null,
    }))
  }
}
