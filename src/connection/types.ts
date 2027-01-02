import type { ThreadPullRequest } from '../github/threadPullRequests'
import type { AccountComputersApi } from './accountComputers'
import type { SecretRequestsApi } from './secretRequests'
import type { ThreadSecretShares } from './threadSecretShares'
import type { GroupBotsLink } from '../ui/groups/ownerComputer'
import type { SendReceipt, ThreadFilesSupport } from './threadFiles'
import type { ComputerBots, ListBot } from './bots'
import type { FolderList } from './folders'
import type { ThreadTerminals } from './terminals'
import type { ThreadFiles } from './workspaceFiles'
import type { GitHubApi } from './github'
import type { ThreadGitApi } from './threadGit'
import type { ThreadAppletStates } from './appletStates'
import type { ThreadPanelsApi } from './threadPanels'
import type { QuickActionsApi } from './quickActions'
import type { UsageLimitsApi } from './usageLimits'
import type { LinkPreviewsApi } from './linkPreviews'
import type { ThreadBackgroundApi } from './backgroundWork'
// The boundary between the phone UI and the connection layer. The UI only
// talks to MousseConnection; the engine implementation lives in src/connection and
// src/net. Keep this file small and stable: both sides depend on it.
import type { ComputerSpeech } from './speech'
import type { ThreadActions } from './threadActions'
import type { HeardPart } from './heardReply'
import type { VoiceAsk, VoiceValues } from './voiceAsk'
import type { ThreadPicture } from './threadPictures'
import type { HandedFilePiece, HandedFileRef, HandedFileState } from './handedFiles'
import type { PictureSizes } from './pictureSizes'
import type { AttachedFileEntry } from './attachedFilesMarker'
import type { Access } from '../net/accessByPerson'
import type { NetError } from '../net/errors'
import type { LiveState } from '../net/liveReader'

export type ComputerKind = 'computer' | 'phone'

export interface Computer {
  nodeId: string
  name: string
  kind: ComputerKind
  online: boolean
  /** This phone holds a delegation for the computer and can open it. */
  enrolled: boolean
  /** The computer that adds devices for the account's computers (the roster authority). */
  authority?: boolean
  lastSeenAt?: number
  /** What it runs, as the Plus account's device list says (`macOS arm64`); absent for a computer that is not on it. */
  platform?: string
}

export interface Project {
  id: string
  name: string
  path?: string
}

export interface ThreadSummary {
  id: string
  projectId?: string
  title: string
  updatedAt: number
  pinned?: boolean
  settled?: boolean
  active?: boolean
}

/** A thread's run status as the desktop sidebar shows it. Idle threads have none. */
/**
 * A thread's state in the lists. `waiting`: blocked only on something that is not the person (a wait, a monitor, a
 * subagent's work); `paused`: stopped at a provider's usage limit until it resets.
 */
export type RunState = 'processing' | 'awaiting_input' | 'completed' | 'failed' | 'waiting' | 'paused'

export interface ThreadStatus {
  state: RunState
  /** When the running turn started, ms. */
  since?: number
  error?: string
  /** A secret request is still open on the thread (`openSecretRequests`), even after the agent stopped waiting. */
  secret?: true
}

export interface ListProject {
  id: string
  name: string
  path?: string
  /** Sidebar position on the computer. */
  order: number
  pinned: boolean
  /** From lists without some of their threads (`ComputerLists.cut`): it may have more than they show. */
  cut?: true
}

export type ThreadHide =
  | { mode: 'until'; until: string }
  | { mode: 'until_reply' }
  | { mode: 'forever' }

/** Why a thread's agent could not start on what it was last sent (the desktop's `Thread.setupFailure`): its folder could not be used. */
export interface ThreadSetupFailure {
  /** One plain line, as the computer words it. */
  reason: string
  /** What Git or the system said. */
  detail?: string
  /** When it failed (ISO time): a new failure has a new one. */
  at: string
  /** The computer kept what was sent: Retry sends it again. */
  retryable: boolean
  /** A later message did start: only the earlier one, still kept, did not. */
  passed?: true
}

export interface ListThread {
  id: string
  title: string
  projectId?: string
  createdAt: number
  updatedAt: number
  /** Sidebar position within its project on the computer; lower comes first. */
  order: number
  pinned: boolean
  settled: boolean
  /** False for empty drafts, which the sidebar hides. */
  started: boolean
  worktree?: boolean
  /**
   * The thread this one sits under: a subagent's (or a runtime helper mirror's) parent, from its lineage. Lists leave
   * it out while that parent is listed, like the desktop sidebar (shared/threadLineage.ts visibleThreads).
   */
  parentId?: string
  /** A side chat, opened from its parent's side panel only: never listed. */
  sideChat?: boolean
  /** A side chat's parent thread, whose Side chats panel lists it. */
  sideOf?: string
  /** The pull requests it came with or made, oldest first, each as its computer last heard from GitHub. */
  pullRequests?: ThreadPullRequest[]
  /** The provider instance its model was picked from (`modelOverride`), for its row's provider mark. */
  provider?: string
  /** When the thread deletes itself (ISO time), from computers that list it. */
  expiresAt?: string
  /** At that time a running turn is stopped too; kept when the time changes. */
  expiryStopsRun?: boolean
  /** Notifications muted for this thread by the user (`Thread.muted`). */
  muted?: boolean
  /** Kept out of the sidebar by the user (`Thread.hide`). */
  hide?: ThreadHide
  /** The personal bot that started it; `botId` is `''` when the computer redacted an unshared bot. */
  startedByBot?: { botId: string; name: string; node?: string }
  /** The bot the thread is answered as (`Thread.answeredAs`). */
  answeredAs?: { botId: string; name: string }
  /** The Automation manager's thread: never listed. */
  automationManager?: boolean
  /** How many secret requests are still open, including one the agent stopped waiting for; absent when none. */
  openSecretRequests?: number
  /** Why its agent could not start on what it was last sent; absent once it did. */
  setupFailure?: ThreadSetupFailure
  /** Pinned, archived or renamed on this phone, and its computer does not have that yet (`threadChanges.ts`). */
  unsent?: true
}

/** A conversation with agents (the desktop's Chats tab). Its messages live in a backing thread. */
export interface ListChat {
  id: string
  kind: 'direct' | 'group'
  name: string
  /** The thread that mirrors the chat; absent for Space conversations. */
  threadId?: string
  projectId?: string
  /** Published to a Space: it opens only on the computer. */
  network: boolean
  agents: string[]
  updatedAt: number
  preview?: string
  run?: { id: string; state: string; startedAt: number; error?: string }
}

/** Everything the phone's Projects, Threads and Chats tabs show for one computer. */
export interface ComputerLists {
  projects: ListProject[]
  threads: ListThread[]
  /**
   * The threads kept out of the sidebar (`Thread.hidden`, such as a subagent another computer started here) and those
   * below them: no list shows them and they are not saved. An open one reads its title and project here.
   */
  unlisted?: ListThread[]
  chats: ListChat[]
  /** The owner's personal bots; empty on a computer that does not list them. */
  bots: ListBot[]
  /** Run status of the threads that are not idle, their subagents counted, by thread id. */
  status: Record<string, ThreadStatus>
  receivedAt: number
  /** Saved on this phone without some of the computer's threads, or maybe so; never on lists the computer gave. */
  cut?: true
}

export interface ListsHandlers {
  lists(lists: ComputerLists): void
  state?(state: LiveState, error?: NetError): void
}

export type ChatRole = 'user' | 'assistant' | 'tool' | 'system'

/**
 * What a timeline row shows, after the desktop's ChatMessage `kind`. Plain user and assistant
 * text is `message`; the rest mirror the desktop's timeline rows.
 */
export type ChatItemKind = 'message' | 'thinking' | 'tool' | 'plan' | 'progress' | 'warning' | 'compaction' | 'handoff'

/** A tool call, with the desktop's normalized name (Read, Edit, Write, Bash, Grep, Glob, Task, Mcp, Generic…). */
export interface ChatToolCall {
  name: string
  /** The provider's own name for the tool, when known. */
  rawName?: string
  /** The MCP server, for MCP tools. */
  server?: string
  title: string
  summary: string
  details: string[]
  /** Structured arguments (JSON object). */
  input?: Record<string, unknown>
  /** The result: text, or parsed JSON when the result is JSON. */
  output?: unknown
  /** The runtime stopped the call part way (a Stop while it ran): it ended, but did not finish. */
  interrupted?: boolean
}

export interface ChatImage {
  name: string
  mimeType: string
  /** Base64 without a `data:` prefix. Missing on old messages saved without the image. */
  data?: string
}

/** A desktop reference pill in a user message (a file, thread, project, terminal, browser tab or agent). */
export interface ChatReference {
  kind: string
  title: string
  path?: string
  url?: string
}

export interface ChatResponseMeta {
  modelName?: string
  totalResponseTimeMs?: number
  tokensUsed?: number
  tokensPerSecond?: number
}

/** An in-response applet's source, as the desktop validates it (mousse/src/shared/applets.ts). */
export interface AppletSubmission {
  schemaVersion: 1
  title: string
  description: string
  html: string
  css: string
  js: string
  data?: unknown
  stateVersion: number
  appletId?: string
  expectedRevision?: string
}

/** An applet the computer published in a finished reply; without `source` the phone cannot run it. */
export interface ChatApplet {
  appletId: string
  revisionId: string
  title: string
  description: string
  source?: AppletSubmission
}

/** A reply in order: text, applets, and placeholders for applets still being written. */
export type ChatPart = { type: 'text'; text: string } | { type: 'applet'; applet: ChatApplet } | { type: 'applet-pending' }

export interface ChatItem {
  id: string
  role: ChatRole
  text: string
  /** What voice chat says of a reply with chat-only text, which `text` shows with the rest (chatOnly.ts). */
  voiceText?: string
  createdAt: number
  /** When a reply was written out; `createdAt` is when it started. */
  endedAt?: number
  /** On an answer or a secret request: when the agent waited on the person for it. Without `to`, it still waits. */
  waited?: { from: number; to?: number }
  status?: 'streaming' | 'done' | 'error'
  toolName?: string
  /** Missing on items made by older code paths; read as `message`. */
  kind?: ChatItemKind
  turnId?: string
  tool?: ChatToolCall
  /** A plan card: the plan's title and markdown. */
  plan?: { title: string; markdown: string; request?: string }
  images?: ChatImage[]
  /** Files a reply hands the person (`files_attach`), shown as cards under it. */
  handedFiles?: HandedFileRef[]
  /** The sizes of the picture files a reply shows, by path. */
  pictures?: PictureSizes
  /**
   * Files sent with the message that are not images, from its `[Attached files: …]` marker: each by its name, and by
   * its path on the computer when the marker gives one (an older message names them only).
   */
  files?: AttachedFileEntry[]
  references?: ChatReference[]
  /** The error the computer reported for this message. */
  error?: { message: string; code?: string; resetsAt?: number; estimated?: boolean }
  meta?: ChatResponseMeta
  /** A context handoff between models: "provider/model" labels. */
  handoff?: {
    /** What happened: "Model changed", "Reasoning", or a transfer's own words ("Forked from Draft"). */
    status?: string
    /** Missing when a transfer kept the model: the row names it once. */
    from?: string
    to: string
    /** A thread transfer, not a model switch: a fork's marker after the conversation it carries, or a merge back. */
    transfer?: 'fork' | 'merge_back'
  }
  /**
   * The provider the model ran on from this message on (an `llmProvider` such as `claude`): on a user message, the one
   * its turn ran on (`modelSelection`); on a model switch, the one it moved to. Missing where the computer recorded none.
   */
  modelProvider?: string
  /** On Mousse's line of the secrets the person shared (`/secform`): the form and the names it kept, never a value. */
  secretShare?: { shareId: string; names: string[] }
  /** On a model switch: the provider it moved from, when the computer recorded it. */
  switchedFrom?: string
  /** The reply stopped before it finished. */
  incomplete?: boolean
  /** A reply with applets, in order; `text` then holds only its text parts. */
  parts?: ChatPart[]
  /** On a `compaction` row: a person started it (`/compact`), so messages sent meanwhile wait until it ends. */
  compactionManual?: boolean
  /** On Mousse's line of something that happened meanwhile (on a watched pull request): no part of the turn before it. */
  meanwhile?: boolean
  /** Mousse's line that a Stop, a restart or a crash cut the turn off: it shows nothing itself. */
  turnEnd?: TurnEnd
  /** A message of yours sent into a reply already running (Steer): it joins that turn, not a turn of its own. */
  steered?: boolean
  /** On a steered message: the queue item it is the copy of, as the computer names it (`steerItemId`). */
  steerItemId?: string
  /** On a message a turn started from: the queued message it was. */
  queueItemId?: string
  /**
   * A steer this phone sent that the computer's copy has not replaced yet: drawn where it will land, at the end of the
   * running reply, in a quiet "Steering" state (`steersOnTheWay.ts`). Not set once the agent has it: it then stands as
   * the message it will be.
   */
  steering?: boolean
  /** While `steering`: what the reply waits for before it takes it, once the computer has said. */
  steerWait?: SteerWait
  /** Drawn here for a message of the person's on its way that the computer has not taken yet (`sendsOnTheWay.ts`). */
  sending?: boolean
  /** Mousse's notice to the agent (a subagent's result, a note, a wake-up): shown as quiet rows, not as your message. */
  notice?: import('./mousseNotices').ChatNotice
  /** Another thread's agent (or a bot) sent this message: its words only, under who sent it. */
  agent?: import('./mousseNotices').ChatAgentOrigin
}

/**
 * Why a turn was cut off before it finished (desktop shared/types.ts). `user`: a person's Stop; `agent`: an agent in
 * another thread stopped it; `launcher`: the thread that started this one was stopped; `daemon_restart`: Mousse restarted; `crash`: Mousse quit. `tools`: what may have run.
 */
export interface TurnEnd {
  cause: 'user' | 'agent' | 'launcher' | 'daemon_restart' | 'crash'
  tools?: string[]
}

/**
 * A step of a turn's setup that can take a while, before the agent starts (the desktop's TurnSetupStep): checking the
 * thread's worktree, making it, making it again from its snapshot, or recording its files before the turn.
 */
export type TurnSetupStep = 'folder' | 'check' | 'worktree' | 'restore' | 'snapshot'

/**
 * What a running turn does that its phase does not say (the desktop's TurnStep, without its setup): its agent is being
 * set up, the model has sent nothing yet, or reasons without showing it, `command` goes on in the background and the
 * reply waits for it, or a failed request is tried again.
 */
export type TurnStep =
  | { kind: 'starting' | 'waiting' | 'reasoning' }
  | { kind: 'command'; command: string }
  /** `until`: when it is tried again, on this phone's clock. */
  | { kind: 'retrying'; until?: number }

/** The desktop's turn phase (shared/types.ts TurnPhase). */
export type TurnPhase =
  | 'idle'
  | 'queued'
  | 'thinking'
  | 'streaming'
  | 'tool_running'
  | 'awaiting_input'
  | 'finalizing'
  | 'completed'
  | 'stopped'
  | 'failed'
  /** The run hit a provider's usage limit and waits for it to reset (`RunPause`). Not an active turn. */
  | 'paused'

/** A run paused by a provider's usage limit (the desktop's TurnPause), as the thread's notice shows it. */
export interface RunPause {
  runId: string
  /** When the limit resets, ms: the provider's time, or Mousse's guess when `estimated`. */
  until: number
  estimated: boolean
  /** The run continues by itself at `until`; otherwise only Try now (or Cancel) moves it on. */
  autoResume: boolean
  /** The reset passed while Mousse was off for more than a day: it will not continue by itself. */
  stale?: true
  /** The paused run was itself the continue turn of an earlier pause. */
  again?: true
  /** The provider whose limit was hit (`claude`, `openai-codex`, …). */
  provider?: string
  /** The window that was hit, as the provider names it (`five_hour`, `seven_day`, …). */
  limitKind?: string
}

export interface PendingQuestionOption {
  id: string
  label: string
  /** On an approval's option: what picking it means, as the computer names it, never read from the label. */
  decision?: 'allow' | 'reject'
}

export interface PendingQuestion {
  id: string
  prompt: string
  options: PendingQuestionOption[]
  allowMultiple?: boolean
  /** Not a question but a step the agent asks the person to do in its browser, on this tab: its one option says it is done. */
  browser?: { tabId: string }
  /**
   * A step of a workflow that waits for the person: `allow` is allowed or refused with its two options, `ask` takes one
   * of its options, else typed text. Dismissing the first refuses the step; dismissing the second stops the workflow.
   */
  workflow?: 'allow' | 'ask'
}

/** What the computer says about an approval it saved (the desktop's PendingApprovalInfo). */
export interface PendingApprovalInfo {
  /** Why it asks, when that is not obvious: "Claude Code asks even in Full access: its own safety check." */
  reason?: string
  /** The process that asked is gone: answering starts the thread again. */
  continues?: boolean
  /** With `continues`: tools that may already have run. */
  uncertainTools?: string[]
}

/** Questions or an approval the computer is waiting on (`isApprovalRequest` in approvalPrompt.ts tells them apart). */
export interface PendingQuestions {
  requestId: string
  questions: PendingQuestion[]
  /** Present on an approval the computer saved. */
  approval?: PendingApprovalInfo
  /** `false`: asked without waiting, so the agent works on while it stands open. */
  wait?: false
  /** When the agent asked and began to wait, where the computer says. */
  askedAt?: number
}

/** One question the person answered, as the transcript keeps it: the labels chosen, and any text typed instead. */
export interface AnsweredQuestion {
  prompt: string
  chosen: string[]
  reply?: string
}

/** Answers by question id: an option id or typed text, or a list of them for multiple choice. */
export type QuestionAnswers = Record<string, string | string[]>

/** How one try of an answer is sent: its idempotency key, and when it must not be sent any more. */
export interface AnswerCallOptions {
  key?: string
  signal?: AbortSignal
  notAfter?: number
}

/** What became of an answer to an approval or questions (the desktop's `QuestionAnswerOutcome`). */
export interface QuestionAnswerOutcome {
  ok: boolean
  /**
   * Why it was not taken. From the computer: `already_answered`, `cancelled`, or `expired` (it no longer waits there:
   * answered elsewhere or gone, a bare refusal). From the phone's own sending (`answerSender.ts`): `not_sent` (the
   * computer could not be reached in time; `retrying` while it is still being sent) or `failed` (refused, `message`).
   */
  reason?: 'already_answered' | 'cancelled' | 'expired' | 'not_sent' | 'failed'
  /** `failed`, and a `not_sent` the phone gave up: what went wrong, in words. */
  message?: string
  /** `not_sent`: the phone keeps sending it quietly, once, until it is taken or no longer waits. */
  retrying?: boolean
  /** `not_sent`: why it has not gone yet: the computer is offline, busy, or has not answered in time. */
  delay?: 'offline' | 'busy' | 'slow'
  /** `failed`: the computer cannot take this answer from the phone, so it is answered on the computer. */
  answerOnComputer?: boolean
  /** `already_answered`: what the answer that came first decided, and from where. */
  decision?: 'allow' | 'reject'
  answeredBy?: { kind: 'user'; via?: string } | { kind: 'agent' }
}

/** What the running turn's waiting steers wait for, as the computer names it (`turn.state`'s `steerWait`). */
export interface SteerWait {
  /** The queued messages that wait. */
  messageIds: string[]
  kind: 'tool' | 'approval' | 'compaction' | 'turn_end'
  /** `tool`: the calls it waits for, by name, with the first line of what each runs (a command, a path). */
  tools: Array<{ name: string; detail?: string }>
  /** When they began to wait, once the computer has said. */
  since?: number
  /** Names this wait for Send now (`sendSteersNow`). Only on a wait that can be cut short. */
  sendNow?: SteerWaitRef
}

/** One wait of one run, as the computer counts them: a new number whenever what is waited for changes. */
export interface SteerWaitRef {
  runId: string
  waitRev: number
}

/** Thread state beside the items. */
export interface ThreadDisplayState {
  /** The latest turn phase the computer reported. */
  phase?: TurnPhase
  /** When the current turn started, from the computer. */
  turnStartedAt?: number
  /** The turn's error, when the phase is `failed`. */
  turnError?: string
  /** The run that failed, when the phase is `failed`. */
  failedRunId?: string
  /** The running turn's run, as the computer names it (`turn.state`'s `turnId`), while one runs. */
  runId?: string
  /**
   * What the computer does before the turn's agent starts, once that has taken a moment (`turn.state`'s step
   * `preparing`, with phase `queued`), such as making a new thread's worktree.
   */
  setup?: TurnSetupStep
  /** What the running turn does that its phase does not say, as the computer last said. */
  step?: TurnStep
  /** Why the running turn has not taken its waiting steers yet, once the computer has said. */
  steerWait?: SteerWait
  /** The queued messages the running turn's agent has and has not answered yet (`turn.state`'s `steersTaken`). */
  steersTaken?: string[]
  questions: PendingQuestions[]
  /** The computer could not reach its model provider. */
  connectionFailed?: string
  /** The run is paused by a provider's usage limit. */
  pause?: RunPause
  /** Older messages of a long thread still on the computer; `loadable` when `loadEarlier` can fetch them. */
  earlier?: { count: number; loadable: boolean }
  /** The messages waiting to go after this turn, once the computer has said. */
  queue?: QueuedMessage[]
  /** Where its live view is; absent while what shows is what the computer shows. */
  live?: LiveState
  /** The computer answered but could not give the thread: why, in words. */
  problem?: string
  /** The computer withdrew access to this thread. All saved and live rows are gone. */
  accessError?: string
}

/**
 * The model a thread runs on, exactly as the computer stores it on the thread (`modelOverride`) and takes it in
 * `threads.setModel`. `model` is an id the account lists; a context or speed variant (`@1m`, `:fast`) is a listed id of
 * its own. The reasoning level is `effort`, never part of the id.
 */
export interface ModelChoice {
  /** The account (provider instance) the model runs on. */
  instanceId: string
  model: string
  /** One of the model's `efforts`, or `off`; absent for the model's default. */
  effort?: string
}

export interface LlmModelOption {
  id: string
  label: string
  /** Reasoning levels the model takes, without `off`. */
  efforts: string[]
  /** The level a turn runs at when none is chosen, when the computer says. */
  defaultEffort?: string
  /** `false`: thinking can't be turned off, so no Off is offered. */
  thinkingOff?: false
  speed?: 'fast' | 'slow'
}

/** One account (provider instance) and the models it lists. */
export interface LlmProviderOption {
  /** The provider, for its logo. */
  id: string
  instanceId: string
  label: string
  models: LlmModelOption[]
  /** The permission modes its models have, strictest first. */
  modes?: PermissionMode[]
}

/** A built-in mode ("plan", "agent", "build") or one skill for a single message. */
export type ChatMode = string | { type: 'skill'; skillId: string }

export interface ComposerSkill {
  id: string
  name: string
  description: string
}

export interface ComposerCommand {
  name: string
  description: string
  aliases?: string[]
  argsHint?: string
}

/**
 * How much the agent may do without asking (the desktop's PermissionMode): `ask`, `accept_edits`
 * (edits go ahead, commands ask), `auto` (the agent's own auto mode decides) or `full` (nothing asks).
 */
export type PermissionMode = 'ask' | 'accept_edits' | 'auto' | 'full'
/** Strictest first. */
export const PERMISSION_MODES: readonly PermissionMode[] = ['ask', 'accept_edits', 'auto', 'full']
export const isPermissionMode = (value: unknown): value is PermissionMode => PERMISSION_MODES.includes(value as PermissionMode)

/** What the computer's composer offers: its models, default model, modes, skills and slash commands. */
export interface ComposerOptions {
  providers: LlmProviderOption[]
  /** The choice a thread without its own runs on. */
  defaultModel?: ModelChoice
  modes: string[]
  skills: ComposerSkill[]
  commands: ComposerCommand[]
  /** The mode a new thread starts in when nobody picks one. */
  permission?: { defaultMode: PermissionMode }
}

/** An image to send, as base64 without a `data:` prefix. */
export interface ImageAttachment {
  name: string
  mimeType: string
  data: string
}

/** One of a message's pictures, videos or files, as it shows on this phone until the computer's copy does. */
export interface SentTile {
  kind: 'picture' | 'video' | 'file'
  name: string
  /** A picture's thumbnail or a video's poster frame. */
  src?: string
  durationMs?: number
  size?: number
}

export interface SendOptions {
  mode?: ChatMode
  /** The mode a fork's first message chooses for it (`ThreadDetails.firstSendPending`). */
  permissionMode?: PermissionMode
  images?: ImageAttachment[]
  /**
   * Voice chat's message: the computer asks the agent for a reply that reads well aloud. It goes only to a computer
   * that takes it for that call (SPOKEN_SINCE); elsewhere the message goes as typed. Typed messages never set it.
   */
  spoken?: boolean
  /**
   * Videos and other files, sent as they are (`files` on the routed send, staged ahead): only to a computer whose
   * `threadFiles()` takes them.
   */
  files?: File[]
  /** Called with what the computer answered once it took the message. */
  accepted?(receipt: SendReceipt): void
  /** Hears how far the message's pictures and files have gone up, in bytes, as they go. */
  onProgress?(sent: number, total: number): void
  /** The originating access grant can end while the phone is preparing or sending the message. */
  signal?: AbortSignal
  /**
   * The message's idempotency key, the same on every attempt: a send tried again with it goes on from the bytes the
   * computer already holds, and is never taken twice. A fresh one when absent.
   */
  clientRequestId?: string
  /** Tells the agent where the message's quotes are from (`quoteSourcesNote`): sent after its words, shown nowhere. */
  quoteNote?: string
  /** What its pictures and files show as here while the message waits for the computer; never sent. */
  tiles?: readonly SentTile[]
  /** On a routed link, wait until the computer admits the send so the outbox can retry a lost answer. */
  waitForAcceptance?: boolean
}

/** How a steer is sent. `runId`: only into that reply; once it has ended the message stays in the thread's queue. */
export interface SteerOptions extends SendOptions {
  runId?: string
}

/**
 * A steer the computer queued but could not move into the reply yet: the message waits in the thread's queue as
 * `itemId`. `notReady`: the reply has not started its turn yet (it is starting, or between a watch's wake-ups), so the
 * phone tries again quietly; otherwise it simply goes after the reply. `gone`: that reply had ended, or the message had
 * already left the queue.
 */
export interface SteerQueued {
  itemId: string
  notReady: boolean
  gone?: true
}

/** Codes a computer gives for a steer that came before the reply's turn started: worth trying again in a moment. */
const STEER_NOT_READY = new Set(['run_not_ready', 'steer_target_not_ready', 'turn_not_started'])

/**
 * The reply a steer was for has not started its turn yet (it is queued or starting): the message stays queued and is
 * moved into the reply once it runs. Never shown as an error.
 */
export class SteerNotReadyError extends Error {
  readonly code = 'run_not_ready'
  constructor() {
    super('The reply has not started yet. The message waits in the queue.')
    this.name = 'SteerNotReadyError'
  }
}

export function isSteerNotReady(error: unknown): boolean {
  return error instanceof SteerNotReadyError
}

/** The reply ended or paused, or the message already left the queue: nothing to say about the steer. */
export function replyGone(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code
  return code === 'run_not_active' || code === 'run_paused' || code === 'queue_item_not_found'
}

/**
 * Whether a computer's refusal says the reply has not started its turn yet: by its code (a computer that names one),
 * or by the words an older computer uses.
 */
export function refusesNotReady(code: unknown, text: unknown): boolean {
  if (typeof code === 'string' && STEER_NOT_READY.has(code)) return true
  return typeof text === 'string' && /has not started its turn yet/i.test(text)
}

/** A message waiting in the thread's queue on the computer. */
export interface QueuedMessage {
  id: string
  content: string
  /** What tells the agent where its quotes are from (`splitQuoteNote`), apart from the content: it never shows. */
  quoteNote?: string
  mode?: ChatMode
  /** Its pictures, as the computer lists them: without their bytes (`queuedImage` reads one). */
  images?: ChatImage[]
  /** The key of the send that queued it (`SendOptions.clientRequestId`), so the phone that sent it knows its message. */
  clientRequestId?: string
  enqueuedAt: number
  /** Another thread's agent (or a bot) queued it. */
  agent?: import('./mousseNotices').ChatAgentOrigin
  /** Its words without what Mousse wrote around them: an agent's message, or the question of a review a person started. */
  agentWords?: string
  /** "steer" items join the running turn instead of starting a new one. */
  intent: string
  state: string
  /** A Stop left it waiting: nothing sends it until the reply to the person's next message ends, or they send it now. */
  heldAfterStop?: true
}

/** Whether the message may have been delivered: the computer stopped while a reply had it, and waits for a decision. */
export function isUncertain(item: QueuedMessage): boolean {
  return item.state === 'uncertain'
}

/** Whether the computer lets this message's place in the queue change: it refuses an order with any other in it. */
export function canReorderQueued(item: QueuedMessage): boolean {
  return item.state === 'pending' || item.state === 'steering'
}

/**
 * What an edit of a queued message answers: the saved message, or, with `changed`, the message as it is
 * now when its text changed after the edit started; then nothing was saved.
 */
export interface QueueEditResult {
  item: QueuedMessage
  changed?: true
}

export interface NewThread {
  projectId: string
  title?: string
  worktreeEnabled?: boolean
  /** The branch a new worktree starts from; none means the project folder's own branch. */
  baseBranch?: string
  /** What it runs on and in. The computer chooses what is left out, and refuses a mode the model doesn't have. */
  model?: ModelChoice
  permissionMode?: PermissionMode
  /** The call's idempotency key, the same on every attempt, so a call tried again makes one thread. */
  clientRequestId?: string
}

/** The thread fields the composer needs. */
export interface ThreadDetails {
  id: string
  projectId?: string
  model?: ModelChoice
  /** Chosen when the thread was made; a fork has another. */
  permissionMode?: PermissionMode
  /** A fork without a message of its own yet: its first one still chooses the mode (`SendOptions.permissionMode`). */
  firstSendPending?: true
}

export interface ContextUsage {
  percent: number
  used: number
  limit: number
  modelName: string | null
  categories: Array<{ label: string; color: string; tokens: number }>
}

export type SessionState = 'connecting' | 'open' | 'closed'

/**
 * Why a session closed: the user's computers removed this phone; the path to the computer dropped
 * (the network, the relay restarting, the computer going away), which the phone retries
 * on its own; or anything else (a refusal, the app).
 */
export type SessionEndReason = 'removed' | 'lost' | 'ended'

/** A definitive refusal when opening or following the computer's session. */
export function isComputerAccessLoss(code: unknown): boolean {
  return code === 'revoked' || code === 'not_member' || code === 'not_enrolled' || code === 'disabled'
}

/** Codes of failures that say only that the computer or its relay could not be reached just now. */
const UNREACHABLE = new Set(['peer_offline', 'route_unreachable', 'deadline_exceeded', 'unavailable', 'offline', 'rate_limited'])

/** Marks a failure to reach a computer that the phone retries on its own before showing it. */
export function unreachable<T extends Error>(error: T): T {
  return Object.assign(error, { unreachable: true })
}

/** Whether a failure only says the computer or its relay could not be reached just now. */
export function isUnreachable(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const value = error as Error & { unreachable?: unknown; code?: unknown }
  return value.unreachable === true || (typeof value.code === 'string' && UNREACHABLE.has(value.code))
}

export interface ComputerSession {
  readonly nodeId: string
  /** What the computer's owner gave this phone, for as long as the session runs: another level starts a new one. */
  readonly access?: Access
  state(): SessionState
  onStateChange(listener: (state: SessionState) => void): () => void
  /** The computer definitively withdrew read access to a thread on this session. */
  onThreadAccessEnd?(listener: (threadId: string) => void): () => void
  /** Set when the session closed; read it from an onStateChange listener. */
  endReason(): SessionEndReason | undefined
  /** A short, plain-text description of why the session closed, when one is known. */
  endMessage?(): string | undefined
  /** The error code the session closed with (such as `quota_exceeded`), when one is known. */
  endCode?(): string | undefined
  listProjects(): Promise<Project[]>
  /**
   * A project's icon as the computer finds or was given it (`projects.icon`): an image data URL, or null when it shows
   * the folder glyph. Computers that do not answer it, or refuse this phone, give null too.
   */
  projectIcon?(projectId: string): Promise<string | null>
  /** Every archived thread. The live lists leave out those archived more than 30 days ago. */
  archivedThreads(): Promise<ListThread[]>
  createThread(input: NewThread): Promise<ThreadSummary>
  /** Copies the thread into a new one that runs in `permissionMode`, on `model` when given, and answers its id. `clientRequestId` as in {@link NewThread}. */
  forkThread(threadId: string, options: { permissionMode: PermissionMode; model?: ModelChoice; clientRequestId: string }): Promise<string>
  /**
   * A Git project's local branches and the one its folder is on (`git.branches`), as the desktop's new-thread branch
   * picker lists them: remote and Mousse's own `mousse/` branches left out. Null when the project has no Git, or
   * the computer does not answer this phone.
   */
  projectBranches?(projectId: string): Promise<ProjectBranches | null>
  /**
   * Asks the computer to open one of its folders, named by its full path, as a project (`projects.open`).
   * The computer checks the path; its refusal is thrown as a `NetError` in its words.
   */
  openProject?(path: string): Promise<Project>
  /**
   * The folders in `path` on the computer, or the places to start from without one (`folders.browse`). It needs the
   * access `openProject` needs, and fails with the computer's refusal as a `NetError`.
   */
  browseFolders?(path?: string): Promise<FolderList>
  /**
   * Follows a thread: calls onItems with the full item list and the thread's display state at once, with what the phone
   * has saved of it until the computer answers, and after every change. Returns an unsubscribe.
   */
  openThread(threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void): () => void
  /**
   * Reads the page of messages before the oldest one an open thread shows (`state.earlier`), and shows it. `limit`
   * asks for a bigger page than the computer's default (up to `SEEK_PAGE_LIMIT`, `ui/lib/seekEarlier.ts`).
   */
  loadEarlier?(threadId: string, options?: { limit?: number }): Promise<void>
  /**
   * Answers questions the computer is waiting on, with `key` as the call's idempotency key: every try of one answer
   * passes the same key, so the computer takes it once (`answerSender.ts`). An aborted `signal` (the answer was
   * withdrawn), or a call still waiting for its path after `notAfter`, is not sent.
   */
  answerQuestions?(threadId: string, requestId: string, answers: QuestionAnswers, options?: AnswerCallOptions): Promise<QuestionAnswerOutcome>
  /** Dismisses questions the computer is waiting on. False when they are no longer pending. */
  dismissQuestions?(threadId: string, requestId: string): Promise<boolean>
  send(threadId: string, text: string, options?: SendOptions): Promise<void>
  abort(threadId: string): Promise<void>
  /** Continues a run paused by a usage limit now instead of at its reset. Refused when it is no longer paused. */
  resumePausedRun?(threadId: string, runId: string): Promise<void>
  /** Ends a usage-limit pause without continuing: the run is cancelled and the thread's held messages go on. */
  cancelPausedRun?(threadId: string, runId: string): Promise<void>
  /** Sends what the computer kept when the thread's agent could not start (`ListThread.setupFailure`) again, once. */
  retrySetup?(threadId: string): Promise<void>
  isTurnActive(threadId: string): Promise<boolean>
  /**
   * Follows the computer's projects, threads, chats and bots. Calls `lists` with the current lists right away when
   * known, then after every change. Returns an unsubscribe.
   */
  watchLists(handlers: ListsHandlers): () => void
  /**
   * Models, modes, skills and commands for the composer, in the scope the computer checks a pick in: the thread's
   * project (`threadId`), a new thread's project (`projectId`), or the computer's own (neither).
   */
  composerOptions(scope?: { threadId?: string; projectId?: string }): Promise<ComposerOptions>
  getThread(threadId: string): Promise<ThreadDetails>
  /** Stores the thread's model and reasoning level on the computer. */
  setThreadModel(threadId: string, choice: ModelChoice): Promise<void>
  /** Sends guidance into the running turn. */
  /** Steers the running reply; when the message could only be queued, says so (`SteerQueued`) instead of failing. */
  steer(threadId: string, text: string, options?: SteerOptions): Promise<void | SteerQueued>
  /**
   * Tells the computer what the person did not hear of the thread's replies in voice chat (`HeardPart`): its agent
   * reads that with their next words. Does nothing on a computer from before the call.
   */
  noteHeard?(threadId: string, parts: readonly HeardPart[]): Promise<void>
  /**
   * Asks the computer to get the thread's agent ready for voice chat, without running anything. Does nothing on a
   * computer from before the call; its refusals are for the caller to ignore. `current` false by the time it would be
   * sent sends nothing.
   */
  prepare?(threadId: string, current?: () => boolean): Promise<void>
  /** Hears what the thread's agent asks of the voice chat here, while something follows the thread. */
  onVoiceAsk?(threadId: string, listener: (ask: VoiceAsk) => void): () => void
  /** Answers such an ask with how voice chat is set on this phone now. */
  voiceAnswer?(threadId: string, askId: string, values: VoiceValues): Promise<void>
  /** Queues a message to run after the current turn; answers the queued message's id when the computer gives it. */
  enqueue(threadId: string, text: string, options?: SendOptions): Promise<string | void>
  listQueue(threadId: string): Promise<QueuedMessage[]>
  removeQueued(threadId: string, itemId: string): Promise<void>
  reorderQueue(threadId: string, orderedIds: string[]): Promise<void>
  /**
   * Replaces a queued message's text; it keeps its place in the queue. With `expectedContent` (the text the
   * edit started from) it saves only if the message still has it, and otherwise answers it as it is now.
   */
  editQueued(threadId: string, itemId: string, content: string, expectedContent?: string): Promise<QueueEditResult>
  /**
   * Moves a queued message into the running turn. With `expectedRunId`, only into that run: once it has ended the
   * computer refuses (`run_not_active`) and the message stays queued.
   */
  steerQueued(threadId: string, itemId: string, expectedRunId?: string, signal?: AbortSignal): Promise<void>
  /**
   * Send now on the steers the running reply has not taken yet: the computer stops what the reply waits for and hands
   * them over. Resolves whether it did. It does nothing (`false`) once the wait is another one than `wait` names.
   */
  sendSteersNow(threadId: string, wait: SteerWaitRef): Promise<boolean>
  /**
   * `/compact`: the computer summarizes the thread's context now; `focus` says what the summary keeps. Resolves once it
   * ended, minutes later; its row in the thread shows it from the start. Rejects when the computer refuses (a turn is
   * running), and when it fails or its answer is lost, also after it started.
   */
  compact?(threadId: string, focus?: string): Promise<void>
  /** `/clear`: a fresh session in the thread; what was said stays to read. Refused while a reply runs. */
  clearContext?(threadId: string): Promise<void>
  /** `/goal`: sets what the thread works towards (and starts on it), clears it, or answers it in words (`show`). */
  threadGoal?(threadId: string, action: 'show' | 'set' | 'clear', text?: string, clientRequestId?: string): Promise<string | undefined>
  /** `/sidechat`: a side chat of the thread, and answers its id. The thread itself goes on untouched. */
  startSideChat?(threadId: string, clientRequestId: string): Promise<string>
  /**
   * Answers a queued message whose delivery is uncertain (`isUncertain`): `resend` queues it again as a turn of its own,
   * `dismiss` removes it. The computer takes no other action on such a message.
   */
  resolveUncertain(threadId: string, itemId: string, action: 'resend' | 'dismiss'): Promise<void>
  contextUsage(threadId: string): Promise<ContextUsage | undefined>
  /**
   * A picture file the reply `messageId` names by its path on the computer (`![…](/tmp/shot.png)`), read there
   * (`thread.replyImage`): only one that reply shows. A failed read throws the computer's error.
   */
  replyImage?(threadId: string, messageId: string, src: string): Promise<ThreadPicture>
  /** The image at `index` of a message the thread sent without its bytes (`thread.messageImage`). */
  messageImage?(threadId: string, messageId: string, index: number): Promise<ThreadPicture>
  /** The image at `index` of a queued message (`thread.messageImage`, by its place in the queue's item). */
  queuedImage?(threadId: string, itemId: string, index: number): Promise<ThreadPicture>
  /**
   * Reads a file the reply `messageId` hands over (`thread.handedFile`), piece by piece into `sink`, in order. A failed
   * read throws the computer's error.
   */
  handedFile?(
    threadId: string,
    messageId: string,
    file: Pick<HandedFileRef, 'id' | 'size'>,
    sink: (piece: HandedFilePiece) => Promise<void> | void,
    signal?: AbortSignal,
  ): Promise<{ size: number; mimeType: string }>
  /** An applet of the reply `messageId`, which a reader is given as an attachment (`thread.handedFile`). */
  readerApplet?(threadId: string, messageId: string, fileId: string): Promise<AppletSubmission>
  /** What each file the reply `messageId` hands is now (`thread.handedFileStates`), by id. */
  handedFileStates?(threadId: string, messageId: string): Promise<Map<string, HandedFileState>>
  /**
   * What a message to a thread here may carry besides pictures (files, videos, the limits and types), from the
   * computer's `net.info`. Absent where the phone sends pictures only. A failed read throws; it is asked again next time.
   */
  threadFiles?(): Promise<ThreadFilesSupport>
  /**
   * Reads a file sent with a message of the thread and kept in its attachment folder (`thread.attachedFile`), whole, piece
   * by piece into `sink`, in order. Only for a path in that folder (`isThreadAttachmentPath`); another is refused here
   * with `not_attached_file`. A failed read throws the computer's error; an older computer refuses the call itself.
   */
  attachedFile?(
    threadId: string,
    path: string,
    sink: (piece: HandedFilePiece) => Promise<void> | void,
    signal?: AbortSignal,
  ): Promise<{ size: number; mimeType: string }>
  /** Dictation and read aloud with the computer's speech models; absent when unavailable. */
  readonly speech?: ComputerSpeech
  /** The owner's personal bots on this computer. */
  readonly bots?: ComputerBots
  /** A thread's menu: rename, pin, archive, and what else the computer offers phones. */
  readonly threadMenu?: ThreadActions
  /** The terminals of a thread on this computer: list, open, close and attach. */
  readonly terminals?: ThreadTerminals
  /** The files of a thread's folder on this computer: list a folder, preview a file. */
  readonly files?: ThreadFiles
  /** The reads behind a thread's Changes and Browser panels, and which panels the computer has. */
  readonly panels?: ThreadPanelsApi
  /** Pull requests and issues of a thread, read and changed by the computer with its GitHub login. */
  readonly github?: GitHubApi
  /** Git of a thread's folder: what is not committed, and committing, pushing and opening a pull request. */
  readonly git?: ThreadGitApi
  /** What was done in the applets of its threads, kept there. */
  readonly applets?: ThreadAppletStates
  /** A project's quick actions, behind a thread's Actions panel. */
  readonly quickActions?: QuickActionsApi
  /** The computer's provider limits, read from the computer itself (`usage.limits`), with or without bots. */
  readonly usageLimits?: UsageLimitsApi
  /** What a link in a message shows, read by the computer (`links.preview`). */
  readonly linkPreviews?: LinkPreviewsApi
  /** What a thread runs in the background (subagents, commands, monitors, wake-ups), and its Stop and Cancel. */
  readonly background?: ThreadBackgroundApi
  /** A thread's requests for a secret (`secret_request`), answered from the phone where the computer offers it. */
  readonly secretRequests?: SecretRequestsApi
  /** The secrets the person shares with a thread (`/secform`), and their Revoke. */
  readonly secretShares?: ThreadSecretShares
  /** Adding one of the person's own bots here to a Group. Only where this phone may change things, and offered only where the computer has the calls. */
  readonly groupBots?: GroupBotsLink
  close(): void
}

/**
 * Hears access to a computer end, or come back under a new grant. `handedOver` on an end: the owner gave this phone to
 * somebody else, or took it back, so nothing the last person wrote is theirs to see.
 */
export type AccessListener = (nodeId: string, state: 'ended' | 'available', change?: { handedOver: true }) => void

export interface MousseConnection {
  /**
   * The thread as this phone saved it, without a session: drawn while the computer is still connecting. Undefined when
   * nothing is saved or the connection keeps no copies.
   */
  savedThread?(nodeId: string, threadId: string): ChatItem[] | Promise<ChatItem[] | undefined> | undefined
  /** Whether this phone has a computer to go to; the first screen shows until it does (or Mousse Plus signs in). */
  hasPairedComputers(): boolean
  listComputers(): Promise<Computer[]>
  /** Calls `listener` when the computer list may have changed (a computer paired, forgotten or seen on this network). */
  onComputersChange?(listener: () => void): () => void
  /**
   * Calls `listener` with a computer's node id when this phone is paired with it again (a new grant): a computer that
   * removed this phone before may be reached again.
   */
  onComputerPaired?(listener: (nodeId: string) => void): () => void
  /** Access ended or a computer can be reached again under a new grant. */
  onComputerAccessChange?(listener: AccessListener): () => void
  /** The threads a computer that shares only some of its projects lets this phone read, as they change. */
  onSharedThreads?(listener: (nodeId: string, threadIds: ReadonlySet<string>) => void): () => void
  openComputer(nodeId: string): Promise<ComputerSession>
  /** What a computer's owner gave this phone when it last said, without a session. */
  accessTo?(nodeId: string): Access | undefined
  /** The Mousse Plus account's computers, reached with no pairing; absent where the app has none. */
  readonly accounts?: AccountComputersApi
}

/** A project's branches for the new-thread picker. */
export interface ProjectBranches {
  current: string | null
  branches: string[]
}

/**
 * A call that waited for a computer's link and gave up: the link is still down after the quiet window, or the computer
 * removed this phone. The connection notice already says so, so a screen shows no second error for it.
 */
export class LinkDownError extends Error {
  readonly linkDown = true
  constructor(message = 'The computer is not connected.') {
    super(message)
    this.name = 'LinkDownError'
  }
}

/** Whether a failure is a `LinkDownError`: the screen's connection notice covers it. */
export function isLinkDown(error: unknown): boolean {
  return error instanceof Error && (error as { linkDown?: unknown }).linkDown === true
}
