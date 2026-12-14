// A deterministic, in-memory MousseConnection for development, screenshots and
// UI tests. It simulates sign-in, enrollment stages and streamed replies; it
// never touches the network. Replace it with the real connection in main.tsx.
import { registerQuote } from '../lib/composerQuotes'
import { FakeUsageLimits, USAGE_DEMO_BOTLESS, usageDemoComputers } from './fakeUsageLimits'
import { FakeBots, demoQuotesOf, fakeUpload } from './fakeBots'
import { THREAD_FILES_MAX, THREAD_FILES_MAX_BYTES, type ThreadFilesSupport } from '../../connection/threadFiles'
import type {
  AccountState,
  ChatItem,
  ComposerOptions,
  Computer,
  ComputerLists,
  ComputerSession,
  ContextUsage,
  ModelSelection,
  PermissionMode,
  QueuedMessage,
  QueueEditResult,
  SendOptions,
  SteerOptions,
  SteerQueued,
  ThreadDetails,
  EnrollmentProgress,
  JoinPlan,
  ListChat,
  ListThread,
  ListsHandlers,
  ThreadStatus,
  MousseConnection,
  OpenProjectResult,
  Project,
  SessionEndReason,
  PendingQuestions,
  QuestionAnswerOutcome,
  QuestionAnswers,
  SessionState,
  ThreadDisplayState,
  ThreadOpening,
  ThreadSummary
} from '../../connection/types'
import { NOTICE_THREAD_ID, noticeThreadItems } from './noticeThread'
import { FakeSecretRequests, SECRET_THREAD_ID, secretThreadItems } from './secretDemo'
import { LONG_MESSAGES_THREAD_ID, longMessageItems } from './longMessages'
import { LONG_THREAD_ID, LONG_THREAD_PAGE_MESSAGES, LONG_THREAD_PAGE_TURNS, LONG_THREAD_QUOTE, longTurnSize, LONG_THREAD_SNAPSHOT_TURNS, LONG_THREAD_TURNS, longThreadItems } from './longThread'
import { SHOWCASE_LIVE_THREAD_ID, SHOWCASE_THREAD_ID, showcaseItems, showcaseLiveItems, showcaseQuestions } from './timelineShowcase'
import { FakeComputerSpeech } from './fakeSpeech'
import { NetError } from '../../net/errors'
import { foldItems } from '../../connection/timelineItems'
import { SessionThreadActions, type ThreadActionSupport } from '../../connection/threadActions'
import { FakeTerminals } from './fakeTerminals'
import { FakeFiles } from './fakeFiles'
import { FakeThreadPanels } from './fakePanels'
import { FakeQuickActions } from './fakeQuickActions'
import { FakeBackground } from './fakeBackground'
import { sentFilesDemoItems } from './sentFilesDemo'
import { withRelease } from '../../connection/threadOpening'

export interface FakeConnectionOptions {
  /** Start signed in as demo@mousse.dev. */
  signedIn?: boolean
  /** Email of the demo account when signedIn is set. Null mimics a Mousse ID without an email on file. */
  email?: string | null
  /** Delay between enrollment stages, in ms. */
  stageDelayMs?: number
  /** Delay between streamed reply chunks, in ms. */
  tickMs?: number
  /** Delay for network-ish calls such as sign-in and listing, in ms. */
  latencyMs?: number
  /** Reference time for the demo timestamps; defaults to now. */
  now?: number
  /** How "Continue with Google" ends: signed in (default), cancelled in the browser, or refused. */
  googleSignIn?: 'ok' | 'cancelled' | 'failed'
  /** Whether this phone is already among the account's computers (default true). Otherwise it joins through Studio Mac. */
  phoneJoined?: boolean
  /** How long a message's pictures and files take to go up, in ms (default 0), so the upload's progress can be seen. */
  uploadMs?: number
  /** The Usage tab's demo: more computers, one without bots and one from before `usage.limits` (`fakeUsageLimits.ts`). */
  usageDemo?: boolean
}

export const FAKE_PASSWORD_REJECTED = 'wrong'
export const FAKE_GOOGLE_EMAIL = 'ada.lovelace@gmail.com'
export const FAKE_MATCH_CODE = '482913'
export const FAKE_ID_ORIGIN = 'https://id.mousse.dev'

/** Demo timestamps are relative to when the fake was created. */
let BASE_TIME = Date.now()

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Studio Mac adds devices; Travel laptop shares its list. Linux workstation was set up apart and this phone never reaches it. */
const NETWORK = new Set(['node-studio', 'node-laptop'])

function initialComputers(joined = true): Computer[] {
  return [
    { nodeId: 'node-studio', name: 'Studio Mac', kind: 'computer', online: true, enrolled: joined, authority: true, lastSeenAt: BASE_TIME },
    { nodeId: 'node-workstation', name: 'Linux workstation', kind: 'computer', online: true, enrolled: false, lastSeenAt: BASE_TIME },
    { nodeId: 'node-laptop', name: 'Travel laptop', kind: 'computer', online: false, enrolled: joined, lastSeenAt: BASE_TIME - 3 * 86_400_000 },
    { nodeId: 'node-pixel', name: 'Pixel 9', kind: 'phone', online: true, enrolled: false, lastSeenAt: BASE_TIME }
  ]
}

const PROJECTS: Project[] = [
  { id: 'p-mousse', name: 'mousse', path: '~/code/mousse' },
  { id: 'p-client', name: 'mousse-client', path: '~/code/mousse-client' },
  { id: 'p-site', name: 'website', path: '~/code/website' }
]

/** Demo threads with a secret request still open after the agent stopped waiting for it. */
const SECRET_WAITING = new Set(['t-voices'])

function initialThreads(): ThreadSummary[] {
  return [
    { id: 't-redesign', projectId: 'p-client', title: 'Phone app redesign', updatedAt: BASE_TIME - 5 * 60_000, pinned: true, active: true },
    { id: 't-relay', projectId: 'p-mousse', title: 'Relay reconnect backoff', updatedAt: BASE_TIME - 40 * 60_000, pinned: true },
    { id: 't-voices', projectId: 'p-mousse', title: 'Fetch extra Kokoro voices on first use', updatedAt: BASE_TIME - 3 * 3_600_000 },
    { id: 't-landing', projectId: 'p-site', title: 'Landing page copy', updatedAt: BASE_TIME - 26 * 3_600_000 },
    { id: 't-icons', projectId: 'p-client', title: 'Swap lucide for Hugeicons', updatedAt: BASE_TIME - 50 * 3_600_000, settled: true },
    // No project: listed under the Projects tab's Recent chats.
    { id: 't-scratch', title: 'Scratch notes', updatedAt: BASE_TIME - 60 * 3_600_000 },
    { id: SHOWCASE_THREAD_ID, projectId: 'p-mousse', title: 'Timeline showcase', updatedAt: BASE_TIME - 80 * 3_600_000 },
    { id: SHOWCASE_LIVE_THREAD_ID, projectId: 'p-mousse', title: 'Live turn showcase', updatedAt: BASE_TIME - 81 * 3_600_000 },
    { id: LIMIT_THREAD_ID, projectId: 'p-mousse', title: 'Usage limit pause', updatedAt: BASE_TIME - 82 * 3_600_000 },
    { id: LIMIT_OLD_THREAD_ID, projectId: 'p-mousse', title: 'Usage limit from an older computer', updatedAt: BASE_TIME - 83 * 3_600_000 }
  ]
}

/** Messages waiting in the showcase thread's queue, for screenshots of the queue at the end of the conversation. */
function showcaseQueue(): QueuedMessage[] {
  return [
    { id: 'q-show-1', content: 'Then move the reconnecting pill above the composer, as we discussed.', imageCount: 0, enqueuedAt: BASE_TIME - 60_000, intent: 'normal', state: 'pending' },
    { id: 'q-show-2', content: 'And add a test for the retry backoff:\n- first retry after 1 s\n- then double up to 30 s', imageCount: 0, enqueuedAt: BASE_TIME - 30_000, intent: 'normal', state: 'pending' }
  ]
}

function initialChats(): ListChat[] {
  return [
    { id: 'c-review', kind: 'direct', name: 'Reviewer', threadId: 'ct-review', network: false, agents: ['Reviewer'], updatedAt: BASE_TIME - 12 * 60_000, preview: 'The retry test still races the relay timeout; I left a note on line 88.' },
    { id: 'c-release', kind: 'group', name: 'Release crew', threadId: 'ct-release', network: false, agents: ['Planner', 'Tester'], updatedAt: BASE_TIME - 2 * 3_600_000, preview: '@tester the Android build is ready for a smoke test.' },
    { id: 'c-team', kind: 'group', name: 'Team space', network: true, agents: ['Planner'], updatedAt: BASE_TIME - 30 * 3_600_000 }
  ]
}

/** A thread whose run a usage limit paused, and one where an older computer logged each refused retry as an error. */
const LIMIT_THREAD_ID = 't-limit'
const LIMIT_OLD_THREAD_ID = 't-limit-old'

function limitItems(threadId: string): ChatItem[] {
  const at = BASE_TIME - 82 * 3_600_000
  const ask: ChatItem = { id: `${threadId}-u1`, role: 'user', kind: 'message', text: 'Run the full test suite and fix what fails.', createdAt: at, status: 'done' }
  const said: ChatItem = { id: `${threadId}-a1`, role: 'assistant', kind: 'message', text: 'Running the suite now. Two tests in the relay fail; looking at the first.', createdAt: at + 60_000, status: 'done' }
  if (threadId === LIMIT_THREAD_ID) {
    return [ask, said, { id: `${threadId}-a2`, role: 'assistant', kind: 'message', text: '', createdAt: at + 120_000, status: 'error', error: { code: 'provider_usage_limit', message: 'The provider usage limit was reached.', resetsAt: Date.now() + 2 * 3_600_000 } }]
  }
  const refused = (n: number): ChatItem => ({
    id: `${threadId}-e${n}`, role: 'assistant', kind: 'message', text: '', createdAt: at + (120 + n * 30) * 1000, status: 'error',
    error: { code: 'provider_error', message: `502 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account's rate limit. Please try again later."}} Reference: 7f3a${n}c1e` },
  })
  return [ask, said, refused(1), refused(2), refused(3), refused(4)]
}

function initialItems(threadId: string, title: string): ChatItem[] {
  if (threadId === LIMIT_THREAD_ID || threadId === LIMIT_OLD_THREAD_ID) return limitItems(threadId)
  if (threadId === SHOWCASE_THREAD_ID) {
    // `?pageAsk`: the agent also handed the person a page in its browser (a dummy code to type), for the page chip.
    const pageAsk = typeof location !== 'undefined' && new URLSearchParams(location.search).has('pageAsk')
    return pageAsk ? [...showcaseItems(BASE_TIME), { id: 'page-ask', role: 'tool', kind: 'tool', text: '', createdAt: BASE_TIME, status: 'done', tool: { name: 'Mcp', rawName: 'mcp__mousse__browser_request_human', title: 'Browser', summary: '', details: [], input: { reason: 'example.com: type the 6-digit code' } } }] : showcaseItems(BASE_TIME)
  }
  if (threadId === NOTICE_THREAD_ID) return noticeThreadItems(BASE_TIME)
  if (threadId === SECRET_THREAD_ID) return secretThreadItems(BASE_TIME)
  if (threadId === LONG_MESSAGES_THREAD_ID) return longMessageItems(BASE_TIME)
  if (threadId === LONG_THREAD_ID) registerQuote(LONG_THREAD_QUOTE)
  if (threadId === LONG_THREAD_ID) return longThreadItems(BASE_TIME, LONG_THREAD_TURNS - LONG_THREAD_SNAPSHOT_TURNS, LONG_THREAD_TURNS)
  if (threadId === SHOWCASE_LIVE_THREAD_ID) return showcaseLiveItems(Date.now())
  if (threadId === 't-redesign') {
    return [
      { id: 'i1', role: 'user', text: 'Make the phone app look like the desktop: same tokens, Geist, Hugeicons.', createdAt: BASE_TIME - 9 * 60_000, status: 'done' },
      { id: 'i2', role: 'tool', toolName: 'read_file', text: 'src/renderer/styles/polish.css\n1196 lines', createdAt: BASE_TIME - 8 * 60_000, status: 'done' },
      { id: 'i3', role: 'assistant', text: 'I read the desktop tokens. The phone app now uses the mousse dark surfaces, the raised composer with its specular rim, and the same accent ramp. It follows [the relay work](mousse://thread/t-relay) and <mousse://thread/t-voices>; [@Pip](mousse://bot/bot-inbox) sorts the follow-ups. mousse://thread/t-private and mousse://thread/nod_abcdefghjkmnpqrstvwxyz0123:t-far stay on the computer. The desktop side is in https://github.com/mousse-agent/mousse/pull/2931.', createdAt: BASE_TIME - 7 * 60_000, status: 'done' },
      ...sentFilesDemoItems('node-studio', threadId, BASE_TIME - 6.8 * 60_000),
      { id: 'i4', role: 'user', text: 'Now add the split view for tablets.', createdAt: BASE_TIME - 6 * 60_000, status: 'done' },
      { id: 'i5', role: 'assistant', text: 'Working on the two-pane layout', createdAt: BASE_TIME - 5 * 60_000, status: 'streaming' }
    ]
  }
  return [
    { id: 'i1', role: 'user', text: `Let's pick up "${title}".`, createdAt: BASE_TIME - 3_600_000, status: 'done' },
    { id: 'i2', role: 'tool', toolName: 'shell', text: '$ git status\nOn branch main\nnothing to commit, working tree clean', createdAt: BASE_TIME - 3_590_000, status: 'done' },
    { id: 'i3', role: 'assistant', text: 'The working tree is clean, so this starts from main. Tell me what to change next.', createdAt: BASE_TIME - 3_580_000, status: 'done' }
  ]
}

/** The demo computer's models: two model APIs and three agents (two accounts of Claude Code), efforts, a Fast variant and a long-context variant. */
export const FAKE_COMPOSER_OPTIONS: ComposerOptions = {
  providers: [
    {
      id: 'anthropic',
      instanceId: 'pi:anthropic',
      label: 'Anthropic',
      models: [
        { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'claude-opus-4-8:fast', label: 'Claude Opus 4.8 (fast)', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], speed: 'fast' },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 @ 200K', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-sonnet-4-6@1m', label: 'Claude Sonnet 4.6 @ 1M', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' }
      ]
    },
    {
      id: 'openai',
      instanceId: 'pi:openai',
      label: 'OpenAI',
      models: [
        { id: 'gpt-5.5', label: 'GPT 5.5', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'] },
        { id: 'gpt-5.5-mini', label: 'GPT 5.5 mini', efforts: ['low', 'medium', 'high'] }
      ]
    },
    // Two accounts of one agent, and an agent that serves another maker's models.
    {
      id: 'claude',
      instanceId: 'claude',
      label: 'Claude Code',
      models: [
        { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: ['low', 'medium', 'high'] }
      ]
    },
    {
      id: 'claude',
      instanceId: 'claude:work',
      label: 'Claude Code 2',
      models: [
        { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: ['low', 'medium', 'high'] }
      ]
    },
    {
      id: 'antigravity',
      instanceId: 'antigravity',
      label: 'Antigravity',
      models: [
        { id: 'gemini-3-pro', label: 'Gemini 3 Pro', efforts: ['low', 'high'] },
        { id: 'claude-sonnet-4-6-thinking', label: 'Claude Sonnet 4.6 (Thinking)' }
      ]
    }
  ],
  defaultModel: { instanceId: 'pi:anthropic', llmProvider: 'anthropic', model: 'claude-opus-4-8:high' },
  modes: ['plan', 'agent', 'build'],
  permission: { defaultMode: 'accept_edits' },
  skills: [
    { id: 'skill-review', name: 'Code review', description: 'Review the current diff for bugs' },
    { id: 'skill-release', name: 'Release notes', description: 'Write release notes from merged PRs' }
  ],
  commands: [
    { name: 'help', description: 'List available channel commands' },
    { name: 'new', description: 'Start a new session (fresh thread + history)', aliases: ['reset'], argsHint: '[title]' },
    { name: 'status', description: 'Show session, model, and thread info' },
    { name: 'usage', description: 'Show subscription usage for the current provider' },
    { name: 'model', description: 'List or switch the model for this session', aliases: ['models'], argsHint: '[name] [--session|--global]' },
    { name: 'stop', description: 'Stop the in-flight reply for this session' },
    { name: 'steer', description: 'Inject guidance mid-turn (after the next tool call)', argsHint: '<prompt>' },
    { name: 'skills', description: 'Pick a skill to use as the chat mode', argsHint: '[filter]' }
  ]
}

function replyFor(text: string): string {
  const { quotes, words } = demoQuotesOf(text)
  if (quotes.length) {
    const more = quotes.length > 1 ? ` and ${quotes.length - 1} more passage${quotes.length > 2 ? 's' : ''}` : ''
    return `You replied to “${quotes[0]!.slice(0, 60)}”${more}. ${words ? `About "${words.slice(0, 48)}": ` : ''}I will look at that part again and report back.`
  }
  return `Here is the plan for "${text.slice(0, 48)}": I will look at the relevant files, make the change, and run the focused tests before reporting back.`
}

export class FakeSession implements ComputerSession {
  private sessionState: SessionState = 'open'
  private stateListeners = new Set<(state: SessionState) => void>()
  private items = new Map<string, ChatItem[]>()
  private watchers = new Map<string, Set<(items: ChatItem[], state?: ThreadDisplayState) => void>>()
  private questions = new Map<string, PendingQuestions[]>([[SHOWCASE_THREAD_ID, showcaseQuestions()]])
  private streams = new Map<string, ReturnType<typeof setInterval>>()
  private nextId = 1
  private endedWith?: string
  private endedAs: SessionEndReason = 'ended'
  private listWatchers = new Set<ListsHandlers>()
  private chats = initialChats()
  private projects = PROJECTS.map((project) => ({ ...project }))
  /** Threads whose last turn finished and that show "Done" until their next turn. */
  private done = new Set<string>(['t-relay'])
  private waiting = new Set<string>(['t-voices'])
  private models = new Map<string, ModelSelection>()
  private queues = new Map<string, QueuedMessage[]>([[SHOWCASE_THREAD_ID, showcaseQueue()]])
  /** The computer's speech models (dictation and read aloud). */
  readonly speech = new FakeComputerSpeech()
  /** The owner's bots on this computer. */
  readonly bots: FakeBots
  /** The computer's limits (`usage.limits`), in the Usage tab's demo. */
  readonly usageLimits?: FakeUsageLimits
  /** The thread menu: rename, pin, archive, regenerate title, delete after. */
  readonly threadMenu: FakeThreadMenu
  /** The threads' terminals; the redesign thread has one with a little history. */
  readonly terminals: FakeTerminals
  /** The threads' folders: one small project for every thread. */
  readonly files: FakeFiles
  /** The threads' changes, pull request and browser. */
  readonly panels: FakeThreadPanels
  /** The projects' quick actions: the phone app's project has one of each kind. */
  readonly quickActions: FakeQuickActions
  /** What the threads run in the background: the redesign thread runs a subagent, a command, a monitor and a wake-up. */
  readonly background: FakeBackground
  /** A thread's requests for a secret: the demo thread has one waiting. Studio Mac also keeps keys pasted in a composer. */
  readonly secretRequests = new FakeSecretRequests((threadId) => {
    const list = this.itemsFor(threadId)
    // One answer ends one waiting call; the turn goes on once none waits.
    const waiting = list.find((item) => item.tool?.rawName === 'secret_request' && item.status === 'streaming')
    if (waiting) waiting.status = 'done'
    this.emit(threadId)
    // A message queued while the requests waited goes on now.
    if (!list.some((item) => item.tool?.rawName === 'secret_request' && item.status === 'streaming')) this.drain(threadId)
  }, () => this.nodeId === 'node-studio')
  /** Every send, queued message and steer, with its options, for tests. */
  readonly sent: Array<{ kind: 'send' | 'queue' | 'steer'; threadId: string; text: string; options?: SendOptions | SteerOptions }> = []
  /** What each new thread was created with, for tests. */
  readonly created: Array<{ projectId: string; title?: string; worktreeEnabled?: boolean; baseBranch?: string }> = []
  /**
   * Threads made here under the default name that nothing was sent to yet: listed as not started, as the computer lists
   * an empty draft. One made with its own title is listed as started at once, as there.
   */
  private readonly unstarted = new Set<string>()
  /** What `projectBranches` answers; null as a computer without the call. */
  branches: { current: string | null; branches: string[] } | null = { current: 'main', branches: ['main', 'feature/login'] }

  constructor(readonly nodeId: string, private threads: ThreadSummary[], private opts: Required<Omit<FakeConnectionOptions, 'now' | 'email'>>, menuSupport: ThreadActionSupport = { regenerateTitle: true, expiry: true, markSeen: false, archiveGuard: true }) {
    this.bots = new FakeBots(() => this.emitLists(), undefined, opts.usageDemo && USAGE_DEMO_BOTLESS.has(nodeId))
    if (opts.usageDemo) this.usageLimits = new FakeUsageLimits(nodeId, opts.latencyMs)
    this.threadMenu = new FakeThreadMenu(threads, menuSupport, opts.latencyMs, () => this.emitLists(), (threadId) => this.done.delete(threadId), (threadId) => this.isActive(threadId))
    this.files = new FakeFiles(opts.latencyMs)
    this.panels = new FakeThreadPanels(opts.latencyMs)
    this.quickActions = new FakeQuickActions(opts.latencyMs)
    this.background = new FakeBackground(opts.latencyMs)
    this.terminals = new FakeTerminals(opts.latencyMs, [{ threadId: 't-redesign', history: '$ npm test\r\n Test Files  64 passed (64)\r\n      Tests  551 passed (551)\r\n' }])
    this.bots.uploadMs = opts.uploadMs
  }

  watchLists(handlers: ListsHandlers): () => void {
    this.listWatchers.add(handlers)
    handlers.state?.('loading')
    setTimeout(() => {
      if (!this.listWatchers.has(handlers)) return
      handlers.lists(this.lists())
      handlers.state?.('live')
    }, this.opts.latencyMs)
    return () => { this.listWatchers.delete(handlers) }
  }

  private lists(): ComputerLists {
    const status: Record<string, ThreadStatus> = {}
    for (const thread of this.threads) {
      if (this.isActive(thread.id)) status[thread.id] = { state: 'processing', since: thread.updatedAt }
      else if (this.waiting.has(thread.id)) status[thread.id] = { state: 'awaiting_input', since: thread.updatedAt }
      else if (this.done.has(thread.id)) status[thread.id] = { state: 'completed' }
    }
    const chats = this.chats.map((chat) => chat.threadId && this.isActive(chat.threadId)
      ? { ...chat, run: { id: `run-${chat.id}`, state: 'running', startedAt: Date.now() } }
      : { ...chat })
    return {
      projects: this.projects.map((project, order) => ({ id: project.id, name: project.name, path: project.path, order, pinned: false })),
      threads: this.threads.map((thread, order): ListThread => ({
        id: thread.id,
        title: thread.title,
        projectId: thread.projectId,
        createdAt: thread.updatedAt,
        updatedAt: thread.updatedAt,
        order,
        pinned: !!thread.pinned,
        settled: !!thread.settled,
        started: !this.unstarted.has(thread.id),
        ...this.threadMenu.expiryOf(thread.id),
        ...(SECRET_WAITING.has(thread.id) ? { openSecretRequests: 1 } : {})
      })).concat(this.threads.some((thread) => thread.id === 't-redesign')
        // A side chat of the redesign thread: listed in its Side chats panel only.
        ? [{ id: 't-redesign-side', title: 'Try a bottom tab bar', projectId: 'p-client', createdAt: BASE_TIME - 9 * 60_000, updatedAt: BASE_TIME - 9 * 60_000, order: this.threads.length, pinned: false, settled: false, started: true, sideChat: true, sideOf: 't-redesign' }]
        : []),
      chats,
      bots: this.bots.list(),
      status,
      receivedAt: Date.now()
    }
  }

  private emitLists(): void {
    if (!this.listWatchers.size) return
    const lists = this.lists()
    for (const watcher of this.listWatchers) watcher.lists(lists)
  }

  state(): SessionState { return this.sessionState }

  endReason(): SessionEndReason | undefined { return this.sessionState === 'closed' ? this.endedAs : undefined }

  endMessage(): string | undefined { return this.sessionState === 'closed' ? this.endedWith : undefined }

  onStateChange(listener: (state: SessionState) => void): () => void {
    this.stateListeners.add(listener)
    return () => { this.stateListeners.delete(listener) }
  }

  async listProjects(): Promise<Project[]> {
    await sleep(this.opts.latencyMs)
    return this.projects.map((project) => ({ ...project }))
  }

  async listThreads(filter?: { projectId?: string; query?: string }): Promise<ThreadSummary[]> {
    await sleep(this.opts.latencyMs)
    const query = filter?.query?.trim().toLowerCase()
    return this.threads
      .filter((thread) => !filter?.projectId || thread.projectId === filter.projectId)
      .filter((thread) => !query || thread.title.toLowerCase().includes(query))
      .map((thread) => ({ ...thread, active: this.isActive(thread.id) }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async projectBranches(_projectId: string): Promise<{ current: string | null; branches: string[] } | null> {
    await sleep(this.opts.latencyMs)
    return this.branches
  }

  async createThread(input: { projectId: string; title?: string; worktreeEnabled?: boolean; baseBranch?: string }): Promise<ThreadSummary> {
    await sleep(this.opts.latencyMs)
    this.created.push({ ...input })
    const thread: ThreadSummary = {
      id: `t-new-${this.nextId++}`,
      projectId: input.projectId,
      title: input.title?.trim() || 'New thread',
      updatedAt: Date.now()
    }
    this.threads.unshift(thread)
    this.items.set(thread.id, [])
    if (!input.title?.trim() || /^new (thread|chat)$/i.test(input.title.trim())) this.unstarted.add(thread.id)
    this.emitLists()
    return { ...thread }
  }

  /** Opens any full path as a project, as a computer would a folder that exists; a relative path is refused. */
  async openProject(path: string): Promise<OpenProjectResult> {
    await sleep(this.opts.latencyMs)
    const trimmed = path.trim().replace(/\/+$/, '')
    if (!trimmed.startsWith('/') && !trimmed.startsWith('~/')) return { ok: false, error: 'Enter the full path of a folder, starting from the root.' }
    const existing = this.projects.find((project) => project.path === trimmed)
    if (existing) return { ok: true, project: { ...existing } }
    const project: Project = { id: `p-new-${this.nextId++}`, name: trimmed.split('/').pop() || trimmed, path: trimmed }
    this.projects.push(project)
    this.emitLists()
    return { ok: true, project: { ...project } }
  }

  openThread(threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void): ThreadOpening {
    let set: Set<(items: ChatItem[], state?: ThreadDisplayState) => void> | undefined
    let left = false
    const release = () => { left = true; set?.delete(onItems) }
    return withRelease(this.showThread(threadId, onItems, () => left, (watchers) => (set = watchers)).then(() => release), release)
  }

  private async showThread(threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void, left: () => boolean, held: (set: Set<(items: ChatItem[], state?: ThreadDisplayState) => void>) => void): Promise<void> {
    await sleep(this.opts.latencyMs)
    if (left()) return
    const list = this.itemsFor(threadId)
    let set = this.watchers.get(threadId)
    if (!set) this.watchers.set(threadId, (set = new Set()))
    set.add(onItems)
    held(set)
    onItems(list.map((item) => ({ ...item })), this.displayFor(threadId))
    // The demo thread is mid-turn when first opened.
    const last = list[list.length - 1]
    if (last?.status === 'streaming' && !this.streams.has(threadId) && threadId !== SHOWCASE_LIVE_THREAD_ID && threadId !== SECRET_THREAD_ID) {
      this.stream(threadId, last.id, `${last.text}. The thread list moves to the left at 768px and wider, and the open thread fills the rest.`)
    }
  }

  async send(threadId: string, text: string, options?: SendOptions): Promise<void> {
    if (options?.images?.length || options?.files?.length) await fakeUpload(this.opts.uploadMs, options.onProgress)
    await sleep(this.opts.latencyMs)
    if (this.isActive(threadId)) throw new Error('A turn is already running in this thread.')
    this.sent.push({ kind: 'send', threadId, text, ...(options ? { options } : {}) })
    this.unstarted.delete(threadId)
    const now = Date.now()
    const list = this.itemsFor(threadId)
    // As the computer keeps it: pictures beside the text, and other files named in the attached-files line.
    const files = (options?.files ?? []).map((file) => ({ name: file.name, path: fakeAttachmentPath(threadId, file.name) }))
    const images = (options?.images ?? []).map(({ name, mimeType, data }) => ({ name, mimeType, data }))
    const runId = `run-${this.nextId++}`
    list.push({ id: `u${this.nextId++}`, role: 'user', text, turnId: runId, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}), createdAt: now, status: 'done' })
    list.push({ id: `tool${this.nextId++}`, role: 'tool', toolName: 'search_files', text: `query: ${text.slice(0, 32)}\n3 matches`, createdAt: now + 1, status: 'done' })
    const assistantId = `a${this.nextId++}`
    list.push({ id: assistantId, role: 'assistant', text: '', createdAt: now + 2, status: 'streaming' })
    this.runIds.set(threadId, runId)
    options?.accepted?.({ runId })
    this.touch(threadId)
    this.done.delete(threadId)
    this.waiting.delete(threadId)
    this.emit(threadId)
    this.stream(threadId, assistantId, replyFor(text))
    this.emitLists()
  }

  async abort(threadId: string): Promise<void> {
    const timer = this.streams.get(threadId)
    if (!timer) return
    clearInterval(timer)
    this.streams.delete(threadId)
    this.runIds.delete(threadId)
    const list = this.itemsFor(threadId)
    for (const item of list) if (item.status === 'streaming') item.status = 'done'
    list.push({ id: `s${this.nextId++}`, role: 'system', text: 'Stopped', createdAt: Date.now(), status: 'done' })
    this.emit(threadId)
    this.emitLists()
  }

  async isTurnActive(threadId: string): Promise<boolean> {
    return this.isActive(threadId)
  }

  async composerOptions(): Promise<ComposerOptions> {
    await sleep(this.opts.latencyMs)
    return structuredClone(FAKE_COMPOSER_OPTIONS)
  }

  async getThread(threadId: string): Promise<ThreadDetails> {
    await sleep(this.opts.latencyMs)
    const thread = this.threads.find((entry) => entry.id === threadId)
    const model = this.models.get(threadId)
    const permissionMode = this.permissionModes.get(threadId)
    return { id: threadId, ...(thread?.projectId ? { projectId: thread.projectId } : {}), ...(model ? { model: { ...model } } : {}), ...(permissionMode ? { permissionMode } : {}) }
  }

  private readonly permissionModes = new Map<string, PermissionMode>()

  async setThreadPermissionMode(threadId: string, mode: PermissionMode): Promise<void> {
    await sleep(this.opts.latencyMs)
    this.permissionModes.set(threadId, mode)
  }

  async setThreadModel(threadId: string, selection: ModelSelection): Promise<void> {
    await sleep(this.opts.latencyMs)
    this.models.set(threadId, { ...selection })
  }

  async steer(threadId: string, text: string, options?: SteerOptions): Promise<void | SteerQueued> {
    await sleep(this.opts.latencyMs)
    if (!this.isActive(threadId)) throw new Error('No active turn to steer on this thread.')
    this.sent.push({ kind: 'steer', threadId, text, ...(options ? { options } : {}) })
    this.steerIn(threadId, text.trim())
  }

  /** How long a steer's queue row stays `steering` before the running reply reads it, ms. */
  steerReadMs = 2_000

  /**
   * Like the computer: a steer joins the running turn at once. Its copy is written last in the turn, a steered message
   * naming its queue row, and the row (`item`, a queued message sent now, or a new one) stays listed as `steering`
   * until the reply reads it after its current step.
   */
  private steerIn(threadId: string, text: string, item?: QueuedMessage): void {
    const queue = this.queues.get(threadId) ?? []
    const row: QueuedMessage = item ?? { id: `q${this.nextId++}`, content: text, imageCount: 0, enqueuedAt: Date.now(), intent: 'steer', state: 'steering' }
    row.intent = 'steer'
    row.state = 'steering'
    if (!queue.includes(row)) queue.push(row)
    this.queues.set(threadId, queue)
    this.itemsFor(threadId).push({ id: `u${this.nextId++}`, role: 'user', kind: 'message', text, steered: true, steerItemId: row.id, createdAt: Date.now(), status: 'done' })
    this.emit(threadId)
    setTimeout(() => this.queues.set(threadId, (this.queues.get(threadId) ?? []).filter((entry) => entry.id !== row.id)), this.steerReadMs)
  }

  async threadFiles(): Promise<ThreadFilesSupport> {
    return { files: true, videos: true, maxFiles: THREAD_FILES_MAX, maxBytes: THREAD_FILES_MAX_BYTES }
  }

  async enqueue(threadId: string, text: string, options?: SendOptions): Promise<string> {
    await sleep(this.opts.latencyMs)
    this.sent.push({ kind: 'queue', threadId, text, ...(options ? { options } : {}) })
    this.unstarted.delete(threadId)
    const queue = this.queues.get(threadId) ?? []
    const id = `q${this.nextId++}`
    const files = (options?.files ?? []).map((file) => `${file.name} (${fakeAttachmentPath(threadId, file.name)})`)
    const content = files.length ? `${text}\n\n[Attached files: ${files.join(', ')}]` : text
    queue.push({
      id,
      content,
      ...(options?.mode ? { mode: options.mode } : {}),
      imageCount: options?.images?.length ?? 0,
      enqueuedAt: Date.now(),
      intent: 'normal',
      state: 'pending'
    })
    this.queues.set(threadId, queue)
    options?.accepted?.({ content })
    return id
  }

  async listQueue(threadId: string): Promise<QueuedMessage[]> {
    return (this.queues.get(threadId) ?? []).map((item) => ({ ...item }))
  }

  async removeQueued(threadId: string, itemId: string): Promise<void> {
    const queue = this.queues.get(threadId) ?? []
    if (!queue.some((item) => item.id === itemId)) throw new Error('This message already started or is no longer queued.')
    this.queues.set(threadId, queue.filter((item) => item.id !== itemId))
  }

  async reorderQueue(threadId: string, orderedIds: string[]): Promise<void> {
    const queue = this.queues.get(threadId) ?? []
    this.queues.set(threadId, orderedIds.map((id) => queue.find((item) => item.id === id)).filter((item): item is QueuedMessage => !!item))
  }

  async editQueued(threadId: string, itemId: string, content: string, expectedContent?: string): Promise<QueueEditResult> {
    await sleep(this.opts.latencyMs)
    const item = (this.queues.get(threadId) ?? []).find((entry) => entry.id === itemId)
    if (!item) throw new Error('This message already started or is no longer queued.')
    if (expectedContent !== undefined && item.content !== expectedContent) return { item: { ...item }, changed: true }
    item.content = content.trim()
    return { item: { ...item } }
  }

  async steerQueued(threadId: string, itemId: string, expectedRunId?: string): Promise<void> {
    const queue = this.queues.get(threadId) ?? []
    const item = queue.find((entry) => entry.id === itemId)
    if (!item) throw new Error('This message already started or is no longer queued.')
    // Like the computer: a Steer named for a run joins only that one.
    if (expectedRunId !== undefined && (!this.isActive(threadId) || this.runIds.get(threadId) !== expectedRunId))
      throw new NetError('run_not_active', `Run ${expectedRunId} is not the thread's active run; nothing was changed.`)
    if (!this.isActive(threadId)) {
      // Like the computer: Send now with nothing running puts the message first and starts its turn.
      this.queues.set(threadId, [item, ...queue.filter((entry) => entry !== item)])
      this.drain(threadId)
      return
    }
    await sleep(this.opts.latencyMs)
    if (!this.isActive(threadId)) throw new Error('No active turn to steer on this thread.')
    this.sent.push({ kind: 'steer', threadId, text: item.content })
    this.steerIn(threadId, item.content, item)
  }

  async contextUsage(threadId: string): Promise<ContextUsage | undefined> {
    const used = 18_000 + this.itemsFor(threadId).reduce((total, item) => total + item.text.length * 4, 0)
    const limit = 200_000
    return {
      percent: Math.round((used / limit) * 100),
      used,
      limit,
      modelName: 'Claude Opus 4.8',
      categories: [
        { label: 'System', color: '#8b7cf6', tokens: 12_000 },
        { label: 'Tools', color: '#4fb6a7', tokens: 6_000 },
        { label: 'Messages', color: '#e3a13b', tokens: used - 18_000 }
      ]
    }
  }

  async answerQuestions(threadId: string, requestId: string, answers: QuestionAnswers): Promise<QuestionAnswerOutcome> {
    await sleep(this.opts.latencyMs)
    if (!this.takeQuestions(threadId, requestId)) return { ok: false, reason: 'expired' }
    const text = Object.entries(answers).map(([id, value]) => `${id}: ${Array.isArray(value) ? value.join(', ') : value}`).join('\n')
    this.itemsFor(threadId).push({ id: `u${this.nextId++}`, role: 'user', kind: 'message', text, createdAt: Date.now(), status: 'done' })
    this.emit(threadId)
    return { ok: true }
  }

  async dismissQuestions(threadId: string, requestId: string): Promise<boolean> {
    await sleep(this.opts.latencyMs)
    const taken = this.takeQuestions(threadId, requestId)
    this.emit(threadId)
    return taken
  }

  private takeQuestions(threadId: string, requestId: string): boolean {
    const pending = this.questions.get(threadId) ?? []
    const rest = pending.filter((entry) => entry.requestId !== requestId)
    this.questions.set(threadId, rest)
    return rest.length !== pending.length
  }

  /** The long demo thread's turns still on the computer, older than the first one the phone has. */
  private longThreadOlder = LONG_THREAD_TURNS - LONG_THREAD_SNAPSHOT_TURNS
  /** For tests: the `limit` each older read of the long thread asked for. */
  readonly earlierReads: Array<number | undefined> = []
  /** For tests: a read with no limit brings `LONG_THREAD_PAGE_TURNS` turns. */
  pageTurns = false

  /**
   * Reads the page before the first message the phone has; only the long demo thread has one. With `limit`, the page
   * holds whole turns up to that many messages; without, the computer's default of 100 (or `LONG_THREAD_PAGE_TURNS`
   * turns when `pageTurns` is set, as older tests expect).
   */
  async loadEarlier(threadId: string, options: { limit?: number } = {}): Promise<void> {
    if (threadId !== LONG_THREAD_ID || this.longThreadOlder <= 0) return
    this.earlierReads.push(options.limit)
    await sleep(Math.max(this.opts.latencyMs, 400))
    let from = this.longThreadOlder
    if (!options.limit && this.pageTurns) from = Math.max(0, this.longThreadOlder - LONG_THREAD_PAGE_TURNS)
    else for (let size = 0, limit = options.limit ?? LONG_THREAD_PAGE_MESSAGES; from > 0 && (from === this.longThreadOlder || size + longTurnSize(from - 1) <= limit); from -= 1) size += longTurnSize(from - 1)
    this.itemsFor(threadId).unshift(...longThreadItems(BASE_TIME, from, this.longThreadOlder))
    this.longThreadOlder = from
    this.emit(threadId)
  }

  private displayFor(threadId: string): ThreadDisplayState {
    const older = threadId === LONG_THREAD_ID ? this.longThreadOlder : 0
    const runId = this.isActive(threadId) ? this.runIds.get(threadId) : undefined
    const run = runId ? { runId } : {}
    if (older > 0) return { questions: this.questions.get(threadId) ?? [], earlier: { count: older, loadable: true }, ...run }
    if (threadId === LIMIT_THREAD_ID && !this.limitResumed) {
      return { questions: [], phase: 'paused', pause: { runId: 'run-limit', until: Date.now() + 2 * 3_600_000, estimated: false, autoResume: true, provider: 'claude', limitKind: 'five_hour' } }
    }
    return { questions: this.questions.get(threadId) ?? [], ...run }
  }

  /** The demo usage-limit pause was ended by Try now or Cancel. */
  private limitResumed = false

  /** Try now or Cancel on the demo usage-limit pause: it ends, and the thread shows as it is. */
  resumePausedRun(threadId: string): Promise<void> {
    this.limitResumed = true
    for (const watcher of this.watchers.get(threadId) ?? []) watcher(this.itemsFor(threadId).map((item) => ({ ...item })), this.displayFor(threadId))
    return Promise.resolve()
  }

  cancelPausedRun(threadId: string): Promise<void> {
    return this.resumePausedRun(threadId)
  }

  /** The run of each thread's running reply, as the computer names it. */
  private readonly runIds = new Map<string, string>()

  /** For tests: the running reply ends and another starts at once (a queued message, say), without the phone's part. */
  switchRun(threadId: string): void {
    this.runIds.set(threadId, `run-${this.nextId++}`)
  }

  /**
   * Closes the session; `message` stands in for the close error a real session reports. `reason` `lost` is a drop
   * that only lost the path (the app was in the background, the network changed), which the phone retries quietly.
   */
  close(message?: string, reason: SessionEndReason = 'ended'): void {
    this.endedWith = message
    this.endedAs = reason
    for (const timer of this.streams.values()) clearInterval(timer)
    this.streams.clear()
    this.watchers.clear()
    this.listWatchers.clear()
    this.sessionState = 'closed'
    for (const listener of this.stateListeners) listener('closed')
  }

  private isActive(threadId: string): boolean {
    if (this.streams.has(threadId)) return true
    const list = this.items.get(threadId)
    if (list) return list.some((item) => item.status === 'streaming')
    return this.threads.find((thread) => thread.id === threadId)?.active === true
  }

  /** Like the computer: the next queued message runs once the turn ends. */
  private drain(threadId: string): void {
    // A steer the reply never read is not a turn of its own here.
    const queue = this.queues.get(threadId)?.filter((item) => item.state !== 'steering')
    if (queue) this.queues.set(threadId, queue)
    const next = queue?.shift()
    if (!next) return
    void this.send(threadId, next.content, next.mode ? { mode: next.mode } : undefined)
  }

  private itemsFor(threadId: string): ChatItem[] {
    let list = this.items.get(threadId)
    if (!list) {
      const title = this.threads.find((thread) => thread.id === threadId)?.title ?? 'this thread'
      list = initialItems(threadId, title)
      this.items.set(threadId, list)
    }
    return list
  }

  private touch(threadId: string): void {
    const thread = this.threads.find((entry) => entry.id === threadId)
    if (thread) thread.updatedAt = Date.now()
  }

  /** The long demo thread's items as last sent, to send unchanged ones as the same objects. */
  private longThreadSent = new Map<string, ChatItem>()

  private emit(threadId: string): void {
    const list = this.itemsFor(threadId)
    const items = threadId === LONG_THREAD_ID ? this.asSessionSends(list) : list.map((item) => ({ ...item }))
    for (const watcher of this.watchers.get(threadId) ?? []) watcher(items, this.displayFor(threadId))
  }

  /**
   * The long thread as a computer's session sends it, for measuring: an item that did not change is the same object as
   * last time, and thoughts in a row are merged anew each time (threadProjection's items()).
   */
  private asSessionSends(list: ChatItem[]): ChatItem[] {
    const sent = list.map((item) => {
      const last = this.longThreadSent.get(item.id)
      if (last && last.text === item.text && last.status === item.status) return last
      const copy = { ...item }
      this.longThreadSent.set(item.id, copy)
      return copy
    })
    return foldItems(sent)
  }

  private stream(threadId: string, itemId: string, fullText: string): void {
    if (!this.runIds.has(threadId)) this.runIds.set(threadId, `run-${this.nextId++}`)
    const words = fullText.split(/(\s+)/)
    const item = this.itemsFor(threadId).find((entry) => entry.id === itemId)
    if (!item) return
    let index = Math.max(0, words.join('').startsWith(item.text) ? fullText.slice(0, item.text.length).split(/(\s+)/).length : 0)
    const timer = setInterval(() => {
      if (index >= words.length) {
        clearInterval(timer)
        this.streams.delete(threadId)
        this.runIds.delete(threadId)
        item.text = fullText
        item.status = 'done'
        const thread = this.threads.find((entry) => entry.id === threadId)
        if (thread) thread.active = false
        this.done.add(threadId)
        const chat = this.chats.find((entry) => entry.threadId === threadId)
        if (chat) Object.assign(chat, { preview: fullText, updatedAt: Date.now() })
        this.emit(threadId)
        this.emitLists()
        this.drain(threadId)
        return
      }
      index += 2
      item.text = words.slice(0, index).join('')
      this.emit(threadId)
    }, this.opts.tickMs)
    this.streams.set(threadId, timer)
  }
}

export class FakeMousseConnection implements MousseConnection {
  private accountState: AccountState = { status: 'signed-out' }
  private listeners = new Set<(state: AccountState) => void>()
  private computers = initialComputers()
  private threadsByNode = new Map<string, ThreadSummary[]>()
  private readonly opts: Required<Omit<FakeConnectionOptions, 'now' | 'email'>>
  /** The user's computers removed this phone; it does not join again until the user signs in. */
  removed = false
  /** Enrollment requests sent, for tests. */
  readonly enrollRequests: string[] = []

  constructor(options: FakeConnectionOptions = {}) {
    BASE_TIME = options.now ?? Date.now()
    this.computers = initialComputers(options.phoneJoined ?? true)
    this.opts = {
      phoneJoined: options.phoneJoined ?? true,
      signedIn: options.signedIn ?? false,
      stageDelayMs: options.stageDelayMs ?? 1200,
      tickMs: options.tickMs ?? 60,
      latencyMs: options.latencyMs ?? 250,
      googleSignIn: options.googleSignIn ?? 'ok',
      uploadMs: options.uploadMs ?? 0,
      usageDemo: options.usageDemo ?? false
    }
    if (this.opts.usageDemo) this.computers.push(...usageDemoComputers(BASE_TIME))
    if (this.opts.signedIn) this.setSignedIn(options.email === undefined ? 'demo@mousse.dev' : options.email)
  }

  account(): AccountState { return this.accountState }

  onAccountChange(listener: (state: AccountState) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async signInWithPassword(email: string, password: string): Promise<void> {
    await sleep(this.opts.latencyMs)
    if (!email.includes('@')) throw new Error('Enter the email address of your Mousse ID.')
    if (!password || password === FAKE_PASSWORD_REJECTED) throw new Error('That email and password do not match a Mousse ID.')
    this.setSignedIn(email)
  }

  async signInWithGoogle(): Promise<void> {
    await sleep(this.opts.latencyMs)
    if (this.opts.googleSignIn === 'cancelled') throw new Error('Sign-in was cancelled when the browser closed.')
    if (this.opts.googleSignIn === 'failed') throw new Error('Google sign-in did not finish. Try again.')
    this.setSignedIn(FAKE_GOOGLE_EMAIL)
  }

  async signOut(): Promise<void> {
    this.accountState = { status: 'signed-out' }
    this.notify()
  }

  async openSignUp(): Promise<void> {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(`${FAKE_ID_ORIGIN}/sign-up`, '_blank', 'noopener')
    }
  }

  async listComputers(): Promise<Computer[]> {
    await sleep(this.opts.latencyMs)
    this.requireAccount()
    return this.computers.map((computer) => ({ ...computer }))
  }

  async enrollWithComputer(nodeId: string, _deviceName: string, onProgress: (progress: EnrollmentProgress) => void): Promise<void> {
    this.requireAccount()
    this.enrollRequests.push(nodeId)
    const computer = this.computers.find((entry) => entry.nodeId === nodeId)
    if (!computer) throw new Error('That computer is no longer on this account.')
    if (!computer.online) {
      onProgress({ stage: 'error', message: `${computer.name} is offline. Open Mousse on it and try again.` })
      throw new Error(`${computer.name} is offline.`)
    }
    await this.runStages(onProgress)
    // One join reaches every computer that shares the authority's list.
    for (const entry of this.computers) if (NETWORK.has(entry.nodeId) && NETWORK.has(nodeId)) entry.enrolled = true
    computer.enrolled = true
  }

  async joinPlan(): Promise<JoinPlan> {
    await sleep(this.opts.latencyMs)
    this.requireAccount()
    const authority = this.computers.find((entry) => entry.authority)
    if (!authority) return { status: 'none' }
    if (authority.enrolled) return { status: 'joined' }
    if (this.removed) return { status: 'removed', computer: authority.name }
    return { status: 'needed', target: { nodeId: authority.nodeId, name: authority.name, online: authority.online } }
  }

  async allowRejoin(): Promise<void> {
    this.removed = false
  }

  /** Sets a computer's presence, for tests. */
  setOnline(nodeId: string, online: boolean): void {
    const computer = this.computers.find((entry) => entry.nodeId === nodeId)
    if (computer) computer.online = online
  }

  async enrollFromQr(payload: string, onProgress: (progress: EnrollmentProgress) => void): Promise<void> {
    if (!payload.trim().startsWith('mousse://net/join')) {
      onProgress({ stage: 'error', message: 'This QR code is not a Mousse pairing code.' })
      throw new Error('This QR code is not a Mousse pairing code.')
    }
    const name = new URLSearchParams(payload.split('?')[1] ?? '').get('name') ?? 'Scanned computer'
    await this.runStages(onProgress)
    const nodeId = `node-qr-${this.computers.length}`
    this.computers.push({ nodeId, name, kind: 'computer', online: true, enrolled: true, lastSeenAt: Date.now() })
  }

  async openComputer(nodeId: string): Promise<ComputerSession> {
    await sleep(this.opts.latencyMs)
    this.requireAccount()
    const computer = this.computers.find((entry) => entry.nodeId === nodeId)
    if (!computer) throw new Error('That computer is no longer on this account.')
    if (!computer.online) throw new Error(`${computer.name} is offline.`)
    if (!computer.enrolled) throw new Error(`Add this phone to ${computer.name} first.`)
    let threads = this.threadsByNode.get(nodeId)
    if (!threads) this.threadsByNode.set(nodeId, (threads = initialThreads()))
    this.lastSession = new FakeSession(nodeId, threads, this.opts, this.menuSupport.get(nodeId))
    this.sessions.set(nodeId, this.lastSession)
    return this.lastSession
  }

  private readonly menuSupport = new Map<string, ThreadActionSupport>()
  /** What a computer's thread menu offers phones, for tests: an older Mousse offers neither extra. Applies to the next session. */
  setThreadMenuSupport(nodeId: string, support: ThreadActionSupport): void {
    this.menuSupport.set(nodeId, support)
  }

  /** The most recently opened session, for tests. */
  lastSession?: FakeSession
  /** The latest session of each computer, for tests. */
  readonly sessions = new Map<string, FakeSession>()

  private async runStages(onProgress: (progress: EnrollmentProgress) => void): Promise<void> {
    onProgress({ stage: 'requesting' })
    await sleep(this.opts.stageDelayMs)
    onProgress({ stage: 'waiting-approval', matchCode: FAKE_MATCH_CODE })
    await sleep(this.opts.stageDelayMs * 2)
    onProgress({ stage: 'connecting', matchCode: FAKE_MATCH_CODE })
    await sleep(this.opts.stageDelayMs)
    onProgress({ stage: 'done' })
  }

  private requireAccount(): void {
    if (this.accountState.status !== 'signed-in') throw new Error('Sign in to your Mousse ID first.')
  }

  private setSignedIn(email: string | null): void {
    this.accountState = {
      status: 'signed-in',
      // The real AppSession can report a null email; types.ts still says string (see the types.ts proposal).
      account: { id: email ? `acct-${email.toLowerCase()}` : 'acct-demo', email: email as string },
      idOrigin: FAKE_ID_ORIGIN
    }
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this.accountState)
  }
}

export function createFakeConnection(options?: FakeConnectionOptions): MousseConnection {
  return new FakeMousseConnection(options)
}

/** Generated titles the demo's Regenerate title picks from, in turn. */
const DEMO_TITLES = ['Tidy the thread list', 'Hold a thread for its options', 'Phone menu for threads']

/**
 * The demo computer's thread menu: the phone's own `SessionThreadActions` over a stand-in for the computer's RPCs,
 * answering in the desktop's shapes (net.info `remote` and `routed`, `{ thread }` replies, routed envelopes and the
 * `thread_busy` refusal), so the demo and tests go through the same requests a real computer receives.
 */
export class FakeThreadMenu extends SessionThreadActions {
  /** Every change asked of the computer, for tests (net.info is left out). */
  readonly calls: Array<{ method: string; threadId: string; value?: unknown; force?: true }> = []
  /** The next change fails with this message, for tests. */
  failNext?: string
  /** Threads the computer finds still running something though the list shows them idle (a background command), for tests. */
  readonly busyAlso = new Set<string>()
  /** The next change happens, but its answer is lost (`outcome_uncertain`), for tests. */
  uncertainNext = false
  private readonly expiry = new Map<string, { expiresAt: string; stopsRun: boolean }>()
  private titles = 0

  constructor(
    private readonly threads: ThreadSummary[],
    private readonly offered: ThreadActionSupport,
    private readonly latencyMs: number,
    private readonly changed: () => void,
    private readonly seen: (threadId: string) => void = () => undefined,
    /** Whether the thread still runs something, which an unforced archive refuses. */
    private readonly busy: (threadId: string) => boolean = () => false,
  ) {
    super((method, params) => this.answer(method, params))
  }

  expiryOf(threadId: string): { expiresAt?: string; expiryStopsRun?: boolean } {
    const entry = this.expiry.get(threadId)
    return entry ? { expiresAt: entry.expiresAt, ...(entry.stopsRun ? { expiryStopsRun: true } : {}) } : {}
  }

  /** net.info as the desktop answers it: the phone methods (`remote`) and the routed methods with their versions. */
  private info(): Record<string, unknown> {
    // `archiveGuard` off: a computer from before `threads.archive`, which takes only `threads.settle`.
    const remote = ['threads.rename', 'threads.pin', ...(this.offered.archiveGuard ? ['threads.archive'] : []), 'threads.settle']
    if (this.offered.regenerateTitle) remote.push('threads.regenerateTitle')
    if (this.offered.expiry) remote.push('threads.setExpiry')
    // A current desktop lists its routed methods to everyone, though a phone may call them only with `settings`.
    const routed: Record<string, number> = { 'threads.get': 1, 'threads.pin': 1, 'threads.markSeen': 1, 'threads.archive': 3 }
    return { v: 1, version: 'demo', remote, routed }
  }

  private async answer(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'net.info') return this.info()
    const threadId = String(params.threadId)
    // Reads, as the desktop answers a phone: not recorded as changes.
    if (method === 'threads.get') {
      const found = this.threads.find((entry) => entry.id === threadId)
      if (!found) throw new NetError('stream_unknown')
      return { thread: { id: threadId, title: found.title, ...(found.settled ? { settledAt: new Date().toISOString() } : {}) } }
    }
    if (method === 'orchestrator.isTurnActive') return { active: this.busy(threadId) }
    const routed = method.startsWith('routed.')
    // Every routed method needs the computer's `settings` grant; `markSeen` here stands for a phone given it.
    if (routed && !this.offered.markSeen) throw new NetError('forbidden')
    if (method === 'routed.threads.markSeen' && !this.threads.some((entry) => entry.id === threadId)) return { ok: true, result: { seen: false } }
    const value = 'pinned' in params ? params.pinned : 'archived' in params ? params.archived : 'settled' in params ? params.settled : 'name' in params ? params.name : 'expiresAt' in params ? params.expiresAt : undefined
    this.calls.push({ method, threadId, ...(value !== undefined ? { value } : {}), ...(params.force === true ? { force: true as const } : {}) })
    await sleep(method === 'threads.regenerateTitle' ? (this.latencyMs > 0 ? this.latencyMs + 900 : 0) : this.latencyMs)
    if (this.failNext) {
      const message = this.failNext
      this.failNext = undefined
      throw new Error(message)
    }
    const thread = this.threads.find((entry) => entry.id === threadId)
    const refuse = (code: string, message: string) => (routed ? { ok: false, error: { code, message } } : { ok: false, error: message })
    if (!thread) return refuse('thread_not_found', 'This thread is gone from the computer.')
    const done = (result: unknown = { thread: { id: threadId } }) => {
      this.changed()
      if (this.uncertainNext) {
        this.uncertainNext = false
        throw new NetError('outcome_uncertain')
      }
      return routed ? { ok: true, result } : result
    }
    switch (method) {
      case 'threads.rename': thread.title = String(params.name); return done()
      case 'threads.pin': thread.pinned = params.pinned === true; return done()
      case 'threads.settle': thread.settled = params.settled === true; return done()
      case 'threads.archive':
        // The computer's `thread_busy` reaches a phone as `outcome_uncertain`: a change it refused, unnamed.
        if (params.archived === true && params.force !== true && !thread.settled && (this.busy(threadId) || this.busyAlso.has(threadId)))
          throw new NetError('outcome_uncertain')
        thread.settled = params.archived === true
        return done()
      case 'routed.threads.markSeen': this.seen(threadId); return done({ seen: true })
      case 'threads.regenerateTitle':
        if (!this.offered.regenerateTitle) throw new Error('unknown_method')
        thread.title = DEMO_TITLES[this.titles++ % DEMO_TITLES.length]!
        return done()
      case 'threads.setExpiry': {
        if (!this.offered.expiry) throw new Error('unknown_method')
        const at = typeof params.expiresAt === 'string' ? params.expiresAt : null
        if (at) this.expiry.set(threadId, { expiresAt: at, stopsRun: params.stopsRun === true })
        else this.expiry.delete(threadId)
        return done()
      }
    }
    throw new Error('unknown_method')
  }
}

/** Where the computer keeps a file sent to a thread, as its attached-files line names it. */
function fakeAttachmentPath(threadId: string, name: string): string {
  return `/tmp/mousse-attachments/${threadId}/${Math.random().toString(36).slice(2, 10)}-${name}`
}
