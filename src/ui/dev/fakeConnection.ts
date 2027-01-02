// A deterministic, in-memory MousseConnection for development, screenshots and
// UI tests. It simulates sign-in, enrollment stages and streamed replies; it
// never touches the network. Replace it with the real connection in main.tsx.
import { replyWords } from '../../connection/chatOnly'
import type { HeardPart } from '../../connection/heardReply'
import type { VoiceAsk, VoiceValues } from '../../connection/voiceAsk'
import { CHAT_ONLY_REPLY, chatOnlyDemoOn, replyDemoOn, replyDemoThreadItems } from './replyDemo'
import type { AccountComputersApi } from '../../connection/accountComputers'
import { registerQuote } from '../lib/composerQuotes'
import { FakeLinkPreviews } from './fakeLinkPreviews'
import { FakeUsageLimits, USAGE_DEMO_BOTLESS, usageDemoComputers } from './fakeUsageLimits'
import { FakeBots, demoQuotesOf, fakeUpload } from './fakeBots'
import { demoBotComputers, demoBotsOn } from './fakeBotComputers'
import { THREAD_FILES_MAX, THREAD_FILES_MAX_BYTES, type ThreadFilesSupport } from '../../connection/threadFiles'
import type {
  ChatItem,
  ImageAttachment,
  ComposerOptions,
  TurnSetupStep,
  Computer,
  ComputerLists,
  ComputerSession,
  ContextUsage,
  ModelChoice,
  NewThread,
  PermissionMode,
  QueuedMessage,
  QueueEditResult,
  SendOptions,
  SteerOptions,
  SteerQueued,
  SteerWait,
  SteerWaitRef,
  ThreadDetails,
  ListChat,
  ListThread,
  ListsHandlers,
  ThreadStatus,
  MousseConnection,
  Project,
  SessionEndReason,
  PendingQuestions,
  QuestionAnswerOutcome,
  QuestionAnswers,
  SessionState,
  ThreadDisplayState,
  ThreadHide,
  ThreadSummary
} from '../../connection/types'
import { isSteerNotReady, isUncertain, replyGone } from '../../connection/types'
import { NOTICE_THREAD_ID, noticeThreadItems } from './noticeThread'
import { AGENT_THREAD_ID, agentThreadItems, agentThreadQueue } from './agentThread'
import { FakeSecretRequests, FakeThreadSecretShares, SECRET_THREAD_ID, secretThreadItems } from './secretDemo'
import { liveStepsDemo } from './stepsDemo'
import { demoLongReply, LONG_MESSAGES_THREAD_ID, longMessageItems } from './longMessages'
import { LONG_THREAD_ID, LONG_THREAD_PAGE_MESSAGES, LONG_THREAD_PAGE_TURNS, LONG_THREAD_QUOTE, longTurnSize, LONG_THREAD_SNAPSHOT_TURNS, LONG_THREAD_TURNS, longThreadItems } from './longThread'
import { SHOWCASE_APPROVAL_THREAD_ID, SHOWCASE_LIVE_THREAD_ID, SHOWCASE_THREAD_ID, answeredItem, showcaseApprovalItems, showcaseApprovalQuestions, showcaseItems, showcaseLiveItems, showcaseQuestions } from './timelineShowcase'
import { FakeComputerSpeech } from './fakeSpeech'
import { NetError } from '../../net/errors'
import { foldItems, toChatItem } from '../../connection/timelineItems'
import { withoutAttachedFiles } from '../../connection/attachedFilesMarker'
import type { ThreadPicture } from '../../connection/threadPictures'
import { SessionThreadActions, type ThreadActionSupport } from '../../connection/threadActions'
import { endUpload, reportUpload } from '../../connection/uploadProgress'
import { FakeTerminals } from './fakeTerminals'
import { FakeThreadGit } from './fakeThreadGit'
import { FakeFiles } from './fakeFiles'
import { fakeFolders } from './fakeFolders'
import type { FolderList } from '../../connection/folders'
import { FakeGitHub, fakeThreadPullRequests } from './fakeGitHub'
import { FakeThreadPanels } from './fakePanels'
import { FakeQuickActions } from './fakeQuickActions'
import { FakeBackground, type FakeBlocker } from './fakeBackground'
import { sentFilesDemoItems } from './sentFilesDemo'
import { fakeSpeedEngine } from './fakeSpeed'
import { PERMISSION_META } from '../components/ComposerSheets'
import { fakeReaderSession } from './fakeReader'
import { accessOf, type Access, type AccessLevel } from '../../net/accessByPerson'

export interface FakeConnectionOptions {
  /** Start with the demo computers paired, so the app opens past its first screen. */
  signedIn?: boolean
  /** Kept for older tests: no longer used. */
  stageDelayMs?: number
  /** Delay between streamed reply chunks, in ms. */
  tickMs?: number
  /** Delay for network-ish calls such as listing, in ms. */
  latencyMs?: number
  /** How long the computer takes to take a thread's message, in ms (default `latencyMs`), so a slow send can be seen. */
  sendMs?: number
  /** Reference time for the demo timestamps; defaults to now. */
  now?: number
  /** How long a message's pictures and files take to go up, in ms (default 0), so the upload's progress can be seen. */
  uploadMs?: number
  /** How long the phone reads them before they go up, in ms (default 0), as it does a large video. */
  prepareMs?: number
  /**
   * The computer keeps each message sent to a bot, but its answer never comes back: each send runs out of time after
   * 30 seconds, as from a computer too busy to answer.
   */
  lostBotAnswers?: boolean
  /** How long the computer takes to answer a message sent to a bot, in ms (default 0), so a slow send can be seen. */
  botSendMs?: number
  /**
   * For this long after the first message sent to a bot, in ms, the computer can't be reached: each send fails on its
   * way and nothing is kept, so a send that fails for real, and its Retry, can be seen.
   */
  botSendDownMs?: number
  /** Studio Mac goes offline this long after the start, in ms (default 0: it stays), as when it is shut (`goOffline`). */
  offlineAfterMs?: number
  /**
   * How long the computer takes to set up a new thread's first turn (making its worktree) before the message shows
   * and the reply starts, in ms (default 0), as a real computer does on a large project.
   */
  startMs?: number
  /** How long a steer waits before the running reply reads it, in ms (default 2000), as while a command runs. */
  steerReadMs?: number
  /** The command a steer waits for, as the computer says it; without it a steer waits and nothing is said of why. */
  steerWaitsFor?: string
  /** How long the read aloud voice takes for each character, in ms (default 0: a moment), so a read lasts as a real one. */
  speakMsPerChar?: number
  /** The Usage limits demo: more computers, one without bots (`fakeUsageLimits.ts`). */
  usageDemo?: boolean
  /** The Bots tab with several computers of each kind, in place of the demo's own (`fakeBotComputers.ts`). */
  botComputers?: boolean
  /** Each computer has 14 projects, for a long Project sheet. */
  manyProjects?: boolean
  /** Studio Mac has 300 more threads; "Weekly report" has a wake-up set and "Dev server" runs a command, so neither archives. */
  manyThreads?: boolean
  /** The redesign thread's background work changes this often (fakeBackground.ts). */
  workMs?: number
  /** The computers have listened and spoken before: models on them, online ones, and a voice picked (fakeSpeech.ts). */
  speechSet?: boolean
  /** What Studio Mac gives whoever holds this phone (`fakeReader.ts`); everything without it. */
  access?: AccessLevel
  /** The Plus account's computers (`fakeAccounts.ts`). */
  accounts?: AccountComputersApi
}

/** Demo timestamps are relative to when the fake was created. */
let BASE_TIME = Date.now()

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** As the computer: a setup step shows once it has taken this long (OrchestratorService `SETUP_STEP_SHOWN_MS`). */
const SETUP_STEP_SHOWN_MS = 1_000

function initialComputers(): Computer[] {
  return [
    { nodeId: 'node-studio', name: 'Studio Mac', kind: 'computer', online: true, enrolled: true, authority: true, lastSeenAt: BASE_TIME },
    { nodeId: 'node-workstation', name: 'Linux workstation', kind: 'computer', online: true, enrolled: false, lastSeenAt: BASE_TIME },
    { nodeId: 'node-laptop', name: 'Travel laptop', kind: 'computer', online: false, enrolled: true, lastSeenAt: BASE_TIME - 3 * 86_400_000 },
    { nodeId: 'node-pixel', name: 'Pixel 9', kind: 'phone', online: true, enrolled: false, lastSeenAt: BASE_TIME }
  ]
}

const PROJECTS: Project[] = [
  { id: 'p-mousse', name: 'mousse', path: '~/code/mousse' },
  { id: 'p-client', name: 'mousse-client', path: '~/code/mousse-client' },
  { id: 'p-site', name: 'website', path: '~/code/website' }
]

const MORE_PROJECTS: Project[] = ['Billing export', 'design-tokens', 'Garden planner', 'invoice-reader', 'Kitchen timer', 'map-tiles', 'photo-sorter', 'Reading list', 'status-page', 'Travel diary', 'weather-widget']
  .map((name) => ({ id: `p-${name.toLowerCase().replace(' ', '-')}`, name, path: `~/code/${name.toLowerCase().replace(' ', '-')}` }))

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
    { id: LIMIT_OLD_THREAD_ID, projectId: 'p-mousse', title: 'Usage limit from an older computer', updatedAt: BASE_TIME - 83 * 3_600_000 },
    { id: BLOCKED_THREAD_ID, projectId: 'p-site', title: 'Rebuild the recipe page', updatedAt: BASE_TIME - 84 * 3_600_000 }
  ]
}

const LONG_LIST_TITLES = ['Weekly report', 'Dev server', 'Fix the sign-in button', 'Shorter onboarding', 'Dark mode colours', 'Search by date', 'Export to CSV', 'Faster first load', 'Rename the tabs', 'Clean up old flags', 'Print view for recipes', 'Holiday opening hours']

/** `manyThreads`: a long list, the newest a minute old. */
function longList(): ThreadSummary[] {
  return Array.from({ length: 300 }, (_, i) => ({
    id: `t-long-${i}`,
    projectId: PROJECTS[i % PROJECTS.length]!.id,
    title: LONG_LIST_TITLES[i] ?? `${LONG_LIST_TITLES[2 + (i % (LONG_LIST_TITLES.length - 2))]!} ${i}`,
    updatedAt: BASE_TIME - (i + 1) * 60_000,
  }))
}

/** Messages waiting in the showcase thread's queue, for screenshots of the queue at the end of the conversation. */
function showcaseQueue(): QueuedMessage[] {
  return [
    { id: 'q-show-1', content: 'Then move the reconnecting pill above the composer, as we discussed.', enqueuedAt: BASE_TIME - 60_000, intent: 'normal', state: 'pending' },
    { id: 'q-show-2', content: 'And add a test for the retry backoff:\n- first retry after 1 s\n- then double up to 30 s', enqueuedAt: BASE_TIME - 30_000, intent: 'normal', state: 'pending' }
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
/** A thread a restart cut off, whose folder has not answered since: nothing sent to it starts until its second Retry. */
const BLOCKED_THREAD_ID = 't-blocked'
const BLOCKED_REASON = "The folder /Volumes/work/site on Studio Mac isn't answering. macOS may be waiting for someone to answer a permission window on that computer's screen: answer it, then try again."

function blockedItems(): ChatItem[] {
  const at = BASE_TIME - 84 * 3_600_000
  const run = { turnId: 'run-blocked' }
  const said = (id: string, text: string, after: number): ChatItem => ({ id, role: 'assistant', kind: 'message', text, createdAt: at + after * 1000, status: 'done', ...run })
  const steer = (id: string, text: string, after: number): ChatItem => ({ id, role: 'user', kind: 'message', text, createdAt: at + after * 1000, status: 'done', steered: true, ...run })
  const command = (id: string, line: string, after: number, failed = false): ChatItem => ({
    id, role: 'tool', kind: 'tool', text: '', createdAt: at + after * 1000, status: failed ? 'error' : 'done', ...run,
    tool: { name: 'Bash', title: 'Run', summary: '', details: [], input: { command: line }, output: { stdout: failed ? 'Timed out' : 'ok', exitCode: failed ? 1 : 0 } },
  })
  return [
    { id: 'blocked-u1', role: 'user', kind: 'message', text: 'Rebuild the recipe page from scratch. Take the time you need.', createdAt: at, status: 'done', ...run },
    said('blocked-a1', 'I will look at the current page first, then build the new one.', 20),
    command('blocked-t1', 'npm run dev', 30),
    steer('blocked-u2', 'Large photos, please.', 60),
    steer('blocked-u3', 'And it must work on a small phone.', 75),
    command('blocked-t2', 'npm run screenshots', 90, true),
    said('blocked-a2', 'The screenshots timed out, so I will try them one by one.', 100),
    command('blocked-t3', 'npm run screenshots -- --one', 110),
    { id: 'blocked-end', role: 'system', kind: 'message', text: 'Turn interrupted by a Mousse restart.', createdAt: at + 130_000, status: 'done', turnEnd: { cause: 'daemon_restart' }, ...run },
  ]
}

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
  if (threadId === BLOCKED_THREAD_ID) return blockedItems()
  if (threadId === SHOWCASE_THREAD_ID) return showcaseItems(BASE_TIME)
  if (threadId === NOTICE_THREAD_ID) return noticeThreadItems(BASE_TIME)
  if (threadId === AGENT_THREAD_ID) return agentThreadItems(BASE_TIME)
  if (threadId === SECRET_THREAD_ID) return secretThreadItems(BASE_TIME)
  if (threadId === LONG_MESSAGES_THREAD_ID) return longMessageItems(BASE_TIME)
  if (threadId === LONG_THREAD_ID) registerQuote(LONG_THREAD_QUOTE)
  // `?replies`: its last messages quote a far-back reply as the desktop does, and words no message has (replyDemo.ts).
  if (threadId === LONG_THREAD_ID && replyDemoOn()) return [...longThreadItems(BASE_TIME, LONG_THREAD_TURNS - LONG_THREAD_SNAPSHOT_TURNS, LONG_THREAD_TURNS), ...replyDemoThreadItems(BASE_TIME + 60_000)]
  if (threadId === LONG_THREAD_ID) return longThreadItems(BASE_TIME, LONG_THREAD_TURNS - LONG_THREAD_SNAPSHOT_TURNS, LONG_THREAD_TURNS)
  if (threadId === SHOWCASE_LIVE_THREAD_ID) return showcaseLiveItems(Date.now())
  if (threadId === SHOWCASE_APPROVAL_THREAD_ID) return showcaseApprovalItems(Date.now())
  if (threadId === 't-redesign') {
    return [
      { id: 'i1', role: 'user', text: 'Make the phone app look like the desktop: same tokens, Geist, Hugeicons.', createdAt: BASE_TIME - 9 * 60_000, status: 'done' },
      { id: 'i2', role: 'tool', toolName: 'read_file', text: 'src/renderer/styles/polish.css\n1196 lines', createdAt: BASE_TIME - 8 * 60_000, status: 'done' },
      { id: 'i3', role: 'assistant', text: 'I read the desktop tokens. The phone app now uses the mousse dark surfaces, the raised composer with its specular rim, and the same accent ramp. It follows [the relay work](mousse://thread/cmp_0123456789abcdefghjkmnpqrs:t-relay) and <mousse://thread/t-voices>; [@Pip](mousse://bot/bot-inbox) sorts the follow-ups. mousse://thread/t-private and mousse://thread/nod_abcdefghjkmnpqrstvwxyz0123:t-far stay on the computer. The desktop side is in https://github.com/mousse-agent/mousse/pull/2931.', createdAt: BASE_TIME - 7 * 60_000, status: 'done' },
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

const DEFAULT_MODE: PermissionMode = 'accept_edits'
/** Projects with a default mode of their own. */
const PROJECT_MODES: Record<string, PermissionMode> = { 'p-site': 'ask' }
const defaultModeOf = (projectId = ''): PermissionMode => PROJECT_MODES[projectId] ?? DEFAULT_MODE

/** The demo computer's models: two model APIs and three agents (two accounts of Claude Code), efforts, a Fast variant and a long-context variant. */
export const FAKE_COMPOSER_OPTIONS: ComposerOptions = {
  providers: [
    {
      id: 'anthropic',
      instanceId: 'pi:anthropic',
      label: 'Anthropic',
      modes: ['ask', 'accept_edits', 'auto', 'full'],
      models: [
        { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'claude-opus-4-8:fast', label: 'Claude Opus 4.8 (fast)', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], speed: 'fast' },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 @ 200K', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-sonnet-4-6@1m', label: 'Claude Sonnet 4.6 @ 1M', efforts: ['low', 'medium', 'high'] },
        { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', efforts: [] }
      ]
    },
    {
      id: 'openai',
      instanceId: 'pi:openai',
      label: 'OpenAI',
      modes: ['ask', 'accept_edits', 'full'],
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
      modes: ['ask', 'accept_edits', 'auto', 'full'],
      models: [
        { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: ['low', 'medium', 'high'] }
      ]
    },
    {
      id: 'claude',
      instanceId: 'claude:work',
      label: 'Claude Code 2',
      modes: ['ask', 'accept_edits', 'auto', 'full'],
      models: [
        { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', efforts: ['low', 'medium', 'high'] }
      ]
    },
    {
      id: 'antigravity',
      instanceId: 'antigravity',
      label: 'Antigravity',
      modes: ['ask', 'full'],
      models: [
        { id: 'gemini-3-pro', label: 'Gemini 3 Pro', efforts: ['low', 'high'] },
        { id: 'claude-sonnet-4-6-thinking', label: 'Claude Sonnet 4.6 (Thinking)', efforts: [] }
      ]
    }
  ],
  defaultModel: { instanceId: 'pi:anthropic', model: 'claude-opus-4-8', effort: 'high' },
  modes: ['plan', 'agent', 'build'],
  permission: { defaultMode: DEFAULT_MODE },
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function replyFor(text: string): string {
  if (chatOnlyDemoOn()) return CHAT_ONLY_REPLY
  const long = demoLongReply()
  if (long) return long.whole
  const { quotes, words } = demoQuotesOf(text)
  if (quotes.length) {
    const more = quotes.length > 1 ? ` and ${quotes.length - 1} more passage${quotes.length > 2 ? 's' : ''}` : ''
    return `You replied to “${quotes[0]!.slice(0, 60)}”${more}. ${words ? `About "${words.slice(0, 48)}": ` : ''}I will look at that part again and report back.`
  }
  return `Here is the plan for "${text.slice(0, 48)}": I will look at the relevant files, make the change, and run the focused tests before reporting back.`
}

export class FakeSession implements ComputerSession {
  /** As a computer says it: the level alone. */
  readonly access: Access = accessOf({ level: 'full' })!
  private sessionState: SessionState = 'open'
  private stateListeners = new Set<(state: SessionState) => void>()
  private items = new Map<string, ChatItem[]>()
  private watchers = new Map<string, Set<(items: ChatItem[], state?: ThreadDisplayState) => void>>()
  private questions = new Map<string, PendingQuestions[]>([[SHOWCASE_THREAD_ID, showcaseQuestions()], [SHOWCASE_APPROVAL_THREAD_ID, showcaseApprovalQuestions()]])
  private streams = new Map<string, ReturnType<typeof setInterval>>()
  private nextId = 1
  private endedWith?: string
  private endedAs: SessionEndReason = 'ended'
  private listWatchers = new Set<ListsHandlers>()
  private chats = initialChats()
  private projects: Project[]
  /** Threads whose last turn finished and that show "Done" until their next turn. */
  private done = new Set<string>(['t-relay'])
  private waiting = new Set<string>(['t-voices'])
  private models = new Map<string, ModelChoice>()
  private queues = new Map<string, QueuedMessage[]>([[SHOWCASE_THREAD_ID, showcaseQueue()], [AGENT_THREAD_ID, agentThreadQueue(BASE_TIME)]])
  /** The computer's speech models (dictation and read aloud). */
  readonly speech: FakeComputerSpeech
  /** The owner's bots on this computer. */
  readonly bots: FakeBots
  /** The computer's limits (`usage.limits`), in the Usage limits demo. */
  readonly usageLimits?: FakeUsageLimits
  /** What links in messages show: made-up posts. */
  readonly linkPreviews: FakeLinkPreviews
  /** The thread menu: rename, pin, archive, regenerate title, delete after. */
  readonly threadMenu: FakeThreadMenu
  /** The threads' terminals; the redesign thread has one with a little history. */
  readonly terminals: FakeTerminals
  /** The threads' folders: one small project for every thread. */
  readonly files: FakeFiles
  /** The threads' changes, pull request and browser. */
  readonly panels: FakeThreadPanels
  readonly github: FakeGitHub
  /** What the threads have to commit, and their branches. */
  readonly git: FakeThreadGit
  /** The projects' quick actions: the phone app's project has one of each kind. */
  readonly quickActions: FakeQuickActions
  /** What the threads run in the background: the redesign thread runs a subagent, a command, a monitor and a wake-up. */
  readonly background: FakeBackground
  /** A thread's requests for a secret: the demo thread has one waiting. Studio Mac also takes keys pasted in a composer. */
  readonly secretRequests = new FakeSecretRequests((threadId) => {
    const list = this.itemsFor(threadId)
    // One answer ends one waiting call; the turn goes on once none waits.
    const waiting = list.find((item) => item.tool?.rawName === 'secret_request' && item.status === 'streaming')
    if (waiting) waiting.status = 'done'
    this.emit(threadId)
    // A message queued while the requests waited goes on now.
    if (!list.some((item) => item.tool?.rawName === 'secret_request' && item.status === 'streaming')) this.drain(threadId)
  }, () => this.nodeId === 'node-studio')
  /** The secrets shared with a thread by `/secform`: each leaves the computer's line in it. */
  readonly secretShares = new FakeThreadSecretShares((threadId, { shareId, names }) => {
    const item = toChatItem({ id: `s${this.nextId++}`, role: 'system', content: `The user shared secrets with you. Names: ${names.join(', ')}.`, timestamp: new Date().toISOString(), secretShare: { shareId, names } })
    if (item) this.itemsFor(threadId).push(item)
    this.emit(threadId)
  }, 300)
  /** Each thread's goal (`/goal`). */
  readonly goals = new Map<string, string>()
  /** Every send, queued message and steer, with its options, for tests. */
  readonly sent: Array<{ kind: 'send' | 'queue' | 'steer'; threadId: string; text: string; options?: SendOptions | SteerOptions }> = []
  /** What voice chat told was not heard of a thread's replies, for tests. */
  readonly heardNotes: Array<{ threadId: string; parts: readonly HeardPart[] }> = []
  /** Threads voice chat asked to get ready, in order. */
  readonly prepared: string[] = []
  private readonly voiceAskHearers = new Set<{ threadId: string; listener: (ask: VoiceAsk) => void }>()
  /** What this phone answered the agents' voice tools, for tests. */
  readonly voiceAnswers: Array<{ threadId: string; askId: string; values: VoiceValues }> = []
  /** The thread's agent asks something of voice chat, for tests. */
  askVoice(threadId: string, ask: VoiceAsk): void {
    for (const hearer of [...this.voiceAskHearers]) if (hearer.threadId === threadId) hearer.listener(ask)
  }
  /** What each new thread was created with, for tests. */
  readonly created: Array<{ projectId: string; title?: string; worktreeEnabled?: boolean; baseBranch?: string }> = []
  /**
   * Threads made here under the default name that nothing was sent to yet: listed as not started, as the computer lists
   * an empty draft. One made with its own title is listed as started at once, as there.
   */
  private readonly unstarted = new Set<string>()
  /** What `projectBranches` answers; null as a computer without the call. */
  branches: { current: string | null; branches: string[] } | null = { current: 'main', branches: ['main', 'feature/login'] }

  constructor(readonly nodeId: string, private threads: ThreadSummary[], private opts: Required<Omit<FakeConnectionOptions, 'now' | 'email' | 'accounts'>>, menuSupport: ThreadActionSupport = { regenerateTitle: true, expiry: true, markSeen: false, archiveGuard: true, mute: true, hide: true }) {
    this.projects = [...PROJECTS, ...(opts.manyProjects ? MORE_PROJECTS : [])].map((project) => ({ ...project }))
    // By name, so the busy ones are not on top by themselves.
    if (opts.manyProjects) this.projects.sort((a, b) => a.name.localeCompare(b.name))
    this.speech = new FakeComputerSpeech(5, opts.speakMsPerChar, opts.speechSet)
    this.bots = new FakeBots(() => this.emitLists(), undefined, opts.botComputers ? demoBotsOn(nodeId, BASE_TIME) : opts.usageDemo && USAGE_DEMO_BOTLESS.has(nodeId) ? [] : undefined)
    this.linkPreviews = new FakeLinkPreviews(opts.latencyMs)
    if (opts.usageDemo) this.usageLimits = new FakeUsageLimits(nodeId, opts.latencyMs)
    this.threadMenu = new FakeThreadMenu(threads, menuSupport, opts.latencyMs, () => this.emitLists(), (threadId) => this.done.delete(threadId), (threadId) => this.isActive(threadId), (threadId) => this.background.blockers(threadId))
    this.files = new FakeFiles(opts.latencyMs)
    this.panels = new FakeThreadPanels(opts.latencyMs)
    this.github = new FakeGitHub(opts.latencyMs)
    this.github.tell = (threadId, line) => {
      const item = toChatItem({ id: `w${this.nextId++}`, role: 'system', content: `<pull_request_update>${line}</pull_request_update>`, noticeLine: line, timestamp: new Date().toISOString() })
      if (item) this.itemsFor(threadId).push(item)
      this.emit(threadId)
    }
    this.git = new FakeThreadGit(opts.latencyMs, (threadId) => this.isActive(threadId), this.github)
    this.panels.uncommitted = (threadId, path) => this.git.sides(threadId, path)
    this.quickActions = new FakeQuickActions(opts.latencyMs)
    this.background = new FakeBackground(opts.latencyMs)
    if (opts.manyThreads && nodeId === 'node-studio') this.background.addLongListWork()
    if (opts.workMs && nodeId === 'node-studio') this.background.changeWork(opts.workMs)
    this.terminals = new FakeTerminals(opts.latencyMs, [{ threadId: 't-redesign', history: '$ npm test\r\n Test Files  64 passed (64)\r\n      Tests  551 passed (551)\r\n' }])
    this.bots.uploadMs = opts.uploadMs
    this.bots.lostAnswers = opts.lostBotAnswers
    this.bots.sendMs = opts.botSendMs
    this.bots.downMs = opts.botSendDownMs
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
      else if (thread.id === BLOCKED_THREAD_ID && this.blocked) status[thread.id] = { state: 'failed', error: BLOCKED_REASON }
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
        ...(this.sideChats.has(thread.id) ? { sideChat: true, sideOf: this.sideChats.get(thread.id)! } : {}),
        ...this.threadMenu.expiryOf(thread.id),
        ...this.threadMenu.muteHideOf(thread.id),
        ...(SECRET_WAITING.has(thread.id) ? { openSecretRequests: 1 } : {}),
        ...(fakeThreadPullRequests(thread.id) ? { pullRequests: fakeThreadPullRequests(thread.id) } : {}),
        ...(thread.id === BLOCKED_THREAD_ID && this.blocked ? { setupFailure: { reason: BLOCKED_REASON, at: this.blocked.at, retryable: true } } : {})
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

  async archivedThreads(): Promise<ListThread[]> {
    await sleep(this.opts.latencyMs)
    return this.lists().threads.filter((thread) => thread.settled)
  }

  async projectBranches(_projectId: string): Promise<{ current: string | null; branches: string[] } | null> {
    await sleep(this.opts.latencyMs)
    return this.branches
  }

  async createThread({ clientRequestId: _key, model, permissionMode: picked, ...input }: NewThread): Promise<ThreadSummary> {
    await sleep(this.opts.latencyMs)
    const permissionMode = picked ?? defaultModeOf(input.projectId)
    this.requireMode(model, permissionMode)
    this.created.push({ ...input })
    const thread: ThreadSummary = {
      id: `t-new-${this.nextId++}`,
      projectId: input.projectId,
      title: input.title?.trim() || 'New thread',
      updatedAt: Date.now()
    }
    this.threads.unshift(thread)
    this.items.set(thread.id, [])
    if (model) this.models.set(thread.id, { ...model })
    this.permissionModes.set(thread.id, permissionMode)
    if (this.opts.startMs > 0) this.unset.add(thread.id)
    if (!input.title?.trim() || /^new (thread|chat)$/i.test(input.title.trim())) this.unstarted.add(thread.id)
    this.emitLists()
    return { ...thread }
  }

  async browseFolders(path?: string): Promise<FolderList> {
    await sleep(this.opts.latencyMs)
    return fakeFolders(path)
  }

  /** Opens any full path as a project, as a computer would a folder that exists; a relative path is refused. */
  async openProject(path: string): Promise<Project> {
    await sleep(this.opts.latencyMs)
    const trimmed = path.trim().replace(/\/+$/, '')
    if (!trimmed.startsWith('/') && !trimmed.startsWith('~/')) throw new NetError('invalid_params', 'Enter the full path of a folder, starting from the root.')
    const existing = this.projects.find((project) => project.path === trimmed)
    if (existing) return { ...existing }
    const project: Project = { id: `p-new-${this.nextId++}`, name: trimmed.split('/').pop() || trimmed, path: trimmed }
    this.projects.push(project)
    this.emitLists()
    return { ...project }
  }

  openThread(threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void): () => void {
    let left = false
    void sleep(this.opts.latencyMs).then(() => { if (!left) this.showThread(threadId, onItems) })
    return () => {
      left = true
      this.watchers.get(threadId)?.delete(onItems)
    }
  }

  private showThread(threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void): void {
    const list = this.itemsFor(threadId)
    let set = this.watchers.get(threadId)
    if (!set) this.watchers.set(threadId, (set = new Set()))
    set.add(onItems)
    onItems(list.map((item) => ({ ...item })), this.displayFor(threadId))
    // The demo thread is mid-turn when first opened.
    const last = list[list.length - 1]
    if (last?.status === 'streaming' && !this.streams.has(threadId) && threadId !== SHOWCASE_LIVE_THREAD_ID && threadId !== SHOWCASE_APPROVAL_THREAD_ID && threadId !== SECRET_THREAD_ID) {
      this.stream(threadId, last.id, `${last.text}. The thread list moves to the left at 768px and wider, and the open thread fills the rest.`)
    }
  }

  /** A message's pictures and files going up, reported by its key too, as the real session does (`RealComputerSession.chatExtras`). */
  private async upload(options?: SendOptions): Promise<void> {
    if ((!options?.images?.length && !options?.files?.length) || (!this.opts.uploadMs && !this.opts.prepareMs)) return
    const key = options.clientRequestId
    if (key) reportUpload(key, 0, 100)
    try {
      await sleep(this.opts.prepareMs)
      await fakeUpload(this.opts.uploadMs, (sent, total) => {
        if (key) reportUpload(key, sent, total)
        options.onProgress?.(sent, total)
      })
    } finally {
      if (key) endUpload(key)
    }
  }

  async send(threadId: string, text: string, options?: SendOptions): Promise<void> {
    await this.upload(options)
    await sleep(this.opts.sendMs)
    if (this.isActive(threadId)) throw new Error('A turn is already running in this thread.')
    if (options?.permissionMode) {
      this.requireMode(this.models.get(threadId), options.permissionMode)
      this.permissionModes.set(threadId, options.permissionMode)
    }
    this.unsentForks.delete(threadId)
    this.sent.push({ kind: 'send', threadId, text, ...(options ? { options } : {}) })
    this.unstarted.delete(threadId)
    const runId = `run-${this.nextId++}`
    if (threadId === BLOCKED_THREAD_ID && this.blocked) {
      this.blocked.kept.push(text)
      options?.accepted?.({ runId })
      this.tryBlocked(runId)
      return
    }
    // Like the computer, a new thread's first turn is set up first (its worktree made): the message is taken at once,
    // and shows, with the reply, only once that is done. Its step shows after a moment.
    if (this.unset.delete(threadId)) {
      const entry: { runId: string; setup?: TurnSetupStep } = { runId }
      this.settingUp.set(threadId, entry)
      options?.accepted?.({ runId })
      this.emit(threadId)
      this.emitLists()
      setTimeout(() => {
        if (this.settingUp.get(threadId) !== entry) return
        entry.setup = 'worktree'
        this.emit(threadId)
      }, Math.min(SETUP_STEP_SHOWN_MS, this.opts.startMs))
      setTimeout(() => {
        if (this.settingUp.get(threadId) !== entry) return
        this.settingUp.delete(threadId)
        this.beginTurn(threadId, text, options, runId)
      }, this.opts.startMs)
      return
    }
    this.beginTurn(threadId, text, options, runId)
  }

  /** The computer's turn for a message it took: the message shows, then the reply streams. */
  private beginTurn(threadId: string, content: string, options: SendOptions | undefined, runId: string): void {
    // The person's turn lets go what a Stop held: it goes after this reply.
    const held = this.queues.get(threadId)
    if (held?.some((item) => item.heldAfterStop)) this.queues.set(threadId, held.map(({ heldAfterStop: _held, ...item }) => item))
    const now = Date.now()
    const list = this.itemsFor(threadId)
    // As the session shows it: pictures beside the text, and other files by the attached-files line, which a message
    // from the queue already has.
    const { text, files: named } = withoutAttachedFiles(content)
    const files = [...named, ...(options?.files ?? []).map((file) => ({ name: file.name, path: fakeAttachmentPath(threadId, file.name) }))]
    const images = (options?.images ?? []).map(({ name, mimeType, data }) => ({ name, mimeType, data }))
    list.push({ id: `u${this.nextId++}`, role: 'user', text, turnId: runId, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}), createdAt: now, status: 'done' })
    const moments = liveStepsDemo(runId, now)
    if (!moments) list.push({ id: `tool${this.nextId++}`, role: 'tool', toolName: 'search_files', text: `query: ${text.slice(0, 32)}\n3 matches`, createdAt: now + 1, status: 'done' })
    const assistantId = `a${this.nextId++}`
    const answer = () => { list.push({ id: assistantId, role: 'assistant', text: demoLongReply()?.written ?? '', createdAt: Date.now() + 2, status: 'streaming' }) }
    if (!moments) answer()
    this.runIds.set(threadId, runId)
    // With `?stepsDemo`, what the turn does before it answers plays first.
    if (moments) this.streams.set(threadId, setInterval(() => {
      const moment = moments[0]
      if (!moment) {
        clearInterval(this.streams.get(threadId))
        answer()
        return this.stream(threadId, assistantId, replyFor(text))
      }
      if (Date.now() - now < moment.at) return
      moments.shift()
      moment.change?.(list)
      this.turnNow.set(threadId, { phase: moment.phase, ...(moment.step ? { step: moment.step } : {}) })
      this.emit(threadId)
    }, 50))
    options?.accepted?.({ runId })
    this.touch(threadId)
    this.done.delete(threadId)
    this.waiting.delete(threadId)
    this.emit(threadId)
    if (!moments) this.stream(threadId, assistantId, replyFor(text))
    this.emitLists()
  }

  async abort(threadId: string): Promise<void> {
    if (!this.isActive(threadId)) return
    clearInterval(this.streams.get(threadId))
    this.streams.delete(threadId)
    this.turnNow.delete(threadId)
    this.runIds.delete(threadId)
    // Like the computer: what waited stays, held, until the person's next message or their Send now.
    const queue = this.queues.get(threadId)
    if (queue) this.queues.set(threadId, queue.map((item) => (item.state === 'pending' ? { ...item, heldAfterStop: true } : item)))
    const list = this.itemsFor(threadId)
    for (const item of list) if (item.status === 'streaming') item.status = 'done'
    list.push({ id: `s${this.nextId++}`, role: 'system', text: 'Stopped', createdAt: Date.now(), status: 'done' })
    this.emit(threadId)
    this.emitLists()
  }

  async isTurnActive(threadId: string): Promise<boolean> {
    return this.isActive(threadId)
  }

  async composerOptions(scope?: { threadId?: string; projectId?: string }): Promise<ComposerOptions> {
    await sleep(this.opts.latencyMs)
    return { ...structuredClone(FAKE_COMPOSER_OPTIONS), permission: { defaultMode: defaultModeOf(scope?.projectId) } }
  }

  async getThread(threadId: string): Promise<ThreadDetails> {
    await sleep(this.opts.latencyMs)
    const thread = this.threads.find((entry) => entry.id === threadId)
    const model = this.models.get(threadId)
    return { id: threadId, ...(thread?.projectId ? { projectId: thread.projectId } : {}), ...(model ? { model: { ...model } } : {}), permissionMode: this.modeOf(threadId), ...(this.unsentForks.has(threadId) ? { firstSendPending: true as const } : {}) }
  }

  private readonly permissionModes = new Map<string, PermissionMode>()
  /** Forks without a message of their own yet: the first one chooses the mode. */
  private readonly unsentForks = new Set<string>()

  private modeOf(threadId: string): PermissionMode {
    return this.permissionModes.get(threadId) ?? DEFAULT_MODE
  }

  /** As the computer does: a mode the model's agent doesn't have is refused. */
  private requireMode(model: ModelChoice | undefined, mode: PermissionMode): void {
    const agent = FAKE_COMPOSER_OPTIONS.providers.find((provider) => provider.instanceId === model?.instanceId)
    if (!agent?.modes || agent.modes.includes(mode)) return
    const has = agent.modes.map((entry) => PERMISSION_META[entry].label).join(' and ')
    throw new NetError('permission_mode_unenforceable', `${agent.label} has no ${PERMISSION_META[mode].label}. It has ${has}.`)
  }

  async forkThread(threadId: string, { permissionMode, model: onto }: { permissionMode: PermissionMode; model?: ModelChoice; clientRequestId: string }): Promise<string> {
    await sleep(this.opts.latencyMs)
    const source = this.threads.find((entry) => entry.id === threadId)!
    const model = onto ?? this.models.get(threadId)
    this.requireMode(model, permissionMode)
    const id = `t-fork-${this.nextId++}`
    this.threads.unshift({ ...source, id, updatedAt: Date.now() })
    this.items.set(id, [
      ...structuredClone(this.itemsFor(threadId)),
      { id: `s${this.nextId++}`, role: 'system', kind: 'handoff', text: '', createdAt: Date.now(), status: 'done', handoff: { status: `Forked from ${source.title}`, to: 'Opus 4.8', transfer: 'fork' } },
    ])
    if (model) this.models.set(id, model)
    this.permissionModes.set(id, permissionMode)
    this.unsentForks.add(id)
    this.emitLists()
    return id
  }

  async clearContext(threadId: string): Promise<void> {
    await sleep(this.opts.latencyMs)
    if (this.isActive(threadId)) throw new NetError('thread_busy', 'Wait for the turn to finish first.')
    const item = toChatItem({ id: `s${this.nextId++}`, role: 'assistant', kind: 'context_cleared', content: 'Context cleared', timestamp: new Date().toISOString() })
    if (item) this.itemsFor(threadId).push(item)
    this.emit(threadId)
  }

  async threadGoal(threadId: string, action: 'show' | 'set' | 'clear', text?: string, _clientRequestId?: string): Promise<string | undefined> {
    await sleep(this.opts.latencyMs)
    if (action === 'clear') this.goals.delete(threadId)
    if (action === 'set') {
      this.goals.set(threadId, text!)
      if (this.isActive(threadId)) await this.enqueue(threadId, text!)
      else await this.send(threadId, text!)
    }
    const goal = this.goals.get(threadId)
    return goal && `Goal: ${goal}`
  }

  /** Side chats made here, by id, with the thread each is of. */
  private readonly sideChats = new Map<string, string>()

  async startSideChat(threadId: string): Promise<string> {
    await sleep(this.opts.latencyMs)
    const source = this.threads.find((entry) => entry.id === threadId)!
    const id = `t-side-${this.nextId++}`
    this.sideChats.set(id, threadId)
    this.threads.push({ id, title: 'Side chat', projectId: source.projectId, updatedAt: Date.now() })
    this.items.set(id, [])
    this.emitLists()
    return id
  }

  /** As the computer does: only a model the account lists, with its level apart from the id and one the model takes. */
  async setThreadModel(threadId: string, choice: ModelChoice): Promise<void> {
    await sleep(this.opts.latencyMs)
    const model = FAKE_COMPOSER_OPTIONS.providers.find((provider) => provider.instanceId === choice.instanceId)?.models.find((entry) => entry.id === choice.model)
    if (!model) throw new NetError('bad_request', 'Use the listed model ID and pass its reasoning effort separately.')
    if (choice.effort && choice.effort !== 'off' && !model.efforts.includes(choice.effort)) throw new NetError('bad_request', `${model.label} doesn’t take ${choice.effort}.`)
    if (!this.unsentForks.has(threadId)) this.requireMode(choice, this.modeOf(threadId))
    this.models.set(threadId, { ...choice })
  }

  async noteHeard(threadId: string, parts: readonly HeardPart[]): Promise<void> {
    this.heardNotes.push({ threadId, parts })
  }

  async prepare(threadId: string, current?: () => boolean): Promise<void> {
    if (current && !current()) return
    this.prepared.push(threadId)
  }

  onVoiceAsk(threadId: string, listener: (ask: VoiceAsk) => void): () => void {
    const hearer = { threadId, listener }
    this.voiceAskHearers.add(hearer)
    return () => this.voiceAskHearers.delete(hearer)
  }

  async voiceAnswer(threadId: string, askId: string, values: VoiceValues): Promise<void> {
    this.voiceAnswers.push({ threadId, askId, values })
  }

  /** Words go into the running reply; with files, or once that reply has ended, the message is queued first, like the phone's session does. */
  async steer(threadId: string, text: string, options: SteerOptions = {}): Promise<void | SteerQueued> {
    await sleep(this.opts.latencyMs)
    if (!options.images?.length && !options.files?.length && this.isActive(threadId) && (!options.runId || this.runIds.get(threadId) === options.runId)) {
      this.sent.push({ kind: 'steer', threadId, text, options })
      return this.steerIn(threadId, text.trim())
    }
    const itemId = await this.enqueue(threadId, text.trim(), options)
    try {
      await this.steerQueued(threadId, itemId, options.runId)
    } catch (error) {
      return { itemId, notReady: isSteerNotReady(error), ...(replyGone(error) ? { gone: true as const } : {}) }
    }
  }

  /**
   * Like the computer: a steer (`item`, a queued message sent now, or a new one) stays listed as `steering` until the
   * running reply reads it after its current step. Its copy is then written last in the turn, a steered message under
   * the queued message's own id, with its pictures.
   */
  private steerIn(threadId: string, text: string, item?: QueuedMessage): void {
    const queue = this.queues.get(threadId) ?? []
    const row: QueuedMessage = { ...(item ?? { id: `q${this.nextId++}`, content: text, enqueuedAt: Date.now() }), intent: 'steer', state: 'steering' }
    const since = queue.some((entry) => entry.state === 'steering') ? this.steerWaits.get(threadId)?.since : undefined
    if (this.opts.steerWaitsFor) this.steerWaits.set(threadId, { waitRev: this.nextId++, since: since ?? Date.now() })
    this.setQueue(threadId, item ? queue.map((entry) => (entry.id === row.id ? row : entry)) : [...queue, row])
    setTimeout(() => this.readSteer(threadId, row), this.opts.steerReadMs)
  }

  /** The running reply reads a waiting steer. */
  private readSteer(threadId: string, row: QueuedMessage): void {
    const listed = this.queues.get(threadId) ?? []
    if (!listed.some((entry) => entry.id === row.id && entry.state === 'steering')) return
    const images = this.queuedPictures.get(row.id)
    const copy = toChatItem({ id: row.id, role: 'user', content: row.content, timestamp: new Date().toISOString(), steered: true, ...(images ? { images } : {}) })
    if (copy) this.itemsFor(threadId).push(copy)
    this.setQueue(threadId, listed.filter((entry) => entry.id !== row.id))
  }

  /** Each thread's newest wait of its steers (`steerWaitsFor`). */
  private readonly steerWaits = new Map<string, { waitRev: number; since: number }>()

  /** Like the computer: Send now counts only for the wait it was shown for, and hands every waiting steer over. */
  async sendSteersNow(threadId: string, wait: SteerWaitRef): Promise<boolean> {
    await sleep(this.opts.latencyMs)
    const waiting = (this.queues.get(threadId) ?? []).filter((entry) => entry.state === 'steering')
    if (!waiting.length || this.steerWaits.get(threadId)?.waitRev !== wait.waitRev || this.runIds.get(threadId) !== wait.runId) return false
    for (const row of waiting) this.readSteer(threadId, row)
    return true
  }

  /** The pictures of queued messages by the message's id: the queue lists them by name only. */
  private readonly queuedPictures = new Map<string, ImageAttachment[]>()

  async queuedImage(threadId: string, itemId: string, index: number): Promise<ThreadPicture> {
    return this.pictureOf(!!this.queues.get(threadId)?.some((item) => item.id === itemId), itemId, index)
  }

  async messageImage(threadId: string, messageId: string, index: number): Promise<ThreadPicture> {
    return this.pictureOf(this.itemsFor(threadId).some((item) => item.id === messageId), messageId, index)
  }

  private async pictureOf(there: boolean, id: string, index: number): Promise<ThreadPicture> {
    await sleep(this.opts.latencyMs)
    const picture = there ? this.queuedPictures.get(id)?.[index] : undefined
    if (!picture) throw new NetError('image_not_found', 'There is no such image.')
    return { mimeType: picture.mimeType, bytes: Uint8Array.from(atob(picture.data), (char) => char.charCodeAt(0)) }
  }

  async threadFiles(): Promise<ThreadFilesSupport> {
    return { files: true, videos: true, maxFiles: THREAD_FILES_MAX, maxBytes: THREAD_FILES_MAX_BYTES }
  }

  async enqueue(threadId: string, text: string, options?: SendOptions): Promise<string> {
    // As the computer does: the key of a message that starts with "/" may name a workflow run.
    if (text.startsWith('/') && options?.clientRequestId && !UUID.test(options.clientRequestId)) throw new NetError('invalid_params', 'Invalid workflow request identity')
    await this.upload(options)
    await sleep(this.opts.latencyMs)
    this.sent.push({ kind: 'queue', threadId, text, ...(options ? { options } : {}) })
    this.unstarted.delete(threadId)
    const queue = this.queues.get(threadId) ?? []
    const id = `q${this.nextId++}`
    const files = (options?.files ?? []).map((file) => `${file.name} (${fakeAttachmentPath(threadId, file.name)})`)
    const content = files.length ? `${text}\n\n[Attached files: ${files.join(', ')}]` : text
    if (options?.images?.length) this.queuedPictures.set(id, options.images)
    this.setQueue(threadId, [...queue, {
      id,
      content,
      ...(options?.mode ? { mode: options.mode } : {}),
      ...(options?.images?.length ? { images: options.images.map(({ name, mimeType }) => ({ name, mimeType })) } : {}),
      ...(options?.clientRequestId ? { clientRequestId: options.clientRequestId } : {}),
      enqueuedAt: Date.now(),
      intent: 'normal',
      state: 'pending'
    }])
    options?.accepted?.({ content })
    return id
  }

  /** Always a new list: what a watcher was given is never changed under it. */
  private setQueue(threadId: string, queue: QueuedMessage[]): void {
    this.queues.set(threadId, queue)
    this.emit(threadId)
  }

  async listQueue(threadId: string): Promise<QueuedMessage[]> {
    return (this.queues.get(threadId) ?? []).map((item) => ({ ...item }))
  }

  async removeQueued(threadId: string, itemId: string): Promise<void> {
    const queue = this.queues.get(threadId) ?? []
    if (!queue.some((item) => item.id === itemId)) throw new Error('This message already started or is no longer queued.')
    this.setQueue(threadId, queue.filter((item) => item.id !== itemId))
  }

  async reorderQueue(threadId: string, orderedIds: string[]): Promise<void> {
    const queue = this.queues.get(threadId) ?? []
    this.setQueue(threadId, orderedIds.map((id) => queue.find((item) => item.id === id)).filter((item): item is QueuedMessage => !!item))
  }

  async editQueued(threadId: string, itemId: string, content: string, expectedContent?: string): Promise<QueueEditResult> {
    await sleep(this.opts.latencyMs)
    const item = (this.queues.get(threadId) ?? []).find((entry) => entry.id === itemId)
    if (!item) throw new Error('This message already started or is no longer queued.')
    if (expectedContent !== undefined && item.content !== expectedContent) return { item: { ...item }, changed: true }
    const edited = { ...item, content: content.trim() }
    this.setQueue(threadId, this.queues.get(threadId)!.map((entry) => (entry.id === itemId ? edited : entry)))
    return { item: edited }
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
      this.setQueue(threadId, [item, ...queue.filter((entry) => entry !== item)])
      this.drain(threadId)
      return
    }
    await sleep(this.opts.latencyMs)
    if (!this.isActive(threadId)) throw new Error('No active turn to steer on this thread.')
    this.sent.push({ kind: 'steer', threadId, text: item.content })
    this.steerIn(threadId, item.content, item)
  }

  async resolveUncertain(threadId: string, itemId: string, action: 'resend' | 'dismiss'): Promise<void> {
    const item = (this.queues.get(threadId) ?? []).find((entry) => entry.id === itemId && isUncertain(entry))
    if (!item) throw new Error('This message is not waiting for a decision.')
    if (action === 'dismiss') return this.removeQueued(threadId, itemId)
    item.intent = 'normal'
    item.state = 'pending'
    if (!this.isActive(threadId)) this.drain(threadId)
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
    const pending = this.questions.get(threadId)?.find((entry) => entry.requestId === requestId)
    if (!pending || !this.takeQuestions(threadId, requestId)) return { ok: false, reason: 'expired' }
    const answered = answeredItem(`u${this.nextId++}`, pending, answers)
    if (answered) this.itemsFor(threadId).push(answered)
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
    return { ...this.turnFor(threadId), queue: this.queues.get(threadId) ?? NO_QUEUE }
  }

  private turnFor(threadId: string): ThreadDisplayState {
    const setting = this.settingUp.get(threadId)
    if (setting) return { questions: [], phase: 'queued', runId: setting.runId, ...(setting.setup ? { setup: setting.setup } : {}) }
    const older = threadId === LONG_THREAD_ID ? this.longThreadOlder : 0
    const runId = this.isActive(threadId) ? this.runIds.get(threadId) : undefined
    const wait = this.steerWaits.get(threadId)
    const messageIds = (this.queues.get(threadId) ?? []).flatMap((item) => (item.state === 'steering' ? [item.id] : []))
    const steerWait: SteerWait | undefined = runId && wait && messageIds.length
      ? { messageIds, kind: 'tool', tools: [{ name: 'Bash', detail: this.opts.steerWaitsFor }], since: wait.since, sendNow: { runId, waitRev: wait.waitRev } } : undefined
    const run = runId ? { runId, ...this.turnNow.get(threadId), ...(steerWait ? { steerWait } : {}) } : {}
    if (older > 0) return { questions: this.questions.get(threadId) ?? [], earlier: { count: older, loadable: true }, ...run }
    if (threadId === LIMIT_THREAD_ID && !this.limitResumed) {
      return { questions: [], phase: 'paused', pause: { runId: 'run-limit', until: Date.now() + 2 * 3_600_000, estimated: false, autoResume: true, provider: 'claude', limitKind: 'five_hour' } }
    }
    if (threadId === BLOCKED_THREAD_ID && this.blocked && !runId) return { questions: [], phase: 'failed', turnError: BLOCKED_REASON, failedRunId: this.blocked.runId }
    return { questions: this.questions.get(threadId) ?? [], ...run }
  }

  /** What the demo thread whose folder does not answer keeps for Retry, and its last failed run; gone once it started. */
  private blocked?: { at: string; runId: string; kept: string[]; retries: number } = { at: new Date(BASE_TIME - 83 * 3_600_000).toISOString(), runId: 'run-blocked-again', kept: ['Go on.'], retries: 0 }

  /** Like the computer: the run is set up, and fails a moment later without a row in the thread. */
  private tryBlocked(runId: string): void {
    const { blocked } = this
    if (!blocked) return
    this.settingUp.set(BLOCKED_THREAD_ID, { runId, setup: 'folder' })
    this.emit(BLOCKED_THREAD_ID)
    this.emitLists()
    setTimeout(() => {
      this.settingUp.delete(BLOCKED_THREAD_ID)
      this.blocked = { ...blocked, runId, at: new Date().toISOString() }
      this.emit(BLOCKED_THREAD_ID)
      this.emitLists()
    }, this.opts.latencyMs * 4)
  }

  /** The demo folder answers from the second Retry on. */
  async retrySetup(threadId: string): Promise<void> {
    await sleep(this.opts.latencyMs)
    const { blocked } = this
    if (threadId !== BLOCKED_THREAD_ID || !blocked) throw new Error('This was already sent again.')
    const runId = `run-${this.nextId++}`
    blocked.retries += 1
    if (blocked.retries < 2) return this.tryBlocked(runId)
    this.blocked = undefined
    this.beginTurn(threadId, blocked.kept.join('\n\n'), undefined, runId)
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
  /** What the running turn does, where the demo says so (`?stepsDemo`). */
  private readonly turnNow = new Map<string, Pick<ThreadDisplayState, 'phase' | 'step'>>()
  /** Threads made here whose first turn the computer still has to set up (`startMs`). */
  private readonly unset = new Set<string>()
  /** Threads whose turn the computer is setting up now, with the step it shows once that takes a moment. */
  private readonly settingUp = new Map<string, { runId: string; setup?: TurnSetupStep }>()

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
    for (const watcher of this.listWatchers) watcher.state?.('catching_up')
    this.listWatchers.clear()
    this.sessionState = 'closed'
    for (const listener of this.stateListeners) listener('closed')
  }

  private isActive(threadId: string): boolean {
    if (this.streams.has(threadId) || this.settingUp.has(threadId)) return true
    const list = this.items.get(threadId)
    if (list) return list.some((item) => item.status === 'streaming')
    return this.threads.find((thread) => thread.id === threadId)?.active === true
  }

  /** Like the computer: the next queued message runs once the turn ends. */
  private drain(threadId: string): void {
    // A steer the reply never read is a message that waits again.
    const queue = this.queues.get(threadId)?.map((item): QueuedMessage => (item.state === 'steering' ? { ...item, intent: 'normal', state: 'pending' } : item))
    const next = queue?.shift()
    if (queue) this.setQueue(threadId, queue)
    if (!next) return
    const images = this.queuedPictures.get(next.id)
    void this.send(threadId, next.content, next.mode || images ? { ...(next.mode ? { mode: next.mode } : {}), ...(images ? { images } : {}) } : undefined)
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
    const wordsAtOnce = Number(new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('tickWords')) || 1
    let index = Math.max(0, words.join('').startsWith(item.text) ? fullText.slice(0, item.text.length).split(/(\s+)/).length : 0)
    const timer = setInterval(() => {
      if (index >= words.length) {
        clearInterval(timer)
        this.streams.delete(threadId)
        this.runIds.delete(threadId)
        this.turnNow.delete(threadId)
        Object.assign(item, replyWords(fullText))
        item.status = 'done'
        const thread = this.threads.find((entry) => entry.id === threadId)
        if (thread) thread.active = false
        this.done.add(threadId)
        const chat = this.chats.find((entry) => entry.threadId === threadId)
        if (chat) Object.assign(chat, { preview: item.text, updatedAt: Date.now() })
        this.emit(threadId)
        this.emitLists()
        this.drain(threadId)
        return
      }
      index += wordsAtOnce * 2
      this.turnNow.set(threadId, { phase: 'streaming' })
      Object.assign(item, replyWords(words.slice(0, index).join(''), true))
      this.emit(threadId)
    }, this.opts.tickMs)
    this.streams.set(threadId, timer)
  }
}

const NO_QUEUE: QueuedMessage[] = []

export class FakeMousseConnection implements MousseConnection {
  private computers = initialComputers()
  private threadsByNode = new Map<string, ThreadSummary[]>()
  private readonly opts: Required<Omit<FakeConnectionOptions, 'now' | 'accounts'>>
  readonly accounts?: AccountComputersApi
  /** The Connection and speed screen's made-up data (the demo has no engine). */
  readonly speedDemo = fakeSpeedEngine()

  constructor(options: FakeConnectionOptions = {}) {
    BASE_TIME = options.now ?? Date.now()
    if (options.accounts) this.accounts = options.accounts
    this.computers = options.botComputers ? demoBotComputers(BASE_TIME) : initialComputers()
    this.opts = {
      signedIn: options.signedIn ?? false,
      stageDelayMs: options.stageDelayMs ?? 1200,
      tickMs: options.tickMs ?? 60,
      latencyMs: options.latencyMs ?? 250,
      sendMs: options.sendMs ?? options.latencyMs ?? 250,
      uploadMs: options.uploadMs ?? 0,
      prepareMs: options.prepareMs ?? 0,
      startMs: options.startMs ?? 0,
      steerReadMs: options.steerReadMs ?? 2_000,
      steerWaitsFor: options.steerWaitsFor ?? '',
      speakMsPerChar: options.speakMsPerChar ?? 0,
      usageDemo: options.usageDemo ?? false,
      botComputers: options.botComputers ?? false,
      manyProjects: options.manyProjects ?? false,
      manyThreads: options.manyThreads ?? false,
      workMs: options.workMs ?? 0,
      speechSet: options.speechSet ?? false,
      access: options.access ?? 'full',
      lostBotAnswers: options.lostBotAnswers ?? false,
      botSendMs: options.botSendMs ?? 0,
      botSendDownMs: options.botSendDownMs ?? 0,
      offlineAfterMs: options.offlineAfterMs ?? 0
    }
    if (this.opts.offlineAfterMs) setTimeout(() => this.goOffline('node-studio'), this.opts.offlineAfterMs)
    if (this.opts.usageDemo) this.computers.push(...usageDemoComputers(BASE_TIME))
  }

  hasPairedComputers(): boolean {
    return this.opts.signedIn
  }

  async listComputers(): Promise<Computer[]> {
    await sleep(this.opts.latencyMs)
    return this.opts.signedIn ? this.computers.map((computer) => ({ ...computer })) : []
  }

  /** Sets a computer's presence, for tests. */
  setOnline(nodeId: string, online: boolean): void {
    const computer = this.computers.find((entry) => entry.nodeId === nodeId)
    if (computer) computer.online = online
  }

  /** Computers shut while the phone had them open: every dial finds no way there, as with a real one. */
  private readonly gone = new Set<string>()

  /** The computer is shut: its link is lost, and each try to reach it fails until `comeBack`. */
  goOffline(nodeId: string): void {
    this.gone.add(nodeId)
    this.setOnline(nodeId, false)
    this.sessions.get(nodeId)?.close(undefined, 'lost')
  }

  comeBack(nodeId: string): void {
    this.gone.delete(nodeId)
    this.setOnline(nodeId, true)
  }

  accessTo(nodeId: string): Access {
    return accessOf({ level: nodeId === 'node-studio' ? this.opts.access : 'full' })!
  }

  async openComputer(nodeId: string): Promise<ComputerSession> {
    await sleep(this.opts.latencyMs)
    const computer = this.computers.find((entry) => entry.nodeId === nodeId)
    if (!computer) throw new Error('That computer is not paired.')
    if (this.gone.has(nodeId)) throw new NetError('peer_offline', `${computer.name} is offline.`)
    if (!computer.online) throw new Error(`${computer.name} is offline.`)
    if (!computer.enrolled) throw new Error(`Add this phone to ${computer.name} first.`)
    if (this.opts.access !== 'full' && nodeId === 'node-studio') return fakeReaderSession(nodeId, this.opts.access, BASE_TIME)
    let threads = this.threadsByNode.get(nodeId)
    if (!threads) this.threadsByNode.set(nodeId, (threads = [...initialThreads(), ...(this.opts.manyThreads && nodeId === 'node-studio' ? longList() : [])]))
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
  /** The next change fails with this message, for tests; as `outcome_uncertain`, nobody knows whether it happened. */
  failNext?: string
  /** Threads that still run a background command though the list shows them idle, for tests. */
  readonly busyAlso = new Set<string>()
  /** The next change happens, but its answer is lost (`outcome_uncertain`), for tests. */
  uncertainNext = false
  private readonly expiry = new Map<string, { expiresAt: string; stopsRun: boolean }>()
  private readonly muted = new Set<string>()
  private readonly hidden = new Map<string, ThreadHide>()
  private titles = 0

  constructor(
    private readonly threads: ThreadSummary[],
    private readonly offered: ThreadActionSupport,
    private readonly latencyMs: number,
    private readonly changed: () => void,
    private readonly seen: (threadId: string) => void = () => undefined,
    /** Whether the thread still runs something, which an unforced archive refuses. */
    private readonly busy: (threadId: string) => boolean = () => false,
    /** What else an unforced archive would stop: background commands and wake-ups. */
    private readonly background: (threadId: string) => FakeBlocker[] = () => [],
  ) {
    super((method, params) => this.answer(method, params))
  }

  expiryOf(threadId: string): { expiresAt?: string; expiryStopsRun?: boolean } {
    const entry = this.expiry.get(threadId)
    return entry ? { expiresAt: entry.expiresAt, ...(entry.stopsRun ? { expiryStopsRun: true } : {}) } : {}
  }

  muteHideOf(threadId: string): { muted?: boolean; hide?: ThreadHide } {
    const hide = this.hidden.get(threadId)
    return {
      ...(this.muted.has(threadId) ? { muted: true } : {}),
      ...(hide ? { hide } : {}),
    }
  }

  /** net.info as the desktop answers it: the phone methods (`remote`) and the routed methods with their versions. */
  private info(): Record<string, unknown> {
    // `archiveGuard` off: a computer from before `threads.archive`, which takes only `threads.settle`.
    const remote = ['threads.rename', 'threads.pin', ...(this.offered.archiveGuard ? ['threads.archive'] : []), 'threads.settle']
    if (this.offered.regenerateTitle) remote.push('threads.regenerateTitle')
    if (this.offered.expiry) remote.push('threads.setExpiry')
    if (this.offered.mute) remote.push('threads.setMute')
    if (this.offered.hide) remote.push('threads.setHide')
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
    const value = 'pinned' in params ? params.pinned : 'archived' in params ? params.archived : 'settled' in params ? params.settled : 'name' in params ? params.name : 'expiresAt' in params ? params.expiresAt : 'muted' in params ? params.muted : 'hide' in params ? params.hide : undefined
    this.calls.push({ method, threadId, ...(value !== undefined ? { value } : {}), ...(params.force === true ? { force: true as const } : {}) })
    await sleep(method === 'threads.regenerateTitle' ? (this.latencyMs > 0 ? this.latencyMs + 900 : 0) : this.latencyMs)
    if (this.failNext) {
      const message = this.failNext
      this.failNext = undefined
      throw message === 'outcome_uncertain' ? new NetError(message) : new Error(message)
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
        if (params.archived === true && params.force !== true && !thread.settled) {
          const blockers = [
            ...(this.busy(threadId) ? [{ kind: 'turn', label: 'A turn is running' }] : []),
            ...(this.busyAlso.has(threadId) ? [{ kind: 'command', label: 'npm run dev' }] : []),
            ...this.background(threadId),
          ]
          if (blockers.length) throw new NetError('thread_busy', `Not archived: ${blockers[0]!.kind === 'wake' ? 'a wake-up is still set' : `${blockers[0]!.label} is still running`}`, { details: { blockers } })
        }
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
      case 'threads.setMute': {
        if (!this.offered.mute) throw new Error('unknown_method')
        if (params.muted === true) this.muted.add(threadId)
        else this.muted.delete(threadId)
        return done()
      }
      case 'threads.setHide': {
        if (!this.offered.hide) throw new Error('unknown_method')
        const hide = params.hide as ThreadHide | null
        if (hide) this.hidden.set(threadId, hide)
        else this.hidden.delete(threadId)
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
