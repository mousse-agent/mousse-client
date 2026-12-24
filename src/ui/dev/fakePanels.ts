// A thread's Changes, Pull request and Browser panels for the fake connection: the dev preview and UI tests show them
// without a desktop.
import { NetError } from '../../net/errors'
import type { BrowserAck, BrowserInput, BrowserSent } from '../../connection/browserInput'
import type { HoldRequest } from '../../connection/browserControl'
import type { BrowserAnswer, BrowserNeed, BrowserSource, BrowserState, BrowserTab, BrowserTabRequest, BrowserWatch, LiveBrowser } from '../../connection/browserView'
import type { ChangedFile, ChangedFiles, ChangedFileSides, DiffStats, PanelOffer, PullRequestDetail, PullRequestIdentity, PullRequestLookup, ReviewScopeKind, ThreadPanelsApi } from '../../connection/threadPanels'

const FILES: Array<ChangedFile & { before: string | null; after: string | null }> = [
  {
    path: 'src/ui/screens/ThreadPanels.tsx', status: 'added', additions: 3, deletions: 0, binary: false,
    before: null,
    after: "export function ThreadPanelPage() {\n  return null\n}\n",
  },
  {
    path: 'src/ui/theme/app.css', status: 'modified', additions: 1, deletions: 1, binary: false,
    before: '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 10;\n}\n',
    after: '.m-page-layer {\n  position: absolute;\n  inset: 0;\n  z-index: 20;\n}\n',
  },
]

const PULL_REQUEST: PullRequestDetail = {
  number: 412,
  title: 'Thread panels on the phone',
  url: 'https://github.com/mousse-agent/mousse-client/pull/412',
  state: 'open',
  isDraft: false,
  headRefName: 'mousse/thread-panels',
  baseRefName: 'main',
  checks: 'pending',
  checkCounts: { passed: 2, failed: 0, pending: 1, waiting: 0, total: 3 },
  body: 'Swipe right in a thread to open its panels.',
  author: 'animatrix',
  reviewDecision: 'review_required',
  reviews: [{ id: 'r1', author: 'reviewer', state: 'commented', body: 'Looks good so far.', submittedAt: '2026-12-08T09:00:00Z', url: 'https://github.com/mousse-agent/mousse-client/pull/412#r1' }],
  comments: [{ id: 'c1', author: 'reviewer', body: 'Could this list be 48px rows?', createdAt: '2026-12-08T09:01:00Z', url: 'https://github.com/mousse-agent/mousse-client/pull/412#c1', path: 'src/ui/theme/app.css', line: 12 }],
  checkRuns: [
    { name: 'typecheck', state: 'passing', url: null },
    { name: 'test', state: 'passing', url: null },
    { name: 'android', state: 'pending', url: null },
  ],
}

const BROWSER: BrowserState = {
  open: true,
  holder: 'bot',
  canUse: true,
  tab: { url: 'http://localhost:5173/', title: 'Mousse', pageKey: 'tab-1.1' },
  tabId: 'tab-1',
  tabs: [{ id: 'tab-1', url: 'http://localhost:5173/', title: 'Mousse' }, { id: 'tab-2', url: 'https://developer.android.com/', title: 'Android Developers' }],
  tabOperations: ['show', 'new', 'close'],
  loading: false,
  hostAsks: [],
}

/** A drawn page for the live view's picture: a title bar and a few lines of text. */
const PAGE_TEXT = [
  'Mousse runs your agents on your own computers.',
  'Start a thread on the computer, then follow it from your phone: read its messages, answer its questions and watch the page its browser shows.',
  'The page is laid out for the screen that watches it, so its text stays readable without zooming in.',
]

/** The fixture's two fields, in page pixels for a page of `width` × `height`: a name and a password. */
export function fixtureFields(width: number, height: number): Record<'name' | 'password', { x: number; y: number; width: number; height: number }> {
  return {
    name: { x: 16, y: height - 250, width: width - 32, height: 40 },
    password: { x: 16, y: height - 170, width: width - 32, height: 40 },
  }
}

/** What the fixture's fields show: the name typed (and the word being composed), and only how long the password is. */
export interface FixtureFields {
  name: string
  composing: string
  passwordLength: number
  focused?: 'name' | 'password'
}

/** The demo page laid out at `page` (CSS px), drawn at its scale: wrapped text, as a real page reflows at that width. */
export function pagePicture(page: { width: number; height: number; scale: number } = { width: 1280, height: 800, scale: 1 }, printed: { click?: { x: number; y: number } } = {}, clock?: string, fields?: FixtureFields, header: { title: string; color: string } = { title: 'Mousse', color: '#2b2622' }): { bytes: Uint8Array; width: number; height: number } {
  const { width, height } = page
  const margin = 16
  const lines: Array<{ text: string; size: number; bold?: boolean }> = []
  PAGE_TEXT.forEach((paragraph, index) => {
    const size = index === 0 ? 24 : 16
    const perLine = Math.max(8, Math.floor((width - margin * 2) / (size * 0.52)))
    let line = ''
    for (const word of paragraph.split(' ')) {
      if (line && (line + ' ' + word).length > perLine) {
        lines.push({ text: line, size, bold: index === 0 })
        line = word
      } else line = line ? `${line} ${word}` : word
    }
    if (line) lines.push({ text: line, size, bold: index === 0 })
    lines.push({ text: '', size: 10 })
  })
  let y = 56 + 32
  const body = lines.map((line) => {
    y += line.size * 1.45
    return line.text ? `<text x="${margin}" y="${y}" font-family="sans-serif" font-size="${line.size}"${line.bold ? ' font-weight="bold"' : ''} fill="#2b2622">${line.text}</text>` : ''
  }).join('')
  const pixels = { width: Math.round(width * page.scale), height: Math.round(height * page.scale) }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels.width}" height="${pixels.height}" viewBox="0 0 ${width} ${height}">`
    + `<rect width="${width}" height="${height}" fill="#f6f4f1"/><rect width="${width}" height="56" fill="${header.color}"/>`
    + `<text x="${margin}" y="37" font-family="sans-serif" font-size="22" fill="#f6f4f1">${xmlText(header.title)}</text>${body}${fields ? fieldMarks(fields, width, height) : ''}${printedMarks(printed, width, height)}${clock ? `<text x="${margin}" y="${y + 64}" font-family="monospace" font-size="40" font-weight="bold" fill="#c2410c">${clock}</text>` : ''}</svg>`
  return { bytes: new TextEncoder().encode(svg), ...pixels }
}

/** Text put into the fixture's SVG as it was typed: `&`, `<` and `>` escaped, never dropped. */
export const xmlText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The fixture's fields drawn on the page; the password only as dots. */
function fieldMarks(fields: FixtureFields, width: number, height: number): string {
  const at = fixtureFields(width, height)
  const clean = xmlText
  const box = (name: 'name' | 'password', label: string, shown: string) => {
    const r = at[name]
    const focused = fields.focused === name
    return `<text x="${r.x}" y="${r.y - 6}" font-family="sans-serif" font-size="13" fill="#6b625b">${label}</text>`
      + `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="6" fill="#fff" stroke="${focused ? '#8a66b6' : '#c9c2bb'}" stroke-width="${focused ? 2 : 1}"/>`
      + `<text x="${r.x + 10}" y="${r.y + 26}" font-family="sans-serif" font-size="18" fill="#2b2622">${shown}</text>`
  }
  const composing = fields.composing ? `<tspan text-decoration="underline">${clean(fields.composing)}</tspan>` : ''
  return box('name', 'Name', `${clean(fields.name)}${composing}`) + box('password', 'Password', '•'.repeat(fields.passwordLength))
}

/** The fixture's own words on the page: a cross at the last click and its page point. */
function printedMarks(printed: { click?: { x: number; y: number } }, width: number, height: number): string {
  let out = ''
  const at = height - 40
  if (printed.click) {
    const { x, y } = printed.click
    out += `<path d="M${x - 10} ${y}H${x + 10}M${x} ${y - 10}V${y + 10}" stroke="#c2410c" stroke-width="2"/>`
    out += `<text x="16" y="${at}" font-family="monospace" font-size="16" fill="#c2410c">Last click: ${x.toFixed(1)}, ${y.toFixed(1)}</text>`
  }
  return width > 0 ? out : ''
}

/** A pull request of another repository that a message of the demo thread links (fakeConnection.ts). */
export const LINKED_PULL_REQUEST: PullRequestDetail = {
  number: 2931,
  title: 'Open pull request links in the Pull request panel',
  url: 'https://github.com/mousse-agent/mousse/pull/2931',
  state: 'merged',
  isDraft: false,
  headRefName: 'fix/pr-links-in-panel',
  baseRefName: 'main',
  checks: 'passing',
  checkCounts: { passed: 2, failed: 0, pending: 0, waiting: 0, total: 2 },
  body: 'A GitHub pull request link in a thread opens in the Pull request panel instead of the browser.',
  author: 'animatrix',
  reviewDecision: 'approved',
  reviews: [{ id: 'r2', author: 'reviewer', state: 'approved', body: 'Works on a thread of another computer too.', submittedAt: '2026-12-08T10:00:00Z', url: 'https://github.com/mousse-agent/mousse/pull/2931#r2' }],
  comments: [],
  checkRuns: [
    { name: 'typecheck', state: 'passing', url: null },
    { name: 'test', state: 'passing', url: null },
  ],
}

/** A dev flag of the demo's address (`?heldElsewhere`); off in tests. */
function demoFlag(name: string): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).has(name)
}

/** A dev number of the demo's address (`?browserDrop=8000`); 0 when absent, and in tests. */
function demoNumber(name: string): number {
  return typeof location !== 'undefined' ? Number(new URLSearchParams(location.search).get(name)) || 0 : 0
}

/** The header colour of each demo tab's page, so their pictures tell apart. */
const DEMO_TAB_COLORS = ['#2b2622', '#1f4e79', '#5b3a6e', '#2f5d3a', '#7a3b1d']

export class FakeThreadPanels implements ThreadPanelsApi, BrowserSource {
  /** One fake browser, for its threads (and, in `FakeBots`, its bots). */
  readonly browsers: BrowserSource = this
  /** Every call, for tests. */
  readonly calls: Array<{ method: string; threadId: string }> = []
  /** The live watches open now, and the size each asks for, for tests. */
  readonly watches = new Set<{ threadId: string; need: BrowserNeed }>()

  /** Another view holds the browser: a take without `force` is refused `held_elsewhere` (`?heldElsewhere` in the demo). */
  heldElsewhere = demoFlag('heldElsewhere')
  /** The agent asks for a person (`?browserAsks` in the demo). */
  browserAsks = demoFlag('browserAsks') ? 'Sign in to GitHub so I can open the pull request.' : undefined
  /** The computer lets this phone use the page; `?browserViewOnly` in the demo: watch only. */
  canUse = !demoFlag('browserViewOnly')
  /** What the fixture page prints: the last click's page point. */
  private printed: { click?: { x: number; y: number } } = {}
  /** The demo's tabs, and the one this view shows. */
  private demoTabs: BrowserTab[] = BROWSER.tabs.map((tab) => ({ ...tab }))
  private demoShown = 'tab-1'
  private demoTabCount = BROWSER.tabs.length
  /** `?browserDrop=8000`: a few seconds after it opens, each watch's stream is lost for that long, then comes back. */
  private readonly dropMs = demoNumber('browserDrop')
  /** The fixture's fields; the password is kept only as its length, never as text. */
  private fields: FixtureFields = { name: '', composing: '', passwordLength: 0 }
  private focusGeneration = 1
  /** The page size the fixture was last drawn at, to find which field a click hit. */
  private drawnAt = { width: 1280, height: 800 }

  private focusReport(): { kind: 'text' | 'password' | 'none'; generation: number } {
    return { kind: this.fields.focused === 'name' ? 'text' : this.fields.focused === 'password' ? 'password' : 'none', generation: this.focusGeneration }
  }
  /** Each live watch's "send the page again" (an input changed what it shows). */
  private readonly repaints = new Set<() => void>()
  /** Every hold request and sent batch, for tests. */
  readonly holds: HoldRequest[] = []
  readonly sent: BrowserSent[][] = []
  private holdCount = 0
  private held?: BrowserAnswer['hold']

  constructor(private readonly latencyMs = 0) {}

  /** The view's tab changes, and the answer is the view after it. */
  async tabBrowser(_threadId: string, _viewId: string, request: BrowserTabRequest): Promise<BrowserAnswer> {
    await this.wait()
    if (request.op === 'show' && this.demoTabs.some((tab) => tab.id === request.tabId)) this.showDemoTab(request.tabId)
    else if (request.op === 'new') {
      const id = `tab-${++this.demoTabCount}`
      this.demoTabs = [...this.demoTabs, { id, url: request.url ?? 'about:blank', title: 'New tab' }]
      this.showDemoTab(id)
    } else if (request.op === 'close') {
      const at = this.demoTabs.findIndex((tab) => tab.id === request.tabId)
      if (at >= 0 && this.demoTabs.length > 1) {
        this.demoTabs = this.demoTabs.filter((tab) => tab.id !== request.tabId)
        if (this.demoShown === request.tabId) this.showDemoTab(this.demoTabs[Math.max(0, at - 1)]!.id)
      }
    }
    for (const repaint of this.repaints) repaint()
    return { state: this.demoState() }
  }

  private showDemoTab(id: string): void {
    this.demoShown = id
    this.visited = []
    this.at = 0
    this.printed = {}
  }

  /** The state a watch says now. */
  private demoState(focus?: BrowserState['focus']): BrowserState {
    const tab = this.visited[this.at] ?? this.shownTab()
    const ask = { tabId: this.demoShown, requestId: 'ask-1' }
    return {
      ...BROWSER,
      holder: this.held ? 'this-view' : 'bot',
      canUse: this.canUse,
      tabs: this.demoTabs.map((entry) => ({ ...entry })),
      tabId: this.demoShown,
      tab: { ...tab, pageKey: `${this.demoShown}.${this.loads + 1}` },
      loading: this.pageLoading,
      ...(this.browserAsks ? { ask, hostAsks: [{ ...ask, reason: this.browserAsks }] } : {}),
      ...(focus ? { focus } : {}),
    }
  }

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  async offer(_kind: 'changes' | 'pullRequest' | 'browser', _threadId: string): Promise<PanelOffer> {
    await this.wait()
    return true
  }

  async changedFiles(threadId: string, scope: ReviewScopeKind): Promise<ChangedFiles> {
    this.calls.push({ method: 'changedFiles', threadId })
    await this.wait()
    const files = scope === 'thread' ? FILES : FILES.slice(1)
    return { files: files.map(({ before: _before, after: _after, ...file }) => file), truncated: false }
  }

  async changedFile(threadId: string, _scope: ReviewScopeKind, file: Pick<ChangedFile, 'path'>): Promise<ChangedFileSides> {
    this.calls.push({ method: 'changedFile', threadId })
    await this.wait()
    const found = FILES.find((entry) => entry.path === file.path)
    if (!found) throw new NetError('not_found', 'This file is gone.')
    return { original: found.before === null ? null : { content: found.before }, modified: found.after === null ? null : { content: found.after } }
  }

  async pullRequest(threadId: string): Promise<PullRequestLookup> {
    this.calls.push({ method: 'pullRequest', threadId })
    await this.wait()
    if (threadId !== 't-redesign') return { state: 'none' }
    const { body: _body, author: _author, reviewDecision: _decision, reviews: _reviews, comments: _comments, checkRuns: _runs, ...info } = PULL_REQUEST
    return { state: 'found', pullRequest: info }
  }

  async pullRequestDetail(threadId: string): Promise<PullRequestDetail> {
    this.calls.push({ method: 'pullRequestDetail', threadId })
    await this.wait()
    return PULL_REQUEST
  }

  /** As the thread's computer: only a pull request a message of the thread links. */
  async viewPullRequest(threadId: string, pullRequest: PullRequestIdentity): Promise<PullRequestDetail> {
    this.calls.push({ method: 'viewPullRequest', threadId })
    await this.wait()
    const linked = threadId === 't-redesign' && pullRequest.host === 'github.com' && pullRequest.nameWithOwner.toLowerCase() === 'mousse-agent/mousse' && pullRequest.number === LINKED_PULL_REQUEST.number
    if (!linked) throw new NetError('pull_request_not_linked', 'No message of that thread links this pull request.')
    return LINKED_PULL_REQUEST
  }

  async diffStats(): Promise<DiffStats | undefined> {
    await this.wait()
    return { additions: 4, deletions: 1, filesChanged: 2 }
  }

  async browser(threadId: string): Promise<BrowserState> {
    this.calls.push({ method: 'browser', threadId })
    await this.wait()
    return this.demoState()
  }

  watchBrowser(threadId: string, need: BrowserNeed, listener: (live: LiveBrowser) => void): BrowserWatch {
    this.calls.push({ method: 'watchBrowser', threadId })
    const watch = { threadId, need }
    this.watches.add(watch)
    let stopped = false
    let id = 0
    // As the computer does: the page laid out at the size the full screen asks, else at the default 1280x800.
    const send = () => {
      const page = watch.need.page ?? { width: 1280, height: 800, scale: 1 }
      this.drawnAt = { width: page.width, height: page.height }
      const state = this.demoState(this.focusReport())
      const shownAt = Math.max(0, this.demoTabs.findIndex((tab) => tab.id === this.demoShown))
      const picture = pagePicture(page, this.printed, clock ? new Date().toLocaleTimeString('en-GB') : undefined, this.fields, { title: state.tab?.title || 'New tab', color: DEMO_TAB_COLORS[shownAt % DEMO_TAB_COLORS.length]! })
      // Demo builds with `?liveClock` count the pictures sent, to check from outside when the watch sends.
      if (clock) (window as { fakeBrowserFrames?: number }).fakeBrowserFrames = ((window as { fakeBrowserFrames?: number }).fakeBrowserFrames ?? 0) + 1
      if (dropped) return
      listener({
        state,
        picture: { bytes: picture.bytes, type: 'image/svg+xml', width: picture.width, height: picture.height, at: Date.now(), pageKey: state.tab!.pageKey, id: ++id, viewport: { width: page.width, height: page.height } },
        live: true,
        // As a real watch says once answered: actions (a tab's Show, New, Close) can go now.
        connected: true,
      })
    }
    // Demo builds with `?liveClock`: the page shows a clock and sends a new picture every second, as a page that changes.
    const clock = typeof location !== 'undefined' && new URLSearchParams(location.search).has('liveClock')
    const ticking = clock ? window.setInterval(() => { if (!stopped) send() }, 1000) : undefined
    // `?browserDrop`: the stream is lost a few seconds in (the picture stays, stale), and comes back after that long.
    let dropped = false
    const timers: number[] = []
    if (this.dropMs > 0) {
      timers.push(window.setTimeout(() => {
        if (stopped) return
        dropped = true
        listener({ state: this.demoState(), live: false, stale: true, lost: 1 })
        timers.push(window.setTimeout(() => {
          dropped = false
          if (!stopped) send()
        }, this.dropMs))
      }, 5000))
    }
    void this.wait().then(() => {
      if (!stopped) send()
    })
    const repaint = () => { if (!stopped) send() }
    this.repaints.add(repaint)
    return {
      viewId: `fake-${threadId}`,
      resize: (next) => {
        const changed = JSON.stringify(next.page) !== JSON.stringify(watch.need.page)
        watch.need = next
        if (changed && !stopped) send()
      },
      stop: () => {
        stopped = true
        window.clearInterval(ticking)
        for (const timer of timers) window.clearTimeout(timer)
        this.watches.delete(watch)
        this.repaints.delete(repaint)
      },
    }
  }

  async offered(): Promise<boolean> {
    return true
  }

  async holdBrowser(_threadId: string, _viewId: string, request: HoldRequest): Promise<BrowserAnswer> {
    this.holds.push(request)
    await this.wait()
    if (request.op === 'take') {
      if (this.heldElsewhere && !request.force) throw new NetError('held_elsewhere', 'Held in another window.')
      this.heldElsewhere = false
      this.held = { id: `hold-${++this.holdCount}`, lastSeq: 0 }
    } else if (request.op === 'release') this.held = undefined
    return { state: this.demoState(this.focusReport()), ...(this.held ? { hold: this.held } : {}) }
  }

  /** The person's hand back answers the ask; the hold stays until it is given back. */
  async resumeBrowser(): Promise<BrowserAnswer> {
    await this.wait()
    this.browserAsks = undefined
    for (const repaint of this.repaints) repaint()
    return { state: this.demoState(this.focusReport()), ...(this.held ? { hold: this.held } : {}) }
  }

  async sendBrowser(_threadId: string, _viewId: string, _holdId: string, inputs: BrowserSent[]): Promise<{ acks: BrowserAck[]; lastSeq: number }> {
    // Kept for tests, with what is typed into the password left out: the fake never holds a password's text.
    const password = this.fields.focused === 'password'
    this.sent.push(inputs.map((sent) => ('input' in sent && password && typeof sent.input.text === 'string' ? { ...sent, input: { ...sent.input, text: '•' } } : sent)))
    await this.wait()
    let changed = false
    const acks = inputs.map((sent): BrowserAck => {
      const answer = this.answer(sent)
      if (answer.changed) changed = true
      return { ...answer.ack, focus: this.focusReport() }
    })
    if (changed) for (const repaint of this.repaints) repaint()
    return { acks, lastSeq: inputs.at(-1)?.seq ?? 0 }
  }

  /** One input as the computer takes it. */
  private answer(sent: BrowserSent): { ack: BrowserAck; changed?: boolean } {
    if ('skip' in sent) return { ack: { seq: sent.seq, status: 'refused', reason: 'skipped' } }
    const input = sent.input
    const typing = input.kind === 'type' || input.kind === 'compose' || input.kind === 'paste'
    // As the computer does: text made for a focus that has moved on is refused whole, and none of it typed.
    if (typing && sent.focus !== undefined && sent.focus !== this.focusGeneration) return { ack: { seq: sent.seq, status: 'refused', reason: 'focus-changed' } }
    if (typing || input.kind === 'keys' || input.kind === 'key') {
      if (!this.fields.focused) return { ack: { seq: sent.seq, status: 'applied' } }
      this.edit(input)
      return { ack: { seq: sent.seq, status: 'applied' }, changed: true }
    }
    if (input.kind === 'click') {
      const at = fixtureFields(this.drawnAt.width, this.drawnAt.height)
      const x = Number(input.x)
      const y = Number(input.y)
      const hit = (Object.keys(at) as Array<'name' | 'password'>).find((name) => x >= at[name].x && x <= at[name].x + at[name].width && y >= at[name].y && y <= at[name].y + at[name].height)
      if (hit !== this.fields.focused) {
        this.fields = { ...this.fields, composing: '', ...(hit ? { focused: hit } : {}) }
        if (!hit) delete this.fields.focused
        this.focusGeneration += 1
      }
    }
    return this.answerOther(sent)
  }

  /** Text into the focused field: the name as text, the password only as its length. */
  private edit(input: BrowserInput): void {
    const fields = { ...this.fields }
    const text = typeof input.text === 'string' ? input.text : ''
    const length = (value: string) => [...value].length
    if (input.kind === 'compose' && fields.focused === 'name') fields.composing = text
    else if (input.kind === 'type' || input.kind === 'paste') {
      if (fields.focused === 'name') {
        fields.name += text
        fields.composing = ''
      } else fields.passwordLength += length(text)
    } else if ((input.kind === 'keys' && input.type === 'down' && input.key === 'Backspace') || (input.kind === 'key' && input.key === 'Backspace')) {
      if (fields.focused === 'name') fields.name = [...fields.name].slice(0, -1).join('')
      else fields.passwordLength = Math.max(0, fields.passwordLength - 1)
    }
    this.fields = fields
  }

  /** The page the demo shows before any navigation. */
  private shownTab(): { url: string; title: string } {
    const tab = this.demoTabs.find((entry) => entry.id === this.demoShown) ?? this.demoTabs[0]!
    return { url: demoFlag('longUrl') ? 'https://github.com/login?return_to=%2Fmousse-agent%2Fmousse-client%2Fpull%2F158%2Ffiles' : tab.url, title: tab.title }
  }

  /** The demo page's history, as navigation moves it (empty: the fixture's own page). */
  private visited: Array<{ url: string; title: string }> = []
  private at = 0
  private pageLoading = false
  private loads = 0

  /** Navigation in the demo page: its address and title change after a short load. */
  private navigated(input: BrowserInput): boolean {
    const navigation = input.kind === 'navigate' || input.kind === 'back' || input.kind === 'forward' || input.kind === 'reload'
    if (!navigation) return false
    if (!this.visited.length) this.visited = [{ ...this.shownTab() }]
    if (input.kind === 'navigate' && typeof input.url === 'string') {
      const url = input.url
      const host = (() => { try { return new URL(url).hostname } catch { return url } })()
      this.visited = [...this.visited.slice(0, this.at + 1), { url, title: host.replace(/^www\./, '') }]
      this.at = this.visited.length - 1
    } else if (input.kind === 'back') this.at = Math.max(0, this.at - 1)
    else if (input.kind === 'forward') this.at = Math.min(this.visited.length - 1, this.at + 1)
    // The shown tab's entry follows its page, as the grid lists it.
    const now = this.visited[this.at]
    if (now) this.demoTabs = this.demoTabs.map((tab) => (tab.id === this.demoShown ? { ...tab, url: now.url, title: now.title } : tab))
    this.pageLoading = true
    // Only the latest load ends the loading: an earlier one's timer finds a newer load and leaves it.
    const load = ++this.loads
    setTimeout(() => {
      if (load !== this.loads) return
      this.pageLoading = false
      for (const repaint of this.repaints) repaint()
    }, 600)
    return true
  }

  private answerOther(sent: BrowserSent & { input: BrowserInput }): { ack: BrowserAck; changed?: boolean } {
    const input = sent.input
    const click = input.kind === 'click'
    if (click) this.printed = { click: { x: Number(input.x), y: Number(input.y) } }
    return { ack: { seq: sent.seq, status: 'applied' }, changed: this.navigated(input) || click }
  }
}
