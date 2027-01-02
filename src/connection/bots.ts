// The owner's personal bots on a computer (the desktop's Chats tab, Bots section): their summaries
// arrive with its lists, and their chats are read and written with the `bots.*` methods the
// computer offers phones. Shapes follow mousse/src/shared/bots/personal/chat.ts and the phone methods
// of mousse/src/mms/bridge/remote/RemoteBots.ts. No payload carries a model, an instance id or a
// computer path. A computer from before a method or field leaves that feature out on the phone: a
// method it does not offer fails with `BotsUnsupportedError`, and a missing field reads as absent. A
// computer that turned this phone off lists no bots and refuses every call
// (`BotsNotSharedError`).
import { asFileStart, type FileStart } from './fileStart'
import { sha256 } from '../net/crypto'
import type { RpcOptions } from '../net/session'
import { APPLET_SOURCE_LIMIT, APPLET_STATE_LIMIT, APPLETS_PER_MESSAGE, validateAppletSubmission } from './applets'
import { appletSaveOptions, type AppletId } from './appletStates'
import type { AppletSubmission } from './types'
import { FollowedBot, REJOIN_BOT_MESSAGES, type BotChatShown } from './followedBot'
import type { LiveViews } from './liveViews'
import { browseFolders, type FolderList } from './folders'
import { NetError } from '../net/errors'
import { sendIdOf, type StagedValue } from '../net/engine/routedSession'
import { blobBytes, stagedFileOf } from '../net/engine/stagedFiles'
import { jpegLocationRanges, withoutLocation } from './photoLocation'

import { replyWords } from './chatOnly'
import type { HeardPart } from './heardReply'
import { voiceAsksTo, type VoiceAsk, type VoiceValues } from './voiceAsk'
import type { BotChatCacheScope } from './botChatCache'
import { SessionBotBrowsers, type BotBrowsers, type OpenBotView } from './botBrowser'
import { SECRET_SHARE_TOO_LARGE, SecretShareUncertainError, newSecretShareRequestId, secretShareFits, secretShareOf, secretShareParams, secretSharesOf, withoutValues, type BotSecretShare, type SecretShareView } from './botSecrets'
import { endUpload, reportUpload, startUpload } from './uploadProgress'
import type { HandedFilePiece } from './handedFiles'
import { pictureSizes, type PictureSizes } from './pictureSizes'
import { webImageAddress } from './webImageAddress'
import { sentQuoteSource, type SentQuoteSource } from './quoteSources'
import { Gate, readInOrder, restOffsets } from './pagedRead'

export type BotState = 'idle' | 'working' | 'needs_you' | 'stuck' | 'paused'
export type BotChipIcon = 'search' | 'web' | 'read' | 'edit' | 'schedule' | 'memory' | 'ask' | 'think' | 'name' | 'warning'

/** A bot's face: a clay mouse or a Mousse, a colour, an accessory and eyes. Unknown values read as the defaults. */
export interface BotLook {
  colour: string
  accessory: string
  kind?: string
  eyes?: string
  eyeColour?: string
}

export interface BotError {
  text: string
  /** The chat's own turn met it, not work or a scheduled run. */
  chat?: true
  action?: { kind: 'sign_in' | 'open_providers' | 'resume' | 'retry' | 'pick_model'; label: string }
}

export interface BotChip {
  icon: BotChipIcon
  text: string
  highlight?: string
  live?: boolean
  /** A thread the call started, messaged or stopped: the step offers Open. */
  thread?: string
  /** The first line of what the bot sent to that thread. */
  said?: string
  /** Extra detail for the step. */
  title?: string
}

export type BotAskStatus = 'open' | 'allowed' | 'not_now' | 'withdrawn'

/** An ask's answer (`bots.asks.answer`): `allow_once` lets one destructive command run now (an ask with `once`). */
export type BotAskAnswer = 'allow' | 'allow_once' | 'not_now'

/** What a bot may do in a folder it is let into: read only, or read and change (desktop `BotFileAccessLevel`). */
export type BotFileAccessLevel = 'read' | 'readWrite'
/** How far an Allow on a folder ask reaches: the folder asked for, its drive, or the whole computer. */
export type BotFileAskScope = 'folder' | 'drive' | 'wholeComputer'

export interface BotAskCard {
  askId: string
  title: string
  note: string
  tip?: string
  status: BotAskStatus
  /** `export_memory`: Allow picks a folder on the bot's computer and saves the bot's memory there. */
  kind?: 'permission' | 'export_memory'
  carriesOn?: true
  carried?: number
  idle?: true
  details?: { summary: string; items: string[]; more?: string }
  loading?: true
  /** One destructive command's ask: Allow once (`allow_once`) beside Allow, which gives Full commands. */
  once?: true
  allowedOnce?: true
  /** A folder ask: the folder and access the bot asked for, and why. Absent from other asks and older computers. */
  files?: { folder: string; access: BotFileAccessLevel; reason?: string }
  /** A server ask: the port its server listens on in its sandbox, the port it asked for, and why. */
  server?: { port: number; hostPort?: number; reason?: string }
}

export type BotActionStatus = 'open' | 'approved' | 'running' | 'done' | 'failed' | 'uncertain' | 'declined' | 'expired' | 'withdrawn'

/** Mousse's review of a held tool call, from its stored masked copy. */
export interface BotActionCard {
  actionId: string
  askedAt?: string
  digest: string
  title: string
  serverName: string
  /** The chat Group and channel its owner asked in ("Bakery · #orders"). What the call answers is told in this chat only. */
  askedIn?: string
  args: unknown
  hasHiddenValues: boolean
  hiddenPaths: string[][]
  status: BotActionStatus
  at?: string
  result?: { text?: string; toolReportedError?: boolean; notSentInTime?: boolean }
  previous?: { status: 'done' | 'uncertain' | 'failed'; at: string }
  tooLarge?: boolean
  forgotten?: true
}

/** Application refusal codes for `bots.actions.answer` (mousse/src/shared/bots/personal/actionRefusal.ts). */
export const BOT_ACTION_REFUSAL_CODES = [
  'bot_action_work_ended', 'bot_action_owner_paused', 'bot_action_permission_changed', 'bot_action_disabled', 'bot_action_owner_removed', 'bot_action_binding_changed',
  'bot_action_schedule_changed', 'bot_action_expired', 'bot_action_withdrawn', 'bot_action_changed', 'bot_action_settled',
  'bot_action_gone', 'bot_action_paused', 'bot_action_unreachable', 'bot_action_too_large', 'bot_action_group_changed',
] as const
export type BotActionRefusalCode = (typeof BOT_ACTION_REFUSAL_CODES)[number]
export const isBotActionRefusalCode = (code: unknown): code is BotActionRefusalCode =>
  typeof code === 'string' && (BOT_ACTION_REFUSAL_CODES as readonly string[]).includes(code)

export interface BotActionRefusal {
  reason: string
  text: string
}

export function botActionRefusalText(code: BotActionRefusalCode, names: { botName?: string; serverName?: string } = {}): string {
  switch (code) {
    case 'bot_action_work_ended': return 'This work ended. Nothing was sent.'
    case 'bot_action_owner_paused': return 'This bot was paused, so nothing was sent.'
    case 'bot_action_permission_changed': return 'This tool or its permission changed, so nothing was sent.'
    case 'bot_action_disabled': return 'Withdrawn when asks first was turned off. Nothing was sent.'
    case 'bot_action_owner_removed': return 'You removed this request, so nothing was sent.'
    case 'bot_action_binding_changed': return 'This changed since you saw it. Nothing was sent.'
    case 'bot_action_schedule_changed': return 'This changed since you saw it. Nothing was sent.'
    case 'bot_action_expired': return 'This expired, so nothing was sent.'
    case 'bot_action_withdrawn': return 'No longer needed, so nothing was sent.'
    case 'bot_action_changed': return 'This changed since you saw it. Check it again before sending.'
    case 'bot_action_settled': return 'This was already answered.'
    case 'bot_action_gone': return "This can't be sent any more."
    case 'bot_action_paused': return `Resume ${names.botName || 'this bot'} to send this.`
    case 'bot_action_unreachable': return `${names.serverName || 'The service'} couldn't be reached. Nothing was sent. Try again when it is available.`
    case 'bot_action_group_changed': return 'The Group changed since this was asked there, so nothing was sent. Ask the bot here if you still want it.'
    case 'bot_action_too_large': return 'Open it on the computer to send.'
  }
}

export function botActionRefusal(error: unknown, names: { botName?: string; serverName?: string } = {}): BotActionRefusal | undefined {
  const value = error as { code?: unknown; reason?: unknown; details?: { reason?: unknown } } | null | undefined
  const raw = isBotActionRefusalCode(value?.code)
    ? value.code
    : value?.code === 'conflict'
      ? (value.reason ?? value.details?.reason)
      : undefined
  if (isBotActionRefusalCode(raw)) return { reason: raw, text: botActionRefusalText(raw, names) }
  if (value?.code === 'conflict') return { reason: 'conflict', text: 'This could not be sent from here. Open it on the computer to see what happened.' }
  return undefined
}

export type BotQuestionStatus = 'open' | 'answered' | 'defaulted' | 'moved_on' | 'withdrawn'

export interface BotQuestionChoice {
  label: string
  detail?: string
}

export interface BotChatQuestion {
  questionId: string
  choices: BotQuestionChoice[]
  other: boolean
  status: BotQuestionStatus
  /** Its own words; absent on an older computer, whose message's text says it. */
  words?: string
  answer?: string
  answeredWith?: 'choice' | 'text'
  by?: 'chat' | 'default'
  waits?: true
  /** Its work or a thread asked it: it waits beside the chat, and holds nothing said there. */
  beside?: true
  default?: string
  defaultAt?: string
  late?: string
  /** The owner skipped it (`answered`, or `defaulted` with the bot's default). */
  skipped?: true
}

/** The owner's answer to one question: the button they tapped, or their own words. */
export type BotQuestionAnswer = { choice: string } | { text: string }

export type BotSnoozeChoice = '10m' | '1h' | 'tomorrow'

export interface BotMessageReminder {
  expiresAt?: string
  snoozedUntil?: string
}

export type BotChecklistState = 'done' | 'doing' | 'todo' | 'skipped'

export interface BotFactsCard {
  type: 'facts'
  title?: string
  rows: Array<{ label: string; value: string }>
}

export interface BotChecklistCard {
  type: 'checklist'
  title?: string
  items: Array<{ text: string; state: BotChecklistState }>
}

export interface BotProgressCard {
  type: 'progress'
  label: string
  done: number
  total: number
  note?: string
}

export interface BotRemoteGalleryCard {
  type: 'gallery'
  title?: string
  /**
   * `path`: its place in the bot's files folder, where a picture too large for `index` is read. `web`: the address of
   * one from the web instead, which the bot's computer reads (`webPicture`).
   */
  files: Array<{ name: string; caption?: string; index?: number; path?: string; web?: string }>
}

/** A card of the bot's own HTML, drawn still on a closed page (BotHtmlCard.tsx). */
export interface BotHtmlCard {
  type: 'html'
  title?: string
  html: string
}

/** What a bot's turn did to an automation or reminder its message shows. Absent on a card: it only listed it. */
export type BotReminderDid = 'set' | 'removed'

export interface BotAutomationCard {
  type: 'automation'
  jobId: string
  name: string
  label: string
  /** The fixed line it says, whole. Absent for one that runs a prompt. */
  say?: string
  /** What each run did, on one the bot removed: nothing else holds it any more. */
  does?: string
  /** Its time alone, "every weekday · 09:00". */
  time?: string
  /** Its repeating time, also once the automation is gone. */
  when?: BotScheduleWhen
  did?: BotReminderDid
}

/** A one-off reminder the bot set, removed or listed. Whether it still waits is in the bot's `reminders`. */
export interface BotReminderCard {
  type: 'reminder'
  reminderId: string
  text: string
  /** When it is said (ISO). */
  dueAt: string
  did?: BotReminderDid
}

export interface BotWatcherCard {
  type: 'watcher'
  watcherId: string
  title: string
  command: string
  /** It had just started: its result comes with a later message. Older computers don't say so. */
  started?: true
  /** How it ended ("Done", "Stopped"), with the last lines it wrote. */
  result?: { status: string; tail?: string }
}

/**
 * What a bot changed in Mousse's settings when its owner asked: the computer's own line, with Undo. `undo`: the owner can
 * still take it back (`undoSettings`). `undone`: they did, apart from the settings in `left`, changed again since.
 */
export interface BotSettingsCard {
  type: 'settings'
  changes: Array<{ name: string; from: string; to: string }>
  undo?: true
  undone?: true
  left?: string[]
}

/** What became of an offered message, as the device it is for said (`bots.offers.outcome`). */
export type BotOfferState = 'queued' | 'delivered' | 'busy' | 'expired' | 'unsupported'

/** A message the bot offered to send to another bot: read-only here, sent from the computer it is for. */
export interface BotOfferCard {
  type: 'offer'
  message: string
  to?: string
  computer?: string
  state?: BotOfferState
  sentTo?: string
}

/** A background command the sandbox kept because it can't start: it never ran, and the owner may let it through. */
export interface BotKeptLaunch {
  id: string
  /** The sandbox setting's revision the card was posted under, sent back with the answer. */
  revision: number
  command: string
}

/** The command sandbox can't start on the bot's computer: fixed or turned off there. */
export interface BotSandboxCard {
  type: 'sandbox'
  text: string
  computer?: string
  /** What the sandbox printed when it failed to start, shown under Details. */
  detail?: string
  /** A background command it keeps: Allow once or Keep allowing (`bots.sandbox.launch`) while the computer still keeps it. */
  launch?: BotKeptLaunch
  /** Why it can't start, and whether installing a package fixes it (Repair); absent on cards from older computers. */
  reason?: BotSandboxReason
  repair?: 'install' | 'none'
  /** The launcher that couldn't start (`BotSandboxUnavailable.provider`), and its key in the view (`BotSandboxView.entries`). */
  provider?: string
  entry?: string
}

/** A kept command's answer: run it once outside the sandbox, or let background commands through from now on. */
export type BotLaunchAnswer = 'allow_once' | 'keep_allowing'

/** What a bot holds past the limit between bots (`BotSummary.chainHold`), waiting on the owner's Continue or Stop. */
export interface BotChainHold {
  /** The batch an answer names (`bots.chainHold.answer`). */
  holdId: string
  held: number
  /** The bots its held messages are for, by name. */
  to: string[]
  /** Held wake-ups. */
  wakes: number
}

/** A server opened to the owner (`bots.sandbox.forward`): reached at `127.0.0.1:hostPort` on the bot's computer. */
export interface BotOpenedServer {
  id: string
  hostPort: number
  /** Opened for the owner's browser: it has a name of its own under `localhost`. */
  browser: boolean
}

// ---- A bot's system instructions, command sandbox and file access, as About → Settings shows them (issue #81), after
// the desktop's shared/bots/personal/sandbox.ts, localServers.ts and fileAccess.ts. Kept on the bot's computer; only a
// person changes them, and only at Full control.

/** Mousse's own text of the bot's chat turns (`bots.systemInstructions.get`): the owner's edit while one stands. */
export interface BotSystemInstructions {
  text: string
  /** The owner's edit stands in for Mousse's text. */
  edited: boolean
  /** Mousse's text changed since that edit. */
  behind: boolean
  /** The most an edit holds, in bytes (`botSystemTextSize`). */
  maxBytes: number
  /** Which text this is, sent back with a change so one made elsewhere meanwhile isn't overwritten; absent from older computers. */
  revision?: string
}

/** The size `maxBytes` limits: the text's bytes as a JSON string in UTF-8 (desktop `botSystemTextSize`). */
export const botSystemTextSize = (text: string): number => new TextEncoder().encode(JSON.stringify(text)).length

/** What sandboxed commands get of the network: none, the public web only through Mousse's proxy, or this computer's. */
export type BotSandboxNetworkKind = 'blocked' | 'public' | 'direct'
/** The owner's network choice; `open` is one saved before Public web and Direct were split, never a new choice. */
export interface BotSandboxNetwork { kind: BotSandboxNetworkKind | 'open' }
/** Local servers: kept inside the sandbox, or the bot may ask to open one. */
export type BotSandboxServers = 'inside' | 'ask'
/** Why the sandbox can't start (desktop `BotSandboxReason`). */
export type BotSandboxReason = 'missing_packages' | 'wsl1' | 'userns_blocked' | 'unsupported_os' | 'network_mode' | 'command_rules' | 'unsandboxed_retry' | 'start_failed'

/** Why a launcher's sandbox can't start, with what the owner can do about it. */
export interface BotSandboxUnavailable {
  reason: BotSandboxReason
  /** The launcher, in the owner's words ("Claude Code", "Mousse"). */
  provider: string
  os?: string
  missing?: string[]
  network?: BotSandboxNetworkKind
  /** `install`: a package fixes it, and Repair asks the bot's computer for the command that adds it. */
  repair: 'install' | 'none'
}

/** What one launcher's commands run with now: no sandbox, held in it, or not at all (it can't start). */
export type BotSandboxPolicy =
  | { kind: 'open' }
  | { kind: 'held'; network: BotSandboxNetworkKind; readsAll?: true }
  | ({ kind: 'unavailable' } & BotSandboxUnavailable)

/** What the owner keeps allowing past the sandbox from a card's Keep allowing, removable in the Sandbox settings. */
export interface BotSandboxAllowance {
  id: string
  access: 'direct' | 'outside'
  reason: BotSandboxReason
  network?: BotSandboxNetworkKind
}

/** The owner's sandbox setting for one bot. `revision` goes up with every change; a change is sent under the one shown. */
export interface BotSandboxSetting {
  sandbox: 'on' | 'off'
  network: BotSandboxNetwork
  servers?: BotSandboxServers
  revision: number
  allowances: BotSandboxAllowance[]
}

/** A server of the bot's sandbox the owner opened: `port` inside, reached at `127.0.0.1:hostPort` on its computer. */
export interface BotLocalForward {
  id: string
  port: number
  hostPort: number
  browser: boolean
}

/** How the bot's computer holds a server its commands start (desktop `BotServersHold`). */
export type BotServersHold = 'inside' | 'each' | 'host' | 'none' | 'open' | 'unavailable'

/** The Sandbox settings' Local servers, read on the bot's computer. */
export interface BotLocalServersView {
  hold: BotServersHold
  /** Why a choice can't be held there, in its own words. */
  note?: string
  forwards: BotLocalForward[]
  /** The provider whose own commands keep a sandbox network of their own. */
  apart?: string
}

/** How far a launcher's held commands reach: what they read, and whether servers they start are reachable. */
export interface BotSandboxReach { reads: 0 | 1 | 2 | 3; servers: boolean }

/** How Mousse's runner owns a background command's lifetime there (desktop `BotRunnerLifetime`). */
export type BotRunnerLifetime = 'job_object' | 'pid_namespace' | 'process_group' | 'process_tree'

/** The Sandbox settings as the bot's computer reads them (`bots.sandbox.get`), the same result its launches use. */
export interface BotSandboxView {
  setting: BotSandboxSetting
  /** The bot's computer, by name. */
  computer: string
  /** The bot's work's launcher, in the owner's words. */
  provider: string
  /** What its work's commands run with now. */
  policy: BotSandboxPolicy
  /** What Mousse's own runner (background and secret commands) runs with, where the work's commands run elsewhere. */
  runner?: BotSandboxPolicy
  /** What each launcher a card names runs with now, by its key (`BotSandboxCard.entry`). */
  entries?: Record<string, BotSandboxPolicy>
  reach?: { work?: BotSandboxReach; runner?: BotSandboxReach }
  /** The background commands kept for the owner because the sandbox can't start: a card whose command is not here has settled. */
  launches: string[]
  runnerLifetime?: BotRunnerLifetime
  servers?: BotLocalServersView
}

/** One change to the sandbox setting (`bots.sandbox.set`). */
export interface BotSandboxChange {
  sandbox?: 'on' | 'off'
  network?: { kind: BotSandboxNetworkKind }
  servers?: BotSandboxServers
  removeAllowance?: string
}

/** One place the bot reaches on its computer: its files and working folders, a granted folder, or the whole computer. */
export interface BotFileAccessEntry {
  kind: 'files' | 'scratch' | 'folder' | 'wholeComputer'
  path: string
  access: BotFileAccessLevel
  /** A granted folder not there now, or not the folder that was granted. */
  unavailable?: true
}

/** The Files section (`bots.fileAccess.get`), read on the bot's computer. */
export interface BotFileAccessView {
  computer: string
  revision: number
  /** The whole computer is granted, not single folders. */
  wholeComputer: boolean
  entries: BotFileAccessEntry[]
  /** What commands reach, one line per kind of launch that differs. */
  commandLines: string[]
  platform: 'win32' | 'posix'
}

/** The owner's change to file access (`bots.fileAccess.set`): add a folder, remove one, or change its access. */
export type BotFileAccessChange =
  | { add: { path: string; scope?: BotFileAskScope; access: BotFileAccessLevel } }
  | { remove: string }
  | { access: { path: string; access: BotFileAccessLevel } }

export type RemoteBotCard =
  | BotHtmlCard
  | BotOfferCard
  | BotSandboxCard
  | BotFactsCard
  | BotChecklistCard
  | BotProgressCard
  | BotRemoteGalleryCard
  | BotAutomationCard
  | BotReminderCard
  | BotWatcherCard
  | BotSettingsCard

export type BotMessageKind = 'text' | 'run_report' | 'notice' | 'error'

/** `path`: the file's place in the bot's files folder, which `file` reads; absent when the computer keeps it elsewhere. */
export interface BotChatFile { name: string; mime?: string; image?: true; path?: string }

/** An applet a bot's message published, by its reference (`applets: [{reference}]`); `bots.applets.get` reads its source. */
export interface BotAppletRef { appletId: string; revisionId: string; sourceHash: string; title: string; description: string }

/** A file read from a bot's files folder. */
/** `drawn`: the computer drew the picture smaller (`filePicture`), so these are not the file's own bytes. */
export interface BotFile { mime: string; bytes: Uint8Array; drawn?: true }

/** A file of a bot's files folder as its first page tells it: how large it is and the type the computer names. */
export interface BotFileInfo {
  /** Bytes; absent when the computer refused the file as larger than it gives other devices (`tooLarge`). */
  size?: number
  mime: string
  tooLarge?: true
  /**
   * A short hash of the file's first page: with `size`, what tells this file from one written again at the same place
   * (the link gives no change time), so a preview or a copy read to the phone of the old one is not shown for it.
   */
  head?: string
  /** How it starts, for its card: from a file with words. */
  start?: FileStart
}

/** FNV-1a of a page's base64, as 8 hex digits: cheap, and only to tell two versions of one place apart. */
export function pageHash(base64: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < base64.length; index += 1) {
    hash ^= base64.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export interface BotChatQuote {
  id: string
  author: 'owner' | 'bot'
  text: string
  gone?: boolean
}

export interface BotChatMessage {
  seq: number
  id: string
  at: string
  author: 'owner' | 'bot'
  kind: BotMessageKind
  systemLine?: true
  systemTitle?: string
  /** The agent thread that sent the bot this message. */
  fromThread?: { threadId: string; title?: string }
  /** The bot said it of its own accord, not to its owner's message: what it asks waits beside the chat (`chatWaits`). */
  aside?: true
  /**
   * It asks something of the bot's own accord and is not in the chat yet: only the list above the message box has it
   * (`BotChatPage.open`), until it is brought up (`bringUp`) or its question closes.
   */
  waiting?: true
  /** The bot was cut off in the middle of these words (a Stop, a failure): the chat says so under them. */
  cut?: true
  /** The id its words were written under as they came (`bots.reply`): it takes their place. */
  streamedAs?: string
  /** The owner said it while a question of the bot's was open: the bot reads it once that is answered. */
  waitsForAnswer?: true
  /** A quiet line for secrets the owner shared with `/secform`: the chat shows the form's chip (`bots.secrets.list`). */
  secretShare?: { shareId: string }
  text: string
  /** What voice chat says of a reply with chat-only text, which `text` shows with the rest (chatOnly.ts). */
  voiceText?: string
  chips: BotChip[]
  ask?: BotAskCard
  action?: BotActionCard
  expiredActionSchedule?: string
  actionSentAt?: string
  reminder?: BotMessageReminder
  /** What the message asks, in the order its words number them: one question, or several. */
  questions?: BotChatQuestion[]
  answers?: { questionId: string; tapped: boolean }
  cards?: RemoteBotCard[]
  plainFrom?: number
  reaction?: string
  error?: BotError
  activationId?: string
  /** How long the bot worked for this message, as its computer measured it, without its waits. Absent when not known. */
  workedMs?: number
  /** A file's name and type; `image` when `attachment` can read it (a computer from before images sends the name only). */
  attachments?: BotChatFile[]
  /** The size of each picture its words show, by its place in the bot's files folder; absent for one not read yet. */
  pictures?: PictureSizes
  /** The applets this message published; its text names them as plain lines after `plainFrom`. */
  applets?: BotAppletRef[]
  replyTo?: BotChatQuote
  /** Where the quotes in its text were selected, when the app that sent it knew. */
  quotes?: SentQuoteSource[]
  /** The owner's message: the request id it was sent with, which matches it to the bubble shown while it was on its way. */
  clientRequestId?: string
}

/** Whether a message asks its owner something still open. */
export const asksOwner = (message: BotChatMessage): boolean => message.questions?.some((question) => question.status === 'open') === true

export type BotWakeEvent =
  | { kind: 'thread'; threadId: string; title?: string }
  | { kind: 'pr'; repo: string; number: number; on?: 'merged' | 'checks' | 'review' }
  | { kind: 'watcher'; title: string; command: string; match?: string; minutes: number }

export interface BotWorkItem {
  id: string
  title: string
  status: 'running' | 'queued' | 'waiting_for_internet' | 'paused'
  wait?: { dueAt: string; event: BotWakeEvent | null }
  waitsFor?: 'answer'
  detail?: string
  startedAt: string
  scheduled?: true
  model?: { name: string; detail: string }
  subagents?: Array<{ title: string; model: string; lacks?: string[] }>
}

export type BotLaunchedThreadStatus = 'running' | 'queued' | 'paused' | 'subagents' | 'needs_input' | 'on_hold' | 'idle' | 'done' | 'failed' | 'stopped'

export interface BotLaunchedThread {
  threadId: string
  title: string
  project?: string
  status: BotLaunchedThreadStatus
  startedAt: string
  updatedAt: string
  hidden?: true
}

export interface BotWatcherItem {
  id: string
  title: string
  command: string
  startedAt: string
  until: string
  lastLine?: string
}

export type BotTaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'blocked' | 'skipped' | 'cancelled'

export interface BotTaskItem {
  id: string
  text: string
  status: BotTaskStatus
  note?: string
}

/** One bot as the Bots section lists it. */
export interface ListBot {
  id: string
  name: string
  description: string
  promptEdited?: true
  /** The owner's edit stands in for Mousse's system instructions; `behind` when Mousse's text changed since. */
  systemEdited?: true | 'behind'
  look: BotLook
  state: BotState
  needsOwner?: true
  stateText: string
  waiting?: 'internet'
  error?: BotError
  last?: { text: string; at: string; author: 'owner' | 'bot' }
  lastReply?: string
  lastOutcome?: 'ok' | 'failed' | 'stopped'
  unread: number
  createdAt: string
  homeThreadId?: string
  /** The chat turn that runs now; absent while the chat is free. `fromBot`: no person started it (a wake-up, another bot's message). */
  chat?: { activationId: string; offline?: true; fromBot?: true }
  /**
   * The owner's last messages got no answer (the turn failed, or they stopped it), and Retry (`ComputerBots.retry`) has
   * the bot answer them. `messageId`: the message it stands on; absent when a stopped turn had said nothing.
   */
  retry?: { messageId?: string }
  work?: BotWorkItem[]
  threads?: BotLaunchedThread[]
  watchers?: BotWatcherItem[]
  tasks?: BotTaskItem[]
  /** What the chat turn is doing right now. */
  activity?: BotChip
  /** What the bot says its running chat turn is doing now, in its own words. Absent from older computers. */
  status?: string
  /** Messages to other bots or wake-ups held past the limit between bots, waiting on Continue or Stop. */
  chainHold?: BotChainHold
  /**
   * The page the bot's browser follows (`BotSummary.browser`): its title and site, and what it asks the owner to do
   * there (`asks`, `browser_request_human`; sent by computers from desktop #3160, absent from older ones).
   */
  browser?: { title: string; site: string; asks?: string }
}

export interface BotChatPage {
  messages: BotChatMessage[]
  live?: { activationId: string; chip?: BotChip; status?: string }
  /** With the newest page: every message that waits on the owner, however old. Absent on an older computer. */
  open?: BotChatMessage[]
}

export interface BotPermissionItem {
  id: string
  title: string
  note: string
  grantedAt: string
  asksFirst?: true
  enabled?: boolean
  builtIn?: true
  under?: string
  gone?: true
  mark?: string
}

export interface BotRunItem {
  id: string
  label: string
  nextAt?: string
  kind: 'schedule'
  jobId?: string
  paused?: true
  name?: string
  does?: string
  /** What each run does, in full, when `does` is cut. */
  instructions?: string
  lastAt?: string
  lastOutcome?: 'ok' | 'failed' | 'stopped'
  /** Its repeating time. Absent for one that runs once or when started. */
  when?: BotScheduleWhen
  /** The fixed line it says, in full. Absent for one that runs a prompt. */
  say?: string
  /** Who made it: the bot, or the owner in Automations. */
  createdBy?: 'owner' | 'bot'
}

/** A schedule's repeating time: every few minutes, or a five-field cron expression in the computer's time. */
export type BotScheduleWhen = { kind: 'interval'; minutes: number } | { kind: 'cron'; expr: string }

/** One waiting reminder (one-off, not yet said). `work`: it starts work at its time rather than only saying `text`. */
export interface BotReminderItem {
  id: string
  dueAt: string
  text: string
  work?: true
  ownerSet?: boolean | null
  wake?: string
  /** The owner snoozed it from its message. */
  snoozed?: true
}

export interface BotTurnUsageSummary {
  turns: number
  inputPerTurn: number
  outputPerTurn: number
  cachedShare: number
}

export interface BotContextSummary {
  used?: number
  window?: number
  model?: string
  turn: { cacheRead: number; cacheWrite: number; fresh: number }
  lastRequestAt: number
  cacheTtlMs?: number
}

/** `reminders`, `usage`, and `context` are absent from computers that don't send them. */
export interface BotDetail {
  summary: ListBot
  permissions: BotPermissionItem[]
  runs: BotRunItem[]
  reminders?: BotReminderItem[]
  usage?: BotTurnUsageSummary
  context?: BotContextSummary
}

/** One thing the bot remembers, as Memory lists it (`bots.memory.list`, active entries with text only). */
export interface BotMemoryItem {
  id: string
  text: string
  kind: string
  ref?: string
  version?: number
  learnedAt?: string
  since?: string
  until?: string
  by?: 'you said' | 'a run' | 'cleanup'
}

/** An image file of a chat message, read from the computer: PNG, JPEG, GIF or WebP. */
/** `drawn`: the computer drew the picture smaller (`attachmentPicture`), so these are not the file's own bytes. */
export interface BotAttachmentImage { mimeType: string; bytes: Uint8Array; drawn?: true }

/**
 * Files the phone sends a bot, as the computer takes them (mousse/src/shared/bots/personal/remoteFiles.ts and
 * `MAX_BOT_CHAT_ATTACHMENTS`): with the message as one send (`bots.send.open`), or on an older computer ahead of it in
 * parts (`bots.stage`), and the message names them.
 */
export const MAX_BOT_FILES = 10
/** The largest file a computer from before `BOT_LARGE_SEND_VERSION` takes from a phone. */
export const MAX_BOT_FILE_BYTES = 25 * 1024 * 1024
/** The largest file a computer at `BOT_LARGE_SEND_VERSION` takes, when it does not say (desktop `REMOTE_BOT_LARGE_FILE_BYTES`). */
export const MAX_BOT_LARGE_FILE_BYTES = 50 * 1024 * 1024
/** `bots.send.open` and `bots.stage` version 2: files up to `MAX_BOT_LARGE_FILE_BYTES`. */
export const BOT_LARGE_SEND_VERSION = 2
/** One part of `bots.stage`: under 44 KiB as base64, so a part and its keys fit one bot call. */
export const BOT_STAGE_PART_BYTES = 32 * 1024
const STAGE_ID = /^bst_[0-9a-f]{32}$/

/** A file the owner picked for a bot message: its name, size and bytes. A `File` is one. */
export interface BotOutgoingFile {
  readonly name: string
  readonly size: number
  /** Its type, when it has one (a `File` does). */
  readonly type?: string
  slice(start: number, end: number): Blob
}

/** A part's bytes; `FileReader` where a WebView's `Blob` has no `arrayBuffer` (older Android and iOS). */
const partBytes = blobBytes

/** Whether a file's name says SVG: a computer on an older Mousse refuses those from another device. */
export function isSvgName(name: string): boolean {
  return /\.svgz?$/.test(name.trim().replace(/[\s.]+$/, '').toLowerCase())
}

/** A size as people read it: `25 MB`, `1.5 GB` (powers of 1024, as the computer counts). */
export function botSizeText(bytes: number): string {
  const gb = bytes / 1024 / 1024 / 1024
  if (gb >= 1) return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`
  return `${Math.round(bytes / 1024 / 1024)} MB`
}

/**
 * Why the computer would refuse this file from a phone, in plain words, or undefined when it takes it. `limit` is the
 * largest file it takes (`ComputerBots.fileLimit`); an older computer's when not known.
 */
export function botFileRefusal(file: { name: string; size: number }, limit = MAX_BOT_FILE_BYTES): string | undefined {
  const name = file.name || 'This file'
  if (file.size <= 0) return `${name} is empty.`
  if (file.size > limit) return `${name} is larger than ${botSizeText(limit)}, the most this computer takes in one file.`
  return undefined
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(binary)
}

/** A method this computer does not offer phones: the phone leaves that feature out. */
export class BotsUnsupportedError extends Error {
  constructor(message = 'Update Mousse on this computer to use its bots from your phone.') {
    super(message)
    this.name = 'BotsUnsupportedError'
  }
}

export const isBotsUnsupported = (error: unknown): boolean => error instanceof BotsUnsupportedError

/** The bot's computer read a picture from the web and could not hand it over: asking again at once changes nothing. */
export class WebPictureError extends Error {
  constructor(reason: unknown) {
    super(reason === 'web_not_picture' ? 'This address holds no picture.' : reason === 'web_too_large' ? 'This picture is too large to show here.' : 'The website didn’t give this picture.')
    this.name = 'WebPictureError'
  }
}

/** The computer lets this phone use none of its bots (it turned the phone off): every bot call is refused. */
export class BotsNotSharedError extends Error {
  constructor() {
    super('This computer doesn’t let this phone use its bots now. Ask its owner for Full.')
    this.name = 'BotsNotSharedError'
  }
}

/** The computer has no such bot any more, or hides it from this phone. */
export class BotGoneError extends Error {
  constructor() {
    super('This bot is gone.')
    this.name = 'BotGoneError'
  }
}

/** A change sent under a revision the bot's computer has moved past (`stale`): it changed elsewhere, and nothing changed. */
export class BotStaleError extends Error {
  constructor() {
    super(BOT_FILE_ACCESS_STALE)
    this.name = 'BotStaleError'
  }
}

/** The bot methods of one computer. Every call fails with a plain message when the computer is older and has none. */
/** One entry of a folder in a bot's files folder (`BotFolderEntry`). */
export interface BotFolderEntry {
  name: string
  kind: 'file' | 'directory'
  size?: number
}

/** A folder of a bot's files folder: its entries, folders first; `more` when the computer left some out. */
export interface BotFolderListing {
  entries: BotFolderEntry[]
  more?: true
}

/** A folder listing as the computer sends it, kept to plain names of a known kind. */
export function botFolderListingOf(value: unknown): BotFolderListing {
  const raw = isObject(value) && Array.isArray(value.entries) ? value.entries : []
  const entries: BotFolderEntry[] = []
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.name !== 'string' || !entry.name || entry.name.includes('/') || entry.name.includes('\\')) continue
    if (entry.kind !== 'file' && entry.kind !== 'directory') continue
    entries.push({ name: entry.name, kind: entry.kind, ...(typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size >= 0 ? { size: entry.size } : {}) })
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1))
  return { entries, ...(isObject(value) && value.more === true ? { more: true as const } : {}) }
}

/** How a bot message is sent. */
export interface BotSendOptions {
  /**
   * Said in voice chat: the bot's computer asks for a reply that reads well aloud. Sent only to a computer that takes it
   * (`BOT_SPOKEN_SEND_VERSION`); an older one gets the message without it.
   */
  spoken?: boolean
  /** The newest message of the chat (its `seq`) as this one was sent: where it stays when it can't be sent. Kept on the phone. */
  after?: number
  /** Where its quotes were selected in the chat, for the bot (`SentQuoteSource`); an older computer gets it without. */
  quotes?: readonly SentQuoteSource[]
}

/** The `bots.chat.send` version from which a bot's computer takes `spoken`; an older one refuses the key. */
export const BOT_SPOKEN_SEND_VERSION = 5
/** And from which it takes `quotes`. */
export const BOT_QUOTES_SEND_VERSION = 7

/** A bot's chat that is followed (`ComputerBots.follow`). */
export interface FollowedBotChat {
  /** Puts the page `read` gives for before the oldest message in front. Whether it brought more; fails as `read` does. */
  loadOlder(read: (beforeSeq: number) => Promise<Pick<BotChatPage, 'messages'>>): Promise<boolean>
  /** Shows messages a call answered with, before the chat itself brings them. */
  put(messages: readonly BotChatMessage[]): void
  /** Asks again now for a chat the computer did not give. */
  retry(): void
  release(): void
}

export interface ComputerBots {
  /** Bot chats saved on this phone for this account and computer; a copy to show, never proof of access. */
  readonly saved?: BotChatCacheScope
  /** The bots' own browsers, watched and used as a thread's (`SessionBotBrowsers`); absent where the phone has none. */
  readonly browsers?: BotBrowsers
  /**
   * Follows a bot's chat: `onChat` gets it at once, with what the phone has saved of it until the computer answers, and
   * after every change. What it answers acts on that chat.
   */
  follow(botId: string, onChat: (chat: BotChatShown) => void): FollowedBotChat
  /** One page of a bot's chat, its newest or the one before `beforeSeq`, without following it. */
  chat(botId: string, page?: { beforeSeq?: number; limit?: number }): Promise<BotChatPage>
  /**
   * `clientRequestId` matches the sent message to the bubble shown while it was on its way; a retry with the same one adds
   * no second message. `files` go up first (`bots.stage`); with files the text may be empty.
   */
  send(botId: string, text: string, replyTo?: string, clientRequestId?: string, files?: readonly BotOutgoingFile[], options?: BotSendOptions): Promise<BotChatMessage>
  /**
   * The largest file this computer takes in a bot message from this phone: what it says (`net.info.botFiles`'s
   * `maxFileBytes`), else what its version of the send takes.
   */
  fileLimit?(): Promise<number>
  /**
   * Tells the computer what the person did not hear of the bot's replies in voice chat (`HeardPart`): the bot reads that
   * with their next words. Does nothing on a computer from before the call.
   */
  noteHeard?(botId: string, parts: readonly HeardPart[]): Promise<void>
  /**
   * Asks the computer to get the bot ready for voice chat, without running anything. Does nothing on a computer from
   * before the call; its refusals are for the caller to ignore. `current` false by the time it would be sent sends nothing.
   */
  prepare?(botId: string, current?: () => boolean): Promise<void>
  /** Hears what the bot asks of the voice chat here, while something follows its chat. */
  onVoiceAsk?(botId: string, listener: (ask: VoiceAsk) => void): () => void
  /** Answers such an ask with how voice chat is set on this phone now. */
  voiceAnswer?(botId: string, askId: string, values: VoiceValues): Promise<void>
  /** Stops the chat turn that shows, `activationId` (`ListBot.chat`). */
  stop(botId: string, activationId?: string): Promise<void>
  /** The owner's last messages, which got no answer, are answered again (`ListBot.retry`). */
  retry(botId: string): Promise<void>
  stopWork(botId: string, workId: string): Promise<void>
  markRead(botId: string, seq: number): Promise<void>
  /**
   * Something the bot kept for its owner (`BotChatMessage.waiting`) comes into the chat: the one they picked, or, without
   * `messageId`, at most one as they come to the chat. The message, where it is in the chat now.
   */
  bringUp?(botId: string, messageId?: string): Promise<BotChatMessage | undefined>
  answer(botId: string, askId: string, answer: BotAskAnswer): Promise<BotChatMessage>
  answerAction?(botId: string, actionId: string, digest: string, answer: 'send' | 'not_now', names?: { botName?: string; serverName?: string }): Promise<BotActionRefusal | null>
  // What only a person answers for a bot (issue #81): each call to a person-only row carries `window: 'person'`.
  /** The folders of the bot's computer (`routed.folders.browse`): its starting places without `path`, else those in it. */
  folders?(path?: string): Promise<FolderList>
  /**
   * A memory export ask's Allow: the bot's memory saved in `dir`, a folder read from its computer (`bots.memory.export`).
   * With `askId`, a computer that takes it answers that ask itself; resolves to whether it did, so no answer call follows.
   */
  exportMemory?(botId: string, dir: string, askId?: string): Promise<boolean>
  /**
   * A folder ask's Read only or Read and write: `folder` widened by `scope`, sent with the ask's id at the revision the
   * bot's computer has now (`bots.fileAccess.get`, then `bots.fileAccess.set`). Resolves to why it was refused, or
   * undefined once it is allowed (or was answered elsewhere).
   */
  answerFileAsk?(botId: string, askId: string, folder: string, scope: BotFileAskScope, access: BotFileAccessLevel): Promise<string | undefined>
  /** A server ask's Open in browser or Open on port N (`bots.sandbox.get`, then `bots.sandbox.forward` with the ask's id). */
  answerServerAsk?(botId: string, askId: string, port: number, to: 'browser' | number): Promise<{ opened?: BotOpenedServer; refused?: string }>
  /** A kept command's Allow once or Keep allowing (`bots.sandbox.launch`); resolves to the sandbox as it is after it. */
  answerLaunch?(botId: string, launch: BotKeptLaunch, answer: BotLaunchAnswer): Promise<BotSandboxView>
  /** A held chain's Continue or Stop (`bots.chainHold.answer`). */
  answerChainHold?(botId: string, holdId: string, answer: 'continue' | 'stop'): Promise<void>
  /** About → System instructions: Mousse's text of the bot's chat turns (`bots.systemInstructions.get`). */
  systemInstructions?(botId: string): Promise<BotSystemInstructions>
  /**
   * Saves an edit of them, or with null puts back Mousse's text (`bots.systemInstructions.set`). `expectedRevision`: the
   * revision the read gave the text the edit was made on, if any; throws `BotStaleError` when they changed since.
   */
  setSystemInstructions?(botId: string, text: string | null, expectedRevision?: string): Promise<BotSystemInstructions>
  /** The bot's command sandbox as its computer reads it now (`bots.sandbox.get`); `recheck` starts it again first. */
  sandbox?(botId: string, recheck?: boolean): Promise<BotSandboxView>
  /**
   * One change of the sandbox setting (`bots.sandbox.set`), under `expectedRevision` when given. Throws `BotStaleError`
   * when the setting changed elsewhere since that revision; nothing changed then.
   */
  setSandbox?(botId: string, change: BotSandboxChange, expectedRevision?: number): Promise<BotSandboxView>
  /** Repair: the command that installs what the sandbox needs on the bot's computer, if any (`bots.sandbox.install`). */
  installSandbox?(botId: string, entry?: string): Promise<{ command?: string }>
  /** Closes a server the owner opened (`bots.sandbox.forward` with `close`), under the revision shown. */
  closeServer?(botId: string, forwardId: string, expectedRevision: number): Promise<BotSandboxView>
  /** The Sandbox settings' Files: what the bot reaches of the owner's files on its computer (`bots.fileAccess.get`). */
  fileAccess?(botId: string): Promise<BotFileAccessView>
  /** The owner's change of them (`bots.fileAccess.set`), under the revision shown; `BotStaleError` when it moved. */
  setFileAccess?(botId: string, change: BotFileAccessChange, expectedRevision: number): Promise<BotFileAccessView>
  answerQuestion?(botId: string, questionId: string, answer: BotQuestionAnswer, clientRequestId?: string): Promise<{ message: BotChatMessage; question?: BotChatMessage }>
  snoozeReminder?(botId: string, messageId: string, choice: BotSnoozeChoice): Promise<BotChatMessage>
  get(botId: string): Promise<BotDetail>
  pause(botId: string): Promise<ListBot>
  resume(botId: string): Promise<ListBot>
  /**
   * New bot: makes a bot here. Its models (`slots`) and its sandbox go only to a
   * computer whose `bots.create` takes them; `newBotChoices` says which it offers. Throws `BotModelGoneError` when a
   * model picked is no longer offered there.
   */
  create(input: NewBotInput): Promise<ListBot>
  /** Whether this phone can make a bot on this computer (net.info's bot versions). */
  newBotHost?(): Promise<NewBotHost>
  /**
   * What New bot offers on this computer (`bots.model.choices`): its models, the owner's newest bot's picks
   * and whether it takes a sandbox. Undefined from a computer without it.
   */
  newBotChoices?(): Promise<NewBotChoices | undefined>
  update?(botId: string, change: { name?: string; look?: BotLook }): Promise<ListBot>
  /** Cancels a waiting reminder; it never fires. */
  cancelReminder(botId: string, reminderId: string): Promise<BotDetail>
  /** Undo on a reminder's row: one cancelled a moment ago waits again. Rejects when it can't come back. */
  restoreReminder(botId: string, reminderId: string): Promise<BotDetail>
  /** What the bot remembers. */
  memory(botId: string): Promise<BotMemoryItem[]>
  forgetMemory(botId: string, id: string): Promise<void>
  editMemory?(botId: string, id: string, text: string): Promise<BotMemoryItem | undefined>
  /** The image at `index` of message `messageId`'s files. */
  /** `onProgress` hears the bytes read so far and the picture's size after each part. */
  attachment(botId: string, messageId: string, index: number, onProgress?: (received: number, size: number) => void, options?: BotReadOptions): Promise<BotAttachmentImage>
  /**
   * The image at `index` of message `messageId`'s files drawn about `width` device pixels wide by a computer that can
   * (`bots.chat.attachment` version 2: a WebP of a few parts, `drawn`); whole, as `attachment`, from an older one.
   */
  attachmentPicture?(botId: string, messageId: string, index: number, width: number): Promise<BotAttachmentImage>
  /**
   * The file at `path` in the bot's files folder (`bots.chat.file`), whole. `types`: only a file the computer calls one
   * of these types is read; any other is refused after its first page.
   */
  /**
   * One folder of the bot's files folder (`bots.files.list`: '' for the folder itself), folders first; undefined from a
   * computer that doesn't offer it to this phone.
   */
  folder?(botId: string, path?: string): Promise<BotFolderListing | undefined>
  /** `onProgress` hears the bytes read so far and the file's size after each page. */
  file?(botId: string, path: string, types?: ReadonlySet<string>, onProgress?: (received: number, size: number) => void, limit?: number, options?: BotReadOptions): Promise<BotFile>
  /**
   * What the file at `path` in the bot's files folder is, from its first page alone: its size and the type the computer
   * names. A chip shows the size, and a preview decides whether to read the file, without reading it whole.
   */
  fileInfo?(botId: string, path: string): Promise<BotFileInfo>
  /**
   * The picture at `path` in the bot's files folder, drawn about `width` device pixels wide by a computer that can
   * (`bots.chat.file` version 2: a WebP of a few pages); whole from an older one. Only a PNG, JPEG, GIF or WebP.
   */
  filePicture?(botId: string, path: string, width: number): Promise<BotFile>
  /**
   * The picture at the web address `src` that message `messageId` of the bot shows (`bots.chat.webPicture`). The bot's
   * computer reads it and hands it over, so its website never learns of this phone; it reads only what that message
   * shows, over `https:`. `width`: drawn about that many device pixels wide, by a computer that can. Throws
   * `BotsUnsupportedError` for an older computer.
   */
  webPicture?(botId: string, messageId: string, src: string, options?: BotWebPictureOptions): Promise<BotFile>
  /**
   * Whether this computer hands over a bot's file in one stream (`net.info.botFileBlob`), from what is known now:
   * false until its `net.info` is in. A read for the person (`file` with `first`) then takes the stream.
   */
  readonly streamsFiles?: boolean
  /**
   * The file at `path`, page by page into `sink`, never held whole (a video played from the phone's disk). Up to
   * `MAX_BOT_LARGE_READ_BYTES` from a computer whose `bots.chat.file` takes larger files, else `MAX_BOT_READ_BYTES`.
   */
  filePieces?(botId: string, path: string, sink: (piece: HandedFilePiece) => Promise<void> | void, signal?: AbortSignal): Promise<{ size: number; mimeType: string }>
  /** The source of an applet message `messageId` published (`bots.applets.get`), checked against its hash. */
  appletSource?(botId: string, messageId: string, applet: BotAppletRef): Promise<AppletSubmission>
  /** What was last saved in that applet on the bot's computer, or null (`bots.applets.state.get`). */
  appletState?(botId: string, messageId: string, applet: AppletId): Promise<unknown>
  saveAppletState?(botId: string, messageId: string, applet: AppletId, state: unknown): Promise<void>
  /** About → Automations → Remove. */
  removeSchedule(botId: string, scheduleId: string): Promise<BotDetail>
  /** Pauses or resumes one of its automations. */
  setSchedulePaused(botId: string, scheduleId: string, paused: boolean): Promise<BotDetail>
  /** About → Can use → Switch on/off. */
  setPermission?(botId: string, permissionId: string, enabled: boolean): Promise<BotDetail>
  /** About → Can use → Remove. */
  revokePermission(botId: string, permissionId: string): Promise<BotDetail>
  /** The computer takes reactions from this phone (`bots.chat.react`). */
  canReact?(): Promise<boolean>
  /**
   * The owner's reaction on a bot's message: an emoji, or null to remove it. Throws `BotReactionUncertainError` when the
   * request may have reached the computer but its answer was lost.
   */
  react?(botId: string, messageId: string, emoji: string | null): Promise<BotChatMessage>
  /** Puts back the settings a bot changed (`BotSettingsCard`): its message, as it reads from then on. */
  undoSettings?(botId: string, messageId: string): Promise<BotChatMessage>
  /** About → Models: the models it runs on by level (`bots.model.get`, Full control only). Absent where not offered. */
  models?(botId: string): Promise<BotModelsRead>
  /**
   * Runs on: picks the model (and reasoning level) of some of the bot's rows (`bots.model.setSlots`, Full control), as
   * the desktop's About → Runs on does. Every row given gets a pick on one of the computer's entries.
   */
  setModelSlots?(botId: string, slots: Partial<BotModelRows>): Promise<ListBot>
  /**
   * The usage of the provider the bot talks on, as its chat's live view gives it; the view is let go of again.
   * Undefined when the computer tells none.
   */
  talkUsage?(botId: string): Promise<BotTalkUsage | undefined>

  // `/secform` (botSecrets.ts): secrets shared with the bot by the person, never kept on the phone.
  /**
   * Save securely: the values go to the computer (`bots.secrets.share`). Each send of one submission passes its
   * `requestId`, so it is kept once. Throws `SecretShareUncertainError` when it may have been kept.
   */
  shareSecrets?(botId: string, share: BotSecretShare, requestId?: string): Promise<SecretShareView>
  /**
   * The answer of an earlier share by its request id, without its values. Throws `SecretShareUncertainError` while the
   * computer can't account for it, and the refusal when it refused it.
   */
  secretShareResult?(requestId: string): Promise<SecretShareView>
  /**
   * Whether the computer lists `bots.secrets.share` in `net.info.bots` for this device: undefined while its `net.info`
   * could not be read (asked again next time).
   */
  offersSecretShare?(): Promise<boolean | undefined>
  /** The chips of what was shared with the bot (`bots.secrets.list`): names, times and states only. */
  secretShares?(botId: string): Promise<SecretShareView[]>
  /** Revoke on a chip (`bots.secrets.revoke`). */
  revokeSecretShare?(botId: string, shareId: string): Promise<SecretShareView>
}

/** One level of a bot's models, as Runs on names it: the model by its picker label, and where it comes from. */
export interface BotModelRow {
  level: string
  model?: string
  detail?: string
}

/** A bot's model rows: Talk for every chat turn, and Work for everything it works on (desktop `BotModelSlots`). */
export type BotModelSlotKey = 'talk' | 'work'

/** One row's pick: a model on one of the computer's provider entries, at one of its reasoning levels (absent: its default). */
export interface BotModelPick {
  instanceId?: string
  model: string
  effort?: string
}

/** One model an entry offers for a bot, with its reasoning levels. */
export interface BotModelOption {
  id: string
  label: string
  efforts: string[]
  defaultEffort?: string
}

/** A provider entry on the bot's computer that can run a bot, and its models. */
export interface BotModelEntry {
  instanceId: string
  /** The provider (`anthropic`, `openai`…), for its icon. */
  providerId: string
  label: string
  models: BotModelOption[]
}

/** What Runs on offers: the entries and the rows' picks now (null: Talk not picked yet, Work on Talk's model). Absent on an older computer. */
export interface BotModelChoices {
  entries: BotModelEntry[]
  slots: Record<BotModelSlotKey, BotModelPick | null>
}

/** What `bots.model.get` tells a phone. */
export type BotModelsRead = { rows: BotModelRow[]; images?: { today: number; perDay: number }; choices?: BotModelChoices }

/** The rows as they are saved: a pick for Talk, and one for Work or null, which runs on Talk's model. */
export interface BotModelRows {
  talk: BotModelPick
  work: BotModelPick | null
}

/** Whether this phone can make a bot on a computer: `ready` or `older` (its Mousse makes no bots for other devices). */
export type NewBotHost = 'ready' | 'older'

/** What New bot offers on one computer (`bots.model.choices`), as far as its `bots.create` takes it from a phone. */
export interface NewBotChoices {
  /** The entries and models a bot can run on there; empty where `bots.create` takes no models from a phone. */
  entries: BotModelEntry[]
  /** The owner's newest bot's picks there that are still offered, which a new bot starts from. */
  last: Partial<BotModelRows>
  /** `bots.create` takes a sandbox there (the Sandbox step). */
  sandbox: boolean
}

/** New bot's Sandbox step: whether commands are limited, and the network they get then. */
export interface NewBotSandbox {
  sandbox: 'on' | 'off'
  network: { kind: BotSandboxNetworkKind }
}

export interface NewBotInput {
  look: BotLook
  description: string
  name?: string
  slots?: BotModelRows
  sandbox?: NewBotSandbox
}

/** `bots.create` was refused because a model picked is no longer offered on the computer (`model_unavailable`). */
export class BotModelGoneError extends Error {
  constructor() {
    super('A model you picked is no longer offered on that computer. Pick again.')
    this.name = 'BotModelGoneError'
  }
}

/**
 * `bots.model.choices`'s answer as New bot uses it, keeping only what this computer's `bots.create` takes from a phone
 * at `createVersion`: models from 3, the sandbox from 4 (with `sandboxOnCreate`). Undefined when it is not an answer.
 */
export function parseNewBotChoices(value: unknown, createVersion: number): NewBotChoices | undefined {
  if (!isObject(value)) return undefined
  const providers = Array.isArray(value.providers) ? value.providers.filter(isObject) : []
  const entries = createVersion >= 3 ? modelEntriesOf(providers) : []
  // A pick as offered now: on the one entry that has its model (named, else the first), at a level it still offers
  // (else its default level). Undefined when no entry offers its model.
  const offered = (pick: BotModelPick | null): BotModelPick | undefined => {
    if (!pick) return undefined
    const entry = entries.find((item) => (!pick.instanceId || item.instanceId === pick.instanceId) && item.models.some((model) => model.id === pick.model))
    const model = entry?.models.find((item) => item.id === pick.model)
    if (!entry || !model) return undefined
    const effort = pick.effort && model.efforts.includes(pick.effort) ? pick.effort : model.defaultEffort
    return { instanceId: entry.instanceId, model: model.id, ...(effort ? { effort } : {}) }
  }
  const lastRows = isObject(value.last) ? value.last : {}
  const last: Partial<BotModelRows> = {}
  const lastTalk = offered(pickOf(lastRows.talk))
  const lastWork = offered(pickOf(lastRows.work))
  if (lastTalk) last.talk = lastTalk
  if (lastWork) last.work = lastWork
  return { entries, last, sandbox: createVersion >= 4 && value.sandboxOnCreate === true }
}

const MODEL_LEVELS: ReadonlyArray<readonly [BotModelSlotKey, string]> = [['talk', 'Talk'], ['work', 'Work']]
/** Work's row with no pick: it runs on Talk's model. */
export const SAME_AS_TALK = 'Same as Talk'

/**
 * The rows of a `bots.model.get` answer (desktop BotChatService.modelGet). A row is a pick on an entry or null. A null
 * row runs on the model `named` gives it (a bot from before picks); else Work runs on Talk's, and for Talk Mousse
 * chooses. Each model shows by the picker's own name for it.
 */
export function parseModels(value: unknown): BotModelsRead | undefined {
  if (!isObject(value)) return undefined
  const providers = Array.isArray(value.providers) ? value.providers.filter(isObject) : []
  const modelsOf = (provider: Record<string, unknown>) => (Array.isArray(provider.models) ? provider.models.filter(isObject) : [])
  const slots = isObject(value.slots) ? value.slots : undefined
  const named = isObject(value.named) ? value.named : {}
  const picked = (key: BotModelSlotKey) => {
    const pick = slots?.[key]
    return isObject(pick) && str(pick.model) ? pick : undefined
  }
  const shown = (pick: Record<string, unknown>) => {
    const model = pick.model as string
    const provider = providers.find((entry) =>
      (!str(pick.instanceId) || entry.instanceId === pick.instanceId) && modelsOf(entry).some((row) => row.id === model))
    const label = provider ? str(modelsOf(provider).find((row) => row.id === model)?.label) : undefined
    const detail = [provider ? str(provider.label) : undefined, str(pick.effort)].filter(Boolean).join(' · ')
    return { model: label ?? model, ...(detail ? { detail } : {}) }
  }
  const rows: BotModelRow[] = []
  for (const [key, level] of MODEL_LEVELS) {
    if (!slots || !(key in slots)) continue
    const pick = picked(key)
    if (pick) {
      rows.push({ level, ...shown(pick) })
      continue
    }
    if (str(named[key])) {
      rows.push({ level, model: named[key] as string, detail: 'Chosen before picks' })
      continue
    }
    const talk = picked('talk')
    rows.push(key === 'work' ? { level, ...(talk ? { model: shown(talk).model } : {}), detail: SAME_AS_TALK } : { level, detail: 'Mousse chooses' })
  }
  // An older computer names the Talk model alone.
  if (!slots && str(value.model)) rows.push({ level: 'Talk', model: value.model as string })
  const images = isObject(value.images) ? value.images : undefined
  const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined)
  const today = count(images?.today)
  const perDay = count(images?.perDay)
  const choices = slots ? modelChoicesOf(providers, slots) : undefined
  return {
    rows,
    ...(today !== undefined && perDay !== undefined && perDay > 0 ? { images: { today, perDay } } : {}),
    ...(choices ? { choices } : {}),
  }
}

/** A pick as the computer takes it: no empty keys. */
function pickParams(pick: BotModelPick): BotModelPick {
  return { model: pick.model, ...(pick.instanceId ? { instanceId: pick.instanceId } : {}), ...(pick.effort ? { effort: pick.effort } : {}) }
}

/** Rows as the computer takes them: only the keys it takes from a client, and null for Work on Talk's model. */
const rowParams = (rows: Partial<BotModelRows>): Partial<BotModelRows> => ({
  ...(rows.talk ? { talk: pickParams(rows.talk) } : {}),
  ...(rows.work !== undefined ? { work: rows.work && pickParams(rows.work) } : {}),
})

function pickOf(value: unknown): BotModelPick | null {
  if (!isObject(value) || !str(value.model)) return null
  return { model: value.model as string, ...(str(value.instanceId) ? { instanceId: value.instanceId as string } : {}), ...(str(value.effort) ? { effort: value.effort as string } : {}) }
}

/** The entries Runs on offers (each with an entry id and at least one model) and the rows' picks; none without entries. */
function modelChoicesOf(providers: ReadonlyArray<Record<string, unknown>>, slots: Record<string, unknown>): BotModelChoices | undefined {
  const entries = modelEntriesOf(providers)
  if (!entries.length) return undefined
  return { entries, slots: { talk: pickOf(slots.talk), work: pickOf(slots.work) } }
}

/** The entries a bot can be put on: each with an entry id and at least one model. */
function modelEntriesOf(providers: ReadonlyArray<Record<string, unknown>>): BotModelEntry[] {
  const entries: BotModelEntry[] = []
  for (const provider of providers) {
    if (!str(provider.instanceId)) continue
    const models: BotModelOption[] = []
    for (const model of Array.isArray(provider.models) ? provider.models.filter(isObject) : []) {
      if (!str(model.id)) continue
      const efforts = Array.isArray(model.efforts) ? model.efforts.filter((effort): effort is string => typeof effort === 'string' && effort !== '' && effort !== 'off') : []
      models.push({ id: model.id as string, label: str(model.label) ? model.label as string : model.id as string, efforts, ...(str(model.defaultEffort) ? { defaultEffort: model.defaultEffort as string } : {}) })
    }
    if (models.length) entries.push({ instanceId: provider.instanceId as string, providerId: str(provider.id) ? provider.id as string : '', label: str(provider.label) ? provider.label as string : provider.instanceId as string, models })
  }
  return entries
}

/** One limit of the provider a bot talks on: its window, the share left (0 to 100) and when it next resets. */
export interface BotUsageLimit {
  label: string
  left: number
  resetsAt?: number
}

/**
 * The usage of the provider a bot talks on, as its computer tells another device in the bot's chat (`talk.usage`,
 * desktop shared/bots/personal/talkUsage.ts): limits or the share left of a key's spend budget, never amounts.
 */
export interface BotTalkUsage {
  state: 'shown' | 'reading' | 'no_info' | 'read_failed' | 'no_model'
  provider?: string
  limits: BotUsageLimit[]
  budgetLeft?: number
  /** When the computer read it, Unix milliseconds on that computer's clock. */
  readAt?: number
}

const TALK_STATES = new Set<BotTalkUsage['state']>(['shown', 'reading', 'no_info', 'read_failed', 'no_model'])
/** Desktop keeps at most this many limits per reading (`MAX_TALK_LIMITS`). */
const MAX_TALK_LIMITS = 8
const share = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : undefined
const timeOf = (value: unknown): number | undefined => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(at) ? at : undefined
}

/** One limit as it stands at `now`: a pooled limit moves along its steps as each sign-in resets. */
function usageLimit(value: unknown, now: number): BotUsageLimit | undefined {
  if (!isObject(value) || !str(value.label)) return undefined
  let left = share(value.left)
  if (left === undefined) return undefined
  let resetsAt = timeOf(value.resetsAt)
  if (Array.isArray(value.steps)) {
    const steps = value.steps.slice(0, 64).flatMap((step) => {
      if (!isObject(step)) return []
      const at = timeOf(step.at)
      const stepLeft = share(step.left)
      return at === undefined || stepLeft === undefined ? [] : [{ at, left: stepLeft, resetsAt: timeOf(step.resetsAt) }]
    }).sort((a, b) => a.at - b.at)
    const passed = [...steps].reverse().find((step) => step.at <= now)
    if (passed) {
      left = passed.left
      resetsAt = passed.resetsAt ?? resetsAt
    }
    const next = steps.find((step) => step.at > now)
    if (next) resetsAt = next.at
  }
  return { label: (value.label as string).slice(0, 64), left, ...(resetsAt !== undefined ? { resetsAt } : {}) }
}

export function parseTalkUsage(value: unknown, now = Date.now()): BotTalkUsage | undefined {
  if (!isObject(value) || !TALK_STATES.has(value.state as BotTalkUsage['state'])) return undefined
  const budgetLeft = share(value.budgetLeft)
  const readAt = timeOf(value.readAt)
  return {
    state: value.state as BotTalkUsage['state'],
    ...(str(value.provider) ? { provider: (value.provider as string).slice(0, 64) } : {}),
    limits: (Array.isArray(value.limits) ? value.limits.slice(0, MAX_TALK_LIMITS) : []).flatMap((row) => usageLimit(row, now) ?? []),
    ...(budgetLeft !== undefined ? { budgetLeft } : {}),
    ...(readAt !== undefined ? { readAt } : {}),
  }
}

/** A reaction may or may not have reached the computer: the chat says how it ended. It is never sent again. */
export class BotReactionUncertainError extends Error {
  constructor() {
    super('Couldn’t confirm the reaction. The chat shows it once the computer answers.')
    this.name = 'BotReactionUncertainError'
  }
}

/** Codes that mean the computer refused the call, so it was not applied. */
const CERTAIN_REFUSALS = new Set(['forbidden', 'stream_unknown', 'conflict', 'bad_request', 'too_large'])

/**
 * A change the computer didn't confirm: no refusal of its own came back (an answer lost, a time-out, or an older computer
 * that failed inside the change), so it may or may not have been made. What holds there is read again after one.
 */
export function isUncertainOutcome(error: unknown): boolean {
  return error instanceof NetError && !CERTAIN_REFUSALS.has(error.code)
}

/** What a change the computer didn't confirm says, once what holds there is read again. */
export const BOT_CHANGE_UNCONFIRMED = 'The computer didn’t confirm this change. This is how it is there now.'
const OFFER_STATES = new Set<BotOfferState>(['queued', 'delivered', 'busy', 'expired', 'unsupported'])

const BOT_STATES = new Set<BotState>(['idle', 'working', 'needs_you', 'stuck', 'paused'])
const CHIP_ICONS = new Set<BotChipIcon>(['search', 'web', 'read', 'edit', 'schedule', 'memory', 'ask', 'think', 'name', 'warning'])
const MESSAGE_KINDS = new Set<BotMessageKind>(['text', 'run_report', 'notice', 'error'])
const ASK_STATUSES = new Set<BotAskStatus>(['open', 'allowed', 'not_now', 'withdrawn'])
const ACTION_STATUSES = new Set<BotActionStatus>(['open', 'approved', 'running', 'done', 'failed', 'uncertain', 'declined', 'expired', 'withdrawn'])
const QUESTION_STATUSES = new Set<BotQuestionStatus>(['open', 'answered', 'defaulted', 'moved_on', 'withdrawn'])
const CHECKLIST_STATES = new Set<BotChecklistState>(['done', 'doing', 'todo', 'skipped'])
const WORK_STATUSES = new Set<BotWorkItem['status']>(['running', 'queued', 'waiting_for_internet', 'paused'])
const LAUNCHED_STATUSES = new Set<BotLaunchedThreadStatus>(['running', 'queued', 'paused', 'subagents', 'needs_input', 'on_hold', 'idle', 'done', 'failed', 'stopped'])
const TASK_STATUSES = new Set<BotTaskStatus>(['pending', 'in_progress', 'completed', 'failed', 'blocked', 'skipped', 'cancelled'])
const ACTION_KINDS = new Set(['sign_in', 'open_providers', 'resume', 'retry', 'pick_model'])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
const author = (value: unknown): 'owner' | 'bot' => (value === 'owner' ? 'owner' : 'bot')
const listOf = <T>(value: unknown, parse: (entry: unknown) => T | undefined): T[] =>
  Array.isArray(value) ? value.map(parse).filter((entry): entry is T => !!entry) : []

export function parseLook(value: unknown): BotLook {
  if (!isObject(value)) return { colour: 'coral', accessory: 'none' }
  return {
    colour: str(value.colour) ?? 'coral',
    accessory: str(value.accessory) ?? 'none',
    ...(str(value.kind) ? { kind: value.kind as string } : {}),
    ...(str(value.eyes) ? { eyes: value.eyes as string } : {}),
    ...(str(value.eyeColour) ? { eyeColour: value.eyeColour as string } : {}),
  }
}

function botError(value: unknown): BotError | undefined {
  if (!isObject(value) || !str(value.text)) return undefined
  const action = isObject(value.action) && ACTION_KINDS.has(value.action.kind as string) && str(value.action.label)
    ? { kind: value.action.kind as NonNullable<BotError['action']>['kind'], label: value.action.label as string }
    : undefined
  return { text: value.text as string, ...(value.lane === 'chat' ? { chat: true as const } : {}), ...(action ? { action } : {}) }
}

export function parseChip(value: unknown): BotChip | undefined {
  if (!isObject(value) || !str(value.text)) return undefined
  return {
    icon: CHIP_ICONS.has(value.icon as BotChipIcon) ? (value.icon as BotChipIcon) : 'think',
    text: value.text as string,
    ...(str(value.highlight) ? { highlight: value.highlight as string } : {}),
    ...(value.live === true ? { live: true } : {}),
    ...(str(value.thread) ? { thread: value.thread as string } : {}),
    ...(str(value.said) ? { said: value.said as string } : {}),
    ...(str(value.title) ? { title: value.title as string } : {}),
  }
}

/** A TCP port: a server ask's port inside the sandbox, or the one it asked for. */
const isPort = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535

function ask(value: unknown): BotAskCard | undefined {
  if (!isObject(value) || !str(value.askId) || !str(value.title)) return undefined
  const details = isObject(value.details) && str(value.details.summary) && Array.isArray(value.details.items)
    ? {
      summary: value.details.summary as string,
      items: value.details.items.filter((item): item is string => typeof item === 'string'),
      ...(str(value.details.more) ? { more: value.details.more as string } : {}),
    }
    : undefined
  const files = isObject(value.files) && str(value.files.folder) && (value.files.access === 'read' || value.files.access === 'readWrite')
    ? { folder: value.files.folder as string, access: value.files.access as BotFileAccessLevel, ...(str(value.files.reason) ? { reason: value.files.reason as string } : {}) }
    : undefined
  const server = isObject(value.server) && isPort(value.server.port)
    ? { port: value.server.port, ...(isPort(value.server.hostPort) ? { hostPort: value.server.hostPort } : {}), ...(str(value.server.reason) ? { reason: value.server.reason as string } : {}) }
    : undefined
  return {
    askId: value.askId as string,
    title: value.title as string,
    note: typeof value.note === 'string' ? value.note : '',
    ...(str(value.tip) ? { tip: value.tip as string } : {}),
    status: ASK_STATUSES.has(value.status as BotAskStatus) ? (value.status as BotAskStatus) : 'open',
    ...(value.kind === 'export_memory' || value.kind === 'permission' ? { kind: value.kind } : {}),
    ...(value.carriesOn === true ? { carriesOn: true as const } : {}),
    ...(typeof value.carried === 'number' ? { carried: value.carried } : {}),
    ...(value.idle === true ? { idle: true as const } : {}),
    ...(details ? { details } : {}),
    ...(value.loading === true ? { loading: true as const } : {}),
    ...(value.once === true ? { once: true as const } : {}),
    ...(value.allowedOnce === true ? { allowedOnce: true as const } : {}),
    ...(files ? { files } : {}),
    ...(server ? { server } : {}),
  }
}

function parseActionCard(value: unknown): BotActionCard | undefined {
  if (!isObject(value) || !str(value.actionId) || !str(value.digest) || typeof value.title !== 'string') return undefined
  const hiddenPaths = Array.isArray(value.hiddenPaths)
    ? value.hiddenPaths.filter((path): path is string[] => Array.isArray(path) && path.every((part) => typeof part === 'string'))
    : []
  const result = isObject(value.result)
    ? {
      ...(typeof value.result.text === 'string' ? { text: value.result.text } : {}),
      ...(value.result.toolReportedError === true ? { toolReportedError: true } : {}),
      ...(value.result.notSentInTime === true ? { notSentInTime: true } : {}),
    }
    : undefined
  const previous = isObject(value.previous) && (value.previous.status === 'done' || value.previous.status === 'uncertain' || value.previous.status === 'failed') && str(value.previous.at)
    ? { status: value.previous.status as 'done' | 'uncertain' | 'failed', at: value.previous.at as string }
    : undefined
  return {
    actionId: value.actionId as string,
    ...(str(value.askedAt) ? { askedAt: value.askedAt as string } : {}),
    digest: value.digest as string,
    title: value.title,
    serverName: typeof value.serverName === 'string' ? value.serverName : '',
    ...(str(value.askedIn) ? { askedIn: value.askedIn as string } : {}),
    args: value.args,
    hasHiddenValues: value.hasHiddenValues === true,
    hiddenPaths,
    status: ACTION_STATUSES.has(value.status as BotActionStatus) ? (value.status as BotActionStatus) : 'open',
    ...(str(value.at) ? { at: value.at as string } : {}),
    ...(result ? { result } : {}),
    ...(previous ? { previous } : {}),
    ...(value.tooLarge === true ? { tooLarge: true } : {}),
    ...(value.forgotten === true ? { forgotten: true as const } : {}),
  }
}

function parseQuestion(value: unknown): BotChatQuestion | undefined {
  if (!isObject(value) || !str(value.questionId) || !Array.isArray(value.choices)) return undefined
  const choices = listOf(value.choices, (entry): BotQuestionChoice | undefined =>
    isObject(entry) && str(entry.label)
      ? { label: entry.label as string, ...(str(entry.detail) ? { detail: entry.detail as string } : {}) }
      : undefined)
  return {
    questionId: value.questionId as string,
    choices,
    other: value.other === true,
    ...(str(value.words) ? { words: value.words as string } : {}),
    status: QUESTION_STATUSES.has(value.status as BotQuestionStatus) ? (value.status as BotQuestionStatus) : 'open',
    ...(str(value.answer) ? { answer: value.answer as string } : {}),
    ...(value.answeredWith === 'choice' || value.answeredWith === 'text' ? { answeredWith: value.answeredWith } : {}),
    ...(value.by === 'chat' || value.by === 'default' ? { by: value.by } : {}),
    ...(value.waits === true ? { waits: true as const } : {}),
    ...(value.work === true || isObject(value.thread) ? { beside: true as const } : {}),
    ...(str(value.default) ? { default: value.default as string } : {}),
    ...(str(value.defaultAt) ? { defaultAt: value.defaultAt as string } : {}),
    ...(str(value.late) ? { late: value.late as string } : {}),
    ...(value.skipped === true ? { skipped: true as const } : {}),
  }
}

const reminderDid = (did: unknown): { did?: BotReminderDid } => (did === 'set' || did === 'removed' ? { did } : {})

/** The most a card's own HTML holds: what all of a message's cards may take together (the desktop's `MAX_CARDS_JSON_BYTES`). */
const MAX_CARD_HTML = 24 * 1024

function parseCard(value: unknown): RemoteBotCard | undefined {
  if (!isObject(value) || typeof value.type !== 'string') return undefined
  const title = str(value.title)
  if (value.type === 'facts' && Array.isArray(value.rows)) {
    const rows = listOf(value.rows, (row) =>
      isObject(row) && typeof row.label === 'string' && typeof row.value === 'string' ? { label: row.label, value: row.value } : undefined)
    return rows.length ? { type: 'facts', ...(title ? { title } : {}), rows } : undefined
  }
  if (value.type === 'checklist' && Array.isArray(value.items)) {
    const items = listOf(value.items, (item) =>
      isObject(item) && typeof item.text === 'string' && CHECKLIST_STATES.has(item.state as BotChecklistState)
        ? { text: item.text, state: item.state as BotChecklistState }
        : undefined)
    return items.length ? { type: 'checklist', ...(title ? { title } : {}), items } : undefined
  }
  if (value.type === 'progress' && str(value.label) && typeof value.done === 'number' && typeof value.total === 'number') {
    return { type: 'progress', label: value.label as string, done: value.done, total: value.total, ...(str(value.note) ? { note: value.note as string } : {}) }
  }
  if (value.type === 'gallery' && Array.isArray(value.files)) {
    const files = listOf(value.files, (file) =>
      isObject(file) && str(file.name)
        ? {
          name: file.name as string,
          ...(str(file.caption) ? { caption: file.caption as string } : {}),
          ...(typeof file.index === 'number' && Number.isSafeInteger(file.index) && file.index >= 0 ? { index: file.index } : {}),
          ...(isBotFileRef(file.path) ? { path: file.path } : {}),
          ...(typeof file.web === 'string' && webImageAddress(file.web) ? { web: file.web } : {}),
        }
        : undefined)
    return files.length ? { type: 'gallery', ...(title ? { title } : {}), files } : undefined
  }
  if (value.type === 'html' && str(value.html) && (value.html as string).length <= MAX_CARD_HTML) {
    return { type: 'html', ...(title ? { title } : {}), html: value.html as string }
  }
  if (value.type === 'automation' && str(value.jobId) && str(value.name) && typeof value.label === 'string') {
    return {
      type: 'automation', jobId: value.jobId as string, name: value.name as string, label: value.label,
      ...(str(value.say) ? { say: value.say as string } : {}),
      ...(str(value.does) ? { does: value.does as string } : {}),
      ...(str(value.time) ? { time: value.time as string } : {}),
      ...scheduleWhen(value.when),
      ...reminderDid(value.did),
    }
  }
  if (value.type === 'reminder' && str(value.reminderId) && typeof value.text === 'string' && Number.isFinite(Date.parse(String(value.dueAt)))) {
    return { type: 'reminder', reminderId: value.reminderId as string, text: value.text, dueAt: value.dueAt as string, ...reminderDid(value.did) }
  }
  if (value.type === 'offer' && str(value.message)) {
    const state = OFFER_STATES.has(value.state as BotOfferState) ? (value.state as BotOfferState) : undefined
    return {
      type: 'offer',
      message: value.message as string,
      ...(str(value.to) ? { to: value.to as string } : {}),
      ...(str(value.computer) ? { computer: value.computer as string } : {}),
      ...(state ? { state } : {}),
      ...(state === 'delivered' && str(value.sentTo) ? { sentTo: value.sentTo as string } : {}),
    }
  }
  if (value.type === 'sandbox' && str(value.text)) {
    const launch = isObject(value.launch) && str(value.launch.id) && typeof value.launch.revision === 'number' && Number.isSafeInteger(value.launch.revision) && typeof value.launch.command === 'string'
      ? { id: value.launch.id as string, revision: value.launch.revision, command: value.launch.command }
      : undefined
    return {
      type: 'sandbox',
      text: value.text as string,
      ...(str(value.computer) ? { computer: value.computer as string } : {}),
      ...(str(value.detail) ? { detail: value.detail as string } : {}),
      ...(launch ? { launch } : {}),
      ...(isSandboxReason(value.reason) ? { reason: value.reason } : {}),
      ...(value.repair === 'install' || value.repair === 'none' ? { repair: value.repair } : {}),
      ...(str(value.provider) ? { provider: value.provider as string } : {}),
      ...(str(value.entry) ? { entry: value.entry as string } : {}),
    }
  }
  if (value.type === 'watcher' && str(value.watcherId) && str(value.title) && typeof value.command === 'string') {
    const result = isObject(value.result) && str(value.result.status)
      ? { status: value.result.status as string, ...(str(value.result.tail) ? { tail: value.result.tail as string } : {}) }
      : undefined
    return { type: 'watcher', watcherId: value.watcherId as string, title: value.title as string, command: value.command, ...(value.started === true ? { started: true as const } : {}), ...(result ? { result } : {}) }
  }
  if (value.type === 'settings') {
    const changes = listOf(value.changes, (change) =>
      isObject(change) && str(change.name) && typeof change.from === 'string' && typeof change.to === 'string' ? { name: change.name as string, from: change.from, to: change.to } : undefined)
    const left = listOf(value.left, str)
    return changes.length
      ? { type: 'settings', changes, ...(value.undo === true ? { undo: true as const } : {}), ...(value.undone === true ? { undone: true as const } : {}), ...(left.length ? { left } : {}) }
      : undefined
  }
  return undefined
}

function quote(value: unknown): BotChatQuote | undefined {
  if (!isObject(value) || !str(value.id)) return undefined
  return { id: value.id as string, author: author(value.author), text: typeof value.text === 'string' ? value.text : '', ...(value.gone === true ? { gone: true } : {}) }
}

const APPLET_ID = /^[a-zA-Z0-9_-]{1,80}$/

/** A well-formed applet reference, as the desktop's `isAppletReference` checks it. */
export function parseAppletRef(value: unknown): BotAppletRef | undefined {
  if (!isObject(value)) return undefined
  const text = (key: string, max: number) => (typeof value[key] === 'string' && (value[key] as string).length <= max ? (value[key] as string) : undefined)
  const appletId = text('appletId', 80)
  const revisionId = text('revisionId', 80)
  const sourceHash = text('sourceHash', 128)
  const title = text('title', 200)
  const description = text('description', 2000)
  if (!appletId || !APPLET_ID.test(appletId) || !revisionId || !APPLET_ID.test(revisionId)) return undefined
  if (sourceHash === undefined || title === undefined || description === undefined) return undefined
  return { appletId, revisionId, sourceHash, title, description }
}

/** A file's place inside a bot's files folder as another device names it (the desktop's `isBotFileRef`). */
export function isBotFileRef(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 1024) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\:]/.test(value)) return false
  if (value.startsWith('/') || value.startsWith('~')) return false
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !/[. ]$/.test(part))
}

/** A bot's id as its computer names its files folder (the desktop's `isBotId`). */
const BOT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * The place in the files folder of `botId` that a full path on its computer names (`…/bots/files/<botId>/<place>`),
 * or undefined for a path anywhere else, as the desktop's `botFileRef` works it out.
 */
export function botFileRef(path: string, botId: string): string | undefined {
  if (!path) return undefined
  const slashed = path.replaceAll('\\', '/')
  const found = [...slashed.matchAll(/\/bots\/files\/([^/]+)\//g)].find((match) => BOT_ID.test(match[1]))
  if (!found || found[1] !== botId) return undefined
  const ref = slashed.slice(found.index + found[0].length)
  return isBotFileRef(ref) ? ref : undefined
}

/** A message's text and where its cards' plain fallback starts, with a bot's chat-only blocks as shown (chatOnly.ts). */
function wordsOf(value: Record<string, unknown>): Pick<BotChatMessage, 'text' | 'voiceText' | 'plainFrom'> {
  const raw = typeof value.text === 'string' ? value.text : ''
  const plainFrom = typeof value.plainFrom === 'number' && Number.isSafeInteger(value.plainFrom) && value.plainFrom >= 0 ? value.plainFrom : undefined
  const { text, voiceText } = author(value.author) === 'bot' ? replyWords(raw.slice(0, plainFrom)) : { text: raw.slice(0, plainFrom), voiceText: undefined }
  const fallback = plainFrom === undefined ? '' : raw.slice(plainFrom)
  return {
    text: text + fallback,
    ...(voiceText !== undefined ? { voiceText: voiceText + fallback } : {}),
    ...(plainFrom !== undefined ? { plainFrom: voiceText === undefined ? plainFrom : text.length } : {}),
  }
}

export function parseBotMessage(value: unknown): BotChatMessage | undefined {
  if (!isObject(value) || !str(value.id) || typeof value.seq !== 'number') return undefined
  const attachments = listOf(value.attachments, (entry): BotChatFile | undefined => (isObject(entry) && str(entry.name)
    ? { name: entry.name as string, ...(str(entry.mime) ? { mime: entry.mime as string } : {}), ...(entry.image === true ? { image: true as const } : {}), ...(isBotFileRef(entry.path) ? { path: entry.path } : {}) }
    : undefined))
  const pictures = isObject(value.pictures) ? pictureSizes(Object.entries(value.pictures)) : undefined
  const applets = listOf(value.applets, (entry) => (isObject(entry) ? parseAppletRef(entry.reference) : undefined)).slice(0, APPLETS_PER_MESSAGE)
  const asked = ask(value.ask)
  const action = parseActionCard(value.action)
  // One that asks a single question says it as `question` alone.
  const questions = listOf(Array.isArray(value.questions) ? value.questions : [value.question], parseQuestion)
  const cards = listOf(value.cards, parseCard)
  const error = botError(value.error)
  const reply = quote(value.replyTo)
  const quotes = listOf(value.quotes, sentQuoteSource)
  const reminder = isObject(value.reminder)
    ? { ...(str(value.reminder.expiresAt) ? { expiresAt: value.reminder.expiresAt as string } : {}), ...(str(value.reminder.snoozedUntil) ? { snoozedUntil: value.reminder.snoozedUntil as string } : {}) }
    : undefined
  const answers = isObject(value.answers) && str(value.answers.questionId)
    ? { questionId: value.answers.questionId as string, tapped: value.answers.tapped === true }
    : undefined
  return {
    seq: value.seq,
    id: value.id as string,
    at: str(value.at) ?? new Date(0).toISOString(),
    author: author(value.author),
    kind: MESSAGE_KINDS.has(value.kind as BotMessageKind) ? (value.kind as BotMessageKind) : 'text',
    ...(value.systemLine === true ? { systemLine: true as const } : {}),
    ...(str(value.systemTitle) ? { systemTitle: value.systemTitle as string } : {}),
    ...(isObject(value.fromThread) && str(value.fromThread.threadId) ? { fromThread: { threadId: value.fromThread.threadId as string, ...(str(value.fromThread.title) ? { title: value.fromThread.title as string } : {}) } } : {}),
    ...(value.aside === true ? { aside: true as const } : {}),
    ...(value.waiting === true ? { waiting: true as const } : {}),
    ...(value.cut === true ? { cut: true as const } : {}),
    ...(str(value.streamedAs) ? { streamedAs: value.streamedAs as string } : {}),
    ...(value.waitsForAnswer === true ? { waitsForAnswer: true as const } : {}),
    ...(isObject(value.secretShare) && str(value.secretShare.shareId) ? { secretShare: { shareId: value.secretShare.shareId as string } } : {}),
    ...wordsOf(value),
    chips: listOf(value.chips, parseChip),
    ...(asked ? { ask: asked } : {}),
    ...(action ? { action } : {}),
    ...(str(value.expiredActionSchedule) ? { expiredActionSchedule: value.expiredActionSchedule as string } : {}),
    ...(str(value.actionSentAt) ? { actionSentAt: value.actionSentAt as string } : {}),
    ...(reminder ? { reminder } : {}),
    ...(questions.length ? { questions } : {}),
    ...(answers ? { answers } : {}),
    ...(cards.length ? { cards } : {}),
    ...(str(value.reaction) ? { reaction: value.reaction as string } : {}),
    ...(error ? { error } : {}),
    ...(str(value.activationId) ? { activationId: value.activationId as string } : {}),
    ...(typeof value.workedMs === 'number' && value.workedMs >= 0 ? { workedMs: value.workedMs } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(pictures ? { pictures } : {}),
    ...(applets.length ? { applets } : {}),
    ...(reply ? { replyTo: reply } : {}),
    ...(quotes.length ? { quotes } : {}),
    ...(str(value.clientRequestId) ? { clientRequestId: value.clientRequestId as string } : {}),
  }
}

function parseWakeEvent(value: unknown): BotWakeEvent | null {
  if (!isObject(value)) return null
  if (value.kind === 'thread' && str(value.threadId)) return { kind: 'thread', threadId: value.threadId as string, ...(str(value.title) ? { title: value.title as string } : {}) }
  if (value.kind === 'pr' && str(value.repo) && typeof value.number === 'number') {
    const on = value.on === 'merged' || value.on === 'checks' || value.on === 'review' ? value.on : undefined
    return { kind: 'pr', repo: value.repo as string, number: value.number, ...(on ? { on } : {}) }
  }
  if (value.kind === 'watcher' && str(value.title) && typeof value.command === 'string' && typeof value.minutes === 'number') {
    return { kind: 'watcher', title: value.title as string, command: value.command, ...(str(value.match) ? { match: value.match as string } : {}), minutes: value.minutes }
  }
  return null
}

function work(value: unknown): BotWorkItem | undefined {
  if (!isObject(value) || !str(value.id) || !WORK_STATUSES.has(value.status as BotWorkItem['status'])) return undefined
  const wait = isObject(value.wait) && str(value.wait.dueAt) ? { dueAt: value.wait.dueAt as string, event: parseWakeEvent(value.wait.event) } : undefined
  const model = isObject(value.model) && str(value.model.name) ? { name: value.model.name as string, detail: typeof value.model.detail === 'string' ? value.model.detail : '' } : undefined
  const subagents = Array.isArray(value.subagents)
    ? listOf(value.subagents, (entry) => isObject(entry) && str(entry.title) && str(entry.model)
      ? {
        title: entry.title as string,
        model: entry.model as string,
        ...(Array.isArray(entry.lacks) ? { lacks: entry.lacks.filter((item): item is string => typeof item === 'string') } : {}),
      }
      : undefined)
    : undefined
  return {
    id: value.id as string,
    title: str(value.title) ?? 'Work',
    status: value.status as BotWorkItem['status'],
    ...(wait ? { wait } : {}),
    ...(value.waitsFor === 'answer' ? { waitsFor: 'answer' as const } : {}),
    ...(str(value.detail) ? { detail: value.detail as string } : {}),
    startedAt: str(value.startedAt) ?? new Date().toISOString(),
    ...(value.scheduled === true ? { scheduled: true as const } : {}),
    ...(model ? { model } : {}),
    ...(subagents?.length ? { subagents } : {}),
  }
}

function parseLaunchedThread(value: unknown): BotLaunchedThread | undefined {
  if (!isObject(value) || !str(value.threadId) || !LAUNCHED_STATUSES.has(value.status as BotLaunchedThreadStatus)) return undefined
  return {
    threadId: value.threadId as string,
    title: str(value.title) ?? 'Untitled thread',
    ...(str(value.project) ? { project: value.project as string } : {}),
    status: value.status as BotLaunchedThreadStatus,
    startedAt: str(value.startedAt) ?? new Date(0).toISOString(),
    updatedAt: str(value.updatedAt) ?? str(value.startedAt) ?? new Date(0).toISOString(),
    ...(value.hidden === true ? { hidden: true as const } : {}),
  }
}

function parseWatcher(value: unknown): BotWatcherItem | undefined {
  if (!isObject(value) || !str(value.id) || !str(value.title)) return undefined
  return {
    id: value.id as string,
    title: value.title as string,
    command: typeof value.command === 'string' ? value.command : '',
    startedAt: str(value.startedAt) ?? new Date().toISOString(),
    until: str(value.until) ?? '',
    ...(str(value.lastLine) ? { lastLine: value.lastLine as string } : {}),
  }
}

function parseTask(value: unknown): BotTaskItem | undefined {
  if (!isObject(value) || !str(value.id) || !str(value.text)) return undefined
  return {
    id: value.id as string,
    text: value.text as string,
    status: TASK_STATUSES.has(value.status as BotTaskStatus) ? (value.status as BotTaskStatus) : 'pending',
    ...(str(value.note) ? { note: value.note as string } : {}),
  }
}

/** One bot of the lists or a `bots.*` answer; undefined when it is not one. */
export function parseBot(value: unknown): ListBot | undefined {
  if (!isObject(value) || !str(value.id)) return undefined
  const error = botError(value.error)
  const last = isObject(value.last) && typeof value.last.text === 'string' && str(value.last.at)
    ? { text: value.last.text, at: value.last.at as string, author: author(value.last.author) }
    : undefined
  const chat = isObject(value.chat) && str(value.chat.activationId)
    ? { activationId: value.chat.activationId as string, ...(value.chat.offline === true ? { offline: true as const } : {}), ...(value.chat.fromBot === true ? { fromBot: true as const } : {}) }
    : undefined
  const workItems = Array.isArray(value.work) ? listOf(value.work, work) : undefined
  const threads = Array.isArray(value.threads) ? listOf(value.threads, parseLaunchedThread) : undefined
  const watchers = Array.isArray(value.watchers) ? listOf(value.watchers, parseWatcher) : undefined
  const tasks = Array.isArray(value.tasks) ? listOf(value.tasks, parseTask) : undefined
  const activity = parseChip(value.activity)
  const status = statusText(value.status)
  const hold = value.chainHold
  const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0)
  const chainHold = isObject(hold) && str(hold.holdId) && count(hold.held) > 0
    ? { holdId: hold.holdId as string, held: count(hold.held), to: Array.isArray(hold.to) ? hold.to.filter((name): name is string => typeof name === 'string' && name !== '') : [], wakes: count(hold.wakes) }
    : undefined
  return {
    id: value.id as string,
    name: str(value.name) ?? 'Bot',
    description: typeof value.description === 'string' ? value.description : '',
    ...(value.promptEdited === true ? { promptEdited: true as const } : {}),
    ...(value.systemEdited === true || value.systemEdited === 'behind' ? { systemEdited: value.systemEdited } : {}),
    look: parseLook(value.look),
    state: BOT_STATES.has(value.state as BotState) ? (value.state as BotState) : 'idle',
    ...(value.needsOwner === true ? { needsOwner: true as const } : {}),
    stateText: typeof value.stateText === 'string' ? value.stateText : '',
    ...(isObject(value.retry) ? { retry: str(value.retry.messageId) ? { messageId: value.retry.messageId as string } : {} } : {}),
    ...(isObject(value.browser) ? { browser: { title: str(value.browser.title) ?? '', site: str(value.browser.site) ?? '', ...(typeof value.browser.asks === 'string' ? { asks: value.browser.asks } : {}) } } : {}),
    ...(value.waiting === 'internet' ? { waiting: 'internet' as const } : {}),
    ...(error ? { error } : {}),
    ...(last ? { last } : {}),
    ...(str(value.lastReply) ? { lastReply: value.lastReply as string } : {}),
    ...(value.lastOutcome === 'ok' || value.lastOutcome === 'failed' || value.lastOutcome === 'stopped' ? { lastOutcome: value.lastOutcome } : {}),
    unread: typeof value.unread === 'number' && value.unread > 0 ? Math.floor(value.unread) : 0,
    createdAt: str(value.createdAt) ?? new Date(0).toISOString(),
    ...(str(value.homeThreadId) ? { homeThreadId: value.homeThreadId as string } : {}),
    ...(chat ? { chat } : {}),
    ...(workItems ? { work: workItems } : {}),
    ...(threads ? { threads } : {}),
    ...(watchers ? { watchers } : {}),
    ...(tasks ? { tasks } : {}),
    ...(activity ? { activity } : {}),
    ...(status ? { status } : {}),
    ...(chainHold ? { chainHold } : {}),
  }
}

export const parseBots = (value: unknown): ListBot[] => listOf(value, parseBot)

export function parseChatPage(value: unknown): BotChatPage | undefined {
  if (!isObject(value) || !Array.isArray(value.messages)) return undefined
  const live = isObject(value.live) && str(value.live.activationId) ? value.live : undefined
  const chip = live ? parseChip(live.chip) : undefined
  const status = live ? statusText(live.status) : undefined
  return {
    messages: listOf(value.messages, parseBotMessage).sort((a, b) => a.seq - b.seq),
    ...(live ? { live: { activationId: live.activationId as string, ...(chip ? { chip } : {}), ...(status ? { status } : {}) } } : {}),
    ...(Array.isArray(value.open) ? { open: listOf(value.open, parseBotMessage) } : {}),
  }
}

function chatPageOf(value: unknown): BotChatPage {
  const page = parseChatPage(value)
  if (!page) throw new Error('The computer sent an unexpected answer to bots.chat.list.')
  return page
}

/** A bot's status words as one line: blank, or not text, is none. */
function statusText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const line = value.replace(/\s+/g, ' ').trim()
  return line ? line.slice(0, 280) : undefined
}

function parseUsage(value: unknown): BotTurnUsageSummary | undefined {
  if (!isObject(value)) return undefined
  const { turns, inputPerTurn, outputPerTurn, cachedShare } = value
  if (typeof turns !== 'number' || typeof inputPerTurn !== 'number' || typeof outputPerTurn !== 'number' || typeof cachedShare !== 'number') return undefined
  return { turns, inputPerTurn, outputPerTurn, cachedShare }
}

function parseContext(value: unknown): BotContextSummary | undefined {
  if (!isObject(value) || !isObject(value.turn) || typeof value.lastRequestAt !== 'number') return undefined
  const { cacheRead, cacheWrite, fresh } = value.turn
  if (typeof cacheRead !== 'number' || typeof cacheWrite !== 'number' || typeof fresh !== 'number') return undefined
  return {
    ...(typeof value.used === 'number' ? { used: value.used } : {}),
    ...(typeof value.window === 'number' ? { window: value.window } : {}),
    ...(str(value.model) ? { model: value.model as string } : {}),
    turn: { cacheRead, cacheWrite, fresh },
    lastRequestAt: value.lastRequestAt,
    ...(typeof value.cacheTtlMs === 'number' ? { cacheTtlMs: value.cacheTtlMs } : {}),
  }
}

function scheduleWhen(value: unknown): { when?: BotScheduleWhen } {
  if (!isObject(value)) return {}
  if (value.kind === 'interval' && typeof value.minutes === 'number' && value.minutes > 0) return { when: { kind: 'interval', minutes: value.minutes } }
  return value.kind === 'cron' && str(value.expr) ? { when: { kind: 'cron', expr: value.expr as string } } : {}
}

export function parseDetail(value: unknown): BotDetail | undefined {
  if (!isObject(value)) return undefined
  const summary = parseBot(value.summary)
  if (!summary) return undefined
  const usage = parseUsage(value.usage)
  const context = parseContext(value.context)
  return {
    summary,
    permissions: listOf(value.permissions, (entry): BotPermissionItem | undefined =>
      isObject(entry) && str(entry.id) && str(entry.title)
        ? {
          id: entry.id as string,
          title: entry.title as string,
          note: typeof entry.note === 'string' ? entry.note : '',
          grantedAt: str(entry.grantedAt) ?? '',
          ...(entry.asksFirst === true ? { asksFirst: true as const } : {}),
          ...(typeof entry.enabled === 'boolean' ? { enabled: entry.enabled } : {}),
          ...(entry.builtIn === true ? { builtIn: true as const } : {}),
          ...(str(entry.under) ? { under: entry.under as string } : {}),
          ...(entry.gone === true ? { gone: true as const } : {}),
          ...(str(entry.mark) ? { mark: entry.mark as string } : {}),
        }
        : undefined),
    runs: listOf(value.runs, (entry): BotRunItem | undefined =>
      isObject(entry) && str(entry.id) && str(entry.label)
        ? {
          id: entry.id as string,
          label: entry.label as string,
          ...(str(entry.nextAt) ? { nextAt: entry.nextAt as string } : {}),
          kind: 'schedule' as const,
          ...(str(entry.jobId) ? { jobId: entry.jobId as string } : {}),
          ...(entry.paused === true ? { paused: true as const } : {}),
          ...(str(entry.name) ? { name: entry.name as string } : {}),
          ...(str(entry.does) ? { does: entry.does as string } : {}),
          ...(str(entry.instructions) ? { instructions: entry.instructions as string } : {}),
          ...(str(entry.lastAt) ? { lastAt: entry.lastAt as string } : {}),
          ...(entry.lastOutcome === 'ok' || entry.lastOutcome === 'failed' || entry.lastOutcome === 'stopped' ? { lastOutcome: entry.lastOutcome } : {}),
          ...scheduleWhen(entry.when),
          ...(str(entry.say) ? { say: entry.say as string } : {}),
          ...(entry.createdBy === 'owner' || entry.createdBy === 'bot' ? { createdBy: entry.createdBy } : {}),
        }
        : undefined),
    ...(Array.isArray(value.reminders)
      ? {
        reminders: listOf(value.reminders, (entry): BotReminderItem | undefined =>
          isObject(entry) && str(entry.id) && str(entry.dueAt) && typeof entry.text === 'string'
            ? {
              id: entry.id as string,
              dueAt: entry.dueAt as string,
              text: entry.text,
              ...(entry.work === true ? { work: true as const } : {}),
              ...(typeof entry.ownerSet === 'boolean' || entry.ownerSet === null ? { ownerSet: entry.ownerSet } : {}),
              ...(typeof entry.wake === 'string' ? { wake: entry.wake } : {}),
              ...(entry.snoozed === true ? { snoozed: true as const } : {}),
            }
            : undefined),
      }
      : {}),
    ...(usage ? { usage } : {}),
    ...(context ? { context } : {}),
  }
}

export function parseMemoryEntry(entry: unknown): BotMemoryItem | undefined {
  if (!isObject(entry) || !str(entry.id) || !str(entry.text)) return undefined
  if (entry.status !== undefined && entry.status !== 'active') return undefined
  const by = entry.by === 'you said' || entry.by === 'a run' || entry.by === 'cleanup' ? entry.by : undefined
  return {
    id: entry.id as string,
    text: entry.text as string,
    kind: str(entry.kind) ?? 'note',
    ...(str(entry.ref) ? { ref: entry.ref as string } : {}),
    ...(typeof entry.version === 'number' ? { version: entry.version } : {}),
    ...(str(entry.learnedAt) ? { learnedAt: entry.learnedAt as string } : {}),
    ...(str(entry.since) ? { since: entry.since as string } : {}),
    ...(str(entry.until) ? { until: entry.until as string } : {}),
    ...(by ? { by } : {}),
  }
}

/** `bots.memory.list`: the entries every turn carries (active, with text). */
export function parseMemory(value: unknown): BotMemoryItem[] | undefined {
  if (!isObject(value) || !Array.isArray(value.entries)) return undefined
  return listOf(value.entries, parseMemoryEntry)
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
/** The largest image the phone reads, as the computer limits it. */
export const MAX_BOT_IMAGE_BYTES = 1536 * 1024

/** One part of `bots.chat.attachment`: a raster image's type, its size and the bytes from `offset`; undefined for anything else. */
export function parseAttachmentPart(value: unknown): { mime: string; size: number; offset: number; bytes: Uint8Array } | undefined {
  if (!isObject(value)) return undefined
  const mime = str(value.mime)?.toLowerCase()
  const data = typeof value.dataB64 === 'string' ? value.dataB64 : undefined
  const { size, offset } = value
  if (!mime || !IMAGE_TYPES.has(mime) || data === undefined || !/^[A-Za-z0-9+/=]*$/.test(data)) return undefined
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > MAX_BOT_IMAGE_BYTES) return undefined
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > size) return undefined
  let bytes: Uint8Array
  try {
    bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
  } catch {
    return undefined
  }
  return offset + bytes.length <= size ? { mime, size, offset, bytes } : undefined
}

/** The largest file the phone reads from a bot's files folder (the desktop's `REMOTE_BOT_FILE_BYTES`). */
export const MAX_BOT_READ_BYTES = 25 * 1024 * 1024
/** One page of `bots.chat.file` and `bots.applets.get` as base64: 40 KiB of bytes. */
const PAGE_BYTES = 40 * 1024
const PAGE_B64 = Math.ceil(PAGE_BYTES / 3) * 4

/** One page of a file or an applet's source: its total size, where it starts, its type and bytes; undefined when malformed. */
export function parsePage(value: unknown, limit: number): { size: number; offset: number; mime?: string; bytes: Uint8Array } | undefined {
  if (!isObject(value)) return undefined
  const { size, offset, dataB64 } = value
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > limit) return undefined
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > size) return undefined
  if (typeof dataB64 !== 'string' || dataB64.length > PAGE_B64 || !/^[A-Za-z0-9+/=]*$/.test(dataB64)) return undefined
  let bytes: Uint8Array
  try {
    bytes = Uint8Array.from(atob(dataB64), (char) => char.charCodeAt(0))
  } catch {
    return undefined
  }
  if (offset + bytes.length > size || (!bytes.length && offset < size)) return undefined
  return { size, offset, bytes, ...(str(value.mime) ? { mime: (value.mime as string).slice(0, 128) } : {}) }
}

/**
 * Pages of one file asked for at once once the first names the size, as the desktop reads them
 * (`REMOTE_BOT_FILE_PAGES_AT_ONCE`, here more: a phone is on a relay more often). Twelve 40 KiB pages cover a 120 ms
 * relay round trip at about 30 Mbit/s.
 */
export const BOT_PAGES_AT_ONCE = 12
/** How long a file's first page, once read, serves the next read of the file (`firstPage`). */
export const BOT_FIRST_PAGE_REUSE_MS = 5_000
/**
 * Bot pages one computer is asked for at once, over every file read together: within the bot calls a connection may
 * have open (16, the desktop's `botStreamsPerConnection`), leaving room for the bots feed, the open chat and a send.
 * A call refused for room meanwhile is tried again quietly (`EngineClient`).
 */
export const BOT_PAGES_IN_FLIGHT = 12

/** How a read asks for its pages: how many at once, within which gate, and whether ahead of other reads (`first`). */
export interface PageReads { atOnce?: number; gate?: Gate; first?: boolean }

/** How a read the person waits on is asked for: `first`, its pages go ahead of other reads' (thumbnails). */
export interface BotReadOptions {
  first?: boolean
  /** Stops a read in one stream (`streamsFiles`); a read stopped so is never asked for again in pages. */
  signal?: AbortSignal
}

/** How a picture from the web is read: how wide it is drawn, and, for one the person waits on, ahead of others. */
export interface BotWebPictureOptions extends BotReadOptions {
  width?: number
  onProgress?: (received: number, size: number) => void
}

/** The `net.info` version from which a computer hands over a bot's file in one stream (`mousse.blob` `botFile`). */
export const BOT_FILE_BLOB_VERSION = 1

/** A bot's file read whole in one stream (`SessionLink.readBotFile`). */
export type BotFileStream = (
  botId: string,
  path: string,
  maxBytes: number,
  options: { signal?: AbortSignal; onProgress?: (received: number, size: number) => void; accept?: (mime: string) => boolean },
) => Promise<{ bytes: Uint8Array; mime: string; name: string }>

/**
 * Reads pages from the start to the size the first one names; `read` asks for the page at an offset. `refused`: why a
 * file is not read on, from its first page's type, or undefined to read it whole. After the first, pages are asked for
 * several at once and taken in order.
 */
async function readPages(
  read: (offset: number) => Promise<unknown>,
  limit: number,
  tooLarge: string,
  broken: string,
  refused?: (mime: string | undefined) => string | undefined,
  onProgress?: (received: number, size: number) => void,
  reads: PageReads = {},
): Promise<{ mime?: string; bytes: Uint8Array }> {
  const raw = await (reads.gate ? reads.gate.run(() => read(0), reads.first) : read(0))
  if (isObject(raw) && typeof raw.size === 'number' && raw.size > limit) throw new Error(tooLarge)
  const page = parsePage(raw, limit)
  if (!page || page.offset !== 0) throw new Error(broken)
  const why = refused?.(page.mime)
  if (why) throw new Error(why)
  const first = { size: page.size, mime: page.mime }
  // Every page but the last is full, as the computer sends them, so where each starts is known from the first.
  if (page.bytes.length !== Math.min(PAGE_BYTES, first.size)) throw new Error(broken)
  const bytes = new Uint8Array(first.size)
  bytes.set(page.bytes, 0)
  onProgress?.(page.bytes.length, first.size)
  await readInOrder(
    restOffsets(PAGE_BYTES, first.size),
    read,
    (raw, offset) => {
      const next = parsePage(raw, limit)
      if (!next || next.offset !== offset || next.size !== first.size || next.mime !== first.mime || next.bytes.length !== Math.min(PAGE_BYTES, first.size - offset))
        throw new Error(broken)
      bytes.set(next.bytes, offset)
      onProgress?.(offset + next.bytes.length, first.size)
    },
    { atOnce: reads.atOnce ?? BOT_PAGES_AT_ONCE, ...(reads.gate ? { gate: reads.gate } : {}), ...(reads.first ? { first: true } : {}) },
  )
  return { mime: first.mime, bytes }
}

/**
 * The largest file the phone reads from a computer whose `bots.chat.file` is version 3 or later (the desktop's
 * `REMOTE_BOT_LARGE_FILE_BYTES`), page by page to the phone's disk (`filePieces`), never whole in memory.
 */
export const MAX_BOT_LARGE_READ_BYTES = 50 * 1024 * 1024
/** `bots.chat.file` version that gives files up to `MAX_BOT_LARGE_READ_BYTES` (the desktop's `BOT_LARGE_FILE_VERSION`). */
const BOT_LARGE_FILE_VERSION = 3
/** `bots.chat.file` version 2: `width` reads a picture drawn that wide (the desktop's `BOT_FILE_PICTURES_VERSION`). */
const BOT_FILE_PICTURES_VERSION = 2
/** `bots.chat.attachment` version 2: `width` reads the picture drawn that wide (the desktop's `BOT_ATTACHMENT_WIDTH_VERSION`). */
const BOT_ATTACHMENT_WIDTH_VERSION = 2
/** The largest picture from the web a computer keeps (the desktop's `WEB_PICTURE_MAX_BYTES`). */
const MAX_WEB_PICTURE_BYTES = 8 * 1024 * 1024
/** The longest address of one it takes. */
const MAX_WEB_PICTURE_ADDRESS = 4096
/** A computer that could not read one is asked what it can do again after this long, at most. */
const WEB_PICTURES_AGAIN_MS = 60_000
/** The widths, in device pixels, a computer draws a picture at (the desktop's `BOT_FILE_MIN_WIDTH` and `BOT_FILE_MAX_WIDTH`). */
const BOT_FILE_MIN_WIDTH = 64
const BOT_FILE_MAX_WIDTH = 4096

/** Like `readPages`, but each page goes to `sink` as it comes, as base64, and nothing is kept. */
async function streamPages(
  read: (offset: number) => Promise<unknown>,
  limit: number,
  tooLarge: string,
  broken: string,
  sink: (piece: HandedFilePiece) => Promise<void> | void,
  signal?: AbortSignal,
  reads: PageReads = {},
): Promise<{ size: number; mimeType: string }> {
  const stopped = () => new NetError('cancelled', 'Stopped.')
  if (signal?.aborted) throw stopped()
  const take = (raw: unknown, offset: number, first?: { size: number; mime?: string }) => {
    if (isObject(raw) && typeof raw.size === 'number' && raw.size > limit) throw new NetError('file_too_large', tooLarge)
    const page = parsePage(raw, limit)
    if (!page || page.offset !== offset || (first && (page.size !== first.size || page.mime !== first.mime))) throw new Error(broken)
    // Every page but the last is full, as the computer sends them.
    if (page.bytes.length !== Math.min(PAGE_BYTES, page.size - offset)) throw new Error(broken)
    return { page, data: isObject(raw) && typeof raw.dataB64 === 'string' ? raw.dataB64 : '' }
  }
  // A read stopped while its first page waited for a place asks for nothing.
  const readFirst = () => (signal?.aborted ? Promise.reject(stopped()) : read(0))
  const head = take(await (reads.gate ? reads.gate.run(readFirst) : readFirst()), 0)
  if (signal?.aborted) throw stopped()
  const first = { size: head.page.size, mime: head.page.mime }
  const mimeType = first.mime ?? 'application/octet-stream'
  await sink({ offset: 0, size: first.size, data: head.data, bytes: head.page.bytes.length, mimeType })
  await readInOrder(
    restOffsets(PAGE_BYTES, first.size),
    read,
    async (raw, offset) => {
      const { page, data } = take(raw, offset, first)
      if (signal?.aborted) throw stopped()
      await sink({ offset, size: first.size, data, bytes: page.bytes.length, mimeType })
    },
    { atOnce: reads.atOnce ?? BOT_PAGES_AT_ONCE, ...(reads.gate ? { gate: reads.gate } : {}), ...(signal ? { signal } : {}), stopped },
  )
  return { size: first.size, mimeType }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

type Rpc = (method: string, params: Record<string, unknown>, options?: { idem?: string; id?: string; replay?: boolean; deadlineMs?: number }) => Promise<unknown>

function refusalOf(value: unknown): void {
  if (isObject(value) && value.ok === false) throw new Error(str(value.error) ?? 'The computer refused the request.')
}

/**
 * The mark a person's call carries to a row only a person may answer (desktop `BOT_PERSON_KEY`): a computer's router
 * sets it for its window's call alone, and a phone, which carries only its person, for its own.
 */
const BOT_PERSON = { window: 'person' } as const

/** Why the folders of the bot's computer couldn't be read, in plain words. */
function folderBrowseText(error: unknown): string {
  if (error instanceof NetError) {
    if (error.code === 'forbidden') return 'This computer doesn’t let this phone see its folders. Pick the folder on the computer.'
    if (['not_found', 'unknown_method', 'upgrade_required', 'unsupported_version'].includes(error.code)) return 'Update Mousse on the computer to pick a folder there from your phone.'
    if (['deadline_exceeded', 'peer_offline', 'route_unreachable'].includes(error.code)) return 'The computer didn’t answer.'
    if (error.unsaid) return 'The folders couldn’t be read.'
  }
  return error instanceof Error && error.message ? error.message : 'The folders couldn’t be read.'
}

/** The sandbox setting's revision in `bots.sandbox.get`'s view, which a change is sent under. */
function sandboxRevision(value: unknown): number {
  const revision = isObject(value) && isObject(value.setting) ? value.setting.revision : undefined
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) throw new Error('The computer sent an unexpected answer to bots.sandbox.get.')
  return revision
}

/** The kept background commands a sandbox view names (`BotSandboxView.launches`); none from an older computer. */
function launchesOf(value: unknown): string[] {
  return isObject(value) && Array.isArray(value.launches) ? value.launches.filter((id): id is string => typeof id === 'string' && id !== '') : []
}

function openedServer(value: unknown): BotOpenedServer | undefined {
  if (!isObject(value) || !str(value.id) || !isPort(value.hostPort)) return undefined
  return { id: value.id as string, hostPort: value.hostPort, browser: value.browser === true }
}

const SANDBOX_REASONS: ReadonlySet<string> = new Set<BotSandboxReason>(['missing_packages', 'wsl1', 'userns_blocked', 'unsupported_os', 'network_mode', 'command_rules', 'unsandboxed_retry', 'start_failed'])
const isSandboxReason = (value: unknown): value is BotSandboxReason => typeof value === 'string' && SANDBOX_REASONS.has(value)
const NETWORK_KINDS: ReadonlySet<string> = new Set<BotSandboxNetworkKind>(['blocked', 'public', 'direct'])
const isNetworkKind = (value: unknown): value is BotSandboxNetworkKind => typeof value === 'string' && NETWORK_KINDS.has(value)
const SERVERS_HOLDS: ReadonlySet<string> = new Set<BotServersHold>(['inside', 'each', 'host', 'none', 'open', 'unavailable'])
const LIFETIMES: ReadonlySet<string> = new Set<BotRunnerLifetime>(['job_object', 'pid_namespace', 'process_group', 'process_tree'])
const isRevision = (value: unknown, min: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min

/** `bots.systemInstructions.get`'s and `.set`'s answer; undefined when it is not one. */
export function parseSystemInstructions(value: unknown): BotSystemInstructions | undefined {
  if (!isObject(value) || typeof value.text !== 'string' || !isRevision(value.maxBytes, 1)) return undefined
  return {
    text: value.text,
    edited: value.edited === true,
    behind: value.behind === true,
    maxBytes: value.maxBytes,
    ...(str(value.revision) && (value.revision as string).length <= 200 ? { revision: value.revision as string } : {}),
  }
}

function parsePolicy(value: unknown): BotSandboxPolicy | undefined {
  if (!isObject(value)) return undefined
  if (value.kind === 'open') return { kind: 'open' }
  if (value.kind === 'held') {
    const network = isObject(value.network) ? value.network.kind : undefined
    if (!isNetworkKind(network)) return undefined
    return { kind: 'held', network, ...(value.readsAll === true ? { readsAll: true as const } : {}) }
  }
  if (value.kind !== 'unavailable' || !isSandboxReason(value.reason)) return undefined
  return {
    kind: 'unavailable',
    reason: value.reason,
    provider: str(value.provider) ?? 'Mousse',
    repair: value.repair === 'install' ? 'install' : 'none',
    ...(str(value.os) ? { os: value.os as string } : {}),
    ...(Array.isArray(value.missing) ? { missing: value.missing.filter((name): name is string => typeof name === 'string' && name !== '') } : {}),
    ...(isNetworkKind(value.network) ? { network: value.network } : {}),
  }
}

function parseReach(value: unknown): BotSandboxReach | undefined {
  if (!isObject(value) || ![0, 1, 2, 3].includes(value.reads as number)) return undefined
  return { reads: value.reads as BotSandboxReach['reads'], servers: value.servers === true }
}

function parseServersView(value: unknown): BotLocalServersView | undefined {
  if (!isObject(value) || typeof value.hold !== 'string' || !SERVERS_HOLDS.has(value.hold)) return undefined
  const forwards = Array.isArray(value.forwards)
    ? listOf(value.forwards, (entry) => (isObject(entry) && str(entry.id) && isPort(entry.port) && isPort(entry.hostPort)
      ? { id: entry.id as string, port: entry.port, hostPort: entry.hostPort, browser: entry.browser === true }
      : undefined))
    : []
  return {
    hold: value.hold as BotServersHold,
    forwards,
    ...(str(value.note) ? { note: value.note as string } : {}),
    ...(str(value.apart) ? { apart: value.apart as string } : {}),
  }
}

/** `bots.sandbox.get`'s answer (and `.set`'s, `.launch`'s and `.forward`'s); undefined when it is not one. */
export function parseSandboxView(value: unknown): BotSandboxView | undefined {
  if (!isObject(value) || !isObject(value.setting)) return undefined
  const setting = value.setting
  const network = isObject(setting.network) ? setting.network.kind : undefined
  if ((setting.sandbox !== 'on' && setting.sandbox !== 'off') || !(isNetworkKind(network) || network === 'open') || !isRevision(setting.revision, 1)) return undefined
  const policy = parsePolicy(value.policy)
  if (!policy) return undefined
  const runner = parsePolicy(value.runner)
  const entries = isObject(value.entries)
    ? Object.fromEntries(Object.entries(value.entries).flatMap(([key, entry]) => {
      const parsed = parsePolicy(entry)
      return parsed ? [[key, parsed] as const] : []
    }))
    : undefined
  const allowances = Array.isArray(setting.allowances)
    ? listOf(setting.allowances, (entry) => (isObject(entry) && str(entry.id) && (entry.access === 'direct' || entry.access === 'outside') && isSandboxReason(entry.reason)
      ? { id: entry.id as string, access: entry.access as BotSandboxAllowance['access'], reason: entry.reason, ...(isNetworkKind(entry.network) ? { network: entry.network } : {}) }
      : undefined))
    : []
  const work = isObject(value.reach) ? parseReach(value.reach.work) : undefined
  const runnerReach = isObject(value.reach) ? parseReach(value.reach.runner) : undefined
  const servers = parseServersView(value.servers)
  return {
    setting: {
      sandbox: setting.sandbox,
      network: { kind: network },
      ...(setting.servers === 'inside' || setting.servers === 'ask' ? { servers: setting.servers } : {}),
      revision: setting.revision,
      allowances,
    },
    computer: str(value.computer) ?? 'the computer',
    provider: str(value.provider) ?? '',
    policy,
    ...(runner ? { runner } : {}),
    ...(entries ? { entries } : {}),
    ...(work || runnerReach ? { reach: { ...(work ? { work } : {}), ...(runnerReach ? { runner: runnerReach } : {}) } } : {}),
    launches: launchesOf(value),
    ...(typeof value.runnerLifetime === 'string' && LIFETIMES.has(value.runnerLifetime) ? { runnerLifetime: value.runnerLifetime as BotRunnerLifetime } : {}),
    ...(servers ? { servers } : {}),
  }
}

/** `bots.fileAccess.get`'s answer (and `.set`'s); undefined when it is not one. */
export function parseFileAccessView(value: unknown): BotFileAccessView | undefined {
  if (!isObject(value) || !isObject(value.setting) || !isRevision(value.setting.revision, 0) || !Array.isArray(value.entries)) return undefined
  const scope = isObject(value.setting.scope) ? value.setting.scope.kind : undefined
  const access = (level: unknown): level is BotFileAccessLevel => level === 'read' || level === 'readWrite'
  const kinds = new Set(['files', 'scratch', 'folder', 'wholeComputer'])
  const entries = listOf(value.entries, (entry) => (isObject(entry) && typeof entry.kind === 'string' && kinds.has(entry.kind) && str(entry.path) && access(entry.access)
    ? { kind: entry.kind as BotFileAccessEntry['kind'], path: entry.path as string, access: entry.access, ...(entry.unavailable === true ? { unavailable: true as const } : {}) }
    : undefined))
  return {
    computer: str(value.computer) ?? 'the computer',
    revision: value.setting.revision,
    wholeComputer: scope === 'wholeComputer',
    entries,
    commandLines: Array.isArray(value.commandLines) ? value.commandLines.filter((line): line is string => typeof line === 'string' && line !== '') : [],
    platform: value.platform === 'win32' ? 'win32' : 'posix',
  }
}

/**
 * Where an opened server is reached on the bot's computer (desktop `forwardUrl`): one opened for the browser has a name
 * of its own under `localhost`, so its pages share no cookies with other local apps.
 */
export function openedServerUrl(server: BotOpenedServer): string {
  if (!server.browser) return `http://127.0.0.1:${server.hostPort}/`
  return `http://f${server.id.replace(/[^0-9a-z]/gi, '').slice(0, 8).toLowerCase()}.localhost:${server.hostPort}/`
}

/** What a thing a method names is called when the computer says it is gone (`stream_unknown`). */
const GONE: Record<string, string> = {
  'bots.reminders.cancel': 'This reminder is gone.',
  'bots.reminders.snooze': 'This reminder is gone.',
  'bots.schedules.remove': 'This schedule is gone.',
  'bots.schedules.setPaused': 'This schedule is gone.',
  'bots.permissions.set': 'This permission is gone.',
  'bots.permissions.revoke': 'This permission is gone.',
  'bots.memory.forget': 'This memory is gone.',
  'bots.memory.edit': 'This memory is gone.',
  'bots.asks.answer': 'This ask is gone.',
  'bots.questions.answer': 'This question is gone.',
  'bots.actions.answer': 'This action is gone.',
  'bots.chat.attachment': 'This picture is gone.',
  'bots.chat.file': 'This file is gone.',
  'bots.chat.webPicture': 'This picture is gone.',
  'bots.applets.get': 'This applet is gone.',
  'bots.chat.react': 'This message is gone.',
}

/** A folder ask's refusals (desktop `BOT_FILE_ACCESS_REFUSALS`, shared/bots/personal/fileAccess.ts): only the reason crosses. */
export const BOT_FILE_ACCESS_REFUSALS: Readonly<Record<string, string>> = {
  bot_not_found: 'This bot is gone.',
  transfer_in_progress: 'This bot is moving to another computer. Change this once the move finishes.',
  ask_not_found: 'This folder request is gone.',
  ask_answered: 'This was already answered.',
  ask_not_ready: 'Wait until the bot finishes its message.',
  invalid_answer: 'Answer with the folder the bot asked for.',
  ask_changed: "The folder leads somewhere else now. Choose Don't allow, then let the bot ask again.",
  stale: 'File access changed on another device.',
  invalid_file_access: "The bot's computer refused this file access change. Check that the folder is available and can be shared.",
}
/** A folder ask's answer refused as stale twice: what the bot's computer has now shows (desktop `BOT_FILE_ACCESS_STALE`). */
export const BOT_FILE_ACCESS_STALE = 'Changed on another device. This is how it is now.'

/** Why the bot's computer refused the folder of a memory export (desktop `BOT_SETUP_REFUSALS`, mms/bots/setupRefusals.ts). */
export const BOT_SAVE_FOLDER_REFUSALS: Readonly<Record<string, string>> = {
  save_folder_missing: 'That folder is not there. Pick another one.',
  save_folder_network: 'Network and device paths cannot be used from another computer.',
  save_folder_hidden: 'Hidden folders cannot be used from another computer.',
  save_folder_data: 'That folder is part of the Mousse data folder, or contains it. Pick another one.',
  save_folder_sensitive: 'That folder holds credentials or settings, or is inside or above one that does, so another computer cannot save there.',
}

/** The settings whose change is refused as `stale` when it was made on what another device changed since. */
const STALE_ROWS: ReadonlySet<string> = new Set(['bots.sandbox.set', 'bots.sandbox.install', 'bots.fileAccess.set', 'bots.systemInstructions.set'])

/** What a refusal of a person's answer means, for the rows whose refusals carry no words of their own. */
const ANSWER_CONFLICTS: Record<string, string> = {
  'bots.chainHold.answer': 'These were already answered. The chat shows what waits now.',
  'bots.sandbox.launch': 'This command is no longer waiting: it ran, the setting changed, or Mousse restarted.',
  'bots.sandbox.forward': "The server couldn't be opened on its computer. Try again, or choose Don't allow.",
  'bots.memory.export': "This computer doesn't save a memory export from other devices.",
  'bots.reminders.restore': 'This reminder can no longer be brought back.',
}

/** Why the computer refused a message's files, by the reason it gives (its staging's codes); its own words don't cross. */
const BOT_SEND_REFUSALS: Record<string, string> = {
  stage_no_room: 'The computer doesn’t have enough free space for this. Free up some space there, then send it again.',
  stage_full: 'The computer is taking as many files as it can right now. Send this again once the others are through.',
  stage_unavailable: 'The computer couldn’t keep this file. Send it again in a moment.',
}

/**
 * A computer's refusal in plain words. Its own words stay on the computer: only the code crosses the wire (and a
 * `forbidden` refusal's reason, or a `conflict`'s application code), so the phone says what each means for the method
 * it called.
 */
export function plainBotError(method: string, error: unknown): unknown {
  const code = (error as { code?: unknown } | undefined)?.code
  const reason = (error as { reason?: unknown } | undefined)?.reason
  if (code === 'forbidden') {
    // `bots_off`: this phone may not use bots at all (its device setting on the computer).
    if (reason === 'setting_off' || reason === 'bots_off') return new BotsNotSharedError()
    // An ask only the bot's computer answers: one from before it took a let-alone or memory export answer from a phone.
    if (reason === 'answer_on_computer') return new Error('Answer this on the computer.')
    // A grant that would let the bot use threads with full access needs Full control there.
    if (reason === 'full_access_needed' || method === 'bots.permissions.set') return new Error('Allow this on the computer.')
    // A method a computer does not offer phones is refused with no reason.
    if (reason === undefined) return new BotsUnsupportedError()
    return new Error('This phone may not do this on the computer.')
  }
  if (code === 'stream_unknown') return method === 'bots.chat.list' ? new BotGoneError() : new Error(GONE[method] ?? 'This bot is gone.')
  // New bot: a model picked is no longer offered there, refused before anything of the bot existed.
  if (method === 'bots.create' && code === 'conflict' && reason === 'model_unavailable') return new BotModelGoneError()
  // An ask another device's memory export is answering now: nothing changed.
  if (code === 'conflict' && reason === 'ask_busy') return new Error('This is being answered on another device.')
  // A setting changed on another device since the revision this change was made on: what holds there now shows.
  if (code === 'conflict' && reason === 'stale' && STALE_ROWS.has(method)) return new BotStaleError()
  // A folder, server or memory export ask's refusal names its reason; a held chain or kept command already answered names none.
  if (code === 'conflict' && (method === 'bots.fileAccess.set' || method === 'bots.sandbox.forward' || method === 'bots.memory.export') && typeof reason === 'string' && BOT_FILE_ACCESS_REFUSALS[reason])
    return new Error(method === 'bots.sandbox.forward' && reason === 'stale' ? 'This changed meanwhile. Look again, then answer.' : BOT_FILE_ACCESS_REFUSALS[reason])
  if (code === 'conflict' && ANSWER_CONFLICTS[method]) return new Error(ANSWER_CONFLICTS[method])
  // A memory export's folder the bot's computer won't save in: why, where its reason crosses.
  if (method === 'bots.memory.export' && code === 'bad_request')
    return new Error((typeof reason === 'string' ? BOT_SAVE_FOLDER_REFUSALS[reason] : undefined) ?? 'Its computer can’t save the memory in that folder. Pick another one.')
  // A file on its way: the computer holds too many from this phone, or takes none from other devices.
  if (method === 'bots.stage' && code === 'conflict') return new Error('The computer couldn’t take this file now. Send it again in a moment.')
  // The numbers a refusal names, where the computer sends them (`details`: `freeBytes`, `limitBytes`).
  const named = (key: string): number | undefined => {
    const value = ((error as { details?: Record<string, unknown> } | undefined)?.details ?? {})[key]
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
  }
  if ((method === 'bots.stage' || method === 'bots.send.open') && code === 'too_large') {
    const limit = named('limitBytes')
    return new Error(limit ? `A file is larger than the ${botSizeText(limit)} this computer takes.` : 'A file is larger than this computer takes.')
  }
  // A message's files the computer can't take now: no room on its disk, or as many on their way as it holds at once.
  if ((method === 'bots.send.open' || method === 'bots.chat.send') && code === 'conflict' && typeof reason === 'string' && BOT_SEND_REFUSALS[reason]) {
    const free = reason === 'stage_no_room' ? named('freeBytes') : undefined
    return new Error(free !== undefined ? `The computer has only ${botSizeText(free)} free. Free up some space there, then send it again.` : BOT_SEND_REFUSALS[reason])
  }
  if (code === 'conflict' && method === 'bots.chat.webPicture') return new WebPictureError(reason)
  if (code === 'conflict') return new Error(method === 'bots.chat.attachment' ? 'This file can’t be shown here.' : 'The computer couldn’t do this now. It may have changed meanwhile.')
  if (code === 'bad_request') return new Error('The computer didn’t accept this request.')
  return error
}

/** `bots.*` over a computer session. */
export class SessionBots implements ComputerBots {
  private info?: Promise<Record<string, unknown>>
  /** `net.info`'s `bots` once it has answered. */
  private versionsKnown?: Record<string, unknown>
  /** Pages of files and pictures asked for at once from this computer, over every read. */
  private readonly pages = new Gate(BOT_PAGES_IN_FLIGHT)
  /** Each file's first page, as read last (`firstPage`), by bot and place. */
  private readonly firstPages = new Map<string, { page: Promise<unknown>; until: number }>()

  constructor(
    private readonly rpc: Rpc,
    readonly saved?: BotChatCacheScope,
    /** The computer's live views; a chat can't be followed without them. */
    private readonly views?: LiveViews,
    /** An earlier call's result by its request id, without its params (`SessionLink.rpcResult`). */
    private readonly results?: (id: string, method: string) => Promise<unknown>,
    /** Raw values as one send on the bulk lane (`SessionLink.sendStaged`); absent on a link without it. */
    private readonly sendStaged?: (
      values: readonly StagedValue[],
      open: (items: Array<{ size: number; blob: string }>) => Promise<unknown>,
      one: string,
      onProgress?: (sent: number, total: number) => void,
    ) => Promise<string[]>,
    /** A bot's file in one stream (`SessionLink.readBotFile`); absent on a link without it. */
    private readonly readBotFile?: BotFileStream,
    /** A bot's browser's live view (`SessionLink.openBotView`); absent on a link without it. */
    openBotView?: OpenBotView,
  ) {
    this.browsers = new SessionBotBrowsers((method, params) => this.rpc(method, params), () => this.botVersions(), openBotView)
  }

  readonly browsers: BotBrowsers

  /** The computer's whole `net.info` answer, once in. */
  private netInfoKnown?: Record<string, unknown>
  /** When `net.info` was last asked for. */
  private infoAt = 0

  get streamsFiles(): boolean {
    const version = this.netInfoKnown?.botFileBlob
    return !!this.readBotFile && typeof version === 'number' && version >= BOT_FILE_BLOB_VERSION
  }

  /**
   * `net.info.bots` names the version of each bot method a device may call; a computer without it is older and names
   * none. A failed probe is not cached, so the next call asks again.
   */
  private botVersions(): Promise<Record<string, unknown>> {
    return this.netInfo().then((value) => (this.versionsKnown = isObject(value.bots) ? value.bots : {}))
  }

  /** The computer's `net.info`, read once; a failed read is not kept, so the next call asks again. */
  private netInfo(): Promise<Record<string, unknown>> {
    if (this.info) return this.info
    const probe = this.rpc('net.info', {}).then((value) => (this.netInfoKnown = isObject(value) ? value : {}))
    this.info = probe
    this.infoAt = Date.now()
    probe.catch(() => { if (this.info === probe) this.info = undefined })
    return probe
  }

  async fileLimit(): Promise<number> {
    // The chat asks each time the link comes back: `net.info` is read afresh, since a link that recovered may reach a
    // computer updated meanwhile. Sends go on using what this read keeps.
    this.info = undefined
    return (await this.fileLimits()).file
  }

  /**
   * The largest file, and the most bytes of one message's files, this computer takes from this phone. A computer that
   * streams a bot's files to disk says both (`net.info.botFiles`: `{ v: 1, maxFileBytes, maxBytes }`); otherwise its
   * version of the send says the largest file. A computer from before `net.info` refuses it: an older one, which
   * takes the smallest. Any other failure (the link) is the caller's, so a send in the outbox is tried again.
   */
  private async fileLimits(): Promise<{ file: number; message?: number }> {
    const info = await this.netInfo().catch((error: unknown) => {
      if (error instanceof NetError && error.code === 'forbidden') return {} as Record<string, unknown>
      throw error
    })
    const versions = isObject(info.bots) ? info.bots : {}
    const version = (method: string) => (typeof versions[method] === 'number' && Number.isFinite(versions[method]) ? (versions[method] as number) : 0)
    const bytes = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined)
    if (this.sendStaged && version('bots.send.open') >= 1 && version('bots.chat.send') >= 2) {
      const said = isObject(info.botFiles) ? info.botFiles : undefined
      const file = bytes(said?.maxFileBytes)
      if (file) return { file, ...(bytes(said?.maxBytes) ? { message: bytes(said?.maxBytes)! } : {}) }
      return { file: version('bots.send.open') >= BOT_LARGE_SEND_VERSION ? MAX_BOT_LARGE_FILE_BYTES : MAX_BOT_FILE_BYTES }
    }
    return { file: version('bots.stage') >= BOT_LARGE_SEND_VERSION ? MAX_BOT_LARGE_FILE_BYTES : MAX_BOT_FILE_BYTES }
  }

  /** The version of `method` this computer takes from a device: 0 when it names none, or can't be asked. */
  private async botVersion(method: string): Promise<number> {
    const version = await this.botVersions().then((versions) => versions[method], () => undefined)
    return typeof version === 'number' && Number.isFinite(version) ? version : 0
  }

  /** The computer takes reactions from version 1 of `bots.chat.react`. */
  async folder(botId: string, path = ''): Promise<BotFolderListing | undefined> {
    // A versions read that failed says nothing of this computer: it throws, so the caller can try again.
    const versions = await this.botVersions()
    const version = versions['bots.files.list']
    if (!(typeof version === 'number' && version >= 1)) return undefined
    return botFolderListingOf(await this.call('bots.files.list', { botId, ...(path ? { path } : {}) }, false))
  }

  async canReact(): Promise<boolean> {
    return (await this.botVersion('bots.chat.react')) >= 1
  }

  async undoSettings(botId: string, messageId: string): Promise<BotChatMessage> {
    const value = await this.call('bots.settings.undo', { botId, messageId, ...BOT_PERSON }, true)
    const message = isObject(value) ? parseBotMessage(value.message) : undefined
    if (!message) throw new Error('The computer sent an unexpected answer to bots.settings.undo.')
    return message
  }

  async react(botId: string, messageId: string, emoji: string | null): Promise<BotChatMessage> {
    let value: unknown
    try {
      value = await this.rpc('bots.chat.react', { botId, messageId, emoji }, { idem: crypto.randomUUID() })
    } catch (error) {
      const code = (error as { code?: unknown } | undefined)?.code
      if (typeof code === 'string' && CERTAIN_REFUSALS.has(code)) throw plainBotError('bots.chat.react', error)
      throw new BotReactionUncertainError()
    }
    refusalOf(value)
    const message = isObject(value) ? parseBotMessage(value.message) : undefined
    if (!message) throw new Error('The computer sent an unexpected answer to bots.chat.react.')
    return message
  }

  private async call(method: string, params: Record<string, unknown>, mutating: boolean, options: RpcOptions | undefined = mutating ? { idem: crypto.randomUUID() } : undefined): Promise<unknown> {
    try {
      const value = await this.rpc(method, params, options)
      refusalOf(value)
      return value
    } catch (error) {
      throw plainBotError(method, error)
    }
  }

  private view(botId: string): { model: FollowedBot; release(): void } {
    if (!this.views) throw new Error('This link has no live views.')
    const { views } = this
    // A followed chat outlives this session: it reads over whichever link there is then.
    const older = async (beforeSeq: number) => {
      if (!views.current) throw new NetError('peer_offline')
      const value = await views.current.rpc('bots.chat.list', { botId, beforeSeq, limit: REJOIN_BOT_MESSAGES })
      refusalOf(value)
      return chatPageOf(value)
    }
    return views.follow({ kind: 'bot', botId }, () => new FollowedBot(botId, this.saved, older))
  }

  follow(botId: string, onChat: (chat: BotChatShown) => void): FollowedBotChat {
    // Asked alongside, so it is usually in by the time the chat's pictures are (`attachmentPicture`).
    if (!this.versionsKnown) void this.botVersions().catch(() => undefined)
    const { model, release } = this.view(botId)
    const stop = model.add(onChat)
    return {
      loadOlder: (read) => model.loadOlder(read),
      put: (messages) => model.put(messages),
      retry: () => this.view(botId).release(),
      release: () => {
        stop()
        release()
      },
    }
  }

  async chat(botId: string, page: { beforeSeq?: number; limit?: number } = {}): Promise<BotChatPage> {
    return chatPageOf(await this.call('bots.chat.list', { botId, ...page }, false))
  }

  async send(botId: string, text: string, replyTo?: string, clientRequestId: string = crypto.randomUUID(), picked: readonly BotOutgoingFile[] = [], options: BotSendOptions = {}): Promise<BotChatMessage> {
    const content = text.trim()
    if (!content && !picked.length) throw new Error('Write a message first.')
    if (picked.length > MAX_BOT_FILES) throw new Error(`Attach at most ${MAX_BOT_FILES} files.`)
    for (const file of picked) {
      const refusal = botFileRefusal(file, Number.MAX_SAFE_INTEGER)
      if (refusal) throw new Error(refusal)
    }
    // Every computer takes files up to `MAX_BOT_FILE_BYTES`; larger ones are checked against what this one takes.
    // Asking fails only with the link, which the outbox tries again.
    const sum = picked.reduce((total, file) => total + file.size, 0)
    if (sum > MAX_BOT_FILE_BYTES) {
      const limits = await this.fileLimits()
      for (const file of picked) {
        const refusal = botFileRefusal(file, limits.file)
        if (refusal) throw new Error(refusal)
      }
      if (limits.message && sum > limits.message) throw new Error(`A message takes up to ${botSizeText(limits.message)} of files.`)
    }
    // Every file goes as it is; a JPEG without its location (its EXIF's GPS entries blanked in place, so its size and
    // everything else stay the same). That happens as each file is read to go up, one at a time.
    const files = picked
    // How far they have gone up is kept by the message's key, for the progress ring on its pictures in the chat.
    const total = files.reduce((sum, file) => sum + file.size, 0)
    try {
      if (files.length) startUpload(clientRequestId, total)
      const spoken = options.spoken && (await this.botVersion('bots.chat.send')) >= BOT_SPOKEN_SEND_VERSION
      const quotes = options.quotes?.length && (await this.botVersion('bots.chat.send')) >= BOT_QUOTES_SEND_VERSION ? options.quotes : undefined
      const params = { botId, text: content, clientRequestId, ...(replyTo ? { replyTo } : {}), ...(spoken ? { spoken: true } : {}), ...(quotes ? { quotes } : {}) }
      let value: unknown
      if (files.length && (await this.takesSends())) {
        value = await this.sendAsOne(params, files, (sent, all) => reportUpload(clientRequestId, sent, all))
      } else {
        // An older computer, or a link without the bulk lane: each file goes up first, a part at a time, and the
        // message names what the computer holds. A staged file is used once, so a send that fails sends its files again.
        const staged: string[] = []
        let before = 0
        for (const file of files) {
          const done = before
          const ready = await withoutLocation(file, partBytes).catch(() => file)
          staged.push(await this.stage(botId, ready, (sent) => reportUpload(clientRequestId, done + sent, total)))
          before += file.size
        }
        value = await this.call('bots.chat.send', { ...params, ...(staged.length ? { staged } : {}) }, true)
      }
      const message = isObject(value) ? parseBotMessage(value.message) : undefined
      if (!message) throw new Error('The computer sent an unexpected answer to bots.chat.send.')
      return message
    } finally {
      if (files.length) endUpload(clientRequestId)
    }
  }

  /**
   * Whether the computer takes a message's files with it, as the desktop sends them (`RoutedClient.takesBotSends`): the
   * link has the bulk lane, and the computer offers `bots.send.open` and `bots.chat.send` version 2.
   */
  private async takesSends(): Promise<boolean> {
    if (!this.sendStaged) return false
    return (await this.botVersion('bots.send.open')) >= 1 && (await this.botVersion('bots.chat.send')) >= 2
  }

  /**
   * A message and its files as one send (`bots.send.open`, each file's bytes as one stream on the bulk lane, then
   * `bots.chat.send` naming them as `sent`), the way a Mousse window sends them. One send id for every attempt of the
   * same message (its `clientRequestId`), so sending it again goes on from the bytes the computer holds, or is answered
   * with the message it already took.
   */
  private async sendAsOne(
    params: { botId: string; text: string; clientRequestId: string; replyTo?: string; spoken?: boolean; quotes?: readonly SentQuoteSource[] },
    files: readonly BotOutgoingFile[],
    onProgress: (sent: number, total: number) => void,
  ): Promise<unknown> {
    // Each file is read a piece at a time, once for its digest and again only while it goes up: no file is ever in
    // memory whole, however large.
    const values: StagedValue[] = []
    for (const file of files) {
      const changed = () => new Error(`${file.name || 'A file'} changed while it was sent. Send it again.`)
      // A JPEG's location is in its EXIF, found wherever it starts by reading only the metadata, and blanked in every
      // piece that holds it as the file is read.
      const blank = await jpegLocationRanges(file, partBytes).catch(() => {
        throw changed()
      })
      values.push(await stagedFileOf(file, { changed, ...(blank.length ? { blank, variant: 'jpeg-no-location' } : {}) }))
    }
    const send = sendIdOf('bots.chat.send', params.clientRequestId)
    const open = async (items: Array<{ size: number; blob: string }>) => {
      try {
        const opened = await this.rpc('bots.send.open', { botId: params.botId, send, items }, { idem: `${send}:open:${crypto.randomUUID()}` })
        refusalOf(opened)
        return opened
      } catch (error) {
        throw plainBotError('bots.send.open', error)
      }
    }
    for (let round = 1; ; round++) {
      const stages = await this.sendStaged!(values, open, 'file', onProgress)
      try {
        const value = await this.rpc('bots.chat.send', { ...params, sent: files.map((file, index) => ({ stage: stages[index]!, name: file.name || 'file' })) }, { idem: params.clientRequestId })
        refusalOf(value)
        return value
      } catch (error) {
        // The computer let go of the files (an hour went by, or it started again): they go once more.
        if (round < 2 && error instanceof NetError && error.reason === 'stage_not_found') continue
        throw plainBotError('bots.chat.send', error)
      }
    }
  }

  /**
   * One file, a part at a time (`bots.stage`, as the desktop's BotRouter sends a bot of another computer its files):
   * the first part names the file and its size, each later one the staged file it adds to. Answers the staged id.
   * Each part carries its own request id, so a part the connection sends again is written once.
   */
  private async stage(botId: string, file: BotOutgoingFile, onSent?: (sent: number) => void): Promise<string> {
    const name = file.name || 'file'
    let stage: string | undefined
    for (let offset = 0; offset < file.size;) {
      const bytes = await partBytes(file.slice(offset, Math.min(offset + BOT_STAGE_PART_BYTES, file.size)))
      if (!bytes.length) throw new Error(`${name} changed while it was sent. Send it again.`)
      const id = crypto.randomUUID()
      let reply: unknown
      try {
        reply = await this.rpc('bots.stage', {
          botId,
          clientRequestId: id,
          offset,
          dataB64: bytesToBase64(bytes),
          ...(stage === undefined ? { name, size: file.size } : { stage }),
        }, { idem: id })
        refusalOf(reply)
      } catch (error) {
        // A computer on an older Mousse refuses an SVG's first part (only the code reaches the phone): name the cause
        // rather than asking for a retry that would be refused again.
        if (stage === undefined && isSvgName(name) && (error as { code?: unknown } | undefined)?.code === 'conflict')
          throw new Error('Update Mousse on the computer to send SVG files from this phone.')
        throw plainBotError('bots.stage', error)
      }
      const answer = isObject(reply) ? reply : {}
      if (typeof answer.stage !== 'string' || !STAGE_ID.test(answer.stage) || answer.received !== offset + bytes.length)
        throw new Error('The computer sent an unexpected answer to bots.stage.')
      stage = answer.stage
      offset += bytes.length
      onSent?.(offset)
    }
    if (stage === undefined) throw new Error(`${name} is empty.`)
    return stage
  }

  async noteHeard(botId: string, parts: readonly HeardPart[]): Promise<void> {
    const version = (await this.botVersions())['bots.chat.heard']
    if (typeof version === 'number' && version >= 1) await this.call('bots.chat.heard', { botId, parts }, false)
  }

  /**
   * `bots.chat.prepare`, only where `net.info.bots` names it. It changes nothing, so it goes without a key, and its
   * refusal comes back as the computer's own (`forbidden`, `stream_unknown`), not in words for the chat. With `current`
   * false by the time `net.info` is in, nothing is sent.
   */
  async prepare(botId: string, current?: () => boolean): Promise<void> {
    const versions = await this.botVersions().catch(() => ({}) as Record<string, unknown>)
    if (versions['bots.chat.prepare'] === undefined) return
    // Checked right before the call, with nothing awaited in between.
    if (current && !current()) return
    await this.rpc('bots.chat.prepare', { botId })
  }

  onVoiceAsk(botId: string, listener: (ask: VoiceAsk) => void): () => void {
    return this.views?.hear({ kind: 'bot', botId }, voiceAsksTo(listener)) ?? (() => undefined)
  }

  async voiceAnswer(botId: string, askId: string, values: VoiceValues): Promise<void> {
    await this.call('bots.chat.voiceAnswer', { botId, askId, values }, false)
  }

  async stop(botId: string, activationId?: string): Promise<void> {
    await this.call('bots.chat.stop', { botId, ...(activationId ? { activationId } : {}) }, true)
  }

  async retry(botId: string): Promise<void> {
    await this.call('bots.chat.retry', { botId }, true)
  }

  async stopWork(botId: string, workId: string): Promise<void> {
    await this.call('bots.work.stop', { botId, workId }, true)
  }

  async markRead(botId: string, seq: number): Promise<void> {
    await this.call('bots.chat.markRead', { botId, seq }, true)
  }

  async bringUp(botId: string, messageId?: string): Promise<BotChatMessage | undefined> {
    const value = await this.call('bots.chat.bringUp', { botId, ...(messageId ? { messageId } : {}) }, false)
    return isObject(value) ? parseBotMessage(value.message) : undefined
  }

  async answer(botId: string, askId: string, answer: BotAskAnswer): Promise<BotChatMessage> {
    const value = await this.call('bots.asks.answer', { botId, askId, answer }, true)
    const message = isObject(value) ? parseBotMessage(value.message) : undefined
    if (!message) throw new Error('The computer sent an unexpected answer to bots.asks.answer.')
    return message
  }

  async answerAction(
    botId: string,
    actionId: string,
    digest: string,
    answer: 'send' | 'not_now',
    names: { botName?: string; serverName?: string } = {},
  ): Promise<BotActionRefusal | null> {
    try {
      const value = await this.rpc('bots.actions.answer', { botId, actionId, digest, answer }, { idem: crypto.randomUUID() })
      refusalOf(value)
      return null
    } catch (error) {
      const refused = botActionRefusal(error, names)
      if (refused) return refused
      throw plainBotError('bots.actions.answer', error)
    }
  }

  // ---- What only a person answers (issue #81). A phone carries only its person, so its call to a person-only row is
  // marked as a computer's router marks a window's (`BOT_PERSON`); no other call carries the mark.

  async folders(path?: string): Promise<FolderList> {
    try {
      return await browseFolders({ rpc: (method, params, options) => this.rpc(method, params as Record<string, unknown>, options) }, path)
    } catch (error) {
      throw new Error(folderBrowseText(error))
    }
  }

  async exportMemory(botId: string, dir: string, askId?: string): Promise<boolean> {
    // From version 2 the computer takes the ask with the export: it claims the open ask before it writes (a Not now
    // meanwhile is refused), allows it once the files are there, and gives a retry the same files without writing them
    // again. An older one only writes: its ask is answered with a second call.
    // Only a computer that answers says which it is: one that can't be asked now gets nothing, so a Not now given on it
    // meanwhile is never written past.
    let claims = false
    if (askId !== undefined) {
      const versions = await this.botVersions().catch(() => undefined)
      if (!versions) throw new Error('Couldn’t reach the computer to save the memory. Try again.')
      const version = versions['bots.memory.export']
      claims = typeof version === 'number' && version >= 2
    }
    await this.call('bots.memory.export', { botId, dir, ...(claims ? { askId } : {}) }, true)
    return claims
  }

  async answerFileAsk(botId: string, askId: string, folder: string, scope: BotFileAskScope, access: BotFileAccessLevel): Promise<string | undefined> {
    // Read at the moment of the answer, so a change made elsewhere since the card was drawn is not undone; a change that
    // lands between the read and the answer is read once more (desktop botFileAccessStore.answer).
    for (let attempt = 0; ; attempt += 1) {
      try {
        const now = await this.rpc('bots.fileAccess.get', { botId })
        refusalOf(now)
        const revision = isObject(now) && isObject(now.setting) ? now.setting.revision : undefined
        if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new Error('The computer sent an unexpected answer to bots.fileAccess.get.')
        const value = await this.rpc('bots.fileAccess.set', { botId, ...BOT_PERSON, change: { add: { path: folder, scope, access } }, expectedRevision: revision, askId }, { idem: crypto.randomUUID() })
        refusalOf(value)
        return undefined
      } catch (error) {
        const code = (error as { code?: unknown } | undefined)?.code
        const reason = code === 'conflict' ? (error as { reason?: unknown }).reason : undefined
        // Answered already (on another device): its card settles on its own.
        if (reason === 'ask_answered') return undefined
        if (reason === 'stale') {
          if (attempt === 0) continue
          return BOT_FILE_ACCESS_STALE
        }
        const plain = typeof code === 'string' ? plainBotError('bots.fileAccess.set', error) : error
        return plain instanceof Error ? plain.message : 'The folder couldn’t be allowed.'
      }
    }
  }

  async answerServerAsk(botId: string, askId: string, port: number, to: 'browser' | number): Promise<{ opened?: BotOpenedServer; refused?: string }> {
    try {
      // A card's answer reads the setting as it is there now: another device may have changed it since the chat opened.
      const revision = sandboxRevision(await this.call('bots.sandbox.get', { botId }, false))
      const value = await this.rpc('bots.sandbox.forward', { botId, ...BOT_PERSON, change: { open: { port, to } }, expectedRevision: revision, askId }, { idem: crypto.randomUUID() })
      refusalOf(value)
      const opened = isObject(value) ? openedServer(value.opened) : undefined
      return opened ? { opened } : {}
    } catch (error) {
      if (to !== 'browser' && (error as { reason?: unknown } | undefined)?.reason === 'port_in_use') return { refused: `Port ${to} is in use on its computer. Choose another.` }
      const plain = plainBotError('bots.sandbox.forward', error)
      return { refused: plain instanceof Error ? plain.message : 'The server couldn’t be opened.' }
    }
  }

  async answerLaunch(botId: string, launch: BotKeptLaunch, answer: BotLaunchAnswer): Promise<BotSandboxView> {
    return this.sandboxView('bots.sandbox.launch', await this.call('bots.sandbox.launch', { botId, launchId: launch.id, answer, expectedRevision: launch.revision, ...BOT_PERSON }, true))
  }

  async answerChainHold(botId: string, holdId: string, answer: 'continue' | 'stop'): Promise<void> {
    await this.call('bots.chainHold.answer', { botId, holdId, answer, ...BOT_PERSON }, true)
  }

  // ---- About → Settings: the bot's system instructions, command sandbox and file access (issue #81). Reads and changes
  // need Full control; the rows only a person changes carry the person's mark, the reads of sandbox and files don't.

  async systemInstructions(botId: string): Promise<BotSystemInstructions> {
    const value = parseSystemInstructions(await this.call('bots.systemInstructions.get', { botId, ...BOT_PERSON }, false))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.systemInstructions.get.')
    return value
  }

  async setSystemInstructions(botId: string, text: string | null, expectedRevision?: string): Promise<BotSystemInstructions> {
    // Sent whenever the read gave a revision: only a computer that takes it back gives one (mousse-agent/mousse#2974).
    // One that gave none gets none, as it would refuse a key it doesn't know.
    const params = { botId, text, ...BOT_PERSON, ...(expectedRevision !== undefined ? { expectedRevision } : {}) }
    const value = parseSystemInstructions(await this.call('bots.systemInstructions.set', params, true))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.systemInstructions.set.')
    return value
  }

  private sandboxView(method: string, value: unknown): BotSandboxView {
    const view = parseSandboxView(value)
    if (!view) throw new Error(`The computer sent an unexpected answer to ${method}.`)
    return view
  }

  async sandbox(botId: string, recheck = false): Promise<BotSandboxView> {
    return this.sandboxView('bots.sandbox.get', await this.call('bots.sandbox.get', { botId, ...(recheck ? { recheck: true } : {}) }, false))
  }

  async setSandbox(botId: string, change: BotSandboxChange, expectedRevision?: number): Promise<BotSandboxView> {
    // Only the keys the computer takes, one change at a time as the settings make them.
    const params = {
      botId,
      ...BOT_PERSON,
      ...(change.sandbox ? { sandbox: change.sandbox } : {}),
      ...(change.network ? { network: { kind: change.network.kind } } : {}),
      ...(change.servers ? { servers: change.servers } : {}),
      ...(change.removeAllowance ? { removeAllowance: change.removeAllowance } : {}),
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    }
    return this.sandboxView('bots.sandbox.set', await this.call('bots.sandbox.set', params, true))
  }

  async installSandbox(botId: string, entry?: string): Promise<{ command?: string }> {
    const value = await this.call('bots.sandbox.install', { botId, ...BOT_PERSON, ...(entry !== undefined ? { entry } : {}) }, false)
    return isObject(value) && str(value.command) ? { command: value.command as string } : {}
  }

  async closeServer(botId: string, forwardId: string, expectedRevision: number): Promise<BotSandboxView> {
    return this.sandboxView('bots.sandbox.forward', await this.call('bots.sandbox.forward', { botId, ...BOT_PERSON, change: { close: forwardId }, expectedRevision }, true))
  }

  async fileAccess(botId: string): Promise<BotFileAccessView> {
    const view = parseFileAccessView(await this.call('bots.fileAccess.get', { botId }, false))
    if (!view) throw new Error('The computer sent an unexpected answer to bots.fileAccess.get.')
    return view
  }

  async setFileAccess(botId: string, change: BotFileAccessChange, expectedRevision: number): Promise<BotFileAccessView> {
    const view = parseFileAccessView(await this.call('bots.fileAccess.set', { botId, ...BOT_PERSON, change, expectedRevision }, true))
    if (!view) throw new Error('The computer sent an unexpected answer to bots.fileAccess.set.')
    return view
  }

  async answerQuestion(
    botId: string,
    questionId: string,
    answer: BotQuestionAnswer,
    clientRequestId: string = crypto.randomUUID(),
  ): Promise<{ message: BotChatMessage; question?: BotChatMessage }> {
    const value = await this.call('bots.questions.answer', { botId, questionId, ...answer, clientRequestId }, true)
    const message = isObject(value) ? parseBotMessage(value.message) : undefined
    if (!message) throw new Error('The computer sent an unexpected answer to bots.questions.answer.')
    const question = isObject(value) && value.question ? parseBotMessage(value.question) : undefined
    return { message, ...(question ? { question } : {}) }
  }

  async snoozeReminder(botId: string, messageId: string, choice: BotSnoozeChoice): Promise<BotChatMessage> {
    const value = await this.call('bots.reminders.snooze', { botId, messageId, choice }, true)
    const message = parseBotMessage(value)
    if (!message) throw new Error('The computer sent an unexpected answer to bots.reminders.snooze.')
    return message
  }

  async get(botId: string): Promise<BotDetail> {
    const value = parseDetail(await this.call('bots.get', { botId }, false))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.get.')
    return value
  }

  private async summary(method: string, params: Record<string, unknown>): Promise<ListBot> {
    const value = await this.call(method, params, true)
    const bot = isObject(value) ? parseBot(value.bot) : undefined
    if (!bot) throw new Error(`The computer sent an unexpected answer to ${method}.`)
    return bot
  }

  pause(botId: string): Promise<ListBot> {
    return this.summary('bots.personal.pause', { botId })
  }

  resume(botId: string): Promise<ListBot> {
    return this.summary('bots.personal.resume', { botId })
  }

  async create(input: NewBotInput): Promise<ListBot> {
    const description = input.description.trim()
    if (!description) throw new Error('Say what the bot should do.')
    // Models only to a computer whose `bots.create` takes them from a phone (3), the sandbox from 4: an
    // older one refuses a key it does not know.
    const version = input.slots || input.sandbox ? await this.botVersion('bots.create') : 0
    const params: Record<string, unknown> = { look: input.look, description, ...(input.name?.trim() ? { name: input.name.trim() } : {}), clientRequestId: crypto.randomUUID() }
    if (input.slots && version >= 3) params.slots = rowParams(input.slots)
    if (input.sandbox && version >= 4) params.sandbox = input.sandbox
    return this.summary('bots.create', params)
  }

  async newBotHost(): Promise<NewBotHost> {
    // A computer that can't be asked throws: whether it makes bots is not known then.
    const versions = await this.botVersions()
    return typeof versions['bots.create'] === 'number' ? 'ready' : 'older'
  }

  async newBotChoices(): Promise<NewBotChoices | undefined> {
    const versions = await this.botVersions()
    if (typeof versions['bots.model.choices'] !== 'number') return undefined
    const choices = parseNewBotChoices(await this.call('bots.model.choices', {}, false), await this.botVersion('bots.create'))
    if (!choices) throw new Error('The computer sent an unexpected answer to bots.model.choices.')
    return choices
  }

  update(botId: string, change: { name?: string; look?: BotLook }): Promise<ListBot> {
    const params: Record<string, unknown> = { botId }
    if (change.name !== undefined) {
      const trimmed = change.name.trim()
      if (!trimmed) return Promise.reject(new Error('Write a name first.'))
      params.name = trimmed
    }
    if (change.look !== undefined) params.look = change.look
    return this.summary('bots.update', params)
  }

  async cancelReminder(botId: string, reminderId: string): Promise<BotDetail> {
    const value = parseDetail(await this.call('bots.reminders.cancel', { botId, reminderId }, true))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.reminders.cancel.')
    return value
  }

  async restoreReminder(botId: string, reminderId: string): Promise<BotDetail> {
    const value = parseDetail(await this.call('bots.reminders.restore', { botId, reminderId }, true))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.reminders.restore.')
    return value
  }

  async memory(botId: string): Promise<BotMemoryItem[]> {
    const value = parseMemory(await this.call('bots.memory.list', { botId }, false))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.memory.list.')
    return value
  }

  async forgetMemory(botId: string, id: string): Promise<void> {
    await this.call('bots.memory.forget', { botId, id }, true)
  }

  async editMemory(botId: string, id: string, text: string): Promise<BotMemoryItem | undefined> {
    const content = text.trim()
    if (!content) throw new Error('Write something first.')
    const value = await this.call('bots.memory.edit', { botId, id, text: content }, true)
    return isObject(value) ? parseMemoryEntry(value.entry) : undefined
  }

  attachment(botId: string, messageId: string, index: number, onProgress?: (received: number, size: number) => void, options: BotReadOptions = {}): Promise<BotAttachmentImage> {
    return this.readAttachment(botId, messageId, index, undefined, onProgress, options)
  }

  async attachmentPicture(botId: string, messageId: string, index: number, width: number): Promise<BotAttachmentImage> {
    // Only from an answer already in: a picture is never held up for the check, and is read whole until it is in.
    const known = this.versionsKnown?.['bots.chat.attachment']
    if (!this.versionsKnown) void this.botVersions().catch(() => undefined)
    if (typeof known !== 'number' || known < BOT_ATTACHMENT_WIDTH_VERSION) return this.readAttachment(botId, messageId, index)
    return this.readAttachment(botId, messageId, index, Math.round(Math.min(Math.max(width, BOT_FILE_MIN_WIDTH), BOT_FILE_MAX_WIDTH)))
  }

  /**
   * An attached picture, in parts; with `width`, drawn that wide when the computer draws it smaller (its parts say
   * `thumb`). `onProgress` hears the bytes read so far; `options.first` asks for its parts ahead of other reads.
   */
  private async readAttachment(botId: string, messageId: string, index: number, width?: number, onProgress?: (received: number, size: number) => void, options: BotReadOptions = {}): Promise<BotAttachmentImage> {
    // Read in parts that each fit one reply: the first names the size and the part length, the rest are asked for
    // several at once.
    const broken = () => new Error('This file can’t be shown here.')
    const wide = width === undefined ? {} : { width }
    const part = (offset: number) => this.call('bots.chat.attachment', { botId, messageId, index, ...wide, ...(offset ? { offset } : {}) }, false)
    const raw = await this.pages.run(() => part(0), options.first)
    const first = parseAttachmentPart(raw)
    if (!first || first.offset !== 0) throw broken()
    // A picture already that small comes as the file itself: only a part that says `thumb` is a drawing.
    const drawn = width !== undefined && isObject(raw) && isObject(raw.thumb)
    const { size: total, mime } = first
    const step = first.bytes.length
    if (!step && total) throw broken()
    // As many parts as the computer's part length allows, at most: one that sends tiny parts is not read on.
    if (step && Math.ceil(total / step) > 64) throw broken()
    const bytes = new Uint8Array(total)
    bytes.set(first.bytes, 0)
    onProgress?.(first.bytes.length, total)
    await readInOrder(
      restOffsets(step, total),
      part,
      (raw, offset) => {
        const next = parseAttachmentPart(raw)
        if (!next || next.offset !== offset || next.size !== total || next.mime !== mime || next.bytes.length !== Math.min(step, total - offset)) throw broken()
        bytes.set(next.bytes, offset)
        onProgress?.(offset + next.bytes.length, total)
      },
      { atOnce: BOT_PAGES_AT_ONCE, gate: this.pages, ...(options.first ? { first: true } : {}) },
    )
    return { mimeType: mime, bytes, ...(drawn ? { drawn: true as const } : {}) }
  }

  /**
   * A file's first page (`bots.chat.file` at offset 0). What a file is (`fileInfo`) and a read of it both start there:
   * one read soon after the other (a preview that learned the file's size, then reads it) takes the page already
   * asked for instead of waiting a round trip for it again. A failed ask is never kept.
   */
  private firstPage(botId: string, path: string): Promise<unknown> {
    const now = Date.now()
    for (const [key, kept] of this.firstPages) if (kept.until <= now) this.firstPages.delete(key)
    const key = `${botId}\n${path}`
    const kept = this.firstPages.get(key)
    if (kept) return kept.page
    const page = this.call('bots.chat.file', { botId, path }, false)
    const entry = { page, until: Infinity }
    this.firstPages.set(key, entry)
    page.then(
      () => { entry.until = Date.now() + BOT_FIRST_PAGE_REUSE_MS },
      () => { if (this.firstPages.get(key) === entry) this.firstPages.delete(key) },
    )
    return page
  }

  async file(botId: string, path: string, types?: ReadonlySet<string>, onProgress?: (received: number, size: number) => void, limit = MAX_BOT_READ_BYTES, options: BotReadOptions = {}): Promise<BotFile> {
    if (!isBotFileRef(path)) throw new Error('This file isn’t in the bot’s files folder. Open it on the computer.')
    const cap = Math.min(limit, MAX_BOT_READ_BYTES)
    const tooLarge = `This file is larger than ${Math.round(cap / 1024 / 1024)} MB. Open it on the computer.`
    const cantShow = 'This file can’t be shown here.'
    // Read for the person, from a computer that hands it over in one stream: one read instead of a call per page.
    if (options.first && this.readBotFile) {
      await this.botVersions().catch(() => undefined)
      if (this.streamsFiles) {
        try {
          const read = await this.readBotFile(botId, path, cap, {
            ...(options.signal ? { signal: options.signal } : {}),
            ...(onProgress ? { onProgress } : {}),
            ...(types ? { accept: (mime: string) => !!mime && types.has(mime) } : {}),
          })
          return { mime: read.mime || 'application/octet-stream', bytes: read.bytes }
        } catch (error) {
          if (options.signal?.aborted) throw error
          if ((error as { code?: unknown } | undefined)?.code === 'too_large') throw new Error(tooLarge)
          if (error instanceof Error && error.message === cantShow) throw error
          // Busy with two reads, refused, or dropped: read in pages as before.
        }
      }
    }
    const read = await readPages(
      (offset) => (offset ? this.call('bots.chat.file', { botId, path, offset }, false) : this.firstPage(botId, path)),
      cap,
      tooLarge,
      'This file couldn’t be read. Try again.',
      types ? (mime) => (mime && types.has(mime) ? undefined : cantShow) : undefined,
      onProgress,
      { gate: this.pages, ...(options.first ? { first: true } : {}) },
    )
    return { mime: read.mime ?? 'application/octet-stream', bytes: read.bytes }
  }

  async filePicture(botId: string, path: string, width: number): Promise<BotFile> {
    if ((await this.botVersion('bots.chat.file')) < BOT_FILE_PICTURES_VERSION) return this.file(botId, path, IMAGE_TYPES)
    if (!isBotFileRef(path)) throw new Error('This file isn’t in the bot’s files folder. Open it on the computer.')
    return this.drawnPicture('bots.chat.file', { botId, path }, MAX_BOT_READ_BYTES, { width })
  }

  async webPicture(botId: string, messageId: string, src: string, options: BotWebPictureOptions = {}): Promise<BotFile> {
    const address = webImageAddress(src)
    if (!address || address.length > MAX_WEB_PICTURE_ADDRESS) throw new Error('This picture can’t be shown here.')
    // A versions read that failed says nothing of this computer: it throws, so the picture is asked for again. One from
    // before `net.info` refuses it.
    let refused = false
    const asked = async () => (await this.botVersions().catch((error: unknown): Record<string, unknown> => {
      if (!(error instanceof NetError && error.code === 'forbidden')) throw error
      refused = true
      return {}
    }))['bots.chat.webPicture']
    let version = await asked()
    // It may have been updated since it was asked. Every picture that waits takes the newer answer, whichever asked for it.
    if (version === undefined && !refused) {
      if (Date.now() - this.infoAt > WEB_PICTURES_AGAIN_MS) this.info = undefined
      version = await asked()
    }
    if (!(typeof version === 'number' && version >= 1)) throw new BotsUnsupportedError()
    return this.drawnPicture('bots.chat.webPicture', { botId, messageId, src: address }, MAX_WEB_PICTURE_BYTES, { ...options, width: version >= BOT_FILE_PICTURES_VERSION ? options.width : undefined })
  }

  /** A picture read page by page with `method`, drawn about `width` device pixels wide when given. */
  private async drawnPicture(method: string, params: Record<string, unknown>, limit: number, { width, onProgress, first }: BotWebPictureOptions): Promise<BotFile> {
    const wide = width === undefined ? {} : { width: Math.round(Math.min(Math.max(width, BOT_FILE_MIN_WIDTH), BOT_FILE_MAX_WIDTH)) }
    // A picture already that small comes as the file itself: only a page that says `thumb` is a drawing.
    let drawn = false
    const read = await readPages(
      async (offset) => {
        const page = await this.call(method, { ...params, ...wide, ...(offset ? { offset } : {}) }, false)
        if (!offset && isObject(page) && isObject(page.thumb)) drawn = true
        return page
      },
      limit,
      `This file is larger than ${Math.round(limit / 1024 / 1024)} MB. Open it on the computer.`,
      'This file couldn’t be read. Try again.',
      (mime) => (mime && IMAGE_TYPES.has(mime) ? undefined : 'This file can’t be shown here.'),
      onProgress,
      { gate: this.pages, ...(first ? { first } : {}) },
    )
    return { mime: read.mime ?? 'application/octet-stream', bytes: read.bytes, ...(drawn ? { drawn: true as const } : {}) }
  }

  async fileInfo(botId: string, path: string): Promise<BotFileInfo> {
    if (!isBotFileRef(path)) throw new Error('This file isn’t in the bot’s files folder. Open it on the computer.')
    let raw: unknown
    try {
      raw = await this.firstPage(botId, path)
    } catch (error) {
      if ((error as { code?: unknown } | undefined)?.code === 'too_large') return { mime: 'application/octet-stream', tooLarge: true }
      throw error
    }
    // Only the size and type are wanted: a file over any limit still names them on its first page.
    const page = isObject(raw) && typeof raw.size === 'number' && Number.isSafeInteger(raw.size) && raw.size >= 0 ? raw : undefined
    if (!page) throw new Error('This file couldn’t be read. Try again.')
    const start = asFileStart(page.start)
    return {
      size: page.size as number,
      mime: str(page.mime)?.slice(0, 128) ?? 'application/octet-stream',
      ...(typeof page.dataB64 === 'string' ? { head: pageHash(page.dataB64) } : {}),
      ...(start ? { start } : {}),
    }
  }

  async filePieces(botId: string, path: string, sink: (piece: HandedFilePiece) => Promise<void> | void, signal?: AbortSignal): Promise<{ size: number; mimeType: string }> {
    if (!isBotFileRef(path)) throw new Error('This file isn’t in the bot’s files folder. Open it on the computer.')
    const limit = (await this.botVersion('bots.chat.file')) >= BOT_LARGE_FILE_VERSION ? MAX_BOT_LARGE_READ_BYTES : MAX_BOT_READ_BYTES
    return streamPages(
      (offset) => (offset ? this.call('bots.chat.file', { botId, path, offset }, false) : this.firstPage(botId, path)).catch((error: unknown) => {
        throw (error as { code?: unknown } | undefined)?.code === 'too_large' ? new NetError('file_too_large', 'This file is too large to open here.') : error
      }),
      limit,
      `This file is larger than ${limit / 1024 / 1024} MB. Open it on the computer.`,
      'This file couldn’t be read. Try again.',
      sink,
      signal,
      { gate: this.pages },
    )
  }

  async appletSource(botId: string, messageId: string, applet: BotAppletRef): Promise<AppletSubmission> {
    const broken = 'This applet couldn’t be read on the phone. Open it on the computer.'
    const { bytes } = await readPages(
      async (offset) => {
        const page = await this.call('bots.applets.get', { botId, messageId, appletId: applet.appletId, revisionId: applet.revisionId, ...(offset ? { offset } : {}) }, false)
        if (!isObject(page) || page.appletId !== applet.appletId || page.revisionId !== applet.revisionId || page.sourceHash !== applet.sourceHash) throw new Error(broken)
        return page
      },
      APPLET_SOURCE_LIMIT,
      'This applet is too large to open on a phone.',
      broken,
      undefined,
      undefined,
      { gate: this.pages },
    )
    // The desktop names a source by the SHA-256 of its JSON, as these bytes are.
    if (hex(sha256(bytes)) !== applet.sourceHash.toLowerCase()) throw new Error(broken)
    try {
      return validateAppletSubmission(JSON.parse(new TextDecoder().decode(bytes)))
    } catch {
      throw new Error(broken)
    }
  }

  async appletState(botId: string, messageId: string, { appletId, revisionId }: AppletId): Promise<unknown> {
    const broken = 'What was done in this applet couldn’t be read.'
    let hash: unknown
    const { bytes } = await readPages(
      async (offset) => {
        const page = await this.call('bots.applets.state.get', { botId, messageId, appletId, revisionId, ...(offset ? { offset } : {}) }, false)
        // Saved again between two pages: they are not of one state.
        if (!isObject(page) || (offset && page.hash !== hash)) throw new Error(broken)
        hash = page.hash
        return page
      },
      APPLET_STATE_LIMIT + 16,
      broken,
      broken,
      undefined,
      undefined,
      { gate: this.pages },
    )
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return isObject(value) ? (value.state ?? null) : null
  }

  async saveAppletState(botId: string, messageId: string, { appletId, revisionId }: AppletId, state: unknown): Promise<void> {
    await this.call('bots.applets.state.save', { botId, messageId, appletId, revisionId, state }, true, appletSaveOptions())
  }

  async removeSchedule(botId: string, scheduleId: string): Promise<BotDetail> {
    const value = parseDetail(await this.call('bots.schedules.remove', { botId, scheduleId }, true))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.schedules.remove.')
    return value
  }

  async setSchedulePaused(botId: string, scheduleId: string, paused: boolean): Promise<BotDetail> {
    const value = parseDetail(await this.call('bots.schedules.setPaused', { botId, scheduleId, paused }, true))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.schedules.setPaused.')
    return value
  }

  async setPermission(botId: string, permissionId: string, enabled: boolean): Promise<BotDetail> {
    const value = parseDetail(await this.call('bots.permissions.set', { botId, permissionId, enabled }, true))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.permissions.set.')
    return value
  }

  async revokePermission(botId: string, permissionId: string): Promise<BotDetail> {
    const value = parseDetail(await this.call('bots.permissions.revoke', { botId, permissionId }, true))
    if (!value) throw new Error('The computer sent an unexpected answer to bots.permissions.revoke.')
    return value
  }

  setModelSlots(botId: string, slots: Partial<BotModelRows>): Promise<ListBot> {
    return this.summary('bots.model.setSlots', { botId, slots: rowParams(slots) })
  }

  async models(botId: string): Promise<BotModelsRead> {
    let value: unknown
    try {
      value = await this.rpc('bots.model.get', { botId })
      refusalOf(value)
    } catch (error) {
      throw plainBotError('bots.model.get', error)
    }
    const read = parseModels(value)
    if (!read) throw new Error('The computer sent an unexpected answer to bots.model.get.')
    return read
  }

  /** Throws `BotUsageRefusedError` when the computer refuses this phone the bot (bots off, not shared, gone). */
  async talkUsage(botId: string): Promise<BotTalkUsage | undefined> {
    const { model, release } = this.view(botId)
    try {
      return await model.usage()
    } finally {
      release()
    }
  }

  // `/secform` (botSecrets.ts): each call carries `window: 'person'`, and no error repeats a value that was sent.
  // `requestId` is the submission's: every send of it is that request (its id and idempotency key), so the computer
  // keeps it once, and a path lost before the answer never sends the values again by itself (`replay: false`): the
  // answer is asked for by id (`secretShareResult`). Only a refusal says nothing was kept; any other failure is
  // `SecretShareUncertainError`.
  async shareSecrets(botId: string, share: BotSecretShare, requestId: string = newSecretShareRequestId()): Promise<SecretShareView> {
    if (!secretShareFits(share, botId)) throw new Error(SECRET_SHARE_TOO_LARGE)
    let reply: unknown
    try {
      reply = await this.rpc('bots.secrets.share', secretShareParams(botId, share), { id: requestId, idem: requestId, replay: false })
    } catch (error) {
      throw secretShareFailure(error, share.fields.map((field) => field.value))
    }
    return secretShareReply(reply, share.fields.map((field) => field.value))
  }

  async offersSecretShare(): Promise<boolean | undefined> {
    try {
      return (await this.botVersions())['bots.secrets.share'] !== undefined
    } catch {
      return undefined
    }
  }

  /** The answer of an earlier `shareSecrets` by its request id, without sending its values again. */
  async secretShareResult(requestId: string): Promise<SecretShareView> {
    if (!this.results) throw new SecretShareUncertainError()
    let reply: unknown
    try {
      reply = await this.results(requestId, 'bots.secrets.share')
    } catch (error) {
      throw secretShareFailure(error, [])
    }
    return secretShareReply(reply, [])
  }

  async secretShares(botId: string): Promise<SecretShareView[]> {
    return secretSharesOf(await this.call('bots.secrets.list', { botId, ...BOT_PERSON }, false))
  }

  async revokeSecretShare(botId: string, shareId: string): Promise<SecretShareView> {
    return secretShareOf('bots.secrets.revoke', await this.call('bots.secrets.revoke', { botId, shareId, ...BOT_PERSON }, true))
  }
}

/** A failed `bots.secrets.share` (or the lookup of its answer): a refusal in plain words, else it may have been kept. */
function secretShareFailure(error: unknown, values: readonly string[]): unknown {
  const code = (error as { code?: unknown } | undefined)?.code
  if (typeof code === 'string' && CERTAIN_REFUSALS.has(code)) return withoutValues(plainBotError('bots.secrets.share', error), values)
  return new SecretShareUncertainError()
}

/** The share a `bots.secrets.share` answer holds; an answer that is not one may still mean it was kept. */
function secretShareReply(reply: unknown, values: readonly string[]): SecretShareView {
  try {
    refusalOf(reply)
  } catch (error) {
    throw withoutValues(error, values)
  }
  try {
    return secretShareOf('bots.secrets.share', reply)
  } catch {
    throw new SecretShareUncertainError()
  }
}

/** The computer refused this phone the bot's chat: bots off for it, the bot not shared with it, or gone. */
export class BotUsageRefusedError extends Error {
  constructor(readonly botId: string) {
    super('The computer no longer shares this bot with this phone.')
    this.name = 'BotUsageRefusedError'
  }
}
