// A bot's chat on the phone, after the desktop's BotChatView (mousse/src/renderer/components/bots):
// messenger-shaped transcript (botChatShape), inter-bot bubbles (#1543), typing dots (#1275),
// failed-turn Retry (#1630), held tool action cards (#1390/#1556/#1545), quick-reply asks/questions/
// reminders, structured cards, expandable steps, memory tag, slash commands (#1266), find in chat,
// one bar above the message box for what waits, reads aloud and runs (BotBoxBar.tsx), and pill composer.
import { botPageNeeds } from '../components/needsYou'
import { noteSentTo } from '../share/shareShortcuts'
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import {
  asksOwner,
  botFileRefusal,
  BotReactionUncertainError,
  isBotsUnsupported,
  MAX_BOT_FILES,
  openedServerUrl,
  type BotActionRefusal,
  type BotAskAnswer,
  type BotChatMessage,
  type BotChatQuote,
  type BotChip,
  type BotChipIcon,
  type BotError,
  type BotQuestionAnswer,
  type BotSendOptions,
  type BotSnoozeChoice,
  type BotWatcherItem,
  type BotWorkItem,
  type ComputerBots,
  type FollowedBotChat,
  type ListBot,
} from '../../connection/bots'
import type { BotChatShown } from '../../connection/followedBot'
import type { SentQuoteSource } from '../../connection/quoteSources'
import { copiedLinkText } from '../../connection/linkPreview'
import { LinkPreviewsContext, useLinkCard } from '../links/LinkPreview'
import { DEFAULT_SECFORM_EXPIRY, SecretShareUncertainError, newSecretShareRequestId, withoutValues, type SecretShareView } from '../../connection/botSecrets'
import { botSecretPlace, withoutSecret, type SecretAnswerSender, type SecretChoice, type SecretRequestView } from '../../connection/secretRequests'
import { botKeyChat, type KeySaveResult } from '../lib/keyHint'
import { pastedSecretValue } from '../lib/secretShapes'
import type { ChatItem, ComposerCommand, ComputerSession } from '../../connection/types'
import type { HeardPart } from '../../connection/heardReply'
import type { VoiceAsk, VoiceValues } from '../../connection/voiceAsk'
import { isLinkDown, isUnreachable } from '../../connection/types'
import { SendingClock } from '../components/SendingClock'
import { Shine } from '../components/Shine'
import { RECONNECTING_HINT_MS } from '../../connection/computerStore'
import { failedOnItsWay, isTakenBack, type Outbox, type OutboxItem } from '../../connection/outbox'
import type { ComputerSpeech } from '../../connection/speech'
import {
  AlertTriangle,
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
import { Button, LoadingEarlier } from '../components/primitives'
import { useHeldFor } from '../hooks/useHeldFor'
import { useSecretRequests } from '../hooks/useSecretRequests'
import { Composer, type ComposerFiles, type ComposerKeyHint, type SendExtras } from '../components/Composer'
import { useVoiceChat, useVoiceLinkBack, VoiceChatBar } from '../speech/VoiceChat'
import { replyLabel, ShowQuotedContext, WithSentQuotes } from '../components/SentQuotes'
import { leadingReply, quoteSource, quoteSourcesOf } from '../lib/composerQuotes'
import { findQuoted, ownWords, quotesWhole, type QuoteRef } from '../lib/quoteMatch'
import { quotedRanges } from '../lib/quotePlace'
import { bringInView, lightUp, lightUpWords } from '../lib/lightUp'
import { QUOTE_SOURCE_ATTRIBUTE, SelectionActions } from '../components/SelectionReplyButton'
import { ReadAloudButton, SpeechProvider } from '../speech/readAloud'
import { AppletCard } from '../timeline/AppletCard'
import { TimelineActionsContext, type AddToDraftOptions, type TimelineActions } from '../timeline/context'
import { MessageDock, type OwnReaction } from '../components/MessageDock'
import { MessageSelectionContext, SelectMessageButton, SwipeReplyMark, useMessageRow, useMessageSelection, type SelectedMessage } from '../components/MessageSelection'
import { Markdown, MarkdownImageRenderer } from '../timeline/Markdown'
import { PersonMarkdown } from '../timeline/PersonText'
import { FOLD_OPEN_EVENT, FOLD_REVEAL_EVENT, FoldedText, PERSON_FOLD, REPLY_FOLD } from '../components/FoldedText'
import { BotActionCard } from './BotActionCard'
import { BotAskReplies } from './BotAskReplies'
import { BotFileAskReplies } from './BotFileAskReplies'
import { BotServerAskReplies } from './BotServerAskReplies'
import { fileAskTitle } from './botAsks'
import { BotCards, galleryIndices } from './BotCards'
import { BotReactButton, BotReactionBadge } from './BotReactions'
import { announcementText, nextAnnouncement, reactionJournal, type PendingPhase } from './reactionJournal'
import { forgetSentBotFiles, keepSentBotFiles } from './saveBotFile'
import { BotFilesComputer, BotImageFiles, BotImageMessage, BotLinkOpen, BotLocalImages, BotOtherFiles, BotWebPictures, isImageAttachment, isLocalMediaFile, isMediaAttachment, keepSentBotImages, useBotImageRenderer, type UploadState } from './BotImages'
import { botWorkJobs } from './botWorkJobs'
import { SameFileLinks } from './BotFilePreviews'
import { earlierFiles, refreshBotFileInfo, shownFiles } from './botFiles'
import { BotBoxBar } from './BotBoxBar'
import { BubbleRoom } from '../components/BoxBar'
import { JumpToLatest } from '../components/JumpToLatest'
import { BotQuestions } from './BotQuestionReplies'
import { BotReminderReplies } from './BotReminderReplies'
import { BotReminderRows, BotRemindersToggle } from './BotReminderRows'
import { handoverOf, holdUnsent, releaseUnsent } from '../lib/composerPrefs'
import { forgetDraftOrigin } from '../lib/draftAttachments'
import { keepInPlace } from '../lib/keepInPlace'
import { firstRow, OpeningContext, useOpening } from '../lib/readingPlace'
import { atEnd as isAtEnd, useFollowEnd } from '../hooks/useFollowEnd'
import { BOT_BUBBLES, useSentPop } from '../hooks/useSentPop'
import { useTopRoom } from '../hooks/useTopRoom'
import { quotedAs, quoteLine, withAppletNames, type QuotedAs } from './quoteWords'
import { BotSettingsLine } from './BotSettingsLine'
import { BotSteps, WorkedToggle } from './BotSteps'
import { BotTasksButton, openBotTaskCount } from './BotTasksSheet'
import { waitingRows } from './BotWaiting'
import { useBotChecklistHidden } from './botChecklistSetting'
import {
  aboveTurn,
  shownText,
  waitingItems,
  type WaitingItem,
  botExchanges,
  chatRows,
  chatPauseLine,
  endedCommand,
  liveResumeLine,
  namesLine,
  plainCards,
  withNotes,
  chatWaits,
  nextAloud,
  withPending,
  type AskedAloud,
  type BotChatRow,
  type BotExchange,
  type BotWindowLine,
  type OwnerMarks,
} from './botChatShape'
import { botUsageLimitText, collapseBotLimits, isBotUsageLimit } from '../lib/usageLimit'
import { parseBotCommand, statusText } from './botCommands'
import { botVoiceMessages } from './botVoiceMessages'
import { SecformCard, type SecformSent, type SecformSubmission } from './SecformCard'
import { SecretShareChip, useBotSecretShares } from './SecretShareChip'
import type { SecformField } from './secform'
import { botMessageFrom, type BotMessageFrom } from './botMessages'
import { messageKey, useWriting, withWriting } from './botWriting'
import { loadBotDetail } from './botDetailStore'
import { reminderEntries } from './reminderRows'
import { BotFace, type BotFaceState } from './face/BotFace'
import { LazyBotFace } from './face/LazyBotFace'
import { BOT_COLOUR_HEX, DEFAULT_BOT_LOOK, normalizeBotLook } from './look'
import { botFullTime, botGroupTime, botMessageLabel, placeMessages } from './messageGroups'
import { useMotionScale } from './motion'
import { botFindText, bringWordsInView, useBotChatFind } from './useBotChatFind'
import { DayLine } from './DayLine'
import './bots.css'
import { GlideFold } from '../components/GlideFold'
import { dismissToast, PLAIN_TOAST_MS, showToast } from '../toast/toastStore'
import { useToastFloor } from '../toast/ToastHost'

/**
 * A bot chat's passing failure (a reaction, an answer, a Stop that didn't go through) is a toast. A message that did not
 * send stays above the composer: it needs the person to send it again.
 */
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
  const first = (own || message.error?.text || plainCards(message.cards) || message.attachments?.map((file) => file.name).join(', ') || '').trim().split('\n').find((part) => part.trim())?.trim() ?? ''
  const line = withAppletNames(first, message.applets)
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

function QuoteLine({ quote, as, botName }: { quote: BotChatQuote; as?: QuotedAs; botName: string }) {
  return (
    <>
      <Reply size={14} className="bot-quote-mark" aria-hidden />
      {quote.author === 'bot' && <strong>{botName}</strong>}
      <span>{quoteLine(quote, as)}</span>
    </>
  )
}

/**
 * What a message replies to, one line above it: the message the reply carried (`replyTo`), or the quote its text opens
 * with (`words`, from another app or an older phone), or both: then the quoted words, shown from that message. Tapping
 * it shows the message it came from, and the words in it (`source`, when the message says where they were selected). `as`: what the message it replies to says its
 * words are (`quotedAs`), when it is loaded.
 */
function ReplyQuote({ quote, as, words, source, from, botName, onShow }: { quote?: BotChatQuote; as?: QuotedAs; words?: string; source?: SentQuoteSource; from: string; botName: string; onShow(quote: QuoteRef): void }) {
  const text = words?.replace(/\s+/g, ' ').trim()
  const id = words && (source?.messageId ?? quoteSource(words))
  const at = { from, ...(source ? { place: source } : {}) }
  // A leading selection can come from a different message than the whole-message reply.
  if (!quote || (words && source && source.messageId !== quote.id)) {
    return (
      <button type="button" className="bot-quote bot-reply-quote" onClick={() => onShow({ text: words!, ...at, ...(id ? { id } : {}) })} aria-label={replyLabel(text!)}>
        <Reply size={14} className="bot-quote-mark" aria-hidden />
        <span>{text}</span>
      </button>
    )
  }
  const shown = text ? { ...quote, text } : quote
  const shownAs = text ? 'part' : as
  return (
    <button type="button" className="bot-quote bot-reply-quote" data-author={quote.author} disabled={quote.gone} onClick={() => onShow(words ? { id: quote.id, text: words, ...at } : { id: quote.id, text: quote.text, from, place: 'whole' })} aria-label={`Replying to ${quoteOwner(shown, botName)}: ${quoteLine(shown, shownAs)}`}>
      <QuoteLine quote={shown} as={shownAs} botName={botName} />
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
              <span className="bot-typing-status" title={words}>{words}{!still && <Shine words={words} />}</span>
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
function useTurnStatus(turn: string | undefined, said: string | undefined): string | undefined {
  const held = useRef<{ turn?: string; text?: string }>({})
  if (held.current.turn !== turn) held.current = { turn }
  if (said) held.current.text = said
  return turn ? held.current.text : undefined
}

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
  return from ? from.message : shownText(message)
}

/** The words Copy, Share and Select take from a message: yours as typed, another bot's message itself, else the text with its cards' fallback. */
export function botMessageWords(message: BotChatMessage): string {
  if (message.author === 'owner') return copiedLinkText(message.text)
  const from = botMessageFrom(message)
  return from ? from.message : message.text
}

/**
 * The bot chat messages that can be selected, copied, shared and swiped: those shown as a message (not folded into a
 * system line), already sent, with words; and the expired reviews shown under their line. Where the computer takes
 * reactions (`reacts`), also the bot's messages without words (a picture alone), to react to.
 */
export function selectableBotIds(rows: readonly BotChatRow[], reacts = false): Set<string> {
  const ids = new Set<string>()
  for (const row of rows) {
    const messages = row.kind === 'message' ? [row.message] : row.expiredReviews ?? []
    for (const message of messages) {
      if (botMessageWords(message).trim() || (reacts && row.kind === 'message' && message.author === 'bot' && !message.systemLine)) ids.add(message.id)
    }
  }
  return ids
}

const senderName = (from: BotMessageFrom, sender: ListBot | undefined) => sender?.name ?? from.name

interface MessageProps {
  bot: ListBot
  allBots: readonly ListBot[]
  bots: ComputerBots
  message: BotChatMessage
  /** For a message with applets: the link to the computer is open. */
  linked?: boolean
  marks?: OwnerMarks
  /** Show the message this one answers (it is not the one right above). */
  quote: boolean
  /** What the words of the message this one answers are (`quotedAs`), when it is loaded. */
  quotedAs?: QuotedAs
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
  /** The bot is still writing it. */
  writing?: boolean
  settled?: boolean
  found?: boolean
  /** The bot's newest reply: shown in full, however long. */
  newest?: boolean
  onReply?(message: BotChatMessage): void
  onShow(id: string): void
  /** Shows the message a reply's quote came from, or says it is not found. */
  onShowQuote(quote: QuoteRef): void
  onAnswer(askId: string, answer: BotAskAnswer): Promise<string | undefined>
  /** A memory export ask's Allow: saves the memory in `dir` on the bot's computer, then allows the ask. */
  onExportMemory?(askId: string, dir: string): Promise<string | undefined>
  /** A server opened for the browser: its address on the bot's computer, kept in the transcript past the card. */
  onServerAddress?(url: string): void
  /** The bot's computer, by name. */
  computerName?: string
  onAnswerAction(actionId: string, digest: string, answer: 'send' | 'not_now', serverName: string): Promise<BotActionRefusal | null>
  onAnswerQuestion(questionId: string, answer: BotQuestionAnswer): Promise<boolean>
  onSnoozeReminder(messageId: string, choice: BotSnoozeChoice): Promise<boolean>
  onResume(): void
  onRetry?: () => void
  onOpenMemory?(focus?: string): void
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

const personTail = (text: string) => <PersonMarkdown text={text} />
const botTail = (text: string) => <Markdown text={text} className="bot-msg__fold-tail" />

const sameMessage = (a: MessageProps, b: MessageProps) =>
  a.message === b.message && a.linked === b.linked && a.marks === b.marks && a.quote === b.quote && a.quotedAs === b.quotedAs &&
  a.starts === b.starts && a.pending === b.pending && a.repeats === b.repeats && a.settled === b.settled && a.found === b.found &&
  a.localFiles === b.localFiles && a.upload === b.upload && a.uploadKey === b.uploadKey && a.onRetrySend === b.onRetrySend && a.writing === b.writing &&
  a.onReply === b.onReply && a.onShow === b.onShow && a.onAnswer === b.onAnswer &&
  a.onAnswerAction === b.onAnswerAction && a.onAnswerQuestion === b.onAnswerQuestion &&
  a.onSnoozeReminder === b.onSnoozeReminder && a.onExportMemory === b.onExportMemory &&
  a.onServerAddress === b.onServerAddress && a.computerName === b.computerName &&
  a.onResume === b.onResume && a.onRetry === b.onRetry && a.onOpenMemory === b.onOpenMemory &&
  a.onOpenThread === b.onOpenThread && a.onOpenPage === b.onOpenPage &&
  a.reaction === b.reaction && a.reactionPhase === b.reactionPhase && a.onReact === b.onReact &&
  a.bots === b.bots && a.allBots === b.allBots &&
  a.bot.id === b.bot.id && a.bot.name === b.bot.name &&
  a.bot.look.colour === b.bot.look.colour && a.bot.look.accessory === b.bot.look.accessory &&
  a.bot.look.kind === b.bot.look.kind && a.bot.look.eyes === b.bot.look.eyes

const Message = memo(function Message({
  bot,
  allBots,
  bots,
  message: row,
  linked,
  marks,
  quote,
  quotedAs: as,
  starts,
  pending,
  repeats,
  localFiles,
  upload,
  uploadKey,
  onRetrySend,
  writing,
  settled,
  found,
  newest,
  onReply,
  onShow,
  onShowQuote,
  onAnswer,
  onExportMemory,
  onServerAddress,
  computerName,
  onAnswerAction,
  onAnswerQuestion,
  onSnoozeReminder,
  onResume,
  onRetry,
  onOpenMemory,
  onOpenThread,
  onOpenPage,
  reaction,
  reactionPhase,
  onReact,
}: MessageProps) {
  const [stepsOpen, setStepsOpen] = useState(false)
  const cards = row.cards?.length ? row.cards : undefined
  // The reminders it set, changed, removed or listed: one line where its time worked stands, which then shows under them.
  const reminders = useMemo(() => reminderEntries(cards), [cards])
  const [remindersOpen, setRemindersOpen] = useState(false)
  const applets = row.applets?.length ? row.applets : undefined
  const message = useMemo(() => ({ ...row, text: shownText(row) }), [row])

  const quoted = quote && message.replyTo
  // Your message that opens with a quote replies to it: the quote shows above, and the bubble has the rest.
  const reply = useMemo(() => (message.author === 'owner' && message.text ? leadingReply(message.text) : undefined), [message.author, message.text])
  const ownText = reply ? reply.body : message.text
  // Where each of its quotes was selected, by the quote's place among them.
  const sourceOf = (quote: number) => message.quotes?.find((source) => source.quote === quote)
  const link = useLinkCard(message.author === 'owner' ? ownText : '')
  const selectable = useMessageRow(row.id)
  const files = message.attachments ?? []
  // One preview per file: each place once, none the words already show, no picture or video an earlier message already shows.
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
        {(quoted || reply) && <ReplyQuote quote={message.replyTo} as={as} words={reply?.quote} source={sourceOf(0)} from={message.id} botName={bot.name} onShow={onShowQuote} />}
        <div className="bot-you-line">
          {/* Shown only on focus (keyboard, screen reader) or a mouse's hover; a long press selects instead. */}
          {!pending && onReply && (
            <span className="bot-msg__tools">
              {message.text && <CopyTextButton text={copiedLinkText(message.text)} />}
              <ReplyButton onReply={() => onReply(row)} />
              <SelectMessageButton id={row.id} className="bot-reply-button" />
            </span>
          )}
          <div className="bot-you-content">
            {local && <BotLocalImages files={local} state={upload ?? 'sending'} uploadKey={uploadKey} onRetry={onRetrySend} />}
            {images && <BotImageFiles files={files} skipIndices={skipImages} bots={bots} botId={bot.id} messageId={message.id} {...(message.clientRequestId ? { clientRequestId: message.clientRequestId } : {})} />}
            {message.text && (
              <div className="bot-you-bubble" data-words="0">
                {link.card}
                {link.words && (
                  <BotImageMessage.Provider value={message}>
                    <FoldedText text={link.words} shape={PERSON_FOLD} reveal={found || selectable.picking} renderTail={personTail}>
                      <WithSentQuotes text={link.words} messageId={message.id} sourceOf={(quote) => sourceOf(reply ? quote + 1 : quote)} render={(part) => <PersonMarkdown text={part} />} />
                    </FoldedText>
                  </BotImageMessage.Provider>
                )}
                {marks?.reaction && (
                  <span className="bot-reaction" role="img" data-not-words aria-label={`${bot.name} reacted ${marks.reaction}`}>{marks.reaction}</span>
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
  // A background command that ended is one of its steps, not a card in the transcript (as on the computer).
  const commands = cards?.filter(endedCommand)
  const steps = message.chips
  const hasSteps = steps.length > 0 || !!commands?.length
  const saved = steps.find((chip) => chip.icon === 'memory' && chip.text.toLowerCase().startsWith('remembered'))
  const words = from ? from.message : message.text
  // What the bot itself says: a reply or a report.
  const ownWords = !from && message.author === 'bot' && (message.kind === 'text' || message.kind === 'run_report')
  const speechText = message.systemLine ? '' : botSpeechText(row)
  const copySource = from ? from.message : cards ? row.text : message.text
  const faceLook = sender?.look ?? DEFAULT_BOT_LOOK
  const displayName = from ? senderName(from, sender) : bot.name
  const worked = hasSteps && <WorkedToggle brief={!reminders.length} ms={message.workedMs} open={stepsOpen} onToggle={() => setStepsOpen((open) => !open)} />
  const stepsFold = hasSteps && <GlideFold open={stepsOpen}><BotSteps chips={steps} commands={commands} onOpenThread={onOpenThread} /></GlideFold>
  const react = onReact && !message.systemLine ? (emoji: string | null) => onReact(message.id, emoji) : undefined

  return (
    <article
      className={`bot-msg bot-msg--bot${from ? ' is-from-bot' : ''}${starts ? ' is-group-start' : ''}${quoted ? ' is-quoted' : ''}${message.kind === 'run_report' ? ' is-report' : ''}${message.cut ? ' is-cut' : ''}${found ? ' is-found' : ''}${selectable.className}`}
      ref={selectable.ref}
      data-message-id={message.id}
      style={selectable.style ? { ...fromStyle, ...selectable.style } : fromStyle}
      title={writing ? undefined : botFullTime(message.at)}
      aria-busy={writing || undefined}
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
            long press selects the message instead (MessageDock.tsx). */}
        {!writing && (onReply || react || speechText) && (
          <span className="bot-msg__tools">
            {speechText && <ReadAloudButton speechKey={botSpeechKey(message.id)} text={speechText} className="bot-reply-button" />}
            {copySource && <CopyTextButton text={copySource} />}
            {react && <BotReactButton id={row.id} />}
            {onReply && <ReplyButton onReply={() => onReply(row)} />}
            <SelectMessageButton id={row.id} className="bot-reply-button" />
          </span>
        )}
        {quoted && <ReplyQuote quote={message.replyTo} as={as} from={message.id} botName={bot.name} onShow={onShowQuote} />}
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
            <BotImageMessage.Provider value={message}><BotWebPictures.Provider value={writing ? '' : ownWords ? message.id : undefined}>
              {/* Another bot's message is already folded in its run, behind one line: it opens whole. */}
              {from
                ? <Markdown text={words} className="bot-msg__text" />
                : (
                  <FoldedText text={words} shape={REPLY_FOLD} newest={newest} reveal={found || selectable.picking} renderTail={botTail}>
                    <Markdown text={words} className="bot-msg__text" streaming={writing} />
                  </FoldedText>
                )}
            </BotWebPictures.Provider></BotImageMessage.Provider>
          )
        )}
        {cards && (
          <BotCards
            cards={cards}
            bots={bots}
            botId={bot.id}
            messageId={message.id}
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
            place={bots.appletState && bots.saveAppletState ? {
              key: sourceKey,
              link: linked,
              read: () => bots.appletState!(bot.id, message.id, applet),
              save: (state) => bots.saveAppletState!(bot.id, message.id, applet, state),
            } : undefined}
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
        {(reminders.length > 0 || worked || message.cut) && (
          <div className="bot-bubble-foot">
            {reminders.length > 0 ? <BotRemindersToggle entries={reminders} open={remindersOpen} onToggle={() => setRemindersOpen((open) => !open)} /> : worked}
            {message.cut && <span className="bot-cut-mark">Stopped{onRetry && <>{' · '}<button type="button" onClick={onRetry}>Retry</button></>}</span>}
          </div>
        )}
        {reminders.length > 0 ? (
          <GlideFold open={remindersOpen}>
            <BotReminderRows bots={bots} botId={bot.id} entries={reminders} />
            {worked}
            {stepsFold}
          </GlideFold>
        ) : stepsFold}
        {reaction && (
          <BotReactionBadge emoji={reaction} phase={reactionPhase} disabled={reactionPhase === 'sending'}
            {...(react ? { onRemove: () => react(null) } : {})} />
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
            onAllow={bots.answerFileAsk ? (scope, access) => bots.answerFileAsk!(bot.id, openAsk.askId, openAsk.files!.folder, scope, access) : undefined}
            onDecline={() => onAnswer(openAsk.askId, 'not_now')}
          />
        ) : openAsk?.server ? (
          <BotServerAskReplies
            ask={{ ...openAsk, server: openAsk.server }}
            onOpen={bots.answerServerAsk ? async (to) => {
              const result = await bots.answerServerAsk!(bot.id, openAsk.askId, openAsk.server!.port, to)
              // The computer may settle the card before it answers: the address goes to the transcript, which outlives it.
              if (!result.refused && result.opened && to === 'browser') onServerAddress?.(openedServerUrl(result.opened))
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
        {onOpenPage && asksOwner(message) && (
          <div className="bot-open-page">
            <Button variant="primary" icon={<Globe size={16} aria-hidden="true" />} onClick={onOpenPage}>Open page</Button>
          </div>
        )}
        {message.questions && <BotQuestions questions={message.questions} onAnswer={onAnswerQuestion} />}
      </div>
    </article>
  )
}, sameMessage)

/** Under the owner's message, of a turn stopped before it said a word. */
function StoppedLine({ onRetry }: { onRetry(): void }) {
  return <p className="bot-group-time bot-failed-send" data-author="owner" role="status">Stopped · <button type="button" onClick={onRetry}>Retry</button></p>
}

/**
 * The time under a group. A message on its way shows its time with a small clock beside it, gone once it is sent; one
 * with pictures or videos (`media`) has the ring on them as its sign instead. `onDelete` takes back one that waits for the link.
 */
function GroupTime({ message, pending, waiting, media, onDelete }: { message: BotChatMessage; pending: boolean; waiting?: boolean; media?: boolean; onDelete?(): void }) {
  return (
    <div className="bot-group-time" data-author={message.author} data-from-bot={(message.author === 'bot' && botMessageFrom(message) !== undefined) || undefined}>
      <time dateTime={message.at}>{botGroupTime(message.at)}</time>
      {pending && !media && <SendingClock label={waiting ? 'Waiting to send' : 'Sending'} />}
      {onDelete && <>{' · '}<button type="button" onClick={onDelete}>Delete</button></>}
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
      if (above <= 0) return
      lane.scrollTop -= above + EXCHANGE_LANDING_MARGIN
      // They read on from this line, not from the end.
      if (!isAtEnd(lane)) lane.dispatchEvent(new Event(FOLD_OPEN_EVENT))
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

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.')

/** How close to the end (px) a chat still counts as at it when a message is sent, as on the computer. */
const SENT_SLACK = 40

const NO_MESSAGES: BotChatMessage[] = []
const NO_ROWS: BotChatRow[] = []
const LOADING: BotChatShown = { hasMore: false, state: 'loading' }
/** How long a chat that is live has to bring a reaction whose answer was lost, before it says how that ended. */
const LOST_REACTION_MS = 2_000
const NO_BOTS: ListBot[] = []
const NO_OUTBOX: readonly OutboxItem[] = []

/** The keys (`clientRequestId`) of the owner's messages the computer shows. */
function confirmedKeysOf(messages: readonly BotChatMessage[] | undefined): Set<string> {
  return new Set((messages ?? []).flatMap((message) => (message.author === 'owner' && message.clientRequestId ? [message.clientRequestId] : [])))
}

/** What a bot message in the outbox carries (`ComputerStore.bots`), when `item` is one to `botId`. */
interface QueuedBotSend { text: string; replyTo?: string; after?: number; attachments?: BotChatMessage['attachments']; files?: readonly File[] }
function sendMetaOf(item: OutboxItem, botId: string): QueuedBotSend | undefined {
  const meta = item.meta as { botId?: unknown; text?: unknown; replyTo?: unknown; after?: unknown; attachments?: unknown; files?: unknown }
  if (item.kind !== 'bot.send' || meta.botId !== botId || typeof meta.text !== 'string') return undefined
  return {
    text: meta.text,
    ...(typeof meta.replyTo === 'string' ? { replyTo: meta.replyTo } : {}),
    ...(typeof meta.after === 'number' ? { after: meta.after } : {}),
    ...(Array.isArray(meta.attachments) ? { attachments: meta.attachments as BotChatMessage['attachments'] } : {}),
    ...(Array.isArray(meta.files) ? { files: meta.files as File[] } : {}),
  }
}

export interface BotChatProps {
  bot: ListBot
  /** Why the computer can't be reached (`ConnectionNotice`): under the bot's header, over the chat (`useTopRoom`). */
  notice?: ReactNode
  allBots?: readonly ListBot[]
  bots: ComputerBots
  /**
   * Whether the computer's link is up. While it is down the chat stays as it is and a message waits in the outbox;
   * when it comes back, the chat goes on from where it was.
   */
  live?: boolean
  /**
   * Whether the lists are live. Saved lists say nothing current about the bot's turn; the chat's own view says it
   * whenever that one is live.
   */
  listsCurrent?: boolean
  /** The computer's outbox: a message sent from this chat that is still waiting shows, also after the chat reopens. */
  outbox?: Outbox
  findSignal?: number
  prefill?: { text: string; key: number; append?: boolean }
  onOpenMemory?(focus?: string): void
  onOpenThread?(threadId: string): void
  /** Opens the bot's checklist; the checklist pill floats above the composer when the bot has tasks. */
  onOpenTasks?(): void
  /** Opens the bot's page on Now, where its work and commands each have Stop: what a tap on the running work above the message box does. */
  onOpenWork?(): void
  /** Opens the bot's browser full screen: shown on a question while the bot asks its owner to act in a page. */
  onOpenBrowser?(): void
  /** The computer's speech models: the composer's microphone types a transcript, as in a thread. */
  speech?: ComputerSpeech
  /** The bot's computer, by name: where a folder ask's folder is, where a memory export is saved, and where `/secform` stores the secrets. */
  computerName?: string
  /** The bot's computer, by node id: the chat's files are kept on this phone by it, to open again without reading them. */
  nodeId?: string
  /** The secrets the bot asks for (`secret_request`): the computer's session, which reads them, and what sends the answers. */
  session?: Pick<ComputerSession, 'nodeId' | 'secretRequests' | 'linkPreviews'>
  secrets?: SecretAnswerSender
}

const NO_WORK: BotWorkItem[] = []
const NO_WATCHERS: BotWatcherItem[] = []
const NO_ITEMS: ChatItem[] = []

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

const rowIn = (scroller: Element, id: string) => scroller.querySelector(`[data-message-id="${CSS.escape(id)}"]`)
const NO_OPEN_RUNS: ReadonlySet<string> = new Set()

/** The chat's first rows, shown once the height of a new applet at the end is known, or after a moment (`useOpening`). */
function OpeningRows({ content, children }: { content: RefObject<HTMLElement>; children: ReactNode }) {
  return <OpeningContext.Provider value={useOpening(content)}>{children}</OpeningContext.Provider>
}

/** The chat of one bot on its computer (one per mount: its key is the bot). `bot` follows the computer's lists. */
export function BotChat({
  bot,
  notice,
  allBots = NO_BOTS,
  bots,
  live = true,
  listsCurrent = true,
  outbox,
  findSignal = 0,
  prefill,
  onOpenMemory,
  onOpenWork,
  onOpenBrowser,
  onOpenThread,
  onOpenTasks,
  speech,
  computerName,
  nodeId,
  session,
  secrets,
}: BotChatProps) {

  // What an applet hands back goes to the end of the message being written, as in a thread.
  const [addition, setAddition] = useState<AddToDraftOptions & { text: string; key: number; append: true }>()
  const appletActions = useMemo<TimelineActions>(
    () => ({ busy: false, approvedPlans: NO_PLANS, addToDraft: (text, options) => setAddition((last) => ({ text, key: Math.max(Date.now(), (last?.key ?? 0) + 1), append: true, ...options })) }),
    [],
  )
  const composerPrefill = addition && (!prefill || addition.key > prefill.key) ? addition : prefill
  // The chat as its live view gives it, from the copy saved on this phone until the computer answers.
  const [followedChat, setFollowedChat] = useState(LOADING)
  const followed = useRef<FollowedBotChat>()
  const chat = followedChat.messages ? { messages: followedChat.messages, hasMore: followedChat.hasMore } : undefined
  const chatLive = followedChat.state === 'live'
  // The messages shown are older than the computer's: said once it takes a while. A link that is down has its own notice.
  const behind = useHeldFor(live && !!chat && !chatLive, RECONNECTING_HINT_MS)
  const problem = live ? followedChat.problem : undefined
  const [loadingOlder, setLoadingOlder] = useState(false)
  // An older page failed: scrolling up asks for none until Retry, or another read of one, brings a page. A link that is
  // down is the connection notice's to tell, not this. The chat coming back live, or other messages in front, start anew.
  const [olderFailed, setOlderFailed] = useState(false)
  const oldestId = followedChat.messages?.[0]?.id
  useEffect(() => { setOlderFailed(false) }, [chatLive, oldestId])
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
        seq: meta.after ?? Number.MAX_SAFE_INTEGER, id, at: new Date(item.queuedAt).toISOString(), author: 'owner', kind: 'text', text: meta.text, chips: [],
        ...(meta.attachments?.length ? { attachments: meta.attachments } : {}),
        ...(quoted ? { replyTo: quoteOf(quoted) } : {}),
      })
    }
    return local.size ? [...ordered, ...local.values()] : ordered
  }, [pending, queued, bot.id, followedChat])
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
  }, [queued, bot.id, followedChat])
  /**
   * The files on this phone of each message still on its way, by its key: its pictures show from them until the
   * computer's copy is back, and that copy's thumbnails start from them too (`keepSentBotImages`).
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
  // Before a message sent from here shows, its pictures get the files it was sent with: no empty box while the
  // computer's are read.
  useLayoutEffect(() => {
    const chat = (followed.current = bots.follow(bot.id, (shown) => {
      for (const { author, clientRequestId: key, attachments, id } of sentFiles.current.size ? shown.messages ?? [] : []) {
        const files = author === 'owner' && key ? sentFiles.current.get(key) : undefined
        if (!files?.length) continue
        keepSentBotImages(bots, bot.id, attachments, id, files)
        forgetFiles(key!)
        // Once: its send may still wait for an answer, with its files.
        sentFiles.current.set(key!, [])
      }
      const element = scroller.current
      if (element && shown.messages?.[0]?.id !== chatRef.current?.messages[0]?.id) {
        readingRow.current = firstRow(element, Array.from(element.querySelectorAll('[data-message-id]')))
      }
      setFollowedChat(shown)
    }))
    return () => chat.release()
  }, [bots, bot.id, forgetFiles])
  /** Where each message on its way stands, by row id: going up now, waiting for the link or its turn, or not sent. */
  const uploadStates = useMemo(() => {
    const states = new Map<string, UploadState>()
    for (const item of queued) {
      if (!sendMetaOf(item, bot.id)) continue
      states.set(`pending:${item.key}`, item.state === 'failed' ? 'failed' : item.state === 'sending' && live ? 'sending' : 'waiting')
    }
    return states
  }, [queued, bot.id, live])
  // The link has been down for a moment: each message that waits for it can be taken back.
  const linkWaits = useHeldFor(!live, RECONNECTING_HINT_MS)
  const waitsForLink = (id: string): boolean => linkWaits && uploadStates.get(id) === 'waiting'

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
  }, [queued, followedChat, bot.id, outbox])
  // A message the chat shows is no longer on its way.
  useLayoutEffect(() => {
    if (!pending.length) return
    const sent = confirmedKeysOf(followedChat.messages)
    if (pending.some((message) => sent.has(message.id.slice('pending:'.length)))) setPending((current) => current.filter((message) => !sent.has(message.id.slice('pending:'.length))))
  }, [followedChat.messages, pending])
  // A message to this bot that left the outbox without failing shows at once as what it became, from its own answer.
  const waitingKeys = useRef(new Set<string>())
  useEffect(() => {
    const now = new Set(queued.flatMap((item) => (sendMetaOf(item, bot.id) && item.state !== 'failed' ? [item.key] : [])))
    const failed = new Set(queued.flatMap((item) => (item.state === 'failed' ? [item.key] : [])))
    const delivered = [...waitingKeys.current].filter((key) => !now.has(key) && !failed.has(key))
    waitingKeys.current = now
    const sent = delivered.flatMap((key) => {
      const answer = outbox?.answer('bot.send', key) as BotChatMessage | undefined
      return answer && typeof answer.id === 'string' && typeof answer.seq === 'number' ? [answer] : []
    })
    if (sent.length) followed.current?.put(sent)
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
  const transcript = useRef<HTMLDivElement>(null)
  const top = useRef<HTMLDivElement>(null)
  useTopRoom(top, scroller)
  const chatRef = useRef(chat)
  chatRef.current = chat
  /** The first of the replies that came last, together (`messageKey`): one taller than the view is read from its top. */
  const firstNew = useRef<string>()
  const shownRef = useRef<readonly BotChatRow[]>(NO_ROWS)
  const newest = useCallback(() => {
    const last = chatRef.current?.messages.at(-1)
    const key = firstNew.current ?? (last && messageKey(last))
    if (!key) return undefined
    const first = firstNew.current ? shownRef.current.find((row) => row.kind === 'message' && messageKey(row.message) === key) : undefined
    return { id: key, reply: first?.kind === 'message' && scroller.current ? rowIn(scroller.current, first.message.id) : null }
  }, [])
  const { following, away, setFollowing, toEnd: followToEnd, land, glide } = useFollowEnd(scroller, transcript, newest)
  /** What the reader looked at just before older messages come in front, until they are drawn. */
  const readingRow = useRef<ReturnType<typeof firstRow>>()
  /** Lets go of the row held in place after older messages came in. */
  const letGo = useRef<() => void>()
  useEffect(() => () => letGo.current?.(), [])
  const toEnd = useCallback(() => {
    letGo.current?.()
    followToEnd()
  }, [followToEnd])
  /**
   * After a send the chat goes to its end when it was there already, or a little above it. Someone who reads further up
   * keeps their place, as on the computer: what they sent, and the answer, are a tap on Go to latest away.
   */
  const followSent = useCallback(() => {
    const element = scroller.current
    if (!element || following.current || element.scrollHeight - element.scrollTop - element.clientHeight <= SENT_SLACK) toEnd()
  }, [following, toEnd])
  const failedSend = useRef<{ text: string; files: readonly File[]; clientRequestId: string }>()

  const addNote = useCallback((text: string, isError?: true, copy?: string) => {
    setNotes((current) => [...current, { id: `note:${crypto.randomUUID()}`, at: new Date().toISOString(), text, ...(isError ? { error: true as const } : {}), ...(copy ? { copy } : {}) }])
  }, [])

  const put = useCallback((incoming: BotChatMessage[]) => followed.current?.put(incoming), [])

  const changeKey = `${bot.last?.at ?? ''}|${bot.unread}|${bot.chat?.activationId ?? ''}|${bot.state}|${(bot.work ?? []).map((item) => `${item.id}:${item.status}`).join(',')}`
  // Reactions: only when the computer takes them; a pick shows at once and waits in the journal for its answer.
  const picks = useSyncExternalStore(reactionJournal.subscribe, reactionJournal.snapshot)
  const [canReact, setCanReact] = useState(false)
  // The live region's words. The same words twice differ by an invisible mark, so a reader says them again.
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 })
  const announce = useCallback((text: string) => setAnnouncement((was) => nextAnnouncement(was, text)), [])
  useEffect(() => {
    const timer = window.setInterval(() => reactionJournal.prune(), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  // The chat says how each pick whose answer was lost ended, once it is live again.
  useEffect(() => {
    if (!chatLive || !reactionJournal.lost(bot.id)) return
    const timer = window.setTimeout(() => reactionJournal.settleLost(bot.id), LOST_REACTION_MS)
    return () => window.clearTimeout(timer)
  }, [chatLive, picks, bot.id])
  useEffect(() => {
    let live = true
    setCanReact(false)
    if (bots.react && bots.canReact) void bots.canReact().then((value) => { if (live) setCanReact(value) }, () => undefined)
    return () => { live = false }
  }, [bots])
  const react = useCallback(async (messageId: string, emoji: string | null, undoing = false) => {
    if (!bots.react) return
    const held = chatRef.current?.messages.find((message) => message.id === messageId)
    const before = (held && reactionJournal.shown(bot.id, held)) ?? null
    if (!reactionJournal.begin(bot.id, messageId, emoji)) {
      // One already on its way for this message is answered first; otherwise too many wait.
      if (reactionJournal.get(bot.id, messageId)?.phase !== 'sending') botFailure('Too many reactions are waiting to be sent. Try again when the computer is back.')
      return
    }
    const botId = bot.id
    announce(emoji ? `Sending reaction ${emoji}` : 'Removing reaction')
    try {
      const message = await bots.react(botId, messageId, emoji)
      put([message])
      reactionJournal.settle(botId, messageId)
      const done = message.reaction ? `Reacted ${message.reaction}` : 'Reaction removed'
      // The toast says it, with a way back from a slip of the thumb.
      if (undoing) announce(done)
      else showToast({ key: 'bot-reaction', message: done, durationMs: PLAIN_TOAST_MS, action: { label: 'Undo', run: () => { void react(messageId, before, true) } } })
    } catch (failure) {
      if (failure instanceof BotReactionUncertainError) {
        reactionJournal.lose(botId, messageId)
        announce('Reaction not confirmed yet')
      } else {
        reactionJournal.settle(botId, messageId)
        announce('Reaction not saved')
      }
      botFailure(errorText(failure))
    }
  }, [bot.id, bots, put, announce])

  /** Puts back the settings the bot changed in message `id`, which then says so. */
  const undoSettings = useCallback(async (id: string) => {
    try {
      put([await bots.undoSettings!(bot.id, id)])
    } catch (failure) {
      botFailure(errorText(failure))
    }
  }, [bot.id, bots, put])

  // The bot's automations and reminders are read for the rows open in its chat, and again as the bot changes.
  useEffect(() => { void loadBotDetail(bots, bot.id) }, [bot.id, bots, changeKey])

  const loadOlder = useCallback(async (): Promise<boolean> => {
    if (!followed.current || !chatRef.current?.hasMore) return false
    setLoadingOlder(true)
    try {
      const more = await followed.current.loadOlder((beforeSeq) => bots.chat(bot.id, { beforeSeq, limit: BOT_CHAT_PAGE }))
      setOlderFailed(false)
      return more
    } catch (failure) {
      setOlderFailed(!isLinkDown(failure) && !isUnreachable(failure))
      botFailure(errorText(failure))
      return false
    } finally {
      setLoadingOlder(false)
    }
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

  /** Brings a message in view and lights it, or only the words in it that `quote` quotes, while they are still there. */
  const showMessage = useCallback(async (id: string, quote?: QuoteRef): Promise<boolean> => {
    const element = await revealMessage(id)
    if (!element) return false
    letGo.current?.()
    const view = scroller.current
    const held = chatRef.current?.messages.find((message) => message.id === id)
    const place = quote?.place
    const words = view && quote && place !== 'whole' && held && !quotesWhole(quote.text, quotableWords(held)) ? quotedRanges(element, quote.text, place) : []
    if (words.length) {
      // They may be under the fold of a long message: it opens, and the chat stays where it is as it does.
      setFollowing(false)
      words[0]!.startContainer.parentElement?.dispatchEvent(new CustomEvent(FOLD_REVEAL_EVENT, { bubbles: true }))
    }
    // At once, as in a thread: a long smooth scroll would sweep pages of messages past the reader first.
    if (view && lightUpWords(words)) bringWordsInView(words, view)
    else {
      bringInView(element, view)
      lightUp(element)
    }
    if (view) setFollowing(isAtEnd(view))
    return true
  }, [revealMessage, setFollowing])

  /**
   * A reply's quote goes to the words it quotes, in the message they came from: by its id when the reply carried one,
   * else by its words, nearest before the reply, reading older pages until it is found or the chat's start. Not there:
   * a quiet "Original not found". A search that takes a moment says "Finding it…" meanwhile.
   */
  const seekingQuote = useRef(false)
  const showQuoted = useCallback(async (quote: QuoteRef) => {
    if (seekingQuote.current) return
    seekingQuote.current = true
    let finding: number | undefined
    const timer = window.setTimeout(() => { finding = showToast({ key: 'quote-seek', message: 'Finding it…', durationMs: 20_000 }) }, QUOTE_FINDING_HINT_MS)
    let shown = false
    try {
      if (quote.id) shown = await showMessage(quote.id, quote)
      for (let pages = 0; !shown && pages < 40; pages += 1) {
        const held = chatRef.current?.messages ?? []
        const at = quote.from ? held.findIndex((message) => message.id === quote.from) : -1
        const index = findQuoted(held, quotableWords, quote.text, at < 0 ? held.length : at)
        if (index >= 0) {
          shown = await showMessage(held[index]!.id, quote)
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
    if (!shown) showToast({ key: 'quote-seek', message: 'Original not found' })
  }, [showMessage, loadOlder])

  const messages = chat?.messages ?? NO_MESSAGES
  // What the bot asked and is not answered, also what is not in the chat yet (BotWaiting.tsx).
  const unanswered = followedChat.open ?? NO_MESSAGES
  const waiting = useMemo(() => waitingItems(unanswered), [unanswered])
  // The bot waits on its owner (needs-owner, or a question still open) while its browser shows a page: its open
  // question offers Open page. Bots don't ask for a person in the browser itself; they ask in their reply.
  const waitsOnOwner = bot.needsOwner === true || messages.some(asksOwner)
  // Read again as the transcript moves on, so a page the bot opened later still brings Open page.
  const pageOpen = useBrowserPageOpen(bots, bot.id, waitsOnOwner, `${messages.length}:${messages.at(-1)?.id ?? ''}`)
  const openPage = pageOpen && onOpenBrowser ? onOpenBrowser : undefined
  const lastSeq = messages.at(-1)?.seq
  const firstId = messages[0]?.id
  // Read receipts follow only messages the computer gives now, never a saved copy. What only the list above the message
  // box has is in sight too, and may be newer than the chat's last message.
  const newestSeq = lastSeq === undefined && !unanswered.length ? undefined : Math.max(lastSeq ?? 0, ...unanswered.map((message) => message.seq))
  useEffect(() => {
    if (chatLive && newestSeq !== undefined && bot.unread > 0) void bots.markRead(bot.id, newestSeq).catch(() => undefined)
  }, [bot.id, bot.unread, bots, newestSeq, chatLive])
  // Coming to the chat (it opened, or the app came back): the bot may bring up one thing it kept. Its computer decides;
  // a call lost with the link is made once more when the chat is live again.
  const [visit, setVisit] = useState(0)
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') setVisit((count) => count + 1) }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])
  const asked = useRef<string>()
  useEffect(() => {
    const now = `${bot.id}:${visit}`
    if (!chatLive || asked.current === now) return
    asked.current = now
    if (!bots.bringUp || !unanswered.some((message) => message.waiting)) return
    bots.bringUp(bot.id).then((message) => { if (message) put([message]) }, () => { asked.current = undefined })
    // Only a visit asks, not what comes to wait during it.
  }, [bots, bot.id, visit, chatLive, put])

  // The chat's turn, as the desktop shows it: from the bot's row in its live chat, else in the live lists; saved lists
  // describe a turn as it was, and none shows while the computer is out of reach.
  const row = !live ? undefined : followedChat.bot ?? (listsCurrent ? bot : undefined)
  const legacy = row?.chat === undefined && row?.work === undefined && row?.threads === undefined
  const working = Boolean(row?.chat) || (legacy && row?.state === 'working')
  const offline = working && (row!.chat ? Boolean(row!.chat.offline) : row!.waiting === 'internet')
  // The secrets the bot asks for, typed into the same private card as a thread's, never into the chat.
  const secretPlace = botSecretPlace(bot.id)
  const secretRequests = useSecretRequests(session, secretPlace, NO_ITEMS, secrets)
  const secretAnswer = secretRequests.answer
  const answerSecret = useCallback((request: SecretRequestView, choice: SecretChoice) => { void secretAnswer(request, choice) }, [secretAnswer])
  const secretWaiting = secretRequests.requests.some((request) => !request.detached)
  // While it waits for one (not one it went on without), the bubble says so in the chip's words, whatever the bot last said it was doing.
  const asking = secretWaiting && row?.activity?.icon === 'ask' ? row.activity.text : undefined
  const turnStatus = useTurnStatus(working ? row!.chat?.activationId ?? 'legacy' : undefined, row?.status)
  const work = bot.work ?? NO_WORK
  const watchers = bot.watchers ?? NO_WATCHERS
  const activity = bot.chat ? undefined : bot.activity
  const jobs = useMemo(() => botWorkJobs(work, watchers, activity), [work, watchers, activity])

  const resumeOn = useMemo(() => liveResumeLine(messages, { state: bot.state }), [messages, bot.state])
  const pauseLine = resumeOn ? messages.find((message) => message.id === resumeOn)?.error?.text : undefined

  const { rows, marks } = useMemo(() => {
    const shaped = chatRows((resumeOn ? collapseBotLimits(messages, resumeOn) : messages).filter((message) => message.id !== resumeOn && !chatPauseLine(message)), bot.name)
    return { rows: withNotes(shaped.rows, notes), marks: shaped.marks }
  }, [messages, resumeOn, bot.name, notes])

  // What a quote of each loaded message is: its words, or the names of its files.
  const quotedKinds = useMemo(() => new Map(messages.map((message) => [message.id, quotedAs(message)])), [messages])

  const writing = useWriting(followedChat.lines, messages)
  const written = useMemo(() => new Set(writing.map(({ id }) => id)), [writing])
  const shown = useMemo<BotChatRow[]>(
    () => withPending(writing.length ? withWriting(rows, writing, quoteOf) : rows, allPending, failedSends),
    [rows, writing, allPending, failedSends],
  )
  shownRef.current = shown
  const onItsWay = useMemo(() => new Set(allPending.map((message) => message.id)), [allPending])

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
  // A message on its way shows its time with the clock under it whenever the next row is not also on its way (one not
  // sent, say), so the group's last row never hides how it stands.
  const onItsWayEnds = (index: number): boolean => {
    const row = shown[index]
    if (row?.kind !== 'message' || !onItsWay.has(row.message.id) || failedSends.has(row.message.id)) return false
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

  const newestReply = useMemo(() => messages.reduce((id, message) => (message.author === 'bot' && message.text ? message.id : id), ''), [messages])

  // Not while the owner's next message is on its way: the bot answers that one.
  const retryOn = allPending.length ? undefined : row?.retry

  // The checklist pill floats above the composer; the transcript leaves room for it at the end.
  const checklistHidden = useBotChecklistHidden(bot.id)
  const tasksPill = Boolean(onOpenTasks && openBotTaskCount(bot.tasks)) && !checklistHidden
  // As in a thread: the view follows the end until the reader moves up, even a little (useFollowEnd).
  const [unseen, setUnseen] = useState(false)
  useEffect(() => { if (!away) setUnseen(false) }, [away])
  // A run of other bots' messages opened or folded moves the end without a scroll: whether the reader is still at it is
  // read again, so the chat does not pull them to the end while they read what they opened there.
  const foldsSeen = useRef(openIds)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || foldsSeen.current === openIds) return
    foldsSeen.current = openIds
    setFollowing(isAtEnd(element))
  }, [openIds, setFollowing])
  useSentPop(transcript, useMemo(() => allPending.map(({ id, at }) => ({ id, at: Date.parse(at) })), [allPending]), BOT_BUBBLES, glide)
  const seenSeq = useRef<number>()
  const writingNow = writing.at(-1)?.id
  /** The words last seen being written at the chat's end (`messageKey`): posted, they are not new. */
  const readWriting = useRef<string>()
  /** The computer gave this chat since it opened: what came until then is not a reply to read from its top. */
  const answered = useRef(false)
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const seen = seenSeq.current
    seenSeq.current = lastSeq
    if (seen !== undefined && lastSeq !== undefined && lastSeq > seen) {
      const fresh = messages.at(-1)?.author === 'bot'
      // A chat that opens, or was away for so long that messages are still missing, shows its end.
      const reading = fresh && answered.current && !followedChat.missing
      // The first new reply drawn: a message kept off the chat (background work) has no row.
      const first = reading ? messages.find((message) => message.seq > seen && message.author === 'bot' && rowIn(element, message.id)) : undefined
      const read = first !== undefined && messageKey(first) === readWriting.current
      firstNew.current = first && messageKey(first)
      if (fresh && !read && !following.current) setUnseen(true)
    }
    // The words being written now are the reply to read from its top.
    if (writingNow && answered.current && !followedChat.missing) firstNew.current = writingNow
    if (writingNow && following.current) readWriting.current = writingNow
    if (followedChat.state === 'live') answered.current = true
    land()
  }, [followedChat, lastSeq, messages, writingNow, allPending.length, notes.length, working, bot.activity?.text, replying?.id, jobs.length, tasksPill, secretRequests.requests.length, following, land])
  // Older messages came in front: what the reader looked at just before stays where it was (keepInPlace). The browser
  // may have done that already, so the view moves only by what is still off.
  useLayoutEffect(() => {
    const element = scroller.current
    const held = readingRow.current
    readingRow.current = undefined
    if (!element || !held || following.current) return
    letGo.current?.()
    // What they read is gone (the chat was cleared on the computer): the end shows.
    const read = held.row.getAttribute('data-message-id')
    if (!chatRef.current?.messages.some(({ id }) => id === read)) return toEnd()
    letGo.current = keepInPlace(element, held.row, held.at, transcript.current, held.from)
  }, [firstId, following, toEnd])

  // Find in chat (opened from BotMenuSheet).
  const find = useBotChatFind({
    botId: bot.id,
    rows: shown,
    hasMore: Boolean(chat?.hasMore),
    loadOlder,
    scroller,
    reveal: (id) => {
      setFollowing(false)
      return revealMessage(id).finally(() => letGo.current?.())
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
  const pinnedKey = [...pinned.map((item) => `${item.kind}:${item.id ?? ''}`), ...waiting.flatMap((item) => (item.listed ? [] : [`question:${item.id}`]))].join(' ')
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
        const box = id ? rowIn(element, id)?.getBoundingClientRect() : undefined
        return box && box.bottom > top + 24 && box.top < view.bottom - 24
      }).join(' ')
    }
    if (visible === onScreenRef.current) return
    onScreenRef.current = visible
    setOnScreen(visible)
  }, [pinnedKey])
  useLayoutEffect(() => { measure() }, [measure, messages.length, allPending.length])
  // A page the bot's browser asks the owner to step in on is a row above the message box; its asks, questions and actions are cards.
  const needs = useMemo(() => botPageNeeds(bot, messages, onOpenBrowser), [bot, messages, onOpenBrowser])
  const inSight = new Set(onScreen.split(' '))
  const pinnedOff = pinned.filter((item) => !inSight.has(`${item.kind}:${item.id ?? ''}`))
  const waitingOff = waiting.filter((item) => !inSight.has(`question:${item.id}`))

  const sendDirect = useCallback(async (content: string, replyTarget?: BotChatQuote, files: readonly File[] = [], options?: BotSendOptions) => {
    const previous = failedSend.current
    const handover = handoverOf(`bot:${bot.id}`)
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
      ...(options?.quotes ? { quotes: [...options.quotes] } : {}),
    }
    setPending((current) => [...current, local])
    if (files.length) setOwnFiles((current) => new Map(current).set(admission.clientRequestId, files))
    setReplying(undefined)
    setError(undefined)
    followSent()
    const sending = bots.send(bot.id, content, replyTarget?.id, admission.clientRequestId, files, { ...options, after: chatRef.current && (chatRef.current.messages.at(-1)?.seq ?? 0) })
    const unsent = (failure: unknown) => {
      failedSend.current = admission
      setReplying((current) => current ?? replyTarget)
      setError(files.length && isBotsUnsupported(failure) ? 'Update Mousse on the computer to send files to bots from this phone.' : errorText(failure))
    }
    if (outbox) {
      // Through the outbox the message stays in the chat while it waits, and if it fails it stays there too, with why,
      // Retry and Delete (`failedSends`), also after the chat closes. The composer is free for the next message.
      // Its words are kept on the phone until then, with their computer (a phone that changes hands drops them): an app
      // closed while it waits finds them in the message box again.
      const draft = `bot:${bot.id}`
      holdUnsent(draft, admission.clientRequestId, content, nodeId)
      const drop = () => {
        releaseUnsent(draft, admission.clientRequestId)
        void forgetDraftOrigin(draft)
        setPending((current) => current.filter((message) => message.id !== local.id))
      }
      const settled = sending.then(
        (sent) => {
          drop()
          put([sent])
          return true
        },
        (failure: unknown) => {
          drop()
          // Taken back while it waited: `deleteSend` dropped its files.
          if (isTakenBack(failure)) return true
          // Refused before it reached the outbox: nothing keeps it, so it comes back here.
          const kept = outbox.items().some((item) => item.kind === 'bot.send' && item.key === admission.clientRequestId)
          if (!kept) forgetFiles(admission.clientRequestId)
          if (kept) return isLinkDown(failure) || isUnreachable(failure)
          // The phone changed hands meanwhile: the words were the last person's.
          if (handoverOf(`bot:${bot.id}`) !== handover) return false
          unsent(failure)
          // Its words go back to the end of the draft, after anything written since.
          if (content) setAddition((last) => ({ text: content, key: Math.max(Date.now(), (last?.key ?? 0) + 1), append: true }))
          return false
        },
      )
      // Voice chat hears whether the bot's computer refused the words: the reply they cut off then plays on.
      return options?.spoken ? settled : true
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
  }, [bot.id, bots, put, outbox, nodeId, forgetFiles, followSent])

  /** Sends a failed message again: the same key, files and reply, so a copy that landed after all is not doubled. */
  const retrySend = useCallback((key: string) => {
    toEnd()
    // The sent message goes into the chat at once, as a first send's does; a failure marks it not sent again.
    const again = outbox?.retry('bot.send', key)
    if (again) again.then((sent) => put([sent as BotChatMessage]), () => undefined)
  }, [outbox, put, toEnd])

  /**
   * Gives a failed message up, or takes back one that waits: it leaves the outbox, and its files leave this phone, the ones in memory and the copies in
   * the media cache (after any copy still being written).
   */
  const deleteSend = useCallback((key: string) => {
    const item = outbox?.items().find((entry) => entry.kind === 'bot.send' && entry.key === key)
    const count = (item && sendMetaOf(item, bot.id)?.attachments?.length) ?? 0
    outbox?.forget('bot.send', key)
    // The link came back as Delete was tapped: it is on its way, with its files.
    if (outbox?.items().some((entry) => entry.kind === 'bot.send' && entry.key === key)) return
    forgetFiles(key)
    if (nodeId) void forgetSentBotFiles(nodeId, bot.id, key, count)
  }, [outbox, bot.id, forgetFiles, nodeId])

  const runCommand = useCallback(async (text: string): Promise<boolean> => {
    const command = parseBotCommand(text)
    if (!command) return false
    toEnd()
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
          const { chat, work, watchers } = row ?? bot
          const stops: Array<Promise<unknown>> = [...(work ?? []), ...(watchers ?? [])].map(({ id }) => bots.stopWork(bot.id, id))
          if (chat) stops.push(bots.stop(bot.id, chat.activationId))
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
  }, [addNote, bot, bots, onOpenMemory, row, toEnd])

  const send = useCallback(async (text: string, extras: SendExtras & Pick<BotSendOptions, 'spoken'> = {}) => {
    const content = text.trim()
    const files = extras.files ?? []
    if (!content && !files.length) return false
    if (!replying && !files.length && parseBotCommand(content)) {
      await runCommand(content)
      return true
    }
    // A bot chat this phone sends to shows in other apps' share sheets (Android direct share).
    if (nodeId) noteSentTo({ kind: 'bot', nodeId, botId: bot.id }, bot.name)
    // A bot's quotes are words selected in this chat; a whole message is replied to by its id (`replying`).
    const quotes = quoteSourcesOf(extras.quotes ?? []).filter((source): source is SentQuoteSource => 'start' in source)
    return sendDirect(content, replying, files, extras.spoken || quotes.length ? { ...(extras.spoken ? { spoken: true } : {}), ...(quotes.length ? { quotes } : {}) } : undefined)
  }, [replying, runCommand, sendDirect, nodeId, bot.id, bot.name])

  // `/secform`: a share the computer kept shows as its chip once its line is in the chat (the computer posts it with the
  // names), and closes the form that sent it, not one opened since.
  const shared = useCallback((share: SecretShareView, opened: number) => {
    secretShares.put(share)
    setSecform((open) => (open?.opened === opened ? null : open))
  }, [secretShares])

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
  // It is offered only once the computer says it takes one (`net.info`); a probe that failed says nothing and is asked
  // again when the link comes back and on Save. Send stays available throughout.
  const [takesKeys, setTakesKeys] = useState<boolean>()
  const pendingKeyShares = useRef(new Map<string, string>())
  const probeTakesKeys = useCallback(async () => {
    const takes = bots.offersSecretShare ? await bots.offersSecretShare().catch(() => undefined) : false
    // An unknown answer keeps what was known before.
    if (takes !== undefined) setTakesKeys(takes)
    return takes
  }, [bots])
  useEffect(() => {
    if (live) void probeTakesKeys()
  }, [probeTakesKeys, live])
  const saveKey = useCallback(async (pasted: string, name: string): Promise<KeySaveResult> => {
    if (!((await probeTakesKeys()) ?? takesKeys)) return { ok: false, message: 'This computer can’t save keys for this bot yet. Nothing was saved.' }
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
      // Only a kept share is a save: one that already ended (a retry found it expired or revoked) is not.
      if (share.state !== 'saved') return { ok: false, message: 'That share has already ended. Press Save as secret to share it again.' }
      return { ok: true, name: share.names[0] ?? name }
    } catch (failure) {
      if (!(failure instanceof SecretShareUncertainError)) pendingKeyShares.current.delete(pasted)
      const plain = withoutValues(failure, [value, pasted])
      return { ok: false, message: withoutSecret(plain instanceof Error ? plain.message : undefined, value) }
    }
  }, [bot.id, bots, answerOf, secretShares, takesKeys, probeTakesKeys])
  const offersSave = !!takesKeys && !!bots.shareSecrets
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

  const retry = useCallback(() => {
    void bots.retry(bot.id).catch((failure) => botFailure(errorText(failure)))
  }, [bot.id, bots])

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
      if (!(await bots.exportMemory(bot.id, dir, askId))) put([await bots.answer(bot.id, askId, 'allow')])
      return undefined
    } catch (failure) {
      return errorText(failure)
    }
  }, [bot.id, bots, put])

  // Its address is on the bot's computer: a browser there reaches it, not this phone's.
  const serverAddress = useCallback((url: string) => { addNote(`Open ${url} on its computer.`, undefined, url) }, [addNote])

  const answerChainHold = useCallback(async (holdId: string, value: 'continue' | 'stop') => {
    await bots.answerChainHold!(bot.id, holdId, value)
  }, [bot.id, bots])

  const answerAction = useCallback(async (actionId: string, digest: string, value: 'send' | 'not_now', serverName: string): Promise<BotActionRefusal | null> => {
    if (!bots.answerAction) return { reason: 'unsupported', text: 'Update Mousse on the computer to answer actions from your phone.' }
    return bots.answerAction(bot.id, actionId, digest, value, { botName: bot.name, serverName })
  }, [bot.id, bot.name, bots])

  const answerQuestion = useCallback(async (questionId: string, answer: BotQuestionAnswer): Promise<boolean> => {
    if (!bots.answerQuestion) {
      botFailure('Update Mousse on the computer to tap answers from your phone.')
      return false
    }
    try {
      const result = await bots.answerQuestion(bot.id, questionId, answer)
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
  // A question picked above the message box: one that is not in the chat yet comes into it first.
  const showWaiting = useCallback(async (item: WaitingItem) => {
    try {
      if (item.listed) {
        const message = await bots.bringUp?.(bot.id, item.id)
        if (message) put([message])
      }
      await nextFrame()
      await showMessage(item.id)
    } catch (failure) {
      botFailure(errorText(failure))
    }
  }, [bots, bot.id, put, showMessage])
  const showQuote = useCallback((quote: QuoteRef) => { void showQuoted(quote) }, [showQuoted])
  const eligible = useMemo(() => selectableBotIds(rows, canReact), [rows, canReact])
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
  const goToRead = (key: string) => {
    const message = messages.find((candidate) => botSpeechKey(candidate.id) === key)
    return message && (() => show(message.id))
  }
  /** The owner's reaction on a held message: the bot's own ones take one, as their Add reaction. */
  const reactionOn = (picked: SelectedMessage): OwnReaction | undefined => {
    const message = canReact ? messages.find((candidate) => candidate.id === picked.id) : undefined
    if (!message || message.author !== 'bot' || message.systemLine) return undefined
    return { mine: reactionJournal.shown(bot.id, message), react: (emoji) => { void react(message.id, emoji) } }
  }
  const turnShown = row?.chat?.activationId
  const stop = useCallback(() => {
    void bots.stop(bot.id, turnShown).catch((failure) => botFailure(errorText(failure)))
  }, [bot.id, bots, turnShown])

  // What voice chat sends is marked spoken, so the bot answers in a way that reads well aloud.
  const { lines } = followedChat
  const voiceMessages = useMemo(() => botVoiceMessages(messages, pending, lines), [messages, pending, lines])
  const noteHeard = useCallback((parts: readonly HeardPart[]) => bots.noteHeard?.(bot.id, parts) ?? Promise.resolve(), [bot.id, bots])
  const onVoiceAsk = useCallback((listener: (ask: VoiceAsk) => void) => bots.onVoiceAsk?.(bot.id, listener) ?? (() => undefined), [bot.id, bots])
  const voiceAnswer = useCallback((askId: string, values: VoiceValues) => bots.voiceAnswer?.(bot.id, askId, values) ?? Promise.resolve(), [bot.id, bots])
  // Without the link nothing is asked: voice chat asks again when the link comes back (useVoiceLinkBack).
  const prepare = useCallback((current: () => boolean) => (live ? bots.prepare?.(bot.id, current) : undefined) ?? Promise.resolve(), [bot.id, bots, live])
  const waits = useMemo(() => chatWaits(unanswered, messages), [unanswered, messages])
  // A turn no person started answers nothing they said.
  const voice = useVoiceChat(speech, { working: working && !row?.chat?.fromBot, waiting: waits, messages: voiceMessages, send: (text) => send(text, { spoken: true }), stop, noteHeard, prepare, onVoiceAsk, voiceAnswer }, `bot:${bot.id}`)
  // What it asks of its own accord as they talk is said, as anything else it says.
  const askedAloud = useRef<AskedAloud>()
  useEffect(() => {
    if (!voice.open) {
      askedAloud.current = undefined
      return
    }
    askedAloud.current ??= { before: new Set(unanswered.map((message) => message.id)) }
    const next = nextAloud(askedAloud.current, unanswered)
    if (!next) return
    askedAloud.current.said = next
    bots.bringUp?.(bot.id, next).then((message) => { if (message) put([message]) }, () => undefined)
  }, [voice.open, unanswered, bots, bot.id, put])
  useVoiceLinkBack(voice, live)

  // The typing bubble is the bot's next message: it joins the group of the bot's message right above it.
  const lastRow = shown.at(-1)
  // Its next words are on screen as it writes them: no dots until it goes on to something else.
  const typed = writing.some(({ whole }) => !whole)
  const typingStarts = !(lastRow?.kind === 'message' && lastRow.message.author === 'bot')
  const style = { '--bot-colour': BOT_COLOUR_HEX[normalizeBotLook(bot.look).colour] } as CSSProperties
  const renderImage = useBotImageRenderer(bots, bot.id)
  const replyingAs = replying && quotedKinds.get(replying.id)
  const replyStrip = replying && (
    <div className="bot-quote bot-replying" data-author={replying.author} role="status" aria-label={`Replying to ${quoteOwner(replying, bot.name)}: ${quoteLine(replying, replyingAs)}`}>
      <QuoteLine quote={replying} as={replyingAs} botName={bot.name} />
      <button type="button" aria-label="Don't reply to this message" onPointerDown={(event) => event.preventDefault()} onClick={() => setReplying(undefined)}><X size={14} aria-hidden /></button>
    </div>
  )

  return (
    <SpeechProvider speech={speech} scope={`bot:${bot.id}`}>
    <LinkPreviewsContext.Provider value={session?.linkPreviews}>
    <BotLinkOpen.Provider value={live}>
    <BotFilesComputer.Provider value={nodeId}>
    <MarkdownImageRenderer.Provider value={renderImage}>
      <ShowQuotedContext.Provider value={showQuote}>
      <TimelineActionsContext.Provider value={appletActions}>
      <MessageSelectionContext.Provider value={selectionContext}>
        <div className="m-thread bot-chat" style={style}>
          <div ref={top} className="m-thread-top"><div className="m-thread-notice">{notice}</div></div>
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
              measure()
              // Not at the end: a short chat is moved there by the offline notice (useTopRoom), not by a reader looking for more.
              if (element.scrollTop < 80 && !isAtEnd(element) && chatRef.current?.hasMore && !olderFailed) void loadOlder()
            }}
          >
            <p className="m-sr-only" role="status" aria-live="polite">{announcementText(announcement)}</p>
            <div ref={transcript} className="bot-transcript" data-tasks-pill={tasksPill || undefined} role="log" aria-label={`${bot.name} messages`}>
              {!chat && !shown.length && !followedChat.failed && <div className="bot-load-state" role="status"><Loader2 size={14} className="m-sb-spin" aria-hidden />Loading messages…</div>}
              {!chat && followedChat.failed && (
                <div className="bot-load-state is-failed" role="status">
                  <span>Couldn’t load messages.</span>
                  <button type="button" onClick={() => followed.current?.retry()}>Retry</button>
                </div>
              )}
              {loadingOlder ? <p className="bot-loading-older" role="status"><LoadingEarlier /></p> : olderFailed && chat?.hasMore && (
                <p className="bot-loading-older" role="status">Couldn’t load earlier messages · <button type="button" onClick={() => void loadOlder()}>Retry</button></p>
              )}
              {chat && shown.length === 0 && (
                <div className="bot-empty">
                  <BotFace look={bot.look} state={botFaceState(bot)} size={104} view="full" moving />
                  <h2>{bot.name}</h2>
                  {bot.description && <p>{bot.description}</p>}
                </div>
              )}
              {shown.length > 0 && <OpeningRows content={transcript}>{shown.map((row, index) => {
                const place = places[index]!
                const day = place.day && <DayLine day={place.day} />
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
                              quote={false}
                              starts={true}
                              onReply={reply}
                              onShow={show}
                              onShowQuote={showQuote}
                              onAnswer={answer}
                              onExportMemory={exportMemory}
                              onServerAddress={serverAddress}
                              computerName={computerName}
                              onAnswerAction={answerAction}
                              onAnswerQuestion={answerQuestion}
                              onSnoozeReminder={snoozeReminder}
                              onResume={resume}
                              onOpenMemory={onOpenMemory}
                              onOpenThread={onOpenThread}
                              {...(openPage ? { onOpenPage: openPage } : {})}
                            />
                          ))}
                        </details>
                      ) : row.secretShare ? (
                        <SecretShareChip share={secretShares.get(row.secretShare)} onRevoke={revokeShare} />
                      ) : row.settings ? (
                        <BotSettingsLine id={row.id} card={row.settings} {...(live && bots.undoSettings ? { onUndo: undoSettings } : {})} />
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
                const sending = onItsWay.has(message.id)
                const isWriting = written.has(message.id)
                // A reply shows what it answers unless that is the message drawn right above it (not one folded there), or its
                // turn's message above it shows it already.
                const { at, quoted } = aboveTurn(shown, index, exchangeAt)
                const above = shown[at]
                const aboveRun = exchangeAt.get(at)
                const aboveFolded = Boolean(aboveRun && aboveRun !== exchange && !runOpen(aboveRun))
                const quote = Boolean(message.replyTo) && !quoted && (sending || aboveFolded || !((above?.kind === 'message' && above.message.id === message.replyTo!.id) || (above?.kind === 'system' && above.of === message.replyTo!.id)))
                return (
                  <Fragment key={messageKey(message)}>
                    {lead}
                    <Message
                      bot={bot}
                      repeats={sending ? undefined : repeatsOf.get(message.id)}
                      allBots={allBots}
                      bots={bots}
                      message={message}
                      linked={message.applets?.length ? live : undefined}
                      marks={marks.get(message.id)}
                      pending={sending}
                      localFiles={sending ? pendingFiles.get(message.id) : undefined}
                      upload={sending ? (failedSends.has(message.id) ? 'failed' : uploadStates.get(message.id) ?? (live ? 'sending' : 'waiting')) : undefined}
                      uploadKey={sending ? message.id.slice('pending:'.length) : undefined}
                      onRetrySend={sending && outbox ? retrySend : undefined}
                      settled={message.error?.action?.kind === 'resume' && message.id !== resumeOn}
                      found={find.open && find.currentMessageId === message.id}
                      newest={isWriting || message.id === newestReply}
                      quote={quote}
                      quotedAs={quote ? quotedKinds.get(message.replyTo!.id) : undefined}
                      starts={place.starts}
                      writing={isWriting}
                      onReply={sending || isWriting ? undefined : reply}
                      onShow={show}
                      onShowQuote={showQuote}
                      onAnswer={answer}
                      onExportMemory={exportMemory}
                      onServerAddress={serverAddress}
                      computerName={computerName}
                      onAnswerAction={answerAction}
                      onAnswerQuestion={answerQuestion}
                      onSnoozeReminder={snoozeReminder}
                      onResume={resume}
                      onRetry={retryOn && message.id === retryOn.messageId ? retry : undefined}
                      onOpenMemory={onOpenMemory}
                      onOpenThread={onOpenThread}
                      {...(openPage ? { onOpenPage: openPage } : {})}
                      reaction={message.author === 'bot' ? reactionJournal.shown(bot.id, message) : undefined}
                      reactionPhase={message.author === 'bot' ? reactionJournal.get(bot.id, message.id)?.phase : undefined}
                      onReact={canReact && message.author === 'bot' && !sending && !isWriting ? react : undefined}
                    />
                    {failedSends.has(message.id)
                      ? <FailedSendLine error={failedSends.get(message.id)!.error} onRetry={() => retrySend(failedSends.get(message.id)!.key)} onDelete={() => deleteSend(failedSends.get(message.id)!.key)} />
                      : !isWriting && (place.ends || onItsWayEnds(index) || waitsForLink(message.id)) && <GroupTime message={message} pending={sending} waiting={sending && !live} media={sending && !!pendingFiles.get(message.id)?.some(isLocalMediaFile)}
                          onDelete={waitsForLink(message.id) ? () => deleteSend(message.id.slice('pending:'.length)) : undefined} />}
                  </Fragment>
                )
              })}</OpeningRows>}
              {retryOn && !retryOn.messageId && <StoppedLine onRetry={retry} />}
              {working && !typed && <TypingBubble bot={bot} offline={offline} status={asking ? asking[0]!.toUpperCase() + asking.slice(1) : turnStatus} starts={typingStarts} />}
              {bot.state === 'paused' && (
                <p className="bot-paused-line" role="status">
                  {(pauseLine ?? (bot.stateText.startsWith('Paused') ? bot.stateText : 'Paused')).replace(/\.$/, '')}. <button type="button" onClick={resume}>Resume</button>
                </p>
              )}
            </div>
          </div>
          <div ref={composerArea} className="m-thread__composer bot-chat__composer">
            {tasksPill && onOpenTasks && <BotTasksButton botId={bot.id} tasks={bot.tasks} onOpen={onOpenTasks} />}
            {rows.length > 0 && <JumpToLatest news={unseen} shown={unseen || away} onClick={toEnd} />}
            <BubbleRoom on={jobs.length > 0} conversation={transcript} land={land} />
            <BotBoxBar
              bot={bot}
              pinned={pinnedOff}
              onShow={show}
              waiting={live ? waitingRows({
                items: waitingOff, asking: waitingOff.length < waiting.length, onShow: (item) => void showWaiting(item),
                onAnswer: (item) => answerQuestion(item.questionId!, { choice: item.answer! }),
              }) : []}
              {...(bots.answerChainHold ? { onAnswerHold: answerChainHold } : {})}
              secrets={{
                requests: secretRequests.requests, status: secretRequests.status, support: secretRequests.support, elsewhere: secretRequests.elsewhere,
                computerName, scope: `${nodeId}:${secretPlace}`, threadId: secretPlace, idle: !working, onAnswer: answerSecret,
              }}
              error={error}
              onDismissError={() => setError(undefined)}
              needs={needs}
              jobs={jobs}
              {...(onOpenWork ? { onOpenWork: () => onOpenWork() } : {})}
              behind={behind}
              problem={problem}
              onRetry={() => followed.current?.retry()}
              goTo={goToRead}
            />
            {/* /secform: the values go once to the bot's computer, for the bot, never into the chat or the composer. */}
            {secform && (
              <SecformCard
                key={secform.opened}
                fields={secform.fields}
                usableBy={`${bot.name} only`}
                {...(computerName ? { storedOn: computerName } : {})}
                onCancel={() => setSecform(null)}
                onSave={(submission) => shareSecrets(submission, secform.opened)}
                onCheck={(sent) => checkShared(sent, secform.opened)}
              />
            )}
            <SelectionActions source={scroller} />
            {/* What is said in a voice chat goes to the message picked to reply to too. */}
            {voice.open ? <>{replyStrip}<VoiceChatBar voice={voice} speech={speech} /></> : <Composer
              key={bot.id}
              active={working}
              placeholder={`Message ${bot.name}`}
              draftKey={`bot:${bot.id}`}
              draftOrigin={nodeId}
              prefill={composerPrefill}
              replying={replyStrip}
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
            <MessageDock selection={selection} picked={picked} onReply={(message) => replyById(message.id)} readAloud={readAloud} reactionOn={reactionOn} />
          </div>
        </div>
      </MessageSelectionContext.Provider>
      </TimelineActionsContext.Provider>
      </ShowQuotedContext.Provider>
    </MarkdownImageRenderer.Provider>
    </BotFilesComputer.Provider>
    </BotLinkOpen.Provider>
    </LinkPreviewsContext.Provider>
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
