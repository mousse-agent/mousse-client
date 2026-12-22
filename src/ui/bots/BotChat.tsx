// A bot's chat on the phone, after the desktop's BotChatView (mousse/src/renderer/components/bots):
// messenger-shaped transcript (botChatShape), inter-bot bubbles (#1543), typing dots (#1275),
// failed-turn Retry (#1630), held tool action cards (#1390/#1556/#1545), quick-reply asks/questions/
// reminders, structured cards, expandable steps, memory tag, slash commands (#1266), find in chat,
// pinned open ask/error, the background rail of its work above the composer (chips that open its page, where Stop is),
// and pill composer.
import { botPageNeeds } from '../components/needsYou'
import { noteSentTo } from '../share/shareShortcuts'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {
  botFileRefusal,
  BotGoneError,
  BotsNotSharedError,
  BotReactionUncertainError,
  isBotsUnsupported,
  MAX_BOT_FILES,
  openedServerUrl,
  type BotActionRefusal,
  type BotAskAnswer,
  type BotChatMessage,
  type BotChatPage,
  type BotChatQuote,
  type BotChip,
  type BotChipIcon,
  type BotDetail,
  type BotError,
  type BotSendOptions,
  type BotSnoozeChoice,
  type BotWatcherItem,
  type BotWorkItem,
  type ComputerBots,
  type ListBot,
} from '../../connection/bots'
import { savedChat, upsertMessages, type CachedBotChat } from '../../connection/botChatCache'
import { DEFAULT_SECFORM_EXPIRY, SecretShareUncertainError, newSecretShareRequestId, withoutValues, type SecretShareView } from '../../connection/botSecrets'
import { withoutSecret, type SecretAnswerSender } from '../../connection/secretRequests'
import { botKeyChat, keepPastedKey, type KeySaveResult } from '../lib/keyHint'
import { pastedSecretValue } from '../lib/secretShapes'
import type { ComposerCommand } from '../../connection/types'
import { isLinkDown, isUnreachable } from '../../connection/types'
import { SendingClock } from '../components/SendingClock'
import { failedOnItsWay, type Outbox, type OutboxItem } from '../../connection/outbox'
import type { ComputerSpeech } from '../../connection/speech'
import {
  AlertTriangle,
  ArrowDown,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Clock,
  Pause,
  Copy,
  FileText,
  Globe,
  Loader2,
  Pencil,
  Reply,
  Search,
  Shield,
  Sparkles,
  User,
  X,
  type IconComponent,
} from '../components/icons'
import { Button } from '../components/primitives'
import { Composer, type ComposerFiles, type ComposerKeyHint, type SendExtras } from '../components/Composer'
import { useVoiceChat, VoiceChatBar } from '../speech/VoiceChat'
import type { VoiceMessage } from '../speech/voiceMode'
import { replyLabel, ShowQuotedContext, WithSentQuotes } from '../components/SentQuotes'
import { leadingReply, quoteSource } from '../lib/composerQuotes'
import { findQuoted, ownWords, type QuoteRef } from '../lib/quoteMatch'
import { lightUp } from '../lib/lightUp'
import { QUOTE_SOURCE_ATTRIBUTE, SelectionActions } from '../components/SelectionReplyButton'
import { ReadAloudBar, ReadAloudButton, SpeechProvider } from '../speech/readAloud'
import { AppletCard } from '../timeline/AppletCard'
import { TimelineActionsContext, type TimelineActions } from '../timeline/context'
import { MessageSelectionBar, MessageSelectionContext, SelectMessageButton, SwipeReplyMark, useMessageRow, useMessageSelection, useSoleSelection, type SelectedMessage } from '../components/MessageSelection'
import { Markdown, MarkdownImageRenderer } from '../timeline/Markdown'
import { PersonMarkdown } from '../timeline/PersonText'
import { FOLD_OPEN_EVENT, FoldedText, PERSON_FOLD, REPLY_FOLD } from '../components/FoldedText'
import { BotActionCard } from './BotActionCard'
import { BotAskReplies } from './BotAskReplies'
import { BotChainHoldNotice } from './BotChainHoldNotice'
import { BotFileAskReplies } from './BotFileAskReplies'
import { BotServerAskReplies } from './BotServerAskReplies'
import { fileAskTitle } from './botAsks'
import { BotCards, galleryIndices } from './BotCards'
import { BotReactButton, BotReactionBadge, BotReactionPicker } from './BotReactions'
import { announcementText, nextAnnouncement, reactionJournal, type PendingPhase } from './reactionJournal'
import { forgetSentBotFiles, keepSentBotFiles } from './saveBotFile'
import { BotFilesComputer, BotImageFiles, BotImageMessage, BotLocalImages, BotOtherFiles, isImageAttachment, isLocalMediaFile, isMediaAttachment, keepSentBotImages, useBotImageRenderer, type UploadState } from './BotImages'
import { botWorkJobs } from './botWorkJobs'
import { SameFileLinks } from './BotFilePreviews'
import { earlierFiles, refreshBotFileInfo, shownFiles } from './botFiles'
import { BackgroundRail } from '../components/BackgroundRail'
import { BotQuestionReplies } from './BotQuestionReplies'
import { BotReminderReplies } from './BotReminderReplies'
import { replyTop } from '../lib/replyTop'
import { BotSteps } from './BotSteps'
import { BotTasksButton, openBotTaskCount } from './BotTasksSheet'
import { useBotChecklistHidden } from './botChecklistSetting'
import {
  botExchanges,
  chatRows,
  formatWorkedFor,
  liveResumeLine,
  namesLine,
  plainCards,
  withNotes,
  workedMs,
  type BotChatRow,
  type BotExchange,
  type BotWindowLine,
  type OwnerMarks,
} from './botChatShape'
import { botUsageLimitText, collapseBotLimits, isBotUsageLimit } from '../lib/usageLimit'
import { parseBotCommand, statusText } from './botCommands'
import { SecformCard, type SecformSent, type SecformSubmission } from './SecformCard'
import { SecretShareChip, useBotSecretShares } from './SecretShareChip'
import type { SecformField } from './secform'
import { botMessageFrom, type BotMessageFrom } from './botMessages'
import { botRetryOf } from './botRetry'
import { BotFace, type BotFaceState } from './face/BotFace'
import { LazyBotFace } from './face/LazyBotFace'
import { BOT_COLOUR_HEX, DEFAULT_BOT_LOOK, normalizeBotLook } from './look'
import { botFullTime, botGroupTime, botMessageLabel, placeMessages } from './messageGroups'
import { useMotionScale } from './motion'
import { botFindText, useBotChatFind } from './useBotChatFind'
import './bots.css'
import { Collapse } from '../components/Collapse'
import { dismissToast, showToast } from '../toast/toastStore'
import { useToastFloor } from '../toast/ToastHost'

/**
 * A bot chat's passing failure (a reaction, an answer, a Stop that didn't go through) is a toast. A message that did not
 * send stays above the composer: it needs the person to send it again.
 */
/** Waits before each quiet re-read of a bot chat the computer could not answer; after the last, the failure shows. */
const QUIET_READ_RETRIES_MS = [2_000, 5_000, 10_000]
const botFailure = (message: string) => { showToast({ key: 'bot-chat-error', tone: 'error', message }) }

export { nextRunText, reminderWhenText, reminderWhenLine } from './BotAboutSections'
export { workElapsed } from './BotPresenceSheet'

const CHIP_ICONS: Record<BotChipIcon, IconComponent> = {
  search: Search,
  web: Globe,
  read: FileText,
  edit: Pencil,
  schedule: Clock,
  memory: Brain,
  ask: Shield,
  think: Sparkles,
  name: User,
  warning: AlertTriangle,
}

/** Messages per page, as the desktop reads them. A computer may send fewer so a page fits one reply. */
export const BOT_CHAT_PAGE = 50

const BOT_COMPOSER_COMMANDS: ComposerCommand[] = [
  { name: 'stop', description: 'Stop all running work' },
  { name: 'status', description: 'Show work, threads and schedules' },
  { name: 'pause', description: 'Turn off schedules and wake-ups' },
  { name: 'resume', description: 'Turn them back on' },
  { name: 'memory', description: 'Open saved memory' },
  { name: 'secform', description: 'Share secrets securely', argsHint: '[n]' },
]

/** A computer from before `/secform` for bots on other devices. */
const SHARE_UPDATE = 'Update Mousse on the computer to share secrets from this phone.'

/** A message's time: the time today, "Yesterday", or the date. */
export function botMessageTime(at: string, now = new Date()): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

/** The face's pose for a bot's state. */
export function botFaceState(bot: ListBot): BotFaceState {
  return bot.state
}

/** A message as a reply quote: who wrote it and its first line. */
export function quoteOf(message: BotChatMessage): BotChatQuote {
  const shown = message.plainFrom === undefined ? message.text : message.text.slice(0, message.plainFrom).trimEnd()
  // A reply of yours is quoted by its own words, not the quote it opens with.
  const own = message.author === 'owner' ? ownWords(shown).trim() || shown : shown
  const line = (own || message.error?.text || plainCards(message.cards) || message.attachments?.map((file) => file.name).join(', ') || '').trim().split('\n').find((part) => part.trim())?.trim() ?? ''
  return { id: message.id, author: message.author, text: line.length > 160 ? `${line.slice(0, 159)}…` : line }
}

/** Something waiting on the owner, pinned above the composer: the message it is on (absent when not loaded) and its line. */
export interface BotPinned { kind: 'ask' | 'error' | 'limit'; id?: string; text: string }

/**
 * What stays pinned above the composer while the owner scrolls: the newest open ask, and the bot's current error.
 * Each points at its full message: the ask's own, and the newest message with that error (or any error).
 */
export function pinnedOf(messages: readonly BotChatMessage[], bot: Pick<ListBot, 'name' | 'error'> & Partial<Pick<ListBot, 'state'>>): BotPinned[] {
  const pinned: BotPinned[] = []
  const ask = messages.filter((message) => message.ask?.status === 'open').at(-1)
  if (ask) pinned.push({ kind: 'ask', id: ask.id, text: `${bot.name} wants to ${ask.ask!.title}` })
  if (bot.error && !(bot.state === 'paused' && bot.error.action?.kind === 'resume')) {
    const errors = messages.filter((message) => message.error)
    const current = errors.filter((message) => message.error!.text === bot.error!.text).at(-1)
    if (isBotUsageLimit(bot.error)) {
      // A usage limit is a wait, not a failure: once the row for this very limit is in the chat, its calm line there says
      // until when. Until that row has loaded (the bot's state and its pages come apart; an older limit's row is not
      // it), the same calm line is pinned instead, never the provider's raw words.
      if (!current) pinned.push({ kind: 'limit', text: botUsageLimitText(bot.error) })
    } else {
      const shown = current ?? errors.at(-1)
      pinned.push({ kind: 'error', ...(shown ? { id: shown.id } : {}), text: bot.error.text })
    }
  }
  return pinned
}

export { upsertMessages }

export function BotChipView({ chip }: { chip: BotChip }) {
  const Icon = chip.live ? Loader2 : CHIP_ICONS[chip.icon] ?? Sparkles
  return (
    <span className={`bot-chip${chip.live ? ' is-live' : ''}`}>
      <Icon size={13} aria-hidden />
      <span>{chip.text}{chip.highlight && <> <b>{chip.highlight}</b></>}</span>
    </span>
  )
}

const messageElement = (id: string) => {
  const element = document.querySelector(`.bot-chat [data-message-id="${CSS.escape(id)}"]`)
  return element instanceof HTMLElement ? element : null
}
const nextFrame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })
/** A search for a quoted message shorter than this shows nothing. */
const QUOTE_FINDING_HINT_MS = 300

const quoteOwner = (quote: BotChatQuote, botName: string) => (quote.author === 'owner' ? 'your message' : `${botName}'s message`)
const quoteLine = (quote: BotChatQuote) => (quote.gone ? 'This message was removed.' : quote.text || 'Files')

function QuoteLine({ quote, botName }: { quote: BotChatQuote; botName: string }) {
  return (
    <>
      <Reply size={14} className="bot-quote-mark" aria-hidden />
      {quote.author === 'bot' && <strong>{botName}</strong>}
      <span>{quoteLine(quote)}</span>
    </>
  )
}

/**
 * What a message replies to, one line above it: the message the reply carried (`replyTo`), or the quote its text opens
 * with (`words`, from another app or an older phone), or both: then the quoted words, shown from that message. Tapping
 * it shows the message it came from.
 */
function ReplyQuote({ quote, words, from, botName, onShow }: { quote?: BotChatQuote; words?: string; from: string; botName: string; onShow(quote: QuoteRef): void }) {
  const text = words?.replace(/\s+/g, ' ').trim()
  if (!quote) {
    return (
      <button type="button" className="bot-quote bot-reply-quote" onClick={() => onShow({ text: words!, from, ...(quoteSource(words!) ? { id: quoteSource(words!)! } : {}) })} aria-label={replyLabel(text!)}>
        <Reply size={14} className="bot-quote-mark" aria-hidden />
        <span>{text}</span>
      </button>
    )
  }
  const shown = text ? { ...quote, text } : quote
  return (
    <button type="button" className="bot-quote bot-reply-quote" data-author={quote.author} disabled={quote.gone} onClick={() => onShow({ id: quote.id, text: words ?? quote.text, from })} aria-label={`Replying to ${quoteOwner(shown, botName)}: ${quoteLine(shown)}`}>
      <QuoteLine quote={shown} botName={botName} />
    </button>
  )
}

/** A bot chat message's words a quote is looked for in: a person's without the quotes they replied with. */
const quotableWords = (message: BotChatMessage) => (message.author === 'owner' ? ownWords(message.text) : botFindText(message))

export function ErrorLine({ error, settled, onResume, onRetry }: { error: BotError; settled?: boolean; onResume(): void; onRetry?: () => void }) {
  // Sign in, provider set-up and pick_model happen on the computer; Resume and Retry work from here.
  const action = !settled && error.action && (error.action.kind === 'resume' || error.action.kind === 'retry') ? error.action : undefined
  const computerOnly = !settled && error.action && !action
  // A usage limit is a wait the computer sees through, not a failure: a calm line, never red.
  const limit = isBotUsageLimit(error)
  return (
    <div className={`bot-error${settled ? ' is-settled' : ''}${limit ? ' is-limit' : ''}`} role="status" data-testid={limit ? 'bot-usage-limit' : undefined}>
      {limit ? <Pause size={15} aria-hidden /> : <CircleAlert size={15} aria-hidden />}
      <span>{limit ? botUsageLimitText(error) : error.text}{computerOnly ? ` ${error.action!.label} on the computer.` : ''}</span>
      {action && <button type="button" onClick={onResume}>{action.label}</button>}
      {onRetry && !settled && <button type="button" onClick={onRetry}>Retry</button>}
    </div>
  )
}

function CopyTextButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }).catch(() => undefined)
  }
  return (
    <button type="button" className="bot-reply-button" aria-label={copied ? 'Copied' : label} onClick={copy}>
      {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
    </button>
  )
}

function ReplyButton({ onReply }: { onReply(): void }) {
  return <button type="button" className="bot-reply-button" aria-label="Reply" onClick={onReply}><Reply size={15} aria-hidden /></button>
}

/**
 * The bot's typing bubble, as the desktop draws it: a bot bubble with three dots that rise in turn and, beside them on
 * one line, what the bot says it is doing now (cut with an ellipsis), or "Working…" while it says nothing. It joins the
 * group of the bot's message right above it. Waiting for the internet, it says so instead, still.
 */
function TypingBubble({ bot, offline, status, starts }: { bot: ListBot; offline: boolean; status?: string; starts: boolean }) {
  const still = useMotionScale() === 0
  const words = status || 'Working…'
  return (
    <article className={`bot-msg bot-msg--bot bot-turn bot-typing-msg${starts ? ' is-group-start' : ''}`} aria-label={offline ? `${bot.name} waiting for internet` : `${bot.name}: ${words}`}>
      <div className="bot-msg__body">
        <div className="bot-typing-bubble" role="status">
          {offline ? (
            <span className="bot-typing-status">Waiting for internet</span>
          ) : (
            <span className={`bot-typing-row${still ? ' is-still' : ''}`}>
              <span className="bot-typing-dots" aria-hidden><i /><i /><i /></span>
              <span className="bot-typing-status" title={words}>{words}</span>
            </span>
          )}
        </div>
      </div>
    </article>
  )
}

/**
 * What the bot said its turn is doing, held calm: within one turn a moment with nothing to say keeps its last words,
 * so the bubble never drops back to "Working…" between two steps. A new turn starts afresh.
 */
function useTurnStatus(turn: string | undefined, listed: string | undefined, paged: string | undefined): string | undefined {
  const held = useRef<{ turn?: string; text?: string; listed?: string; paged?: string }>({})
  if (held.current.turn !== turn) held.current = { turn }
  // Each source's words count when they change: a page read before newer words from the lists never brings back its own.
  if (listed && listed !== held.current.listed) held.current.text = listed
  if (paged && paged !== held.current.paged) held.current.text = paged
  held.current.listed = listed
  held.current.paged = paged
  return turn ? held.current.text : undefined
}

/** Whether the app is on screen: false while it is in the background (the page hidden). */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  useEffect(() => {
    const changed = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }, [])
  return visible
}

/** While the lists are not current, how often a running turn's chat is read again, so its end and reply show. */
export const TURN_RECHECK_MS = 3_000

function senderOf(message: BotChatMessage): string {
  const from = message.author === 'bot' ? botMessageFrom(message) : undefined
  return from ? `bot:${from.botId ?? from.name}` : message.author
}

/** A bot reply's read aloud key, the same from its tools and from the selection bar. */
export const botSpeechKey = (messageId: string): string => `bot:${messageId}`

/**
 * The words a bot reply's Read aloud speaks, from its tools and the selection bar alike: another bot's message itself,
 * else the text without the plain fallback of the cards, question or applets drawn below it.
 */
export function botSpeechText(message: BotChatMessage): string {
  const from = message.author === 'bot' ? botMessageFrom(message) : undefined
  if (from) return from.message
  const drawn = !!message.question || !!message.cards?.length || !!message.applets?.length
  return drawn && message.plainFrom !== undefined ? message.text.slice(0, message.plainFrom).trimEnd() : message.text
}

/** The words Copy, Share and Select take from a message: another bot's message itself, else the text with its cards' fallback. */
export function botMessageWords(message: BotChatMessage): string {
  const from = message.author === 'bot' ? botMessageFrom(message) : undefined
  return from ? from.message : message.text
}

/**
 * The bot chat messages that can be selected, copied, shared and swiped: those shown as a message (not folded into a
 * system line), already sent, with words; and the expired reviews shown under their line.
 */
export function selectableBotIds(rows: readonly BotChatRow[]): Set<string> {
  const ids = new Set<string>()
  for (const row of rows) {
    const messages = row.kind === 'message' ? [row.message] : row.expiredReviews ?? []
    for (const message of messages) if (botMessageWords(message).trim()) ids.add(message.id)
  }
  return ids
}

const senderName = (from: BotMessageFrom, sender: ListBot | undefined) => sender?.name ?? from.name

interface MessageProps {
  bot: ListBot
  allBots: readonly ListBot[]
  bots: ComputerBots
  message: BotChatMessage
  asked?: BotChatMessage
  marks?: OwnerMarks
  runs?: BotDetail['runs']
  /** Show the message this one answers (it is not the one right above). */
  quote: boolean
  /** The first of its group: the face and name, and the group's space above it. */
  starts: boolean
  pending?: boolean
  /** Its files an earlier loaded message already shows, by place: each a "Same file as above" link to that message. */
  repeats?: ReadonlyMap<string, string>
  /** A message still on its way: the files on this phone it carries, in order, shown until the computer's copy is back. */
  localFiles?: readonly File[]
  /** Where that message stands, for the mark on its pictures. */
  upload?: UploadState
  /** Its key: how far its files have gone up, and what Retry sends again. */
  uploadKey?: string
  onRetrySend?(key: string): void
  settled?: boolean
  found?: boolean
  onReply?(message: BotChatMessage): void
  onShow(id: string): void
  /** Shows the message a reply's quote came from, or says it is not found. */
  onShowQuote(quote: QuoteRef): void
  onAnswer(askId: string, answer: BotAskAnswer): Promise<string | undefined>
  /** A memory export ask's Allow: saves the memory in `dir` on the bot's computer, then allows the ask. */
  onExportMemory?(askId: string, dir: string): Promise<string | undefined>
  /** Reads the chat again: a folder or server ask answered on the bot's computer settles there. */
  onRefresh?(): void
  /** A server opened for the browser: its address on the bot's computer, kept in the transcript past the card. */
  onServerAddress?(url: string): void
  /** The bot's computer, by name. */
  computerName?: string
  onAnswerAction(actionId: string, digest: string, answer: 'send' | 'not_now', serverName: string): Promise<BotActionRefusal | null>
  onAnswerQuestion(questionId: string, choice: string): Promise<boolean>
  onSnoozeReminder(messageId: string, choice: BotSnoozeChoice): Promise<boolean>
  onResume(): void
  onRetry?: () => void
  onOpenMemory?(focus?: string): void
  onOpenAbout?(): void
  onOpenThread?(threadId: string): void
  /** The bot asked its owner to act in its browser: an open question shows Open page, which opens it full screen. */
  onOpenPage?(): void
  /** The reaction shown: the computer's, or a pick still waiting for it. */
  reaction?: string
  reactionPhase?: PendingPhase
  /** The computer takes reactions: the owner may react to this bot message. */
  onReact?(messageId: string, emoji: string | null): void
}

/** Tells computers apart for the applet sources kept after a read: one tag per computer's bot methods. */
const computerTags = new WeakMap<ComputerBots, number>()
let nextComputerTag = 0
function computerTag(bots: ComputerBots): number {
  let tag = computerTags.get(bots)
  if (tag === undefined) computerTags.set(bots, (tag = ++nextComputerTag))
  return tag
}

/** A pick still waiting for the computer dims the badge; a confirmed one shows as the computer's. */
const waitingPhase = (phase: PendingPhase | undefined) => (phase === 'confirmed' ? undefined : phase)

const personTail = (text: string) => <PersonMarkdown text={text} />
const botTail = (text: string) => <Markdown text={text} className="bot-msg__fold-tail" />

const sameMessage = (a: MessageProps, b: MessageProps) =>
  a.message === b.message && a.asked === b.asked && a.marks === b.marks && a.quote === b.quote &&
  a.starts === b.starts && a.pending === b.pending && a.repeats === b.repeats && a.settled === b.settled && a.found === b.found &&
  a.localFiles === b.localFiles && a.upload === b.upload && a.uploadKey === b.uploadKey && a.onRetrySend === b.onRetrySend &&
  a.onReply === b.onReply && a.onShow === b.onShow && a.onAnswer === b.onAnswer &&
  a.onAnswerAction === b.onAnswerAction && a.onAnswerQuestion === b.onAnswerQuestion &&
  a.onSnoozeReminder === b.onSnoozeReminder && a.onExportMemory === b.onExportMemory &&
  a.onRefresh === b.onRefresh && a.onServerAddress === b.onServerAddress && a.computerName === b.computerName &&
  a.onResume === b.onResume && a.onRetry === b.onRetry && a.onOpenMemory === b.onOpenMemory &&
  a.onOpenAbout === b.onOpenAbout && a.onOpenThread === b.onOpenThread && a.onOpenPage === b.onOpenPage &&
  a.reaction === b.reaction && a.reactionPhase === b.reactionPhase && a.onReact === b.onReact &&
  a.bots === b.bots && a.allBots === b.allBots && a.runs === b.runs &&
  a.bot.id === b.bot.id && a.bot.name === b.bot.name &&
  a.bot.look.colour === b.bot.look.colour && a.bot.look.accessory === b.bot.look.accessory &&
  a.bot.look.kind === b.bot.look.kind && a.bot.look.eyes === b.bot.look.eyes

const Message = memo(function Message({
  bot,
  allBots,
  bots,
  message: row,
  asked,
  marks,
  runs,
  quote,
  starts,
  pending,
  repeats,
  localFiles,
  upload,
  uploadKey,
  onRetrySend,
  settled,
  found,
  onReply,
  onShow,
  onShowQuote,
  onAnswer,
  onExportMemory,
  onRefresh,
  onServerAddress,
  computerName,
  onAnswerAction,
  onAnswerQuestion,
  onSnoozeReminder,
  onResume,
  onRetry,
  onOpenMemory,
  onOpenAbout,
  onOpenThread,
  onOpenPage,
  reaction,
  reactionPhase,
  onReact,
}: MessageProps) {
  const [stepsOpen, setStepsOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const reactButton = useRef<HTMLButtonElement>(null)
  // Closing the picker (a pick, Escape) gives the focus back to "Add reaction".
  const closePicker = useCallback(() => {
    setPicking(false)
    requestAnimationFrame(() => reactButton.current?.focus())
  }, [])
  const cards = row.cards?.length ? row.cards : undefined
  const question = row.question
  const applets = row.applets?.length ? row.applets : undefined
  // Slice plain fallback text when cards, applets or interactive question choices are drawn below.
  const message = useMemo(() => {
    if ((!question && !cards && !applets) || row.plainFrom === undefined) return row
    return { ...row, text: row.text.slice(0, row.plainFrom).trimEnd() }
  }, [question, cards, applets, row])

  const quoted = quote && message.replyTo
  // Your message that opens with a quote replies to it: the quote shows above, and the bubble has the rest.
  const reply = useMemo(() => (message.author === 'owner' && message.text ? leadingReply(message.text) : undefined), [message.author, message.text])
  const ownText = reply ? reply.body : message.text
  const selectable = useMessageRow(row.id)
  const endSelection = useSoleSelection(row.id)
  const files = message.attachments ?? []
  // One preview per file: each place once, none the words already show, none an earlier message already shows.
  const kept = useMemo(() => shownFiles(files, message.text, bot.id), [files, message.text, bot.id])
  const hidden = useMemo(() => {
    const keep = new Set(kept.flatMap((entry) => (entry.file.path && repeats?.has(entry.file.path) ? [] : [entry.index])))
    return new Set(files.flatMap((_file, index) => (keep.has(index) ? [] : [index])))
  }, [kept, files, repeats])
  const sameAbove = useMemo(() => kept.flatMap((entry) => {
    const earlier = entry.file.path ? repeats?.get(entry.file.path) : undefined
    return earlier ? [{ name: entry.file.name, messageId: earlier }] : []
  }), [kept, repeats])
  const gallery = useMemo(() => galleryIndices(cards), [cards])
  const skipImages = useMemo(() => (hidden.size ? new Set([...gallery, ...hidden]) : gallery), [gallery, hidden])
  // A gallery card's pictures are shown by the card, never again among the files.
  const unique = useMemo(() => (skipImages.size ? files.filter((_file, index) => !skipImages.has(index)) : files), [files, skipImages])
  const images = !pending && files.some((file, index) => isMediaAttachment(file) && !skipImages.has(index))
  // On its way: its pictures from the files on this phone, in the boxes the sent message's take; other files by name.
  const local = pending && localFiles?.some(isLocalMediaFile) ? localFiles : undefined
  const named = local ? files.filter((_file, index) => !(local[index] && isLocalMediaFile(local[index]!))) : unique

  if (message.author === 'owner') {
    return (
      <article
        ref={selectable.ref}
        className={`bot-msg bot-you${starts ? ' is-group-start' : ''}${quoted ? ' is-quoted' : ''}${pending ? ' is-pending' : ''}${found ? ' is-found' : ''}${selectable.className}`}
        style={selectable.style}
        data-message-id={message.id}
        title={pending ? undefined : botFullTime(message.at)}
      >
        <SwipeReplyMark />
        {(quoted || reply) && <ReplyQuote quote={message.replyTo} words={reply?.quote} from={message.id} botName={bot.name} onShow={onShowQuote} />}
        <div className="bot-you-line">
          {/* Shown only on focus (keyboard, screen reader) or a mouse's hover; a long press selects instead. */}
          {!pending && onReply && (
            <span className="bot-msg__tools">
              {message.text && <CopyTextButton text={message.text} />}
              <ReplyButton onReply={() => onReply(row)} />
              <SelectMessageButton id={row.id} className="bot-reply-button" />
            </span>
          )}
          <div className="bot-you-content">
            {local && <BotLocalImages files={local} state={upload ?? 'sending'} uploadKey={uploadKey} onRetry={onRetrySend} />}
            {images && <BotImageFiles files={files} skipIndices={skipImages} bots={bots} botId={bot.id} messageId={message.id} {...(message.clientRequestId ? { clientRequestId: message.clientRequestId } : {})} />}
            {message.text && (
              <div className="bot-you-bubble">
                <BotImageMessage.Provider value={message.id}>
                  <FoldedText text={ownText} shape={PERSON_FOLD} reveal={found || selectable.picking} renderTail={personTail}>
                    <WithSentQuotes text={ownText} messageId={message.id} render={(part) => <PersonMarkdown text={part} />} />
                  </FoldedText>
                </BotImageMessage.Provider>
                {marks?.reaction && (
                  <span className="bot-reaction" role="img" aria-label={`${bot.name} reacted ${marks.reaction}`}>{marks.reaction}</span>
                )}
              </div>
            )}
            {!!named.length && <BotOtherFiles files={named} images={images} bots={bots} botId={bot.id} message={message} />}
            <SameFileLinks files={sameAbove} onShow={onShow} />
          </div>
        </div>
        {marks?.passedOn && <p className="bot-receipt" title={marks.title}>Noted</p>}
      </article>
    )
  }

  // Message from another of the owner's bots (#1543): show as that bot's bubble with its face, name and colour.
  const from = useMemo(() => botMessageFrom(row), [row])
  const sender = useMemo(
    () => (from ? allBots.find((other) => (from.botId ? other.id === from.botId : other.name === from.name)) : undefined),
    [from, allBots],
  )
  const fromStyle = from
    ? ({ '--from-colour': BOT_COLOUR_HEX[normalizeBotLook(sender?.look).colour] } as CSSProperties)
    : undefined

  const label = botMessageLabel(message)
  const openAsk = message.ask?.status === 'open' ? message.ask : undefined
  // A background command the reply started is one of its steps, not a card in the transcript (as on the computer).
  const commands = cards?.filter((card) => card.type === 'watcher') ?? []
  const steps = commands.length
    ? [...message.chips, ...commands.map((card): BotChip => ({ icon: 'schedule', text: 'ran in the background', highlight: card.title, ...(card.command ? { title: card.command } : {}) }))]
    : message.chips
  const ms = workedMs(message, asked)
  const saved = steps.find((chip) => chip.icon === 'memory' && chip.text.toLowerCase().startsWith('remembered'))
  const words = from ? from.message : message.text
  const speechText = message.systemLine ? '' : botSpeechText(row)
  const copySource = from ? from.message : cards ? row.text : message.text
  const faceLook = sender?.look ?? DEFAULT_BOT_LOOK
  const displayName = from ? senderName(from, sender) : bot.name
  const react = onReact && !message.systemLine ? (emoji: string | null) => onReact(message.id, emoji) : undefined

  return (
    <article
      className={`bot-msg bot-msg--bot${from ? ' is-from-bot' : ''}${starts ? ' is-group-start' : ''}${quoted ? ' is-quoted' : ''}${message.kind === 'run_report' ? ' is-report' : ''}${found ? ' is-found' : ''}${selectable.className}`}
      ref={selectable.ref}
      data-message-id={message.id}
      style={selectable.style ? { ...fromStyle, ...selectable.style } : fromStyle}
      title={botFullTime(message.at)}
    >
      <SwipeReplyMark />
      {/* The chat's own bot is named in the header: its replies take the full width, with no face or name. Another
          bot's message keeps its face and name, so it reads as that bot's. */}
      {from && (starts
        ? <LazyBotFace look={faceLook} state="idle" size={32} view="head" className="bot-msg__face" still />
        : <div className="bot-msg__gutter" aria-hidden />)}
      <div className="bot-msg__body">
        {((starts && from) || label) && (
          <div className="bot-msg__meta">
            {starts && from && <strong className="bot-from-name">{displayName}</strong>}
            {label && <span className="bot-message-label">{label}</span>}
          </div>
        )}
        {/* Shown only on focus (keyboard, screen reader) or a mouse's hover, over the message's top right corner; a
            long press selects the message instead, and offers the reactions. */}
        {(onReply || react || speechText) && (
          <span className="bot-msg__tools">
            {speechText && <ReadAloudButton speechKey={botSpeechKey(message.id)} text={speechText} className="bot-reply-button" />}
            {copySource && <CopyTextButton text={copySource} />}
            {react && <BotReactButton ref={reactButton} open={picking} onToggle={() => setPicking((open) => !open)} />}
            {onReply && <ReplyButton onReply={() => onReply(row)} />}
            <SelectMessageButton id={row.id} className="bot-reply-button" />
          </span>
        )}
        {quoted && <ReplyQuote quote={message.replyTo} from={message.id} botName={bot.name} onShow={onShowQuote} />}
        {/* Bot reply pictures sit above the words, like a messenger image message. */}
        {images && (
          <div className="bot-message-media">
            <BotImageFiles files={files} skipIndices={skipImages} bots={bots} botId={bot.id} messageId={message.id} />
          </div>
        )}
        {message.action ? (
          <BotActionCard
            card={message.action}
            botName={bot.name}
            onAnswer={(choice) => onAnswerAction(message.action!.actionId, message.action!.digest, choice, message.action!.serverName)}
          />
        ) : message.actionSentAt ? (
          <p className="bot-question-settled" role="note">Sent · <time dateTime={message.actionSentAt}>{botGroupTime(message.actionSentAt)}</time></p>
        ) : (
          words && (
            <BotImageMessage.Provider value={message.id}>
              {/* Another bot's message is already folded in its run, behind one line: it opens whole. */}
              {from
                ? <Markdown text={words} className="bot-msg__text" />
                : (
                  <FoldedText text={words} shape={REPLY_FOLD} reveal={found || selectable.picking} renderTail={botTail}>
                    <Markdown text={words} className="bot-msg__text" />
                  </FoldedText>
                )}
            </BotImageMessage.Provider>
          )
        )}
        {cards && (
          <BotCards
            cards={cards}
            bots={bots}
            botId={bot.id}
            messageId={message.id}
            runs={runs}
            onOpenAbout={onOpenAbout}
          />
        )}
        {applets?.map((applet) => {
          const sourceKey = [computerTag(bots), bot.id, applet.appletId, applet.revisionId, applet.sourceHash].join('|')
          return (
          <AppletCard
            key={sourceKey}
            sourceKey={sourceKey}
            applet={{ appletId: applet.appletId, revisionId: applet.revisionId, title: applet.title.slice(0, 120) || 'Applet', description: applet.description.slice(0, 1000) }}
            loadSource={bots.appletSource ? () => bots.appletSource!(bot.id, message.id, applet) : undefined}
            unreadable="This applet could not be read on the phone. Open the chat on the computer to use it."
          />
          )
        })}
        {openAsk && (
          <p className="bot-bubble-ask">
            <Shield size={14} aria-hidden />
            {/* A folder ask's line is its card's question, "Read F:\ on Desktop?". */}
            <span>{openAsk.files ? <strong>{fileAskTitle(openAsk, computerName)}</strong> : <><strong>{bot.name}</strong> wants to <strong>{openAsk.title}</strong></>}</span>
          </p>
        )}
        {!!unique.length && <BotOtherFiles files={unique} images={images} bots={bots} botId={bot.id} message={message} />}
        <SameFileLinks files={sameAbove} onShow={onShow} />
        {message.error && <ErrorLine error={message.error} settled={settled} onResume={onResume} onRetry={onRetry} />}
        <Collapse open={stepsOpen}><BotSteps chips={steps} onOpenThread={onOpenThread} /></Collapse>
        {steps.length > 0 && (
          <div className="bot-bubble-foot">
            <button
              type="button"
              className="bot-worked"
              aria-expanded={stepsOpen}
              onClick={() => setStepsOpen((open) => !open)}
            >
              {ms === undefined ? 'Steps' : formatWorkedFor(ms)}
              <ChevronRight size={13} className={`bot-worked__chevron${stepsOpen ? ' is-open' : ''}`} aria-hidden />
            </button>
          </div>
        )}
        {reaction && (
          <BotReactionBadge emoji={reaction} phase={reactionPhase} disabled={reactionPhase === 'sending'}
            {...(react ? { onRemove: () => react(null) } : {})} />
        )}
        {/* With this message alone selected (a long press), the quick reactions show under it, as in a messenger. */}
        {react && (picking || endSelection) && (
          <BotReactionPicker current={reaction} onReact={react} takeFocus={picking}
            onClose={() => {
              // A keyboard's focus in the closing strip goes back to Add reaction, not to the page; a finger's stays put.
              const active = document.activeElement
              const keyboard = active instanceof HTMLElement && !!active.closest('.bot-react-picker') && active.matches(':focus-visible')
              if (picking || keyboard) closePicker()
              endSelection?.()
            }} />
        )}
        {saved && onOpenMemory && (
          <button
            type="button"
            className="bot-memory-tag"
            onClick={() => onOpenMemory(saved.title?.startsWith('Put away:\n') ? saved.highlight?.replace(/ · put away \d+$/, '') : saved.highlight)}
          >
            <Brain size={12} aria-hidden />Saved to memory
          </button>
        )}
        {openAsk?.files ? (
          <BotFileAskReplies
            ask={{ ...openAsk, files: openAsk.files }}
            onAllow={bots.answerFileAsk ? async (scope, access) => {
              const refused = await bots.answerFileAsk!(bot.id, openAsk.askId, openAsk.files!.folder, scope, access)
              if (!refused) onRefresh?.()
              return refused
            } : undefined}
            onDecline={() => onAnswer(openAsk.askId, 'not_now')}
          />
        ) : openAsk?.server ? (
          <BotServerAskReplies
            ask={{ ...openAsk, server: openAsk.server }}
            onOpen={bots.answerServerAsk ? async (to) => {
              const result = await bots.answerServerAsk!(bot.id, openAsk.askId, openAsk.server!.port, to)
              if (!result.refused) {
                // The computer may settle the card before it answers: the address goes to the transcript, which outlives it.
                if (result.opened && to === 'browser') onServerAddress?.(openedServerUrl(result.opened))
                onRefresh?.()
              }
              return result
            } : undefined}
            onDecline={() => onAnswer(openAsk.askId, 'not_now')}
          />
        ) : openAsk && (
          <BotAskReplies
            botName={bot.name}
            ask={openAsk}
            onAnswer={(value) => onAnswer(openAsk.askId, value)}
            exportTo={openAsk.kind === 'export_memory' && bots.folders && onExportMemory
              ? { botName: bot.name, computerName, browse: (path) => bots.folders!(path), save: (dir) => onExportMemory(openAsk.askId, dir) }
              : undefined}
          />
        )}
        {message.reminder && (
          <BotReminderReplies reminder={message.reminder} onSnooze={(choice) => onSnoozeReminder(message.id, choice)} />
        )}
        {question && onOpenPage && (question.status === 'open' || question.status === 'moved_on') && (
          <div className="bot-open-page">
            <Button variant="primary" icon={<Globe size={16} aria-hidden="true" />} onClick={onOpenPage}>Open page</Button>
          </div>
        )}
        {question && (
          <BotQuestionReplies
            question={question}
            onAnswer={(choice) => onAnswerQuestion(question.questionId, choice)}
            onOther={() => onReply?.(row)}
          />
        )}
      </div>
    </article>
  )
}, sameMessage)

/**
 * The time under a group. A message on its way shows its time with a small clock beside it, gone once it is sent; one
 * with pictures or videos (`media`) has the ring on them as its sign instead.
 */
function GroupTime({ message, pending, waiting, media }: { message: BotChatMessage; pending: boolean; waiting?: boolean; media?: boolean }) {
  return (
    <div className="bot-group-time" data-author={message.author} data-from-bot={(message.author === 'bot' && botMessageFrom(message) !== undefined) || undefined}>
      <time dateTime={message.at}>{botGroupTime(message.at)}</time>
      {pending && !media && <SendingClock label={waiting ? 'Waiting to send' : 'Sending'} />}
    </div>
  )
}

/**
 * Under a message the outbox could not send, after its quiet retries: "Not sent · Retry · Delete", calm like the
 * connection notice. `error` is said only when it tells the owner something (a refusal); a computer out of reach is
 * already said by the connection notice.
 */
function FailedSendLine({ error, onRetry, onDelete }: { error?: string; onRetry(): void; onDelete(): void }) {
  return (
    <p className="bot-group-time bot-failed-send" data-author="owner" role="status">
      <span>{error ? `Not sent: ${error.replace(/\.$/, '')}` : 'Not sent'}</span>{' · '}
      <button type="button" onClick={onRetry}>Retry</button>{' · '}
      <button type="button" onClick={onDelete}>Delete</button>
    </p>
  )
}

/**
 * The quiet line a run of messages from the owner's other bots folds behind (`botExchanges`), as on the computer: their
 * faces and "Juno sent 2 messages". A tap opens the run under it in place and folds it again; folding a run read past
 * brings the line back into view, just under the header.
 */
const ExchangeLine = memo(function ExchangeLine({ exchange, open, allBots, onToggle }: { exchange: BotExchange; open: boolean; allBots: readonly ListBot[]; onToggle(exchange: BotExchange): void }) {
  const line = useRef<HTMLParagraphElement>(null)
  const senders = exchange.senders.map((from) => {
    const sender = allBots.find((other) => (from.botId ? other.id === from.botId : other.name === from.name))
    return { key: from.botId ?? from.name, name: sender?.name ?? from.name, look: sender?.look ?? DEFAULT_BOT_LOOK }
  })
  const count = exchange.end - exchange.start
  const toggle = () => {
    onToggle(exchange)
    if (!open) return
    window.requestAnimationFrame(() => {
      const element = line.current
      const lane = element?.closest<HTMLElement>('.m-thread__scroll')
      if (!element || !lane) return
      const header = parseFloat(getComputedStyle(lane).scrollPaddingTop) || 0
      const above = lane.getBoundingClientRect().top + header - element.getBoundingClientRect().top
      if (above > 0) lane.scrollTop -= above + EXCHANGE_LANDING_MARGIN
    })
  }
  return (
    <p ref={line} className="bot-exchange-line" data-exchange-id={exchange.id}>
      <button type="button" aria-expanded={open} onClick={toggle}>
        <span className="bot-exchange-pill">
          <span className="bot-exchange-faces" aria-hidden>
            {senders.slice(0, 3).map((sender) => <LazyBotFace key={sender.key} look={sender.look} state="idle" size={20} view="head" still />)}
          </span>
          <span className="bot-exchange-text">{namesLine(senders.map((sender) => sender.name))} sent {count === 1 ? 'a message' : `${count} messages`}</span>
          <ChevronRight size={14} className="bot-exchange-chevron" aria-hidden />
        </span>
      </button>
    </p>
  )
})

/** Space kept above a run's line brought back into view after folding the run from below it. */
const EXCHANGE_LANDING_MARGIN = 12

function SystemLine({ row }: { row: Extract<BotChatRow, { kind: 'system' }> }) {
  const className = `bot-system-line${row.note ? ' is-note' : ''}${row.note === 'error' ? ' is-error' : ''}`
  return (
    <p
      className={className}
      role={row.note === 'error' ? 'alert' : 'note'}
      {...(row.title ? { title: row.title } : {})}
      {...(row.of ? { 'data-message-id': row.of } : {})}
    >
      <span>{row.text}</span>
      {row.copy && <CopyTextButton text={row.copy} label="Copy address" />}
    </p>
  )
}

/**
 * The computer answered request `request` with an empty chat, or refused it for lost access (`bots_off`/`setting_off`
 * drops every saved chat of the computer, a gone bot or an empty chat its own). Copies saved from requests that started
 * later are kept; nothing else keeps one. Runs whether or not the chat is still open.
 */
function purgeFor(bots: ComputerBots, botId: string, request: number | undefined, wholeComputer: boolean): void {
  if (request === undefined) return
  void bots.saved?.refused(request, wholeComputer ? undefined : botId)
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.')

const NO_MESSAGES: BotChatMessage[] = []
const NO_BOTS: ListBot[] = []
const NO_OUTBOX: readonly OutboxItem[] = []

/** The keys (`clientRequestId`) of the owner's messages the computer shows. */
function confirmedKeysOf(messages: readonly BotChatMessage[] | undefined): Set<string> {
  return new Set((messages ?? []).flatMap((message) => (message.author === 'owner' && message.clientRequestId ? [message.clientRequestId] : [])))
}

/** What a bot message in the outbox carries (`ComputerStore.bots`), when `item` is one to `botId`. */
interface QueuedBotSend { text: string; replyTo?: string; attachments?: BotChatMessage['attachments']; files?: readonly File[] }
function sendMetaOf(item: OutboxItem, botId: string): QueuedBotSend | undefined {
  const meta = item.meta as { botId?: unknown; text?: unknown; replyTo?: unknown; attachments?: unknown; files?: unknown }
  if (item.kind !== 'bot.send' || meta.botId !== botId || typeof meta.text !== 'string') return undefined
  return {
    text: meta.text,
    ...(typeof meta.replyTo === 'string' ? { replyTo: meta.replyTo } : {}),
    ...(Array.isArray(meta.attachments) ? { attachments: meta.attachments as BotChatMessage['attachments'] } : {}),
    ...(Array.isArray(meta.files) ? { files: meta.files as File[] } : {}),
  }
}

interface ChatCache { messages: BotChatMessage[]; hasMore: boolean; loadingOlder: boolean }

/** The chat shown from the copy saved on this phone, until the computer answers. */
const fromSaved = (saved: CachedBotChat | undefined): ChatCache | undefined =>
  saved?.messages.length ? { messages: saved.messages, hasMore: saved.hasMore, loadingOlder: false } : undefined

/** How long after the last change a chat the computer answered is saved. */
const CHAT_SAVE_DELAY_MS = 1_000

export interface BotChatProps {
  bot: ListBot
  allBots?: readonly ListBot[]
  bots: ComputerBots
  /**
   * Whether the computer's link is up. While it is down the chat stays as it is and a message waits in the outbox;
   * when it comes back, the newest page is read again and merged into what shows.
   */
  live?: boolean
  /**
   * Whether the lists are live: read since the link opened. Saved lists say nothing current about the bot's turn, so
   * meanwhile the chat page read since says whether one runs and what it says it is doing.
   */
  listsCurrent?: boolean
  /** The computer's outbox: a message sent from this chat that is still waiting shows, also after the chat reopens. */
  outbox?: Outbox
  findSignal?: number
  prefill?: { text: string; key: number; append?: boolean }
  onOpenMemory?(focus?: string): void
  onOpenAbout?(): void
  onOpenThread?(threadId: string): void
  /** Opens the bot's checklist; the checklist pill floats above the composer when the bot has tasks. */
  onOpenTasks?(): void
  /** Opens the bot's page on Now, where its work and commands each have Stop: what a chip of the rail above the composer does. */
  onOpenWork?(): void
  /** Opens the bot's browser full screen: shown on a question while the bot asks its owner to act in a page. */
  onOpenBrowser?(): void
  /** The computer's speech models: the composer's microphone types a transcript, as in a thread. */
  speech?: ComputerSpeech
  /** The bot's computer, by name: where a folder ask's folder is, where a memory export is saved, and where `/secform` stores the secrets. */
  computerName?: string
  /** The bot's computer, by node id: the chat's files are kept on this phone by it, to open again without reading them. */
  nodeId?: string
  /** Keys pasted in the composer kept by the computer (`secrets.keepPasted` with `botId`), where it offers it. */
  pastedKeys?: { secrets: SecretAnswerSender; offered(): Promise<boolean | undefined> }
}

const NO_WORK: BotWorkItem[] = []
const NO_WATCHERS: BotWatcherItem[] = []

/**
 * What the composer attaches to a bot message: any file the computer takes from a phone, up to the largest it takes
 * (`limit`). While that is not known yet, any size is added; sending checks it again.
 */
const botComposerFiles = (limit: number | undefined): ComposerFiles => ({
  max: MAX_BOT_FILES,
  refusal: (file) => botFileRefusal(file, limit ?? Number.MAX_SAFE_INTEGER),
})

/** Whether two sends carry the same files, so a send again after a failure is the same message. */
const NO_PLANS: ReadonlySet<string> = new Set()

const sameFiles = (a: readonly File[], b: readonly File[]) => a.length === b.length && a.every((file, index) => file === b[index])

/** How close to the end (px) the chat counts as at it. */
const NEAR_END = 60
const NO_OPEN_RUNS: ReadonlySet<string> = new Set()

/** The chat of one bot on its computer. `bot` follows the computer's lists. */
export function BotChat({
  bot,
  allBots = NO_BOTS,
  bots,
  live = true,
  listsCurrent = true,
  outbox,
  findSignal = 0,
  prefill,
  onOpenMemory,
  onOpenAbout,
  onOpenWork,
  onOpenBrowser,
  onOpenThread,
  onOpenTasks,
  speech,
  computerName,
  nodeId,
  pastedKeys,
}: BotChatProps) {

  // An applet's request ("Add to message") goes to the end of the message being written, as in a thread.
  const [addition, setAddition] = useState<{ text: string; key: number; append: true }>()
  const appletActions = useMemo<TimelineActions>(
    () => ({ busy: false, approvedPlans: NO_PLANS, addToDraft: (text) => setAddition((last) => ({ text, key: Math.max(Date.now(), (last?.key ?? 0) + 1), append: true })) }),
    [],
  )
  const composerPrefill = addition && (!prefill || addition.key > prefill.key) ? addition : prefill
  const [chat, setChat] = useState<ChatCache | undefined>(() => fromSaved(bots.saved?.peek(bot.id)))
  /** Only the session that answered this page can save it or receive its read receipt. */
  const [liveFor, setLiveFor] = useState<{
    botId: string
    valid?: () => boolean
    request?: number
    lastAt?: string
  }>()
  /** The chat turn the newest page read said runs, and what it said it is doing. */
  const [pageLive, setPageLive] = useState<BotChatPage['live']>()
  /** Whether that page was read since the link last dropped: one read before says nothing about the turn now. */
  const [pageFresh, setPageFresh] = useState(true)
  const [detail, setDetail] = useState<BotDetail>()
  const [load, setLoad] = useState<'loading' | 'failed'>()
  const [pending, setPending] = useState<BotChatMessage[]>([])
  // Messages to this bot still in the computer's outbox that this view did not send (it was closed and opened again).
  const subscribeOutbox = useCallback((notify: () => void) => outbox?.subscribe(notify) ?? (() => undefined), [outbox])
  const queued = useSyncExternalStore(subscribeOutbox, () => outbox?.items() ?? NO_OUTBOX)
  // In the outbox's order (the order they reach the computer), with this view's own copy where it has one.
  const allPending = useMemo(() => {
    if (!queued.length) return pending
    const local = new Map(pending.map((message) => [message.id, message]))
    const ordered: BotChatMessage[] = []
    const confirmed = confirmedKeysOf(chat?.messages)
    for (const item of queued) {
      const meta = sendMetaOf(item, bot.id)
      const id = `pending:${item.key}`
      // The computer already shows it (an answer lost on the way, then read): it is no longer pending, nor is this
      // view's own copy of it.
      if (meta && confirmed.has(item.key)) local.delete(id)
      if (!meta || confirmed.has(item.key)) continue
      const own = local.get(id)
      local.delete(id)
      const quoted = meta.replyTo ? chat?.messages.find((message) => message.id === meta.replyTo) : undefined
      ordered.push(own ?? {
        seq: Number.MAX_SAFE_INTEGER, id, at: new Date(item.queuedAt).toISOString(), author: 'owner', kind: 'text', text: meta.text, chips: [],
        ...(meta.attachments?.length ? { attachments: meta.attachments } : {}),
        ...(quoted ? { replyTo: quoteOf(quoted) } : {}),
      })
    }
    return local.size ? [...ordered, ...local.values()] : ordered
  }, [pending, queued, bot.id, chat])
  /**
   * Messages the outbox could not send, by row id: each stays in the chat, with why, until the person sends it again
   * (same key, files and reply) or deletes it. The composer and its draft are left alone.
   */
  const failedSends = useMemo(() => {
    const failed = new Map<string, { key: string; error?: string }>()
    const confirmed = confirmedKeysOf(chat?.messages)
    for (const item of queued) {
      const meta = item.state === 'failed' ? sendMetaOf(item, bot.id) : undefined
      if (!meta || confirmed.has(item.key)) continue
      const unsupported = Boolean(meta.files?.length) && isBotsUnsupported(item.cause)
      // Out of reach after the quiet retries: the connection notice says so, so the line says only "Not sent".
      const reachable = !isLinkDown(item.cause) && !failedOnItsWay(item.cause)
      const error = unsupported ? 'Update Mousse on the computer to send files to bots from this phone.' : reachable ? item.error : undefined
      failed.set(`pending:${item.key}`, { key: item.key, ...(error ? { error } : {}) })
    }
    return failed
  }, [queued, bot.id, chat])
  /**
   * The files on this phone of each message still on its way, by its key: its pictures show from them until the
   * computer's copy is back, and that copy's thumbnails start from them too (`keepSentBotImages` in `put`).
   */
  const sentFiles = useRef(new Map<string, readonly File[]>())
  const [ownFiles, setOwnFiles] = useState<ReadonlyMap<string, readonly File[]>>(new Map())
  const pendingFiles = useMemo(() => {
    const byRow = new Map<string, readonly File[]>()
    const keep = (key: string, files: readonly File[]) => {
      byRow.set(`pending:${key}`, files)
      if (sentFiles.current.has(key)) return
      sentFiles.current.set(key, files)
      // A few dozen at most: one whose answer never came back is let go in time.
      if (sentFiles.current.size > 32) sentFiles.current.delete(sentFiles.current.keys().next().value!)
    }
    for (const [key, files] of ownFiles) keep(key, files)
    for (const item of queued) {
      const files = sendMetaOf(item, bot.id)?.files
      if (files?.length) keep(item.key, files)
    }
    return byRow
  }, [ownFiles, queued, bot.id])
  /** Lets go of the files of a message that will not be sent (deleted, or refused before it was queued). */
  const forgetFiles = useCallback((key: string) => {
    sentFiles.current.delete(key)
    setOwnFiles((current) => {
      if (!current.has(key)) return current
      const next = new Map(current)
      next.delete(key)
      return next
    })
  }, [])
  /** Where each message on its way stands, by row id: going up now, waiting for the link or its turn, or not sent. */
  const uploadStates = useMemo(() => {
    const states = new Map<string, UploadState>()
    for (const item of queued) {
      if (!sendMetaOf(item, bot.id)) continue
      states.set(`pending:${item.key}`, item.state === 'failed' ? 'failed' : item.state === 'sending' && live ? 'sending' : 'waiting')
    }
    return states
  }, [queued, bot.id, live])

  // The largest file this computer takes, asked again each time the link comes back (the computer may have been
  // updated meanwhile, or the last ask failed); the composer leaves out a larger one with a calm note.
  const [fileLimit, setFileLimit] = useState<number>()
  useEffect(() => {
    if (!live) return
    let current = true
    bots.fileLimit?.().then((limit) => { if (current) setFileLimit(limit) }, () => undefined)
    return () => { current = false }
  }, [bots, live])
  const composerFiles = useMemo(() => botComposerFiles(fileLimit), [fileLimit])

  // A message the chat shows reached the computer, whatever its send says: one that failed is given up (there is nothing
  // left to retry), and one still on its way is done, also when the answer to its send never comes back, so the
  // messages queued behind it go on.
  useEffect(() => {
    const confirmed = confirmedKeysOf(chat?.messages)
    for (const item of queued) {
      if (!sendMetaOf(item, bot.id) || !confirmed.has(item.key)) continue
      if (item.state === 'failed') outbox?.forget(item.kind, item.key)
      else outbox?.confirm(item.kind, item.key, chat?.messages.find((message) => message.author === 'owner' && message.clientRequestId === item.key))
    }
  }, [queued, chat, bot.id, outbox])
  // A message to this bot left the outbox without failing: read the chat for the message it became.
  const waitingKeys = useRef(new Set<string>())
  const putRef = useRef<(incoming: BotChatMessage[]) => void>(undefined)
  useEffect(() => {
    const now = new Set(queued.flatMap((item) => (sendMetaOf(item, bot.id) && item.state !== 'failed' ? [item.key] : [])))
    const failed = new Set(queued.flatMap((item) => (item.state === 'failed' ? [item.key] : [])))
    const delivered = [...waitingKeys.current].filter((key) => !now.has(key) && !failed.has(key))
    // One that failed may still have reached the computer (its answer was what got lost): the chat read below shows it
    // as sent then, instead of not sent.
    const missed = [...waitingKeys.current].some((key) => failed.has(key))
    waitingKeys.current = now
    if (missed && !delivered.length) void loadLatestRef.current?.()
    if (!delivered.length) return
    // What each one became, from its own answer, so the chat has it even if the read below fails.
    const sent = delivered.flatMap((key) => {
      const answer = outbox?.answer('bot.send', key) as BotChatMessage | undefined
      return answer && typeof answer.id === 'string' && typeof answer.seq === 'number' ? [answer] : []
    })
    if (sent.length) putRef.current?.(sent)
    void loadLatestRef.current?.()
  }, [queued, bot.id, outbox])
  const [notes, setNotes] = useState<BotWindowLine[]>([])
  const [error, setError] = useState<string>()
  /**
   * `/secform`'s open form: the fields it opened with, and when, so a second `/secform` opens a fresh form. Its values
   * live in the form alone (SecformCard).
   */
  const [secform, setSecform] = useState<{ fields: SecformField[]; opened: number } | null>(null)
  const forms = useRef(0)
  // Toasts sit just above the composer (and Go to latest and the checklist pill rise above them).
  const composerArea = useRef<HTMLDivElement>(null)
  useToastFloor(composerArea)
  const [replying, setReplying] = useState<BotChatQuote>()
  // The owner's other bots, for the composer's `@` list; a pick goes as the desktop's bot tag.
  const otherBots = useMemo(() => allBots.filter((entry) => entry.id !== bot.id).map(({ id, name }) => ({ id, name })), [allBots, bot.id])
  const scroller = useRef<HTMLDivElement>(null)
  const reads = useRef(0)
  // Quiet re-reads after a latest-chat read that failed only because the computer was out of reach.
  const quietReads = useRef(0)
  const quietReadTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const loadLatestRef = useRef<() => Promise<void>>(undefined)
  useEffect(() => () => clearTimeout(quietReadTimer.current), [])
  const chatRef = useRef(chat)
  chatRef.current = chat
  /** The computer and bot this view shows now: an answer asked for another is dropped. */
  const viewRef = useRef({ bots, botId: bot.id })
  viewRef.current = { bots, botId: bot.id }
  const isView = (of: ComputerBots, botId: string) => viewRef.current.bots === of && viewRef.current.botId === botId
  const older = useRef<Promise<boolean>>()
  const lastAtRef = useRef(bot.last?.at)
  lastAtRef.current = bot.last?.at
  /** Raised whenever the shown messages are replaced or dropped: an older page asked for before belongs to what was replaced. */
  const generation = useRef(0)
  const failedSend = useRef<{ text: string; files: readonly File[]; clientRequestId: string }>()

  const addNote = useCallback((text: string, isError?: true, copy?: string) => {
    setNotes((current) => [...current, { id: `note:${crypto.randomUUID()}`, at: new Date().toISOString(), text, ...(isError ? { error: true as const } : {}), ...(copy ? { copy } : {}) }])
  }, [])

  const put = useCallback((incoming: BotChatMessage[], page?: { hasMore?: boolean; replace?: boolean }) => {
    setChat((current) => {
      const held = page?.replace ? [] : current?.messages ?? []
      return { messages: upsertMessages(held, incoming), hasMore: page?.hasMore ?? current?.hasMore ?? false, loadingOlder: current?.loadingOlder ?? false }
    })
    const owned = new Set(incoming.flatMap((message) => (message.author === 'owner' && message.clientRequestId ? [`pending:${message.clientRequestId}`] : [])))
    if (owned.size) setPending((current) => current.filter((message) => !owned.has(message.id)))
    // A message this phone sent: its pictures show from the files sent, with no empty box while the computer's are read.
    for (const message of incoming) {
      const files = message.author === 'owner' && message.clientRequestId ? sentFiles.current.get(message.clientRequestId) : undefined
      if (!files) continue
      keepSentBotImages(viewRef.current.bots, viewRef.current.botId, message.attachments, message.id, files)
      sentFiles.current.delete(message.clientRequestId!)
      setOwnFiles((current) => {
        if (!current.has(message.clientRequestId!)) return current
        const next = new Map(current)
        next.delete(message.clientRequestId!)
        return next
      })
    }
  }, [])
  putRef.current = put

  const changeKey = `${bot.last?.at ?? ''}|${bot.unread}|${bot.chat?.activationId ?? ''}|${bot.state}|${(bot.work ?? []).map((item) => `${item.id}:${item.status}`).join(',')}`
  const loadLatest = useCallback(async () => {
    const run = ++reads.current
    if (!chatRef.current) setLoad('loading')
    // Taken before asking: hiding the bot or losing access meanwhile means this answer is never saved.
    const valid = bots.saved?.mark(bot.id)
    // Numbered before asking: a refusal purges everything but copies saved from requests that started after it.
    const request = bots.saved?.begin()
    // The bot's last-message time when asking: the saved copy carries the time of the page that made it.
    const askedAt = lastAtRef.current
    const readAt = reactionJournal.stamp()
    try {
      const page = await bots.chat(bot.id, { limit: BOT_CHAT_PAGE })
      quietReads.current = 0
      // Asked before a refusal (or an empty answer) that came back since: it holds withdrawn messages.
      if (request !== undefined && bots.saved?.outdated(request, bot.id)) return
      // No messages: the chat was cleared on the computer, so the phone's copy goes too, at once and open or not.
      if (page.messages.length === 0) purgeFor(bots, bot.id, request, false)
      if (run !== reads.current || !isView(bots, bot.id)) return
      setLoad(undefined)
      const held = chatRef.current?.messages ?? []
      const first = page.messages[0]?.seq
      const gap = first !== undefined && held.length > 0 && held.at(-1)!.seq < first && !held.some((message) => message.seq === first)
      // No messages: the chat was cleared on the computer, so the phone's copy goes too.
      const replace = gap || !chatRef.current || page.messages.length === 0
      // Older pages asked for before a replacement belong to what was replaced.
      if (replace) generation.current += 1
      put(reactionJournal.guard(bot.id, page.messages, readAt), { replace, hasMore: replace ? page.messages.length > 0 : undefined })
      setPageLive(page.live)
      setPageFresh(true)
      // The chat says how each lost or confirmed reaction ended.
      reactionJournal.settleFromChat(bot.id, page.messages, readAt)
      if (page.messages.length === 0) setLiveFor(undefined)
      else if (!valid || valid()) {
        setLiveFor({ botId: bot.id, valid, request, lastAt: askedAt })
      }
    } catch (failure) {
      const refused = failure instanceof BotsNotSharedError || failure instanceof BotGoneError
      // The purge never depends on the chat still being open; only the screen does.
      if (refused) purgeFor(bots, bot.id, request, failure instanceof BotsNotSharedError)
      if (run !== reads.current || !isView(bots, bot.id)) return
      if (refused) {
        generation.current += 1
        setLiveFor(undefined)
        setChat(undefined)
        setPageLive(undefined)
        setLoad('failed')
        return
      }
      // A read that failed only because the computer is out of reach (the link reconnecting after
      // the app was away) keeps the saved chat without a toast; the next read after the link is back fills it.
      // It is read again a few times; a computer still out of reach after that shows the failure.
      if (chatRef.current) {
        const quietTry = quietReads.current
        // The link is down for real: the connection notice says so, and the chat reads again once it is back.
        if (isLinkDown(failure)) quietReads.current = 0
        else if (isUnreachable(failure) && quietTry < QUIET_READ_RETRIES_MS.length) {
          quietReads.current = quietTry + 1
          clearTimeout(quietReadTimer.current)
          quietReadTimer.current = setTimeout(() => { if (run === reads.current) void loadLatestRef.current?.() }, QUIET_READ_RETRIES_MS[quietTry])
        } else {
          quietReads.current = 0
          botFailure(errorText(failure))
        }
      }
      else setLoad('failed')
    }
  }, [bot.id, bots, put])
  loadLatestRef.current = loadLatest
  // One refresh even when the link and the bot's last message change together.
  const wasLive = useRef(live)
  useEffect(() => {
    if (live && !wasLive.current) quietReads.current = 0
    wasLive.current = live
    if (!live) {
      setPageFresh(false)
      if (chatRef.current) return
    }
    void loadLatest()
  }, [live, loadLatest, changeKey])
  // A closed view's latest-page answers no longer change the screen (purges still run).
  useEffect(() => () => { reads.current += 1 }, [])

  // Reactions: only when the computer takes them; a pick shows at once and waits in the journal for its answer.
  useSyncExternalStore(reactionJournal.subscribe, reactionJournal.snapshot)
  const [canReact, setCanReact] = useState(false)
  // The live region's words. The same words twice differ by an invisible mark, so a reader says them again.
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 })
  const announce = useCallback((text: string) => setAnnouncement((was) => nextAnnouncement(was, text)), [])
  useEffect(() => {
    const timer = window.setInterval(() => reactionJournal.prune(), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    let live = true
    setCanReact(false)
    if (bots.react && bots.canReact) void bots.canReact().then((value) => { if (live) setCanReact(value) }, () => undefined)
    return () => { live = false }
  }, [bots])
  const react = useCallback(async (messageId: string, emoji: string | null) => {
    if (!bots.react) return
    if (!reactionJournal.begin(bot.id, messageId, emoji)) {
      // One already on its way for this message is answered first; otherwise too many wait.
      if (reactionJournal.get(bot.id, messageId)?.phase !== 'sending') botFailure('Too many reactions are waiting to be sent. Try again when the computer is back.')
      return
    }
    const botId = bot.id
    announce(emoji ? `Sending reaction ${emoji}` : 'Removing reaction')
    try {
      const message = await bots.react(botId, messageId, emoji)
      // Held until a page read after now shows it, so an older page still on its way can't undo it.
      reactionJournal.confirm(botId, messageId, message.reaction ?? null)
      // The owner may have opened another bot meanwhile: its transcript doesn't take this row.
      if (isView(bots, botId)) put([message])
      announce(message.reaction ? `Reacted ${message.reaction}` : 'Reaction removed')
    } catch (failure) {
      if (failure instanceof BotReactionUncertainError) {
        reactionJournal.lose(botId, messageId)
        announce('Reaction not confirmed yet')
        // The chat says how it ended, even when nothing else about the bot changed.
        if (isView(bots, botId)) void loadLatest()
      } else {
        reactionJournal.settle(botId, messageId)
        announce('Reaction not saved')
      }
      botFailure(errorText(failure))
    }
  }, [bot.id, bots, put, announce, loadLatest])

  // Load detail when any automation card is visible so it shows live status.
  const hasAutomationCard = Boolean(chat?.messages.some((message) => message.cards?.some((card) => card.type === 'automation')))
  useEffect(() => {
    if (!hasAutomationCard) return
    let live = true
    bots.get(bot.id).then((value) => { if (live) setDetail(value) }, () => undefined)
    return () => { live = false }
  }, [hasAutomationCard, bot.id, bots, changeKey])

  const loadOlder = useCallback((): Promise<boolean> => {
    const cache = chatRef.current
    if (older.current) return older.current
    if (!cache?.hasMore || !cache.messages.length) return Promise.resolve(false)
    const botId = bot.id
    const oldestSeq = cache.messages[0]!.seq
    setChat((current) => current && { ...current, loadingOlder: true })
    // Taken before asking: a chat cleared or replaced meanwhile (on the computer or here) drops this older page.
    const asked = generation.current
    const valid = bots.saved?.mark(botId)
    const current = () => isView(bots, botId) && generation.current === asked && (!valid || valid()) && !(request !== undefined && bots.saved?.outdated(request, botId))
    const request = bots.saved?.begin()
    const operation = (async () => {
      try {
        const readAt = reactionJournal.stamp()
        const page = await bots.chat(botId, { beforeSeq: oldestSeq, limit: BOT_CHAT_PAGE })
        if (!isView(bots, botId)) return false
        if (!current()) {
          setChat((held) => held && { ...held, loadingOlder: false })
          return false
        }
        const fresh = reactionJournal.guard(botId, page.messages, readAt)
        setChat((current) => current && { messages: upsertMessages(current.messages, fresh), hasMore: page.messages.length > 0, loadingOlder: false })
        reactionJournal.settleFromChat(botId, page.messages, readAt)
        return page.messages.length > 0 && page.messages[0]!.seq < oldestSeq
      } catch (failure) {
        // Losing access while paging ends the saved copy too, unless a newer one was saved meanwhile.
        const refused = failure instanceof BotsNotSharedError || failure instanceof BotGoneError
        if (refused) purgeFor(bots, botId, request, failure instanceof BotsNotSharedError)
        if (!isView(bots, botId)) return false
        if (refused && generation.current === asked) {
          generation.current += 1
          // A latest page still on its way belongs to the refused transcript.
          reads.current += 1
          setLiveFor(undefined)
          setChat(undefined)
          setPageLive(undefined)
          setLoad('failed')
          return false
        }
        botFailure(errorText(failure))
        setChat((current) => current && { ...current, loadingOlder: false })
        return false
      } finally {
        older.current = undefined
      }
    })()
    older.current = operation
    return operation
  }, [bot.id, bots])

  /** Opens the folded run of other bots' messages that holds a message, when one does (set once the runs are known). */
  const unfoldRef = useRef<(id: string) => void>(() => {})

  /**
   * Loads a message when it is older than what is held, opens its run when it is folded in one, and resolves its drawn
   * row (none when it can't be shown).
   */
  const revealMessage = useCallback(async (id: string): Promise<HTMLElement | null> => {
    unfoldRef.current(id)
    let element = messageElement(id)
    for (let pages = 0; !element && pages < 40; pages += 1) {
      const before = chatRef.current
      if (!before?.hasMore || before.messages.some((message) => message.id === id)) break
      const loaded = await loadOlder()
      if (!loaded) break
    }
    for (let frame = 0; frame < 10 && !(element = messageElement(id)); frame += 1) {
      unfoldRef.current(id)
      await nextFrame()
    }
    return element
  }, [loadOlder])

  const showMessage = useCallback(async (id: string): Promise<boolean> => {
    const element = await revealMessage(id)
    if (!element) return false
    // At once, as in a thread: a long smooth scroll would sweep pages of messages past the reader first.
    element.scrollIntoView?.({ block: 'center' })
    lightUp(element)
    return true
  }, [revealMessage])

  /**
   * A reply's quote goes to the message it came from: by its id when the reply carried one, else by its words, nearest
   * before the reply, reading older pages until it is found or the chat's start. Not there: a quiet "Original not
   * found". A search that takes a moment says "Finding it…" meanwhile.
   */
  const seekingQuote = useRef(false)
  const showQuoted = useCallback(async (quote: QuoteRef) => {
    if (seekingQuote.current) return
    seekingQuote.current = true
    const botId = bot.id
    let finding: number | undefined
    const timer = window.setTimeout(() => { finding = showToast({ key: 'quote-seek', message: 'Finding it…', durationMs: 20_000 }) }, QUOTE_FINDING_HINT_MS)
    let shown = false
    try {
      if (quote.id) shown = await showMessage(quote.id)
      for (let pages = 0; !shown && pages < 40 && viewRef.current.botId === botId; pages += 1) {
        const held = chatRef.current?.messages ?? []
        const at = quote.from ? held.findIndex((message) => message.id === quote.from) : -1
        const index = findQuoted(held, quotableWords, quote.text, at < 0 ? held.length : at)
        if (index >= 0) {
          shown = await showMessage(held[index]!.id)
          break
        }
        const oldest = held[0]?.seq
        if (!chatRef.current?.hasMore || !(await loadOlder())) break
        // The page is held once the chat draws it.
        for (let frame = 0; frame < 10 && chatRef.current?.messages[0]?.seq === oldest; frame += 1) await nextFrame()
      }
    } finally {
      window.clearTimeout(timer)
      if (finding !== undefined) dismissToast(finding)
      seekingQuote.current = false
    }
    if (!shown && viewRef.current.botId === botId) showToast({ key: 'quote-seek', message: 'Original not found' })
  }, [bot.id, showMessage, loadOlder])

  const flushSave = useRef<() => void>()
  useEffect(() => {
    setChat(fromSaved(bots.saved?.peek(bot.id))); setLiveFor(undefined); setDetail(undefined); setLoad(undefined); setPending([]); setNotes([]); setReplying(undefined); setError(undefined); setSecform(null)
    failedSend.current = undefined
    older.current = undefined
    // After the app restarts the saved copy is on the phone's storage: show it while the computer answers.
    const botId = bot.id
    let live = true
    if (!bots.saved?.peek(botId)) {
      void bots.saved?.read(botId).then((saved) => {
        const shown = fromSaved(saved)
        if (live && shown) setChat((current) => current ?? shown)
      })
    }
    return () => {
      live = false
      flushSave.current?.()
      flushSave.current = undefined
    }
  }, [bot.id, bots])

  const confirmed = liveFor?.botId === bot.id
  // A reconnect can replace this session before the save timer runs. Keep the first page immediately,
  // then group subsequent changes to avoid rewriting storage on every update.
  useEffect(() => {
    const saved = bots.saved
    // Paging leaves the last complete page available to save if the view closes meanwhile.
    if (chat?.loadingOlder) return
    flushSave.current = undefined
    if (!saved || !chat?.messages.length || !confirmed) return
    const { botId, valid, request, lastAt } = liveFor
    const save = () => saved.write(botId, savedChat(chat, lastAt), valid, request)
    if (!saved.peek(botId)) return save()
    flushSave.current = save
    const timer = window.setTimeout(() => {
      flushSave.current = undefined
      save()
    }, CHAT_SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [chat, liveFor, confirmed, bots])

  const messages = chat?.messages ?? NO_MESSAGES
  // The bot waits on its owner (needs-owner, or a question still open) while its browser shows a page: its open
  // question offers Open page. Bots don't ask for a person in the browser itself; they ask in their reply.
  const waitsOnOwner = bot.needsOwner === true || messages.some((message) => message.question?.status === 'open')
  // Read again as the transcript moves on, so a page the bot opened later still brings Open page.
  const pageOpen = useBrowserPageOpen(bots, bot.id, waitsOnOwner, `${messages.length}:${messages.at(-1)?.id ?? ''}`)
  const openPage = pageOpen && onOpenBrowser ? onOpenBrowser : undefined
  const lastSeq = messages.at(-1)?.seq
  const firstId = messages[0]?.id
  // Read receipts follow only messages the computer confirmed in this view, never a saved copy.
  useEffect(() => {
    if (confirmed && lastSeq !== undefined && bot.unread > 0) void bots.markRead(bot.id, lastSeq).catch(() => undefined)
  }, [bot.id, bot.unread, bots, lastSeq, confirmed])

  const legacy = bot.chat === undefined && bot.work === undefined && bot.threads === undefined
  // The chat's turn, as the desktop shows it: from the live lists; while they are saved ones (just reconnected, or the
  // computer slow to send them) from the newest chat page; and none while the computer is out of reach.
  const listed = Boolean(bot.chat) || (legacy && bot.state === 'working')
  const shownPage = pageFresh ? pageLive : undefined
  const working = live && (listsCurrent ? listed : Boolean(shownPage))
  // Saved lists' flags describe a turn as it was: only live lists say the turn waits for the internet.
  const offline = working && listsCurrent && (bot.chat ? Boolean(bot.chat.offline) : bot.waiting === 'internet')
  const turn = !working ? undefined : listsCurrent && bot.chat ? bot.chat.activationId : shownPage?.activationId
  const pageStatus = shownPage && shownPage.activationId === turn ? shownPage.status : undefined
  const turnStatus = useTurnStatus(turn ?? (working ? 'legacy' : undefined), listsCurrent ? bot.status : undefined, pageStatus)
  // Saved lists may never say the turn ended: its page is read again until it does, so the reply shows.
  // Only while the chat is on screen: in the background, or once the chat closes, nothing is read.
  const pageVisible = usePageVisible()
  const recheck = pageVisible && live && !listsCurrent && Boolean(pageLive)
  // Moves once each read settles, failed ones too, so the next read is always set up while the check runs.
  const [rechecked, setRechecked] = useState(0)
  useEffect(() => {
    if (!recheck) return
    let gone = false
    const timer = setTimeout(() => {
      void (loadLatestRef.current?.() ?? Promise.resolve()).finally(() => { if (!gone) setRechecked((count) => count + 1) })
    }, TURN_RECHECK_MS)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [recheck, rechecked])
  const work = bot.work ?? NO_WORK
  const watchers = bot.watchers ?? NO_WATCHERS
  const activity = bot.chat ? undefined : bot.activity
  const jobs = useMemo(() => botWorkJobs(work, watchers, activity), [work, watchers, activity])

  const resumeOn = useMemo(() => liveResumeLine(messages, { state: bot.state }), [messages, bot.state])
  const pauseLine = resumeOn ? messages.find((message) => message.id === resumeOn)?.error?.text : undefined

  const { rows, marks } = useMemo(() => {
    const shaped = chatRows(resumeOn ? collapseBotLimits(messages, resumeOn).filter((message) => message.id !== resumeOn) : messages, bot.name)
    return { rows: withNotes(shaped.rows, notes), marks: shaped.marks }
  }, [messages, resumeOn, bot.name, notes])

  const shown = useMemo<BotChatRow[]>(
    () => (allPending.length ? [...rows, ...allPending.map((message) => ({ kind: 'message' as const, message }))] : rows),
    [rows, allPending],
  )

  // `/secform`'s chips: what was shared with the bot, read again when a chip's line arrives (shared here or elsewhere).
  const shareLines = useMemo(() => rows.flatMap((row) => (row.kind === 'system' && row.secretShare ? [row.secretShare] : [])).join(' '), [rows])
  const secretShares = useBotSecretShares(bots, bot.id, shareLines)
  const revokeShare = useCallback(async (shareId: string) => {
    try {
      await secretShares.revoke(shareId)
    } catch (failure) {
      botFailure(errorText(failure))
    }
  }, [secretShares])
  // The files each loaded message shares with an earlier one: shown there, linked here.
  const fileLinks = useRef(new Map<string, Map<string, string | null>>())
  const repeatsOf = useMemo(() => earlierFiles(rows.flatMap((row) => (row.kind === 'message' ? [row.message] : [])), fileLinks.current), [rows])
  // A file may have been written again at its place since this chat was last open: what each is is read again.
  useEffect(() => { refreshBotFileInfo(bot.id) }, [bot.id])
  const places = useMemo(
    () => placeMessages(shown.map((row) => (row.kind === 'message' ? { author: senderOf(row.message), at: row.message.at } : { author: 'system', at: row.at }))),
    [shown],
  )
  const byId = useMemo(() => new Map(messages.map((message) => [message.id, message])), [messages])
  // A message on its way shows its time with the clock under it whenever the next row is not also on its way (one not
  // sent, say), so the group's last row never hides how it stands.
  const onItsWayEnds = (index: number): boolean => {
    const row = shown[index]
    if (index < rows.length || row?.kind !== 'message' || failedSends.has(row.message.id)) return false
    const next = shown[index + 1]
    return !next || next.kind !== 'message' || failedSends.has(next.message.id)
  }

  // Runs of messages from the owner's other bots, each folded behind one quiet line until the owner opens it
  // (`botExchanges`), as on the computer. A run is open while any of its messages was open: it stays open as it grows,
  // as older pages load in front of it, and through a reload of the chat. The set belongs to this bot's chat.
  const exchanges = useMemo(() => botExchanges(shown, places), [shown, places])
  const exchangeAt = useMemo(() => {
    const at = new Map<number, BotExchange>()
    for (const exchange of exchanges) for (let index = exchange.start; index < exchange.end; index += 1) at.set(index, exchange)
    return at
  }, [exchanges])
  const [opened, setOpened] = useState<{ botId: string; ids: ReadonlySet<string> }>(() => ({ botId: bot.id, ids: new Set() }))
  const openIds = opened.botId === bot.id ? opened.ids : NO_OPEN_RUNS
  const runOpen = useCallback((exchange: BotExchange) => exchange.ids.some((id) => openIds.has(id)), [openIds])
  const setRunOpen = useCallback((exchange: BotExchange, open: boolean) => setOpened((current) => {
    const ids = new Set(current.botId === bot.id ? current.ids : NO_OPEN_RUNS)
    if (open === exchange.ids.some((id) => ids.has(id))) return current
    if (open) ids.add(exchange.id)
    else for (const id of exchange.ids) ids.delete(id)
    return { botId: bot.id, ids }
  }), [bot.id])
  const toggleExchange = useCallback((exchange: BotExchange) => setRunOpen(exchange, !runOpen(exchange)), [setRunOpen, runOpen])
  unfoldRef.current = (id: string) => {
    const exchange = exchanges.find((run) => run.ids.includes(id))
    if (exchange && !runOpen(exchange)) setRunOpen(exchange, true)
  }

  const retryOn = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!
      if (message.author === 'owner') return ''
      if (message.kind === 'error' && botRetryOf(messages, message)) return message.id
    }
    return ''
  }, [messages])

  // The checklist pill floats above the composer; the transcript leaves room for it at the end.
  const checklistHidden = useBotChecklistHidden(bot.id)
  const tasksPill = Boolean(onOpenTasks && openBotTaskCount(bot.tasks)) && !checklistHidden
  const anchor = useRef<{ firstId?: string; lastSeq?: number; height: number; atEnd: boolean }>({ height: 0, atEnd: true })
  const [unseen, setUnseen] = useState(false)
  const [away, setAway] = useState(false)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const held = anchor.current
    let atEnd = held.atEnd
    const fresh = held.lastSeq !== undefined && lastSeq !== undefined && lastSeq > held.lastSeq && messages.at(-1)?.author === 'bot'
    // A new reply taller than the view is read from its top, just under the header (replyTop); one that fits shows
    // whole at the end.
    // The first new reply drawn: a message kept off the chat (background work) has no row.
    const row = fresh && atEnd
      ? messages.filter((message) => message.seq > held.lastSeq! && message.author === 'bot')
        .map((message) => element.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`))
        .find((found) => found) ?? null
      : null
    const top = row ? replyTop(element, row, NEAR_END) : undefined
    if (top !== undefined) {
      element.scrollTop = top
      atEnd = false
      setAway(true)
    } else if (held.firstId && firstId !== held.firstId && !atEnd) element.scrollTop += element.scrollHeight - held.height
    else if (atEnd) element.scrollTop = element.scrollHeight
    if (!held.atEnd && fresh) setUnseen(true)
    anchor.current = { firstId, lastSeq, height: element.scrollHeight, atEnd }
  }, [firstId, lastSeq, messages, allPending.length, notes.length, working, bot.activity?.text, replying?.id, jobs.length, tasksPill])
  useEffect(() => { anchor.current = { height: 0, atEnd: true }; setUnseen(false); setAway(false) }, [bot.id])
  // A run of other bots' messages opened or folded moves the end without a scroll: whether the reader is still at it is
  // read again, so the chat does not pull them to the end while they read what they opened there.
  const foldsSeen = useRef(openIds)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || foldsSeen.current === openIds) return
    foldsSeen.current = openIds
    const held = anchor.current
    held.atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END
    held.height = element.scrollHeight
    setAway(!held.atEnd)
    if (held.atEnd) setUnseen(false)
  }, [openIds])
  // A long message opened with Show more grows from where the reader is: they read on from there, so the chat stops
  // keeping them at the end, as a thread does (useFollowEnd).
  useEffect(() => {
    const element = scroller.current
    if (!element) return undefined
    const onFoldOpen = () => {
      if (!anchor.current.atEnd) return
      anchor.current.atEnd = false
      setAway(true)
    }
    element.addEventListener(FOLD_OPEN_EVENT, onFoldOpen)
    return () => element.removeEventListener(FOLD_OPEN_EVENT, onFoldOpen)
  }, [])
  const toEnd = () => {
    const element = scroller.current
    if (element?.scrollTo) element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
    else if (element) element.scrollTop = element.scrollHeight
    anchor.current.atEnd = true
    setUnseen(false)
    setAway(false)
  }

  // Find in chat (opened from BotMenuSheet).
  const find = useBotChatFind({
    botId: bot.id,
    rows: shown,
    hasMore: Boolean(chat?.hasMore),
    loadOlder,
    scroller,
    reveal: (id) => {
      anchor.current.atEnd = false
      return revealMessage(id)
    },
  })
  const openFindRef = useRef(find.openFind)
  openFindRef.current = find.openFind
  useEffect(() => {
    if (findSignal > 0) openFindRef.current()
  }, [findSignal])

  const botError = bot.error?.text
  const botErrorAction = bot.error?.action
  const pinned = useMemo(
    () => pinnedOf(messages, { name: bot.name, state: bot.state, ...(botError ? { error: { text: botError, ...(botErrorAction ? { action: botErrorAction } : {}) } } : {}) }),
    [messages, bot.name, bot.state, botError, botErrorAction],
  )
  const pinnedKey = pinned.map((item) => `${item.kind}:${item.id ?? ''}`).join(' ')
  const [onScreen, setOnScreen] = useState('')
  const onScreenRef = useRef('')
  const measure = useCallback(() => {
    const element = scroller.current
    let visible = ''
    if (element && pinnedKey) {
      const view = element.getBoundingClientRect()
      // A floating header covers the top of the scroller; scroll-padding-top says by how much.
      const top = view.top + (parseFloat(getComputedStyle(element).scrollPaddingTop) || 0)
      visible = pinnedKey.split(' ').filter((entry) => {
        const id = entry.slice(entry.indexOf(':') + 1)
        const box = id ? element.querySelector(`[data-message-id="${CSS.escape(id)}"]`)?.getBoundingClientRect() : undefined
        return box && box.bottom > top + 24 && box.top < view.bottom - 24
      }).map((entry) => entry.slice(0, entry.indexOf(':'))).join(' ')
    }
    if (visible === onScreenRef.current) return
    onScreenRef.current = visible
    setOnScreen(visible)
  }, [pinnedKey])
  useLayoutEffect(() => { measure() }, [measure, messages.length, allPending.length])
  // A page the bot's browser asks the owner to step in on leads the rail; its asks, questions and actions are cards.
  const needs = useMemo(() => botPageNeeds(bot, messages, onOpenBrowser), [bot, messages, onOpenBrowser])
  const pinnedOff = pinned.filter((item) => !onScreen.split(' ').includes(item.kind))

  const sendDirect = useCallback(async (content: string, replyTarget?: BotChatQuote, files: readonly File[] = [], options?: BotSendOptions) => {
    const previous = failedSend.current
    const admission = previous?.text === content && sameFiles(previous.files, files) ? previous : { text: content, files, clientRequestId: crypto.randomUUID() }
    failedSend.current = undefined
    // The files are kept on this phone too, so a tap on them in the sent message opens this copy.
    if (nodeId && files.length && admission !== previous) keepSentBotFiles(nodeId, bot.id, admission.clientRequestId, files)
    const local: BotChatMessage = {
      seq: Number.MAX_SAFE_INTEGER,
      id: `pending:${admission.clientRequestId}`,
      at: new Date().toISOString(),
      author: 'owner',
      kind: 'text',
      text: content,
      chips: [],
      // Its pictures show from the files on this phone while they go up (`pendingFiles`); other files by name.
      ...(files.length ? { attachments: files.map((file) => ({ name: file.name || 'file', ...(file.type ? { mime: file.type } : {}) })) } : {}),
      ...(replyTarget ? { replyTo: replyTarget } : {}),
    }
    setPending((current) => [...current, local])
    if (files.length) setOwnFiles((current) => new Map(current).set(admission.clientRequestId, files))
    setReplying(undefined)
    setError(undefined)
    anchor.current.atEnd = true
    const sending = options
      ? bots.send(bot.id, content, replyTarget?.id, admission.clientRequestId, files, options)
      : files.length
        ? bots.send(bot.id, content, replyTarget?.id, admission.clientRequestId, files)
        : bots.send(bot.id, content, replyTarget?.id, admission.clientRequestId)
    const unsent = (failure: unknown) => {
      failedSend.current = admission
      setReplying((current) => current ?? replyTarget)
      setError(files.length && isBotsUnsupported(failure) ? 'Update Mousse on the computer to send files to bots from this phone.' : errorText(failure))
    }
    if (outbox) {
      // Through the outbox the message stays in the chat while it waits, and if it fails it stays there too, with why,
      // Retry and Delete (`failedSends`), also after the chat closes. The composer is free for the next message.
      const botId = bot.id
      const drop = () => setPending((current) => current.filter((message) => message.id !== local.id))
      void sending.then(
        (sent) => {
          drop()
          if (isView(bots, botId)) put([sent])
        },
        (failure: unknown) => {
          drop()
          // Refused before it reached the outbox: nothing keeps it, so it comes back here.
          const kept = outbox.items().some((item) => item.kind === 'bot.send' && item.key === admission.clientRequestId)
          if (!kept) forgetFiles(admission.clientRequestId)
          if (kept || !isView(bots, botId)) return
          unsent(failure)
          // Its words go back to the end of the draft, after anything written since.
          if (content) setAddition((last) => ({ text: content, key: Math.max(Date.now(), (last?.key ?? 0) + 1), append: true }))
        },
      )
      return true
    }
    try {
      const sent = await sending
      setPending((current) => current.filter((message) => message.id !== local.id))
      put([sent])
      return true
    } catch (failure) {
      setPending((current) => current.filter((message) => message.id !== local.id))
      forgetFiles(admission.clientRequestId)
      unsent(failure)
      return false
    }
  }, [bot.id, bots, put, outbox, nodeId, forgetFiles])

  /** Sends a failed message again: the same key, files and reply, so a copy that landed after all is not doubled. */
  const retrySend = useCallback((key: string) => {
    anchor.current.atEnd = true
    const botId = bot.id
    const again = outbox?.retry('bot.send', key)
    // The sent message goes into the chat at once, as a first send's does; a failure marks it not sent again.
    if (again) again.then((sent) => { if (isView(bots, botId)) put([sent as BotChatMessage]) }, () => undefined)
  }, [outbox, bot.id, bots, put])

  /**
   * Gives a failed message up: it leaves the outbox, and its files leave this phone, the ones in memory and the copies in
   * the media cache (after any copy still being written).
   */
  const deleteSend = useCallback((key: string) => {
    const item = outbox?.items().find((entry) => entry.kind === 'bot.send' && entry.key === key)
    const count = (item && sendMetaOf(item, bot.id)?.attachments?.length) ?? 0
    outbox?.forget('bot.send', key)
    forgetFiles(key)
    if (nodeId) void forgetSentBotFiles(nodeId, bot.id, key, count)
  }, [outbox, bot.id, forgetFiles, nodeId])

  const runCommand = useCallback(async (text: string): Promise<boolean> => {
    const command = parseBotCommand(text)
    if (!command) return false
    anchor.current.atEnd = true
    try {
      switch (command.kind) {
        case 'unknown':
          addNote(`/${command.name} isn't a command. Type / to see them.`, true)
          return true
        case 'invalid':
          addNote(command.text, true)
          return true
        case 'desktop_only':
          addNote(`/${command.name} runs on the computer. Open Mousse there to use it.`, true)
          return true
        case 'memory':
          if (onOpenMemory) onOpenMemory()
          else addNote('Open About to see saved memory.')
          return true
        case 'secform':
          // Each form its own id, never used again in this chat: a late answer closes only the form that sent it.
          if (bots.shareSecrets) setSecform({ fields: command.fields, opened: ++forms.current })
          else addNote(SHARE_UPDATE, true)
          return true
        case 'stop': {
          const ids = [...(bot.work ?? []).map((item) => item.id), ...(bot.watchers ?? []).map((item) => item.id)]
          const stops: Array<Promise<unknown>> = ids.map((id) => bots.stopWork(bot.id, id))
          if (bot.chat) stops.push(bots.stop(bot.id))
          if (!stops.length) { addNote('Nothing is running.'); return true }
          await Promise.all(stops)
          addNote(stops.length === 1 ? 'Stopped 1 thing.' : `Stopped ${stops.length} things.`)
          return true
        }
        case 'status': {
          const info = await bots.get(bot.id)
          addNote(statusText(bot, info))
          return true
        }
        case 'pause':
          if (bot.state === 'paused') { addNote('Already paused.'); return true }
          await bots.pause(bot.id)
          addNote('Paused: schedules and wake-ups are off.')
          return true
        case 'resume':
          await bots.resume(bot.id)
          addNote('Resumed.')
          return true
      }
    } catch (failure) {
      addNote(errorText(failure), true)
      return true
    }
  }, [addNote, bot, bots, onOpenMemory])

  const send = useCallback(async (text: string, extras: SendExtras & BotSendOptions = {}) => {
    const content = text.trim()
    const files = extras.files ?? []
    if (!content && !files.length) return false
    if (!replying && !files.length && parseBotCommand(content)) {
      await runCommand(content)
      return true
    }
    // A bot chat this phone sends to shows in other apps' share sheets (Android direct share).
    if (nodeId) noteSentTo({ kind: 'bot', nodeId, botId: bot.id }, bot.name)
    return sendDirect(content, replying, files, extras.spoken ? { spoken: true } : undefined)
  }, [replying, runCommand, sendDirect, nodeId, bot.id, bot.name])

  // `/secform`: a share the computer kept shows as its chip at once, closes the form that sent it (not one opened since)
  // and brings the chip's line, which the computer posts to the chat with the names.
  const shared = useCallback((share: SecretShareView, opened: number) => {
    secretShares.put(share)
    setSecform((open) => (open?.opened === opened ? null : open))
    void loadLatest()
  }, [secretShares, loadLatest])

  /** A submission's answer by its request id, without its values: the share, its refusal, or still uncertain. */
  const answerOf = useCallback((requestId: string): Promise<SecretShareView> => {
    if (!bots.secretShareResult) return Promise.reject(new SecretShareUncertainError())
    return bots.secretShareResult(requestId)
  }, [bots])

  // Save securely: the values go to the bot's computer as the submission's own request each time. Nothing here keeps
  // them (not the submission, nor an error). An answer lost on the way is asked for by that request's id.
  const shareSecrets = useCallback(async (submission: SecformSubmission, opened: number) => {
    if (!bots.shareSecrets) throw new Error(SHARE_UPDATE)
    let share: SecretShareView
    try {
      share = await bots.shareSecrets(bot.id, submission.share, submission.requestId)
    } catch (failure) {
      if (!(failure instanceof SecretShareUncertainError)) throw isBotsUnsupported(failure) ? new Error(SHARE_UPDATE) : failure
      share = await answerOf(submission.requestId)
    }
    shared(share, opened)
  }, [bot.id, bots, answerOf, shared])

  // Looks like a key: Save as secret shares it with this bot (`bots.secrets.share`, as `/secform` does), kept a day.
  // Where the computer offers `secrets.keepPasted` for bots, the key goes there as pasted (as at a window); otherwise
  // it is shared with the bot through `bots.secrets.share`, as `/secform` does.
  // Each route counts only once the computer says so (`net.info`); a probe that failed says nothing and is asked again
  // when the link comes back and on Save. Send stays available throughout.
  const [keyRoutes, setKeyRoutes] = useState<{ keep?: boolean; share?: boolean }>({})
  const pendingKeyShares = useRef(new Map<string, string>())
  const probeKeyRoutes = useCallback(async () => {
    const [keep, share] = await Promise.all([
      pastedKeys ? pastedKeys.offered().catch(() => undefined) : Promise.resolve(false),
      bots.offersSecretShare ? bots.offersSecretShare().catch(() => undefined) : Promise.resolve(false),
    ])
    // An unknown answer keeps what was known before.
    setKeyRoutes((known) => ({ keep: keep ?? known.keep, share: share ?? known.share }))
    return { keep, share }
  }, [pastedKeys, bots])
  useEffect(() => {
    if (live) void probeKeyRoutes().catch(() => undefined)
  }, [probeKeyRoutes, live])
  const saveKey = useCallback(async (pasted: string, name: string): Promise<KeySaveResult> => {
    const routes = await probeKeyRoutes()
    const keep = routes.keep ?? keyRoutes.keep
    const share = routes.share ?? keyRoutes.share
    if (pastedKeys && keep) return keepPastedKey(pastedKeys.secrets, { botId: bot.id }, pasted)
    if (!share) return { ok: false, message: 'This computer can’t save keys for this bot yet. Nothing was saved.' }
    const value = pastedSecretValue(pasted)
    // A share whose answer was lost keeps its request id: Save again asks for that one, never makes a second.
    const requestId = pendingKeyShares.current.get(pasted) ?? newSecretShareRequestId()
    pendingKeyShares.current.set(pasted, requestId)
    try {
      if (!bots.shareSecrets) throw new Error(SHARE_UPDATE)
      let share: SecretShareView
      try {
        share = await bots.shareSecrets(bot.id, { fields: [{ name, value }], expiry: DEFAULT_SECFORM_EXPIRY, singleUse: false }, requestId)
      } catch (failure) {
        if (!(failure instanceof SecretShareUncertainError)) throw isBotsUnsupported(failure) ? new Error(SHARE_UPDATE) : failure
        share = await answerOf(requestId)
      }
      pendingKeyShares.current.delete(pasted)
      secretShares.put(share)
      void loadLatest()
      // Only a kept share is a save: one that already ended (a retry found it expired or revoked) is not.
      if (share.state !== 'saved') return { ok: false, message: 'That share has already ended. Press Save as secret to share it again.' }
      return { ok: true, name: share.names[0] ?? name }
    } catch (failure) {
      if (!(failure instanceof SecretShareUncertainError)) pendingKeyShares.current.delete(pasted)
      const plain = withoutValues(failure, [value, pasted])
      return { ok: false, message: withoutSecret(plain instanceof Error ? plain.message : undefined, value) }
    }
  }, [bot.id, bots, answerOf, secretShares, loadLatest, pastedKeys, keyRoutes, probeKeyRoutes])
  const offersSave = !!(keyRoutes.keep && pastedKeys) || (!!keyRoutes.share && !!bots.shareSecrets)
  const keyHint = useMemo<ComposerKeyHint>(() => ({
    chat: botKeyChat(nodeId ?? '', bot.id),
    ...(offersSave ? { save: saveKey } : {}),
  }), [nodeId, bot.id, saveKey, offersSave])

  // Check again, once the values of a submission whose answer was lost are gone: its answer, by its id.
  const checkShared = useCallback(async (sent: SecformSent, opened: number): Promise<boolean> => {
    let share: SecretShareView
    try {
      share = await answerOf(sent.requestId)
    } catch (failure) {
      if (failure instanceof SecretShareUncertainError) throw failure
      // Refused: nothing was kept.
      return false
    }
    shared(share, opened)
    return true
  }, [answerOf, shared])

  const retryFailed = useCallback(() => {
    if (!retryOn) return
    const failed = messages.find((message) => message.id === retryOn)
    if (!failed) return
    const payload = botRetryOf(messages, failed)
    if (!payload) return
    const quoted = payload.replyTo ? messages.find((message) => message.id === payload.replyTo) : undefined
    void sendDirect(payload.text, quoted ? quoteOf(quoted) : undefined)
  }, [retryOn, messages, sendDirect])

  const answer = useCallback(async (askId: string, value: BotAskAnswer): Promise<string | undefined> => {
    try {
      put([await bots.answer(bot.id, askId, value)])
      return undefined
    } catch (failure) {
      const msg = errorText(failure)
      if (value !== 'not_now' && /computer/i.test(msg)) return msg
      botFailure(msg)
      return undefined
    }
  }, [bot.id, bots, put])

  // A memory export ask's Allow: the memory is saved in the folder picked on the bot's computer. A computer that takes
  // the ask with the export answers it itself, so a Not now there can't land while the files are written; the card
  // settles through the chat. An older one is answered with a second call once the files are there. Why it was
  // refused stays in the folder sheet.
  const exportMemory = useCallback(async (askId: string, dir: string): Promise<string | undefined> => {
    if (!bots.exportMemory) return 'Answer this on the computer: it needs a folder there.'
    try {
      if (await bots.exportMemory(bot.id, dir, askId)) void loadLatest()
      else put([await bots.answer(bot.id, askId, 'allow')])
      return undefined
    } catch (failure) {
      return errorText(failure)
    }
  }, [bot.id, bots, put, loadLatest])

  const refresh = useCallback(() => { void loadLatest() }, [loadLatest])

  // Its address is on the bot's computer: a browser there reaches it, not this phone's.
  const serverAddress = useCallback((url: string) => { addNote(`Open ${url} on its computer.`, undefined, url) }, [addNote])

  const answerChainHold = useCallback(async (holdId: string, value: 'continue' | 'stop') => {
    await bots.answerChainHold!(bot.id, holdId, value)
  }, [bot.id, bots])

  const answerAction = useCallback(async (actionId: string, digest: string, value: 'send' | 'not_now', serverName: string): Promise<BotActionRefusal | null> => {
    if (!bots.answerAction) return { reason: 'unsupported', text: 'Update Mousse on the computer to answer actions from your phone.' }
    const refused = await bots.answerAction(bot.id, actionId, digest, value, { botName: bot.name, serverName })
    void loadLatest()
    return refused
  }, [bot.id, bot.name, bots, loadLatest])

  const answerQuestion = useCallback(async (questionId: string, choice: string): Promise<boolean> => {
    if (!bots.answerQuestion) {
      botFailure('Update Mousse on the computer to tap answers from your phone.')
      return false
    }
    try {
      const result = await bots.answerQuestion(bot.id, questionId, choice)
      put([result.message, ...(result.question ? [result.question] : [])])
      return true
    } catch (failure) {
      botFailure(isBotsUnsupported(failure) ? 'Update Mousse on the computer to tap answers from your phone.' : errorText(failure))
      return false
    }
  }, [bot.id, bots, put])

  const snoozeReminder = useCallback(async (messageId: string, choice: BotSnoozeChoice): Promise<boolean> => {
    if (!bots.snoozeReminder) {
      botFailure('Update Mousse on the computer to snooze reminders from your phone.')
      return false
    }
    try {
      put([await bots.snoozeReminder(bot.id, messageId, choice)])
      return true
    } catch (failure) {
      botFailure(isBotsUnsupported(failure) ? 'Update Mousse on the computer to snooze reminders from your phone.' : errorText(failure))
      return false
    }
  }, [bot.id, bots, put])

  const resume = useCallback(() => {
    void bots.resume(bot.id).catch((failure) => botFailure(errorText(failure)))
  }, [bot.id, bots])

  const reply = useCallback((message: BotChatMessage) => {
    setReplying(quoteOf(message))
    window.requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.bot-chat .m-composer__input')?.focus())
  }, [])
  const show = useCallback((id: string) => { void showMessage(id) }, [showMessage])
  const showQuote = useCallback((quote: QuoteRef) => { void showQuoted(quote) }, [showQuoted])
  const eligible = useMemo(() => selectableBotIds(rows), [rows])
  const selection = useMessageSelection(bot.id, eligible)
  const replyById = useCallback((id: string) => {
    const message = messages.find((candidate) => candidate.id === id)
    if (message) reply(message)
  }, [messages, reply])
  // A swipe left on a message replies to it; a swipe right anywhere opens the bot's page (BotPage.tsx).
  const selectionContext = useMemo(() => ({ selection, eligible, reply: replyById }), [selection, eligible, replyById])
  const picked = useMemo<SelectedMessage[]>(
    () => (selection.selecting ? messages.filter((message) => selection.ids.has(message.id) && eligible.has(message.id)).map((message) => ({ id: message.id, text: botMessageWords(message) })) : []),
    [messages, selection, eligible],
  )
  // As on the desktop, a bot's replies are read aloud, not the owner's messages or the chat's notices.
  const readAloud = useCallback((picked: SelectedMessage) => {
    const message = messages.find((candidate) => candidate.id === picked.id)
    if (!message || message.author !== 'bot' || message.systemLine) return undefined
    const text = botSpeechText(message)
    return text.trim() ? { speechKey: botSpeechKey(message.id), text } : undefined
  }, [messages])
  const stop = useCallback(() => {
    void bots.stop(bot.id).catch((failure) => botFailure(errorText(failure)))
  }, [bot.id, bots])

  // Voice chat reads the bot's text replies to its message aloud without their chat-only text, not its notices, reports
  // or errors. What it sends is marked spoken, so the bot answers in a way that reads well aloud.
  const voiceMessages = useMemo<VoiceMessage[]>(() => [...messages, ...pending].flatMap((message): VoiceMessage[] => {
    if (message.author === 'owner') return [{ id: message.id, text: message.text, mine: true }]
    return message.kind === 'text' && !message.systemLine ? [{ id: message.id, text: message.voiceText ?? message.text }] : []
  }), [messages, pending])
  const voice = useVoiceChat(speech, { working, messages: voiceMessages, send: (text) => send(text, { spoken: true }), stop }, `bot:${bot.id}`)

  // The typing bubble is the bot's next message: it joins the group of the bot's message right above it.
  const lastRow = shown.at(-1)
  const typingStarts = !(lastRow?.kind === 'message' && lastRow.message.author === 'bot')
  const style = { '--bot-colour': BOT_COLOUR_HEX[normalizeBotLook(bot.look).colour] } as CSSProperties
  const renderImage = useBotImageRenderer(bots, bot.id)

  return (
    <SpeechProvider speech={speech} scope={`bot:${bot.id}`}>
    <BotFilesComputer.Provider value={nodeId}>
    <MarkdownImageRenderer.Provider value={renderImage}>
      <ShowQuotedContext.Provider value={showQuote}>
      <TimelineActionsContext.Provider value={appletActions}>
      <MessageSelectionContext.Provider value={selectionContext}>
        <div className="m-thread bot-chat" style={style}>
          {find.open && (
            <div className="bot-find-bar" role="search" aria-label="Find in chat">
              <Search size={16} className="bot-find-bar__icon" aria-hidden />
              <input
                type="search"
                autoFocus
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="Find in chat"
                aria-label="Find in chat"
                value={find.query}
                onChange={(event) => find.setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') { event.preventDefault(); find.closeFind() }
                  if (event.key === 'Enter') { event.preventDefault(); if (event.shiftKey) find.next(); else find.prev() }
                }}
              />
              <span className="bot-find-bar__count" role="status" aria-live="polite" data-empty={!find.count || undefined} data-none={Boolean(find.query.trim() && !find.matches.length && !find.loadingHistory) || undefined}>
                {find.count}
              </span>
              <span className="bot-find-bar__steps">
                <button type="button" aria-label="Previous match" disabled={find.matches.length < 2} onClick={find.prev}><ChevronUp size={18} aria-hidden /></button>
                <button type="button" aria-label="Next match" disabled={find.matches.length < 2} onClick={find.next}><ChevronDown size={18} aria-hidden /></button>
              </span>
              <button type="button" className="bot-find-bar__close" aria-label="Close find" onClick={find.closeFind}><X size={18} aria-hidden /></button>
            </div>
          )}
          <div
            ref={scroller}
            className="m-thread__scroll"
            data-overscroll=""
            {...{ [QUOTE_SOURCE_ATTRIBUTE]: '' }}
            onScroll={(event) => {
              const element = event.currentTarget
              anchor.current.atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END
              anchor.current.height = element.scrollHeight
              if (anchor.current.atEnd) setUnseen(false)
              setAway(!anchor.current.atEnd)
              measure()
              if (element.scrollTop < 80 && chatRef.current?.hasMore) void loadOlder()
            }}
          >
            <p className="m-sr-only" role="status" aria-live="polite">{announcementText(announcement)}</p>
            <div className="bot-transcript" data-tasks-pill={tasksPill || undefined} role="log" aria-label={`${bot.name} messages`}>
              {!chat && !shown.length && load !== 'failed' && <div className="bot-load-state" role="status"><Loader2 size={14} className="m-sb-spin" aria-hidden />Loading messages…</div>}
              {!chat && load === 'failed' && (
                <div className="bot-load-state is-failed" role="status">
                  <span>Couldn’t load messages.</span>
                  <button type="button" onClick={() => void loadLatest()}>Retry</button>
                </div>
              )}
              {chat?.loadingOlder && <p className="bot-loading-older">Loading earlier messages…</p>}
              {chat && shown.length === 0 && (
                <div className="bot-empty">
                  <BotFace look={bot.look} state={botFaceState(bot)} size={104} view="full" moving />
                  <h2>{bot.name}</h2>
                  {bot.description && <p>{bot.description}</p>}
                </div>
              )}
              {shown.map((row, index) => {
                const place = places[index]!
                const day = place.day && <div className="bot-day" role="separator" aria-label={place.day}><span>{place.day}</span></div>
                if (row.kind === 'system') {
                  return (
                    <Fragment key={row.id}>
                      {day}
                      {row.expiredReviews?.length ? (
                        <details className="bot-expired-actions" aria-label="Expired action reviews">
                          <summary><span role="note">{row.text}</span></summary>
                          {row.expiredReviews.map((review) => (
                            <Message
                              key={review.id}
                              bot={bot}
                              allBots={allBots}
                              bots={bots}
                              message={review}
                              reaction={review.reaction}
                              runs={detail?.runs}
                              quote={false}
                              starts={true}
                              onReply={reply}
                              onShow={show}
                              onShowQuote={showQuote}
                              onAnswer={answer}
                              onExportMemory={exportMemory}
                              onRefresh={refresh}
                              onServerAddress={serverAddress}
                              computerName={computerName}
                              onAnswerAction={answerAction}
                              onAnswerQuestion={answerQuestion}
                              onSnoozeReminder={snoozeReminder}
                              onResume={resume}
                              onOpenMemory={onOpenMemory}
                              onOpenAbout={onOpenAbout}
                              onOpenThread={onOpenThread}
                              {...(openPage ? { onOpenPage: openPage } : {})}
                            />
                          ))}
                        </details>
                      ) : row.secretShare ? (
                        <SecretShareChip share={secretShares.get(row.secretShare)} onRevoke={revokeShare} />
                      ) : (
                        <SystemLine row={row} />
                      )}
                    </Fragment>
                  )
                }
                const message = row.message
                // Another bot's message, in its run's fold: the line sits on the run's first row, the messages under it
                // only while it is open.
                const exchange = exchangeAt.get(index)
                const exchangeOpen = Boolean(exchange && runOpen(exchange))
                const lead = exchange && index === exchange.start
                  ? <>{day}<ExchangeLine exchange={exchange} open={exchangeOpen} allBots={allBots} onToggle={toggleExchange} /></>
                  : day
                // Two children either way, so the line stays mounted (and focused) as its run opens and folds.
                if (exchange && !exchangeOpen) return lead ? <Fragment key={message.id}>{lead}{null}</Fragment> : null
                const sending = index >= rows.length
                const above = shown[index - 1]
                // A reply shows what it answers unless that is the message drawn right above it (not one folded there).
                const aboveRun = exchangeAt.get(index - 1)
                const aboveFolded = Boolean(aboveRun && aboveRun !== exchange && !runOpen(aboveRun))
                const quote = Boolean(message.replyTo) && (sending || aboveFolded || !((above?.kind === 'message' && above.message.id === message.replyTo!.id) || (above?.kind === 'system' && above.of === message.replyTo!.id)))
                return (
                  <Fragment key={message.id}>
                    {lead}
                    <Message
                      bot={bot}
                      repeats={sending ? undefined : repeatsOf.get(message.id)}
                      allBots={allBots}
                      bots={bots}
                      message={message}
                      asked={message.replyTo ? byId.get(message.replyTo.id) : undefined}
                      marks={marks.get(message.id)}
                      runs={detail?.runs}
                      pending={sending}
                      localFiles={sending ? pendingFiles.get(message.id) : undefined}
                      upload={sending ? (failedSends.has(message.id) ? 'failed' : uploadStates.get(message.id) ?? (live ? 'sending' : 'waiting')) : undefined}
                      uploadKey={sending ? message.id.slice('pending:'.length) : undefined}
                      onRetrySend={sending && outbox ? retrySend : undefined}
                      settled={message.error?.action?.kind === 'resume' && message.id !== resumeOn}
                      found={find.open && find.currentMessageId === message.id}
                      quote={quote}
                      starts={place.starts}
                      onReply={sending ? undefined : reply}
                      onShow={show}
                      onShowQuote={showQuote}
                      onAnswer={answer}
                      onExportMemory={exportMemory}
                      onRefresh={refresh}
                      onServerAddress={serverAddress}
                      computerName={computerName}
                      onAnswerAction={answerAction}
                      onAnswerQuestion={answerQuestion}
                      onSnoozeReminder={snoozeReminder}
                      onResume={resume}
                      onRetry={message.id === retryOn ? retryFailed : undefined}
                      onOpenMemory={onOpenMemory}
                      onOpenAbout={onOpenAbout}
                      onOpenThread={onOpenThread}
                      {...(openPage ? { onOpenPage: openPage } : {})}
                      reaction={message.author === 'bot' ? reactionJournal.shown(bot.id, message) : undefined}
                      reactionPhase={message.author === 'bot' ? waitingPhase(reactionJournal.get(bot.id, message.id)?.phase) : undefined}
                      onReact={canReact && message.author === 'bot' && !sending ? react : undefined}
                    />
                    {failedSends.has(message.id)
                      ? <FailedSendLine error={failedSends.get(message.id)!.error} onRetry={() => retrySend(failedSends.get(message.id)!.key)} onDelete={() => deleteSend(failedSends.get(message.id)!.key)} />
                      : (place.ends || onItsWayEnds(index)) && <GroupTime message={message} pending={sending} waiting={sending && !live} media={sending && !!pendingFiles.get(message.id)?.some(isLocalMediaFile)} />}
                  </Fragment>
                )
              })}
              {working && <TypingBubble bot={bot} offline={offline} status={turnStatus} starts={typingStarts} />}
              {bot.state === 'paused' && (
                <p className="bot-paused-line" role="status">
                  {(pauseLine ?? (bot.stateText.startsWith('Paused') ? bot.stateText : 'Paused')).replace(/\.$/, '')}. <button type="button" onClick={resume}>Resume</button>
                </p>
              )}
            </div>
          </div>
          <div ref={composerArea} className="m-thread__composer bot-chat__composer">
            {tasksPill && onOpenTasks && <BotTasksButton botId={bot.id} tasks={bot.tasks} onOpen={onOpenTasks} />}
            {(unseen || away) && (
              <button type="button" className="bot-jump" onClick={toEnd}>
                <ArrowDown size={14} aria-hidden />{unseen ? 'New message' : 'Go to latest'}
              </button>
            )}
            {!!pinnedOff.length && (
              <div className="bot-pins" role="status" aria-label="Waiting on you">
                {pinnedOff.map((item) => {
                  const Icon = item.kind === 'ask' ? Shield : item.kind === 'limit' ? Pause : CircleAlert
                  return (
                    <button key={item.kind} type="button" className="bot-pinned" data-kind={item.kind} disabled={!item.id} onClick={() => { if (item.id) show(item.id) }}>
                      <Icon size={14} aria-hidden /><span>{item.text}</span>
                    </button>
                  )
                })}
              </div>
            )}
            {bot.chainHold && (
              <BotChainHoldNotice
                botName={bot.name}
                hold={bot.chainHold}
                onAnswer={bots.answerChainHold ? (value) => answerChainHold(bot.chainHold!.holdId, value) : undefined}
              />
            )}
            {error && (
              <div className="bot-notice" role="alert">
                <CircleAlert size={15} aria-hidden /><span>{error}</span>
                <button type="button" aria-label="Dismiss" onClick={() => setError(undefined)}><X size={14} aria-hidden /></button>
              </div>
            )}
            {/* The thread's rail of small chips: none stops anything; a tap opens the bot's page on Now, where Stop is. */}
            <BackgroundRail needs={needs} jobs={jobs} threadId={bot.id} {...(onOpenWork ? { onOpen: () => onOpenWork() } : {})} />
            {replying && (
              <div className="bot-quote bot-replying" data-author={replying.author} role="status" aria-label={`Replying to ${quoteOwner(replying, bot.name)}: ${quoteLine(replying)}`}>
                <QuoteLine quote={replying} botName={bot.name} />
                <button type="button" aria-label="Don't reply to this message" onClick={() => setReplying(undefined)}><X size={14} aria-hidden /></button>
              </div>
            )}
            {/* /secform: the values go once to the bot's computer, for the bot, never into the chat or the composer. */}
            {secform && (
              <SecformCard
                key={secform.opened}
                fields={secform.fields}
                botName={bot.name}
                {...(computerName ? { storedOn: computerName } : {})}
                onCancel={() => setSecform(null)}
                onSave={(submission) => shareSecrets(submission, secform.opened)}
                onCheck={(sent) => checkShared(sent, secform.opened)}
              />
            )}
            <ReadAloudBar />
            <SelectionActions source={scroller} />
            {voice.open ? <VoiceChatBar voice={voice} speech={speech} /> : <Composer
              key={bot.id}
              active={working}
              placeholder={`Message ${bot.name}`}
              draftKey={`bot:${bot.id}`}
              prefill={composerPrefill}
              slashCommands={BOT_COMPOSER_COMMANDS}
              speech={speech}
              files={composerFiles}
              taggableBots={otherBots}
              onSend={send}
              onVoiceChat={voice.available ? voice.start : undefined}
              onStop={stop}
              keyHint={keyHint}
              oneRow
            />}
          </div>
          <MessageSelectionBar selection={selection} picked={picked} onReply={(message) => replyById(message.id)} readAloud={readAloud} />
        </div>
      </MessageSelectionContext.Provider>
      </TimelineActionsContext.Provider>
      </ShowQuotedContext.Provider>
    </MarkdownImageRenderer.Provider>
    </BotFilesComputer.Provider>
    </SpeechProvider>
  )
}

/**
 * Whether the bot's browser shows a page now, read while the bot waits on its owner: its open question then offers
 * Open page (the page it means is the one open there).
 */
export function useBrowserPageOpen(bots: ComputerBots, botId: string, waitsOnOwner: boolean, refresh = ''): boolean {
  const [open, setOpen] = useState(false)
  const browsers = bots.browsers
  useEffect(() => {
    if (!browsers || !waitsOnOwner) {
      setOpen(false)
      return undefined
    }
    let current = true
    void browsers.offered()
      .then((offered) => (offered ? browsers.browser(botId) : undefined))
      .then((state) => { if (current) setOpen(Boolean(state?.open && !state.windowed)) }, () => { if (current) setOpen(false) })
    return () => { current = false }
  }, [browsers, botId, waitsOnOwner, refresh])
  return open
}
