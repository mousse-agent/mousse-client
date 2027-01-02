// The thread timeline, after the desktop's MessageList (agent-elements/message-list.tsx): turns
// of a user message and its replies, consecutive tool activity collapsed into groups, a
// "Working for…" line, per-message actions, the turn's file changes, and the end-of-thread
// states (interrupted, failed, provider unreachable, questions waiting).
import { memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type Ref, type RefObject } from 'react'
import type { ChatApplet, ChatItem, PendingQuestions, QuestionAnswers, SteerWait, SteerWaitRef, ThreadDisplayState, TurnEnd } from '../../connection/types'
import { normalizeToolName } from '../../connection/timelineItems'
import { copyText, safeHref } from './actions'
import { activeMs, type WaitSpan } from './activeTime'
import { KeepReading, OpeningContext, rowOf, useOpening } from '../lib/readingPlace'
import { collapseUsageLimits, isUsageLimitError, usageLimitLine } from '../lib/usageLimit'
import { ChevronUp, Pause, WifiOff } from '../components/icons'
import { ReportButton } from '../reports/ReportButton'
import { SecretShareChip, SecretSharesContext } from '../bots/SecretShareChip'
import { plainErrorMessage } from '../lib/plainError'
import { showToast } from '../toast/toastStore'
import { BoxedRowsContext, LiveRunBodyContext, PLAN_APPROVAL_PREFIX, RecoveredFailuresContext, TimelineActionsContext, useOfflineComputer, useTimelineActions, type TimelineActions } from './context'
import { WORKING_PHASES } from '../hooks/useThread'
import { HEADLINE_MS, useHeldStep } from './heldStep'
import { SoftSwap } from './SoftSwap'
import {
  answerViews,
  describeTurnProgress,
  foldTurnWork,
  formatResponseTime,
  formatTimestamp,
  formatTokens,
  formatTokensPerSecond,
  formatDurationLong,
  formatDurationShort,
  formatSpanShort,
  formatWorkedFor,
  formatWorkingFor,
  groupTurns,
  isActivity,
  isLiveThought,
  isRunningCall,
  isWorkCompaction,
  isWorkNotice,
  liveRunOf,
  liveThoughtText,
  isModelSwitch,
  plainResultText,
  progressThinks,
  progressWords,
  recoveredFailures,
  EARLIER_NOTE_ID,
  isPartial,
  runningFrom,
  segmentReplies,
  settleFinishedTurn,
  shortPath,
  showsMore,
  thoughtHeadline,
  threadImages,
  toolFailed,
  turnEdits,
  turnSections,
  waitingSteersFrom,
  workedMs,
  workGroupHeading,
  workGroupIcon,
  type FoldRow,
  type Segment,
  type Turn,
  type TurnNow,
  type TurnSection,
} from './format'
import { Bot, Check, ChevronRight, CircleX, ThinkingIcon, Copy, FileText, Folder, Globe, Image as ImageIcon, Info, Link, Monitor, MessageSquare, RowSubagent, SteerIcon, X } from './icons'
import { Markdown } from './Markdown'
import { AnswerRow } from './AnswerRow'
import { AgentMessageGroup, AgentMessageRow, isNoticeItem, NoticeMessage, SystemLineText } from './NoticeMessage'
import { PersonMarkdown } from './PersonText'
import { copiedLinkText } from '../../connection/linkPreview'
import { useLinkCard } from '../links/LinkPreview'
import { FoldedText, PERSON_FOLD } from '../components/FoldedText'
import { ImageGalleryContext } from './ImageLightbox'
import { ReplyFiles } from './ReplyFiles'
import { ReplyPlaceContext, ReplyText, type ReplyPlace } from './ReplyText'
import { SentAttachments } from './SentFiles'
import { ReplyImageMessage, ReplyPictures, ThreadPicturesContext } from './replyImageSources'
import { AppletCard, AppletPending } from './AppletCard'
import { keepInPlace } from '../lib/keepInPlace'
import { scrollerOf } from '../lib/scrollerOf'
import { ReadAloudButton } from '../speech/readAloud'
import { isApprovalRequest } from './approvalPrompt'
import { QuestionPrompt } from './QuestionPrompt'
import type { AnswerStatus } from '../../connection/answerSender'
import { ReplyChip, WithSentQuotes } from '../components/SentQuotes'
import { ownWords } from '../lib/quoteMatch'
import { MessageDock } from '../components/MessageDock'
import { MessageSelectionContext, SelectMessageButton, SelectMessagesButton, SwipeReplyMark, useMessageRow, useMessageSelection, type SelectedMessage } from '../components/MessageSelection'
import { composerFor } from '../components/SelectionReplyButton'
import { COMPOSER_QUOTE_EVENT, leadingReply, quoteTextOf, type ComposerQuoteDetail } from '../lib/composerQuotes'
import { DiffStat, PlanCard, Shimmer, Spinner, SubagentGroup, ToolGroup, ToolIcon, ToolItem, useNow } from './ToolCards'
import { Collapse } from '../components/Collapse'
import { GlideFold } from '../components/GlideFold'
import { Spinner as LoadingSpinner } from '../components/primitives'
import { subagentStarts, TurnProvider, turnProviders } from '../lib/subagentProvider'
import { STEER_ROW_PREFIX, steerRowKey, steerWaitWords } from '../lib/steersOnTheWay'
import { OUTGOING_ROW_PREFIX, OutgoingRow } from './OutgoingMessages'
import { SendingClock } from '../components/SendingClock'

// ---- Message actions ----

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="m-tl-action"
      aria-label={copied ? 'Copied' : label}
      data-pinned={copied || undefined}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        })
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  )
}

function MetadataButton({ item }: { item: ChatItem }) {
  const [open, setOpen] = useState(false)
  const meta = item.meta
  if (!meta) return null
  return (
    <span className="m-tl-meta">
      <button type="button" className="m-tl-action" aria-label="Response metadata" aria-expanded={open} data-pinned={open || undefined} onClick={() => setOpen((value) => !value)}>
        <Info size={14} />
      </button>
      {open && (
        <div className="m-tl-meta__panel" role="dialog" aria-label="Response metadata">
          <div className="m-tl-meta__title">
            Response metadata
            <button type="button" className="m-tl-meta__close" aria-label="Close" onClick={() => setOpen(false)}>
              <X size={12} />
            </button>
          </div>
          <dl>
            <dt>Model</dt>
            <dd>{meta.modelName || 'Unavailable'}</dd>
            <dt>Time taken</dt>
            <dd>{formatResponseTime(meta.totalResponseTimeMs)}</dd>
            <dt>Tokens</dt>
            <dd>{formatTokens(meta.tokensUsed)}</dd>
            <dt>Speed</dt>
            <dd>{meta.tokensPerSecond === undefined ? 'Unavailable' : `${formatTokensPerSecond(meta.tokensPerSecond)} tok/s`}</dd>
          </dl>
        </div>
      )}
    </span>
  )
}

// ---- User messages ----

const REFERENCE_ICONS = { file: FileText, project: Folder, thread: MessageSquare, terminal: Monitor, browser: Globe, agent: Bot } as const

/**
 * A message in a user's place: yours, another thread's agent's, or Mousse's notice to the agent. One of yours with
 * pictures or files still on its way is drawn as it goes up (OutgoingMessages.tsx).
 */
function UserMessage({ item, unfold }: { item: ChatItem; unfold?: Unfold }) {
  if (item.id.startsWith(OUTGOING_ROW_PREFIX)) return <OutgoingRow id={item.id} />
  if (item.agent && !isNoticeItem(item)) return <AgentMessage item={item} unfold={unfold} />
  return isNoticeItem(item) ? <NoticeMessage item={item} /> : <PersonMessage item={item} />
}

/** Set anew when the view is sent to a message of a turn (`itemId`): what folds it away opens, and with `open` the message's own line too. */
type Unfold = { at: number; itemId: string; open?: boolean }

const personTail = (text: string) => <PersonMarkdown text={text} />

/** `grouped`: one of a block of steers (SteerGroup), which carries the steer mark and the row of actions for them all. */
const PersonMessage = memo(function PersonMessage({ item, grouped = false }: { item: ChatItem; grouped?: boolean }) {
  const images = item.images ?? []
  const references = item.references ?? []
  const files = item.files ?? []
  // A message that opens with a quote is a reply: the quote is a chip above it, the rest its words.
  const reply = useMemo(() => leadingReply(item.text), [item.text])
  const text = reply ? reply.body : item.text
  const hasText = !!text.trim()
  const link = useLinkCard(text)
  const attached = images.length > 0 || files.length > 0
  const row = useMessageRow(item.id)
  return (
    <div ref={row.ref} className={`m-tl-user${row.className}`} style={row.style} data-testid="chat-item" data-role="user" data-item-id={item.id} data-steered={item.steered || undefined} data-steering={item.steering || undefined}>
      <SwipeReplyMark />
      {item.steered && !grouped && <SteerMark />}
      <References references={references} />
      {reply && <ReplyChip text={reply.quote} messageId={item.id} className="m-tl-user__reply" />}
      {(hasText || attached) && (
        <div className="m-tl-user__message">
          {/* What was sent with it, as one row of tiles that scrolls sideways, then the words in their bubble. */}
          {attached && <SentAttachments {...pictureOwner(item)} images={images} files={files} />}
          {hasText && (
            <div className="m-tl-user__bubble">
              {link.card}
              {link.words && (
                <div className="m-tl-user__text" data-words="0">
                  <FoldedText text={link.words} shape={PERSON_FOLD} reveal={row.picking} renderTail={personTail}>
                    <WithSentQuotes text={link.words} messageId={item.id} render={(part) => <PersonMarkdown text={part} />} />
                  </FoldedText>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {item.handedFiles && <ReplyFiles files={item.handedFiles} messageId={item.id} />}
      {!grouped && <UserToolbar items={[item]} />}
    </div>
  )
})

/** The message the computer keeps a row's pictures with: a steer the reply has not read yet is still the queued one. */
const pictureOwner = (item: ChatItem) => (item.id.startsWith(STEER_ROW_PREFIX) ? { messageId: item.queueItemId ?? item.id, queued: true } : { messageId: item.id })

/** What a message points at (a file, a thread, a page), as pills. */
function References({ references }: { references: NonNullable<ChatItem['references']> }) {
  if (!references.length) return null
  return (
    <div className="m-tl-user__pills">
      {references.map((reference, index) => {
        const Icon = REFERENCE_ICONS[reference.kind as keyof typeof REFERENCE_ICONS] ?? Link
        return (
          <span key={`r${index}`} className="m-tl-pill" title={reference.path ?? reference.url ?? reference.title}>
            <Icon size={14} /> {reference.title}
          </span>
        )
      })}
    </div>
  )
}

/**
 * What another thread's agent or a bot sent into the thread: one quiet line (`AgentMessageRow`), not a bubble, so the
 * chat stays between you and your agent. It opens on the whole message with its files and the actions of any message.
 */
const AgentMessage = memo(function AgentMessage({ item, unfold }: { item: ChatItem; unfold?: Unfold }) {
  const images = item.images ?? []
  const references = item.references ?? []
  const files = item.files ?? []
  const row = useMessageRow(item.id)
  const attachments = [...files.map((file) => file.name), ...images.map((image) => image.name), ...references.map((reference) => reference.title)]
  return (
    <div ref={row.ref} className={`m-tl-user m-tl-user--agent${row.className}`} style={row.style} data-testid="chat-item" data-role="user" data-item-id={item.id} data-steered={item.steered || undefined} data-steering={item.steering || undefined}>
      <SwipeReplyMark />
      <AgentMessageRow
        agent={item.agent!}
        preview={plainResultText(item.text) || (attachments.length > 1 ? `${attachments.length} attachments` : (attachments[0] ?? ''))}
        reveal={(unfold?.open && unfold.itemId === item.id && unfold) || row.picking}
      >
        {(images.length > 0 || files.length > 0) && <SentAttachments {...pictureOwner(item)} images={images} files={files} />}
        <References references={references} />
        {item.text.trim() && (
          <div className="m-notice__words" data-words="0">
            <FoldedText text={item.text} shape={PERSON_FOLD} reveal={row.picking} renderTail={personTail}>
              <WithSentQuotes text={item.text} messageId={item.id} render={(part) => <PersonMarkdown text={part} />} />
            </FoldedText>
          </div>
        )}
        <UserToolbar items={[item]} />
      </AgentMessageRow>
    </div>
  )
})

/** The mark over a message, or a block of them, sent into the reply while it ran (the native app's SteerLabel). */
function SteerMark() {
  return (
    <div className="m-tl-steer" title="Sent into the reply while it ran">
      <SteerIcon size={14} aria-hidden="true" />
      <span className="m-sr-only">Steered: sent into the reply while it ran</span>
    </div>
  )
}

/**
 * What steers wait for and for how long, with Send now while the computer can cut the wait short. Its words say what
 * that does on every agent: the agent stops what it is doing. What becomes of a running command differs by agent, and
 * the computer does not say.
 */
function SteerWaitLine({ wait }: { wait: SteerWait }) {
  const { sendSteersNow } = useTimelineActions()
  const offline = useOfflineComputer() !== undefined
  const now = useNow(wait.since !== undefined)
  /** The wait that was tapped: another one has its own button. */
  const [sending, setSending] = useState<number>()
  const { sendNow } = wait
  const words = steerWaitWords(wait)
  const waited = now !== undefined && wait.since !== undefined ? now - wait.since : 0
  const busy = !!sendNow && sending === sendNow.waitRev
  return (
    <>
      <span className="m-tl-toolbar__time m-tl-steering" title={words}>{words}</span>
      {/* Not read out: it counts up. Whole minutes from the first on. */}
      {waited >= 1000 && <span className="m-tl-toolbar__time m-tl-steer-since" aria-hidden="true">· {formatDurationShort(waited < 60_000 ? waited : waited - (waited % 60_000))}</span>}
      {sendNow && sendSteersNow && !offline && (
        <button type="button" className="m-tl-steer-now" disabled={busy} onClick={() => {
          setSending(sendNow.waitRev)
          void sendSteersNow(sendNow).then((sent) => { if (!sent) setSending(undefined) })
        }}>{busy ? 'Sending…' : 'Stop and send now'}</button>
      )}
    </>
  )
}

/**
 * The time, Copy and Select under a message of yours, or under a block of steers for them all: the newest one's time,
 * and all their words. While steers still wait for the reply to take them (`steering`), a quiet "Steering…", or what
 * they wait for once the computer has said (`SteerWaitLine`), stands in its place.
 */
function UserToolbar({ items }: { items: ChatItem[] }) {
  const last = items[items.length - 1]
  const wait = items.find((item) => item.steerWait)?.steerWait
  if (last.steering)
    return (
      <div className="m-tl-toolbar m-tl-toolbar--user">
        {wait ? <SteerWaitLine wait={wait} /> : <span className="m-tl-toolbar__time m-tl-steering">Steering…</span>}
      </div>
    )
  const words = items.map((item) => item.text.trim()).filter(Boolean).join('\n\n')
  return (
    <div className="m-tl-toolbar m-tl-toolbar--user">
      {last.createdAt > 0 && <time className="m-tl-toolbar__time" dateTime={new Date(last.createdAt).toISOString()}>{formatTimestamp(last.createdAt)}{last.sending && <SendingClock />}</time>}
      {words && <CopyButton text={copiedLinkText(items.length === 1 ? last.text : words)} />}
      {words && (items.length === 1 ? <SelectMessageButton id={last.id} /> : <SelectMessagesButton ids={items.map((item) => item.id)} />)}
    </div>
  )
}

/**
 * Messages steered into the reply one after another by one sender (steer-group.tsx): one block where they entered it,
 * under one steer mark, the bubbles stacked tight, with one time and one row of actions under the last. A single steer
 * is a block of one, so a second one joins it in place. Agents' messages that came in this way are no steers of yours:
 * each is its own line, several behind one.
 */
function SteerGroup({ items, unfold }: { items: ChatItem[]; unfold?: Unfold }) {
  if (items[0]!.agent) {
    const rows = items.map((item) => <AgentMessage key={steerRowKey(item.id)} item={item} unfold={unfold} />)
    return rows.length === 1 ? rows[0]! : (
      <AgentMessageGroup agents={items.map((item) => item.agent!)} reveal={items.some((item) => item.id === unfold?.itemId) && unfold}>{rows}</AgentMessageGroup>
    )
  }
  return (
    <div className="m-tl-steers" role="group" aria-label={items.length > 1 ? 'Steered messages' : 'Steered message'} data-steered data-steering={items[0]!.steering || undefined}>
      <SteerMark />
      {items.map((item) => <PersonMessage key={steerRowKey(item.id)} item={item} grouped />)}
      <UserToolbar items={items} />
    </div>
  )
}

// ---- Assistant and system rows ----

/** The title of a failed request: the provider's own refusal, or Mousse's (mousseToUI.ts errorTitle). */
export function errorTitle(code: string | undefined): string {
  if (code === 'provider_usage_limit') return 'Usage limit reached'
  return code?.startsWith('provider_') ? 'Provider error' : 'Request failed'
}

/** A message and the reference it was logged under at its end (`… Reference: 1ecec6b5-…`), apart. */
export function splitErrorReference(message: string): { text: string; reference?: string } {
  const match = /\s*Reference:\s*(\S+)\s*$/.exec(message)
  if (!match) return { text: message.trim() }
  return { text: message.slice(0, match.index).trim(), reference: match[1] }
}

/**
 * A failed request (error-message.tsx): the title in the danger colour, then the message as the provider or Mousse
 * gave it, and the reference it was logged under on a quiet line.
 */
function ErrorBox({ title = 'Request failed', message, code }: { title?: string; message: string; code?: string }) {
  const { text, reference } = splitErrorReference(message)
  return (
    <div className="m-tl-error" role="alert">
      <CircleX size={16} className="m-tl-error__icon" />
      <div>
        <div className="m-tl-error__title">{title}</div>
        <div className="m-tl-error__message">{text}</div>
        {reference && <div className="m-tl-error__meta">Reference {reference}</div>}
        <ReportButton error={{ title, message, ...(reference ? { reference } : {}), ...(code ? { code } : {}), surface: 'thread' }} />
      </div>
    </div>
  )
}

/**
 * A request a provider's usage limit refused: one quiet line with when it goes on, not a red error. The computer
 * waits for the reset and carries on by itself; the phone never retries.
 */
function UsageLimitNote({ error }: { error: { resetsAt?: number; estimated?: boolean } }) {
  return (
    <div className="m-tl-limit" role="status" data-testid="usage-limit">
      <Pause size={14} aria-hidden="true" className="m-tl-limit__icon" />
      <span>{usageLimitLine(error)}</span>
    </div>
  )
}

function ThreadApplet({ applet }: { applet: ChatApplet }) {
  const placeOf = useContext(ThreadPicturesContext)?.appletPlace
  const { appletId, revisionId } = applet
  const place = useMemo(() => placeOf?.({ appletId, revisionId }), [placeOf, appletId, revisionId])
  return <AppletCard applet={applet} place={place} />
}

const AssistantMessage = memo(function AssistantMessage({ item, live }: { item: ChatItem; live: boolean }) {
  const streaming = item.status === 'streaming' && live
  const showActions = !streaming && !item.incomplete && item.status !== 'streaming' && !!item.text.trim()
  const row = useMessageRow(item.id)
  const pictures = useMemo(() => ({ sizes: item.pictures, writing: streaming }), [item.pictures, streaming])
  // The last words are still written out a moment after the reply ended. What stands under them keeps its room meanwhile.
  const [writing, setWriting] = useState(false)
  const lastWords = item.parts ? item.parts.map((part) => part.type === 'text' && !!part.text.trim()).lastIndexOf(true) : 0
  const words = (text: string, index: number) => (
    <ReplyText key={`t${index}`} text={text} part={index} arriving={streaming && index === lastWords} cut={!!item.incomplete || !!item.error} shorten={!row.picking} onWriting={index === lastWords ? setWriting : undefined} />
  )
  return (
    <ReplyImageMessage.Provider value={item.id}>
    <ReplyPictures.Provider value={pictures}>
    <div ref={row.ref} className={`m-tl-assistant${row.className}`} style={row.style} data-testid="chat-item" data-role="assistant" data-item-id={item.id} data-status={item.status} aria-busy={streaming || writing || undefined}>
      {showActions && <SwipeReplyMark />}
      {item.parts ? (
        item.parts.map((part, index) =>
          part.type === 'applet' ? (
            <ThreadApplet key={`a${index}`} applet={part.applet} />
          ) : part.type === 'applet-pending' ? (
            <AppletPending key={`p${index}`} />
          ) : part.text.trim() ? words(part.text, index) : null,
        )
      ) : item.text.trim() && words(item.text, 0)}
      {item.handedFiles && <ReplyFiles files={item.handedFiles} messageId={item.id} />}
      {item.error && (isUsageLimitError(item.error) ? <UsageLimitNote error={item.error} /> : <ErrorBox title={errorTitle(item.error.code)} message={item.error.message} code={item.error.code} />)}
      {item.incomplete && !streaming && <div className="m-tl-note">This reply stopped before it finished.</div>}
      {showActions && (
        <div className="m-tl-toolbar" data-waits={writing || undefined}>
          <CopyButton text={item.text} />
          <ReadAloudButton text={item.text} speechKey={item.id} toolbar />
          <MetadataButton item={item} />
          <SelectMessageButton id={item.id} />
        </div>
      )}
    </div>
    </ReplyPictures.Provider>
    </ReplyImageMessage.Provider>
  )
})

/**
 * A model switch or a thread transfer (the desktop's ContextHandoffMarker): what happened in small type, then the
 * models by name. A change of only the reasoning level is one line ("Reasoning: Medium → High").
 */
function HandoffRow({ item }: { item: ChatItem }) {
  const handoff = item.handoff
  const status = handoff?.status ?? 'Model changed'
  const to = handoff?.to || 'Model'
  const label = handoff?.from ? `${status}: ${handoff.from} to ${to}` : `${status}: ${to}`
  if (status === 'Reasoning' && handoff?.from)
    return (
      <div className="m-tl-handoff" role="status" aria-label={label} data-testid="chat-item" data-role="system">
        <span className="m-tl-handoff__status">Reasoning:</span>
        <span className="m-tl-handoff__models"><span>{handoff.from}</span><span aria-hidden>→</span><span>{to}</span></span>
      </div>
    )
  return (
    <div className="m-tl-handoff m-tl-handoff--stacked" role="status" aria-label={label} data-testid="chat-item" data-role="system">
      <span className="m-tl-handoff__status">{status}</span>
      <span className="m-tl-handoff__models">
        {handoff?.from && <><span>{handoff.from}</span><span aria-hidden>→</span></>}
        <span>{to}</span>
      </span>
    </div>
  )
}

/** The line of the secrets the person shared with the thread (`/secform`): names, state and Revoke. */
function SecretShareRow({ share }: { share: NonNullable<ChatItem['secretShare']> }) {
  const shares = useContext(SecretSharesContext)
  const revoke = async (shareId: string) => {
    try {
      await shares?.revoke(shareId)
    } catch (cause) {
      showToast({ key: `secret-share:${shareId}`, tone: 'error', message: plainErrorMessage(cause) })
    }
  }
  return (
    <div data-testid="chat-item" data-role="system">
      <SecretShareChip share={shares?.get(share.shareId)} names={share.names} onRevoke={revoke} />
    </div>
  )
}

function SystemRow({ item, live }: { item: ChatItem; live: boolean }) {
  const offline = useOfflineComputer()
  if (item.secretShare) return <SecretShareRow share={item.secretShare} />
  switch (item.kind) {
    case 'compaction': {
      // One a person started runs with no turn. Out of reach, it may be over: nothing turns, as with a turn's work.
      const running = item.status === 'streaming'
      const compacting = running && !offline
      return (
        <div className="m-tl-chrome m-tl-row" data-testid="chat-item" data-role="system" data-animating={compacting || undefined}>
          <div className="m-tl-row__header">
            <span className="m-tl-row__icon">{compacting ? <Spinner size={16} /> : running ? <WifiOff size={16} /> : <Check size={16} />}</span>
            <Shimmer active={compacting} words={compacting ? 'Compacting context…' : running ? `Was compacting when ${offline} went offline` : item.text.trim().split('\n')[0] || 'Context compacted'} className="m-tl-row__label m-tl-row__label--alone" />
          </div>
        </div>
      )
    }
    case 'handoff':
      return (
        <HandoffRow item={item} />
      )
    case 'warning':
      return (
        <div className="m-tl-warning" data-testid="chat-item" data-role="system">
          <Markdown text={item.text} />
        </div>
      )
    case 'progress':
      return (
        <div className="m-tl-progress" data-testid="chat-item" data-role="system">
          <Markdown text={item.text} />
        </div>
      )
    default:
      return (
        <div className={`m-tl-system${item.status === 'error' ? ' m-tl-system--error' : ''}`} data-testid="chat-item" data-role="system">
          <SystemLineText text={item.text} />
        </div>
      )
  }
}

/** Items from older code paths name a tool but carry no call; show them as a generic tool. */
function withTool(item: ChatItem): ChatItem {
  if (item.tool || item.role !== 'tool') return item
  const name = item.toolName || 'tool'
  const [title = '', ...rest] = item.text.split('\n')
  const subject = title.replace(/^\$\s*/, '')
  const input = { file_path: subject, command: subject, pattern: subject }
  return { ...item, kind: 'tool', tool: { name: normalizeToolName(name), rawName: name, title: name, summary: title, details: [], input, output: [title, ...rest].join('\n') } }
}

function ReplyItem({ item: raw, live, nested }: { item: ChatItem; live: boolean; nested?: ChatItem[] }) {
  if (raw.role === 'user') return <UserMessage item={raw} />
  const item = withTool(raw)
  if (item.kind === 'plan' && item.plan)
    return <PlanCard id={item.id} title={item.plan.title} markdown={item.plan.markdown} running={item.status === 'streaming' && live} />
  if (item.kind === 'thinking' || item.kind === 'tool' || item.role === 'tool')
    return (
      <div data-testid="chat-item" data-role="tool">
        <ToolItem item={item} live={live} nested={nested} />
      </div>
    )
  if (item.role === 'system' && isUsageLimitError(item.error))
    return (
      <div data-testid="chat-item" data-role="system">
        <UsageLimitNote error={item.error!} />
      </div>
    )
  if (item.role === 'system' || item.kind === 'compaction' || item.kind === 'handoff' || item.kind === 'progress' || item.kind === 'warning')
    return <SystemRow item={item} live={live} />
  return <AssistantMessage item={item} live={live} />
}

// ---- Turn decorations ----

const NO_WAITS: readonly WaitSpan[] = []

function WorkStatus({
  live,
  atWork,
  startedAt,
  waits = NO_WAITS,
  durationMs,
  fold,
  end,
  continued = false,
  foldedReplies = 0,
  foldedSubagents = 0,
  onClose,
}: {
  live: boolean
  /** Whether a running turn was last known to work, not only to be on its way or waiting on the person. */
  atWork: boolean
  startedAt?: number
  /** When a running turn waited on the person: no part of its time, so the clock stands while it waits. */
  waits?: readonly WaitSpan[]
  durationMs?: number
  /** A finished turn whose work folds behind this line: the line opens it in place ("Worked for 32s ›"). */
  fold?: { open: boolean; onToggle: () => void }
  /** A finished turn that a Stop, a restart or a crash cut off: "Stopped after 32s". */
  end?: TurnEnd
  /** The line over what a wake-up made a finished turn say after its first answer. */
  continued?: boolean
  /** How many replies with text the fold hides, so an earlier answer is not missed. */
  foldedReplies?: number
  /** How many subagents the fold hides. */
  foldedSubagents?: number
  /** Closes the older answer under this line, which is one row again. */
  onClose?: (button: HTMLElement) => void
}) {
  const offline = useOfflineComputer()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live || offline) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live, offline])
  if (live && offline) {
    return (
      <div className="m-tl-work" data-testid="work-status">
        <span className="m-tl-work__label m-tl-work__label--offline">{atWork ? `Was working when ${offline} went offline` : `${offline} is offline`}</span>
      </div>
    )
  }
  if (live) {
    const elapsed = startedAt ? activeMs(startedAt, Math.max(startedAt, now), waits) : undefined
    if (elapsed === undefined) return null
    return (
      <div className="m-tl-work" data-testid="work-status" data-live>
        <span className="m-tl-work__label" title={`Working for ${formatDurationLong(elapsed)}`}>{formatWorkingFor(elapsed)}</span>
      </div>
    )
  }
  // A turn with work to open always has its line, even with no time to show.
  if (durationMs === undefined && !end && !fold && !onClose) return null
  const finished = <FinishedLabel durationMs={durationMs} end={end} continued={continued} />
  return (
    <div className="m-tl-work" data-testid="work-status">
      {fold ? (
        <button type="button" className="m-tl-work__label m-tl-work__toggle" aria-expanded={fold.open} onClick={fold.onToggle}>
          {finished}
          {foldedReplies > 0 && <FoldedCount count={foldedReplies} one="reply" many="replies" Icon={MessageSquare} />}
          {foldedSubagents > 0 && <FoldedCount count={foldedSubagents} one="subagent" many="subagents" Icon={RowSubagent} />}
          <ChevronRight size={13} className={`m-tl-work__chevron${fold.open ? ' m-tl-work__chevron--open' : ''}`} />
        </button>
      ) : (
        <span className="m-tl-work__label">{finished}</span>
      )}
      {onClose && (
        <button type="button" className="m-tl-work__close" aria-label="Show less of this answer" onClick={(event) => onClose(event.currentTarget)}>
          <ChevronRight size={15} className="m-tl-work__chevron--open" />
        </button>
      )}
    </div>
  )
}

/** " · (icon) 3" after a finished turn's time: how many replies or subagents its fold hides; words for screen readers. */
function FoldedCount({ count, one, many, Icon }: { count: number; one: string; many: string; Icon: typeof MessageSquare }) {
  const label = `${count} ${count === 1 ? one : many} inside`
  return (
    <span className="m-tl-work__count" title={label}>
      <span aria-hidden>·</span>
      <Icon size={13} />
      <span aria-hidden>{count}</span>
      <span className="m-sr-only">, {label}</span>
    </span>
  )
}

const TURN_END_WORDS: Record<TurnEnd['cause'], { word: string; detail: string }> = {
  user: { word: 'Stopped', detail: 'You stopped this turn before it finished.' },
  agent: { word: 'Stopped', detail: 'An agent in another thread stopped this turn.' },
  launcher: { word: 'Stopped', detail: 'The thread that started this one was stopped, which stopped this turn.' },
  daemon_restart: { word: 'Interrupted', detail: 'Mousse restarted during this turn.' },
  crash: { word: 'Interrupted', detail: 'Mousse quit during this turn.' },
}

/**
 * A finished turn's line (message-list.tsx FinishedLabel): "Worked for 32s", or "Stopped after 32s" for a turn a Stop,
 * a restart or a crash cut off, with why in its tooltip and for screen readers.
 */
function FinishedLabel({ durationMs, end, continued }: { durationMs?: number; end?: TurnEnd; continued: boolean }) {
  if (!end) {
    const word = continued ? 'Continued' : 'Worked'
    if (durationMs === undefined) return <span>{word}</span>
    return <span title={`${word} for ${formatDurationLong(durationMs)}`}>{formatWorkedFor(durationMs, continued)}</span>
  }
  const { word, detail } = TURN_END_WORDS[end.cause] ?? TURN_END_WORDS.user
  const why = end.tools?.length ? `${detail} May have run: ${end.tools.join(', ')}` : detail
  return (
    <span className="m-tl-work__end" data-turn-end={end.cause} title={why}>
      {durationMs === undefined ? word : `${word} after ${formatSpanShort(durationMs)}`}
      <span className="m-sr-only">: {why}</span>
    </span>
  )
}

/**
 * The live row at the end of a running turn (turn-progress.tsx): one element for the whole turn that stands for its
 * current run of work (`run`, its thoughts and calls since the last text), which has no group line of its own while
 * it runs and takes one when text starts or the turn ends.
 *
 * - Line 1, while the run has a thought: the thinking icon and the latest thought's headline, shimmering, cut at the
 *   row's width.
 * - Line 2: what the turn does now (`describeTurnProgress`), how many more calls run beside it, and "· 1 failed" while
 *   a call of the run failed and nothing has got past it. Thinking shows the pulsing brain and its words shimmer; a
 *   running tool its own icon, pulsing, and still once it finished; anything else three small dots.
 * - Both lines change no faster than they can be read (`useHeldStep`), with a soft swap. A screen reader hears the step
 *   from a hidden line, without a retry's countdown.
 * - A chevron (or a tap on the lines) opens the run's rows under it, in the box a group uses, which keeps its newest
 *   row in view as rows arrive.
 */
function TurnProgressRow({ replies, phase, waiting, now, run, nested, open, onOpenChange }: {
  replies: ChatItem[]
  phase?: string
  waiting: boolean
  /** What the computer says of the turn beside its phase. */
  now?: TurnNow
  run?: ChatItem[]
  nested: Map<string, ChatItem[]>
  /** Whether the current run's steps show; kept by the turn per run, so the next run starts closed. */
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  // Out of reach, the turn may be over: the line says nothing it does now, and the steps it had stay to open.
  const offline = useOfflineComputer() !== undefined
  const described = offline ? null : describeTurnProgress(replies, phase, waiting, now)
  // What the lines show is a moment behind when it changes faster than it can be read; what is announced is not.
  const { shown: progress } = useHeldStep(described)
  // A countdown draws this row again each second, and nothing else.
  const [, tick] = useState(0)
  const until = described?.until
  useEffect(() => {
    if (until === undefined) return
    const timer = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [until])
  const rows = run ?? []
  const runKey = rows[0]?.id
  const hasThinking = rows.some((item) => item.kind === 'thinking')
  // The run's latest thought with a headline: while it is written, its headline keeps the paragraph before a new
  // one's first words; if the newest thought is empty or markdown punctuation, keep the previous thought's line.
  let thought: ChatItem | undefined
  let latestHeadline = ''
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const item = rows[index]
    if (item.kind !== 'thinking') continue
    const candidate = thoughtHeadline(item.text, { live: isLiveThought(item) })
    if (candidate) {
      thought = item
      latestHeadline = candidate
      break
    }
  }
  const lastHeadlineRef = useRef<{ runKey: string | undefined; headline: string; title: string }>({ runKey: undefined, headline: '', title: '' })
  if (lastHeadlineRef.current.runKey !== runKey || !hasThinking) {
    lastHeadlineRef.current = { runKey, headline: '', title: '' }
  }
  if (latestHeadline) {
    lastHeadlineRef.current = { runKey, headline: latestHeadline, title: liveThoughtText(thought?.text) || latestHeadline }
  }
  const written = hasThinking && !offline ? (latestHeadline || lastHeadlineRef.current.headline) : ''
  const { shown: heldHeadline, since: headlineSince } = useHeldStep(written ? { kind: 'headline', label: '', detail: written } : null, HEADLINE_MS)
  const headline = heldHeadline?.detail
  const headlineTitle = latestHeadline ? (liveThoughtText(thought?.text) || latestHeadline) : lastHeadlineRef.current.title
  // While the turn runs, a failure nothing has got past yet counts, as it will if the turn ends there.
  const failed = useMemo(() => {
    const recovered = recoveredFailures(replies, true)
    return rows.filter((item) => toolFailed(item) && !recovered.has(item.id)).length
  }, [replies, rows])
  const shown = open && rows.length > 0
  // Its words go when the computer goes out of reach. Their room stays (read here, before they leave the page), so a
  // reader at the end sees nothing move.
  const linesRef = useRef<HTMLDivElement>(null)
  const roomRef = useRef<number | undefined>(undefined)
  roomRef.current = offline ? roomRef.current ?? linesRef.current?.offsetHeight : undefined
  const room = roomRef.current
  const scrollRef = useRef<HTMLDivElement>(null)
  const atEndRef = useRef(true)
  const rowsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = scrollRef.current
    if (box && shown && atEndRef.current) box.scrollTop = box.scrollHeight
  }, [rows.length, shown])
  // A row can grow without a row arriving (an open thought as it is written, a command's output): while the steps
  // show, the box follows its rows' size too, unless the reader scrolled up in it (turn-progress.tsx).
  useEffect(() => {
    const box = scrollRef.current
    const list = rowsRef.current
    if (!shown || !box || !list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (atEndRef.current) box.scrollTop = box.scrollHeight
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [shown])
  const statusRef = useRef<HTMLSpanElement>(null)
  useCalmWords(statusRef, progressWords(described))
  if (!progress && !headline && !shown) return room ? <div className="m-tl-live" style={{ height: room }} aria-hidden /> : null
  const thinking = !!progress && progressThinks(progress)
  const toggle = rows.length ? () => onOpenChange(!shown) : undefined
  return (
    <div className="m-tl-live" data-testid="turn-live">
      <div ref={linesRef} className="m-tl-live__lines" style={{ minHeight: room }} data-toggles={toggle ? '' : undefined} onClick={toggle}>
        <div className="m-tl-live__text">
          {headline && (
            <div className="m-tl-live__thought" title={headlineTitle}>
              <span className="m-tl-icon"><ThinkingIcon size={18} /></span>
              <SoftSwap id={String(headlineSince)} className="m-tl-live__words"><Shimmer active words={headline} className="m-tl-live__headline" /></SoftSwap>
            </div>
          )}
          {progress && (
            <div className="m-tl-progress-line" data-testid="turn-progress" data-kind={progress.kind}>
              <SoftSwap id={thinking ? 'thinking' : progress.tool ?? 'dots'} className="m-tl-live__icon">
                {thinking ? (
                  <span className="m-tl-icon"><ThinkingIcon size={18} active /></span>
                ) : progress.tool ? (
                  <ToolIcon name={progress.tool} state={progress.kind === 'ran-tool' ? 'done' : progress.kind === 'failed-tool' ? 'failed' : 'running'} />
                ) : (
                  <span className="m-tl-dots" aria-hidden><span /><span /><span /></span>
                )}
              </SoftSwap>
              {/* A countdown changes its number in place. */}
              <SoftSwap id={progress.kind === 'retrying' ? 'retrying' : `${progress.label} ${progress.detail ?? ''}`} className="m-tl-live__words">
                {thinking ? <Shimmer active words={progress.label} className="m-tl-progress-line__label" /> : <span className={`m-tl-progress-line__label${progress.kind === 'failed-tool' ? ' m-tl-row__failed' : ''}`}>{progress.label}</span>}
                {progress.detail && <span className="m-tl-progress-line__detail">{progress.detail}</span>}
              </SoftSwap>
              {!!progress.more && <span className="m-tl-live__more">+{progress.more} running</span>}
              {failed > 0 && progress.kind !== 'failed-tool' && <span className="m-tl-row__failed m-tl-live__failed">· {failed} failed</span>}
            </div>
          )}
        </div>
        {toggle && (
          <button
            type="button"
            className="m-tl-live__toggle"
            aria-expanded={shown}
            aria-label={shown ? "Hide this run's steps" : "Show this run's steps"}
            onClick={(event) => {
              event.stopPropagation()
              toggle()
            }}
          >
            <ChevronRight size={14} className="m-tl-row__chevron" />
          </button>
        )}
      </div>
      {rows.length > 0 && (
        <GlideFold open={shown}>
          <div
            ref={scrollRef}
            className="m-tl-group-scroll"
            onScroll={(event) => {
              const box = event.currentTarget
              atEndRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 4
            }}
          >
            <div ref={rowsRef} className="m-tl-group">
              <LiveRunBodyContext.Provider value>
                <BoxedRowsContext.Provider value>
                  {rows.map((item) => (
                    <ToolItem key={item.id} item={item} live nested={nested.get(item.id)} />
                  ))}
                </BoxedRowsContext.Provider>
              </LiveRunBodyContext.Provider>
            </div>
          </div>
        </GlideFold>
      )}
      <span ref={statusRef} className="m-sr-only" role="status" />
    </div>
  )
}

/** How often the live row's hidden line speaks at most: a step that changes sooner is said once this has passed. */
const SPEAK_EVERY_MS = 2000

/** Writes `words` into the live region `ref`, the latest at most once every `SPEAK_EVERY_MS`. It draws nothing anew. */
function useCalmWords(ref: RefObject<HTMLElement | null>, words: string): void {
  const spokeAt = useRef(-Infinity)
  useEffect(() => {
    const region = ref.current
    if (!region || region.textContent === words) return
    const say = () => {
      region.textContent = words
      if (words) spokeAt.current = performance.now()
    }
    const wait = words ? spokeAt.current + SPEAK_EVERY_MS - performance.now() : 0
    if (wait <= 0) return say()
    const timer = window.setTimeout(say, wait)
    return () => window.clearTimeout(timer)
  }, [ref, words])
}

function EditSummary({ replies }: { replies: ChatItem[] }) {
  const edits = useMemo(() => turnEdits(replies), [replies])
  const [open, setOpen] = useState(true)
  if (!edits) return null
  return (
    <div className="m-tl-edits" data-testid="turn-edits">
      <button type="button" className="m-tl-edits__header" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span>
          {edits.files.length} changed {edits.files.length === 1 ? 'file' : 'files'}
        </span>
        <DiffStat added={edits.added} removed={edits.removed} />
        <ChevronRight size={14} className="m-tl-row__chevron" />
      </button>
      <Collapse open={open}>
        <ul className="m-tl-edits__list">
          {edits.files.map((file) => (
            <li key={file.path} className="m-tl-edits__file">
              <FileText size={14} />
              <span className="m-tl-edits__path" title={file.path}>
                {shortPath(file.path)}
              </span>
              <DiffStat added={file.added} removed={file.removed} />
            </li>
          ))}
        </ul>
      </Collapse>
    </div>
  )
}

/** Tool calls whose id is `<task id>:<child>` belong inside that task's card, like the desktop. */
function nestUnderTasks(replies: ChatItem[]): { flow: ChatItem[]; nested: Map<string, ChatItem[]> } {
  const tasks = new Set(replies.filter((item) => item.tool?.name === 'Task' || item.tool?.name === 'Agent').map((item) => item.id))
  const nested = new Map<string, ChatItem[]>()
  if (!tasks.size) return { flow: replies, nested }
  const flow: ChatItem[] = []
  for (const item of replies) {
    const parent = item.id.includes(':') ? item.id.split(':')[0] : undefined
    if (parent && tasks.has(parent) && item.kind === 'tool') {
      const list = nested.get(parent) ?? []
      list.push(item)
      nested.set(parent, list)
    } else flow.push(item)
  }
  return { flow, nested }
}

/** What folding needs to know of one segment of a finished turn. */
function foldRowOf(segment: Segment, recovered: ReadonlySet<string>): FoldRow {
  const unrecovered = (item: ChatItem) => toolFailed(item) && !recovered.has(item.id)
  if (segment.kind === 'group') return { kind: 'tools', keep: segment.items.some(unrecovered) }
  // Subagents still working stay in view.
  if (segment.kind === 'cards') return { kind: 'cards', running: segment.items.some((item) => item.status === 'streaming') }
  if (segment.kind === 'steers') return { kind: 'steer' }
  const item = segment.item
  if (isActivity(item)) return { kind: 'message', toolsOnly: true, keep: unrecovered(item) }
  // What the thread's monitors, background commands and holds reported folds with the work, as does a compaction the
  // agent made by itself (message-list.tsx foldRowOf).
  if (isWorkNotice(item) || isWorkCompaction(item)) return { kind: 'message', work: true }
  // Errors, questions, plans, quick actions, other notices, compactions a person started and Mousse's own markers stay
  // in view, and so do pictures, applets and files.
  if (item.role !== 'assistant' || item.kind !== 'message' || item.error) return { kind: 'message', keep: true }
  const shows = showsMore(item)
  return item.text.trim() ? { kind: 'message', text: true, shows } : { kind: 'message', keep: shows }
}

/**
 * What is open in a turn, each section of it named by an item in it: the sections whose work is, the older answers that
 * show in full, and the ones that show their row though they are among the oldest. Those, behind one line, all do when
 * `oldest` is an item of the turn.
 */
interface Open { work: ReadonlySet<string>; answers: ReadonlySet<string>; rows: ReadonlySet<string>; oldest?: string }
const NONE: Open = { work: new Set(), answers: new Set(), rows: new Set() }
const without = (ids: ReadonlySet<string>, section: ReadonlySet<string>): ReadonlySet<string> => new Set([...ids].filter((id) => !section.has(id)))
/** What a reply says or shows the person, for the row of an older answer. */
const isSaid = (item: ChatItem): boolean => item.role === 'assistant' && item.kind === 'message' && !item.error && (!!item.text.trim() || showsMore(item))

const TurnView = memo(function TurnView({
  turn,
  live,
  startedAt,
  endedBadly = false,
  phase,
  waiting = false,
  asking,
  hideEnd = false,
  unfold,
  now,
  readIn,
  folds,
  running,
  keptOpen,
}: {
  turn: Turn
  live: boolean
  startedAt?: number
  endedBadly?: boolean
  /** The running turn's phase, for its live line. */
  phase?: string
  waiting?: boolean
  /** What the running turn asks the person now. */
  asking?: readonly PendingQuestions[]
  /** The last turn's Stopped mark gives way while the "Run interrupted" notice shows for it. */
  hideEnd?: boolean
  /** Set anew when the view is sent to a message of this turn (`itemId`): the Worked line opens if it is behind it. */
  unfold?: Unfold
  /** What the computer says of the running turn beside its phase. */
  now?: TurnNow
  /** Whether the reader, away from the end, has this turn (its element) on screen, from its item `from` on. */
  readIn: (turn: HTMLElement | null, from?: string) => boolean
  /** Changes when the view is sent to the latest: a turn left open for its reader folds then. */
  folds: number
  /** The run at work in this turn. */
  running?: string
  /** What is open in the turn whose prompt the phone does not have yet. */
  keptOpen: MutableRefObject<{ opened: Open; left: Open }>
}) {
  const partial = isPartial(turn)
  /** Whether the turn has lines to open its work from: not one that has no prompt at all. */
  const lined = !!turn.user || partial
  // Mousse's line that a Stop or a restart cut a run off shows nothing itself: the Worked line reads it.
  const ends = useMemo(() => turn.replies.filter((item) => item.turnEnd), [turn.replies])
  // What the turn runs on comes before its work: over its Working line from the start, not a row under it.
  const modelSwitch = turn.user && turn.replies.find(isModelSwitch)
  const replies = useMemo(() => turn.replies.filter((item) => !item.turnEnd && item !== modelSwitch && item.id !== EARLIER_NOTE_ID).map(withTool), [turn.replies, modelSwitch])
  const { flow, nested } = useMemo(() => nestUnderTasks(replies), [replies])
  const cutOff = endedBadly || ends.length > 0
  // Where the run at work starts: what the turn said before it is finished.
  const liveAt = useMemo(() => (live ? runningFrom(flow, turn.user?.turnId, running, startedAt) : flow.length), [flow, live, running, startedAt, turn.user])
  // What the reader opened, and what a run that ended while they were away from the end would close under them (`left`):
  // the work of that run, when they were in it, and the answers before it that showed, in full or as a row. Those stay as
  // they are, each row where it is, until the view is sent to the latest (`folds`) or the line is tapped.
  const element = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState<Open>(keptOpen.current.opened)
  const [left, setLeft] = useState<{ folds: number; open: Open }>({ folds, open: keptOpen.current.left })
  if (left.folds !== folds) setLeft({ folds, open: NONE })
  const atWork = useRef<{ first?: string; last?: string; answers: string[]; rows: string[] }>()
  const [was, setWas] = useState({ live, running })
  if (was.live !== live || was.running !== running) {
    setWas({ live, running })
    const ended = was.live && (!live || was.running !== undefined) ? atWork.current : undefined
    if (ended && readIn(element.current)) {
      const work = ended.first && ended.last && readIn(element.current, ended.first) ? [ended.last] : []
      setLeft({ folds, open: { ...NONE, work: new Set([...left.open.work, ...work]), answers: new Set([...left.open.answers, ...ended.answers]), rows: new Set([...left.open.rows, ...ended.rows]) } })
    }
  }
  const open = useMemo<Open>(() => ({ work: new Set([...opened.work, ...left.open.work]), answers: new Set([...opened.answers, ...left.open.answers]), rows: left.open.rows }), [opened, left])
  const oldestOpen = opened.oldest !== undefined && turn.replies.some(({ id }) => id === opened.oldest)
  // The turn is drawn anew once the phone has its prompt.
  useLayoutEffect(() => { if (partial) keptOpen.current = { opened, left: left.open } }, [partial, opened, left, keptOpen])
  // A turn has a section per finished answer. Each ends on its answer: the work that led to it comes above it. A cut-off
  // one keeps its order. The run at work is the last section, open under a line of its own.
  const sections = useMemo<Array<TurnSection & { end?: ChatItem }>>(() => {
    const parts = liveAt || !live ? turnSections(flow.slice(0, liveAt), turn.user?.turnId) : []
    if (live) parts.push({ id: liveAt ? flow[liveAt]?.id ?? 'live' : '', items: flow.slice(liveAt) })
    // The run of the prompt and of each item: one sent without its run is of the one before it.
    let run: string | undefined
    const runs = [turn.user, ...flow].map((item) => (run = item?.turnId ?? run))
    // What was cut off: the sections such a run is in, as a wake-up can go on after it, and the runs. A run that no
    // item names labels the last section: the items there are of it when they were sent without their run, and else it
    // wrote nothing and the run they name had finished.
    const sectionIn = [0, ...parts.flatMap(({ items }, index) => items.map(() => index))]
    const cut = new Map<number, ChatItem>()
    const cutRuns = new Set(endedBadly ? [runs.at(-1)] : [])
    for (const end of ends) {
      const last = end.turnId ? runs.lastIndexOf(end.turnId) : runs.length - 1
      cut.set(sectionIn.at(last)!, end)
      if (last !== -1 || !flow.at(-1)?.turnId) cutRuns.add(runs.at(last))
    }
    const cutItems = new Set(flow.filter((_, index) => cutRuns.has(runs[index + 1])).map((item) => item.id))
    return parts.map((part, index) => (live && index === parts.length - 1 ? part : { ...part, end: cut.get(index), items: settleFinishedTurn(part.items, cutItems) }))
  }, [flow, live, liveAt, endedBadly, ends, turn.user])
  const drawnSections = useMemo(() => sections.map((section, index) => segmentReplies(section.items, live && index === sections.length - 1)), [sections, live])
  // The turn's current run of work is the live row's while the turn runs: it has no group line of its own yet. While
  // the turn waits on the person (an approval, a question) there is no live row, so the work stays a group to read.
  const waitingOnPerson = waiting || phase === 'awaiting_input'
  const liveRun = useMemo(() => (waitingOnPerson ? undefined : liveRunOf(drawnSections.at(-1)!, live)), [drawnSections, live, waitingOnPerson])
  // The runs whose steps are open, each by its first row, whether the live row or a group line shows them: a run keeps
  // its state as it changes from one to the other, and a new run starts closed (tool-calls-group.tsx shares the open
  // key the same way). Opening one run never closes another.
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set())
  const setRunOpen = useCallback((run: string | undefined, open: boolean) => {
    if (!run) return
    setOpenRuns((current) => {
      if (current.has(run) === open) return current
      const next = new Set(current)
      if (open) next.add(run)
      else next.delete(run)
      return next
    })
  }, [])
  const liveRunKey = liveRun?.items[0]?.id
  // A failure is loud only when nothing came after it and the turn failed or was cut off.
  const recovered = useMemo(() => recoveredFailures(replies, !live && cutOff), [replies, live, cutOff])
  // What each section of a finished turn hides behind its line, how long it was at work, and what it hides that is not
  // plain work: replies with text, and subagents. Only a turn with a prompt has a line to open its work from.
  const parts = useMemo(() => {
    // Everything of the turn by section, also what is drawn inside another row or not at all.
    const all = sections.map((): ChatItem[] => [])
    const sectionOf = new Map(sections.flatMap(({ items }, index) => items.map((item) => [item.id, index] as const)))
    let current = 0
    for (const item of turn.replies) all[(current = sectionOf.get(item.id) ?? current)]!.push(item)
    return sections.map(({ id, end }, index) => {
      const segments = drawnSections[index]!
      const folded = (live && index === sections.length - 1) || !lined ? segments.map(() => false) : foldTurnWork(segments.map((segment) => foldRowOf(segment, recovered)))
      let replies = 0
      const subagents = new Set<string>()
      // The messages drawn whether the line is open or not.
      const inView = new Set<string>()
      segments.forEach((segment, at) => {
        const items = segment.kind === 'item' ? [segment.item] : segment.items
        if (!folded[at]) items.forEach((item) => inView.add(item.id))
        else if (segment.kind === 'cards') items.forEach((item) => subagents.add(item.id))
        else if (segment.kind === 'item' && segment.item.role === 'assistant' && segment.item.kind === 'message' && segment.item.text.trim()) replies += 1
      })
      const worked = index || !turn.user ? all[index]! : [turn.user, ...all[0]!]
      const startedAt = worked[0]?.createdAt
      const said = segments.flatMap((segment, at) => (segment.kind === 'item' && !folded[at] && isSaid(segment.item) ? [segment.item] : []))
      return { id, end, segments, folded, replies, subagents: subagents.size, inView, said, items: new Set(all[index]!.map((item) => item.id)), durationMs: startedAt === undefined || (partial && !index) ? undefined : workedMs(worked, startedAt) }
    })
  }, [sections, drawnSections, live, recovered, turn.user, turn.replies, lined, partial])
  // The last answer is in full, and the older ones are a row each, the oldest behind one line. What the turn says now is
  // in full below them, and the answer before it stays so until it ends.
  const views = useMemo(() => {
    const finished = live ? parts.slice(0, -1) : parts
    if (!lined) return finished.map(() => 'full' as const)
    return answerViews(finished.map(({ said }) => said)).map((view, index) => (view === 'behind' && [...open.rows].some((id) => finished[index]!.items.has(id)) ? 'row' : view))
  }, [parts, live, lined, open.rows])
  const behind = parts.filter((_part, index) => views[index] === 'behind')
  const inFull = (index: number) =>
    (views[index] ?? 'full') === 'full' ||
    [...open.answers].some((id) => parts[index]!.items.has(id)) ||
    // One cut off before it said anything has no title: it has its own line beside the rows of the others.
    (oldestOpen && !parts[index]!.said.length)
  useLayoutEffect(() => {
    const shown = (full: boolean) => sections.slice(0, -1).flatMap(({ items }, index) => (items.length && inFull(index) === full && (full || views[index] === 'row') ? [items[0]!.id] : []))
    atWork.current = live ? { first: flow[liveAt]?.id, last: flow.at(-1)?.id, answers: shown(true), rows: shown(false) } : undefined
  })
  const isOpen = ({ items }: { items: ReadonlySet<string> }) => [...open.work].some((id) => items.has(id))
  const openSection = (index: number, what: 'work' | 'answers') => {
    const id = sections[index]!.items[0]?.id
    if (id) setOpened((open) => ({ ...open, [what]: new Set([...open[what], id]) }))
  }
  const closeSection = (index: number, what: 'work' | 'answers') => {
    const others = (open: Open): Open => ({ ...open, [what]: without(open[what], parts[index]!.items) })
    // One of the oldest that a jump opened has its row then, with the line of the others closed.
    const row = what === 'answers' && !oldestOpen ? sections[index]!.items.slice(0, 1).map(({ id }) => id) : []
    setLeft({ folds, open: { ...others(left.open), rows: new Set([...left.open.rows, ...row]) } })
    setOpened(others)
  }
  // An older answer is one row again, where the button that closed it was on screen: at its top, or at its end.
  const closed = useRef<{ id: string; at: number }>()
  const closeAnswer = (index: number, button: HTMLElement) => {
    closed.current = { id: parts[index]!.id, at: button.getBoundingClientRect().top }
    closeSection(index, 'answers')
  }
  useLayoutEffect(() => {
    const { id, at } = closed.current ?? {}
    closed.current = undefined
    const row = at !== undefined && element.current?.querySelector(`[data-answer="${CSS.escape(id!)}"]`)
    const scroller = row && scrollerOf(row as HTMLElement)
    if (scroller) keepInPlace(scroller, row, at!, null)()
  }, [opened])
  // A jump to a message behind a line or a row opens it. One that is drawn already leaves the lines as they are, so what
  // the reader is sent to does not move down while it is lit.
  const jump = useRef<(itemId: string) => void>()
  jump.current = (itemId) => {
    const index = parts.findIndex((part) => part.items.has(itemId))
    if (index === -1 || (element.current && rowOf(element.current, itemId))) return
    if (!inFull(index)) openSection(index, 'answers')
    if (!parts[index]!.inView.has(itemId) && !isOpen(parts[index]!)) openSection(index, 'work')
  }
  useEffect(() => { if (unfold) jump.current?.(unfold.itemId) }, [unfold])
  // The live clock stands while the turn waits on the person, as the finished time leaves that out (`workedMs`).
  const waits = useMemo<WaitSpan[]>(() => [
    ...turn.replies.flatMap((item) => item.waited ?? []),
    ...(asking ?? []).flatMap((request) => (request.askedAt === undefined ? [] : [{ from: request.askedAt }])),
  ], [turn.replies, asking])
  const renderGroup = (grouped: ChatItem[], live: boolean) => {
    const unrecovered = grouped.filter((item) => toolFailed(item) && !recovered.has(item.id)).length
    // A run of one finished call is its own row: it says more than "Read 1 file".
    const single = grouped.length === 1 && !isRunningCall(grouped[0]) ? grouped[0] : undefined
    const icon = workGroupIcon(grouped)
    const heading = workGroupHeading(grouped)
    return single ? (
      <ToolItem item={single} live={live} nested={nested.get(single.id)} />
    ) : (
      <ToolGroup
        title={heading.title}
        summary={heading.summary}
        icon={heading.thought || icon === 'Thinking' ? <ThinkingIcon size={18} /> : <ToolIcon name={icon} state="done" />}
        count={grouped.length}
        failed={unrecovered}
        live={live}
        initialOpen={!!grouped[0] && openRuns.has(grouped[0].id)}
        // A group opened while the turn waits on the person stays open as the live row when the turn goes on.
        onOpenChange={(open) => setRunOpen(grouped[0]?.id, open)}
      >
        {grouped.map((item) => (
          <ToolItem key={item.id} item={item} live={live} nested={nested.get(item.id)} />
        ))}
      </ToolGroup>
    )
  }
  /** Whether the reader opened this older answer, which they can make a row again. */
  const openedAnswer = (index: number) => views[index] !== 'full' && !!parts[index]!.said.length && [...opened.answers].some((id) => parts[index]!.items.has(id))
  // A section's line: how long it worked, what it hides, and whether it was cut off.
  const lineOf = (index: number) => {
    const { end, durationMs, folded, replies, subagents } = parts[index]!
    return {
      durationMs,
      fold: folded.some(Boolean) ? { open: isOpen(parts[index]!), onToggle: () => (isOpen(parts[index]!) ? closeSection : openSection)(index, 'work') } : undefined,
      end: hideEnd ? undefined : end?.turnEnd,
      foldedReplies: replies,
      foldedSubagents: subagents,
      onClose: openedAnswer(index) ? (button: HTMLElement) => closeAnswer(index, button) : undefined,
    }
  }
  const statusOf = (index: number) => (
    <WorkStatus
      key={`${parts[index]!.id}-line`}
      live={live && index === parts.length - 1}
      atWork={!waiting && (turn.replies.length > 0 || (phase !== undefined && WORKING_PHASES.has(phase)))}
      startedAt={startedAt ?? (index ? sections[index]!.items[0]?.createdAt : turn.user?.createdAt)}
      waits={waits}
      continued={index > 0}
      {...lineOf(index)}
    />
  )
  return (
    <RecoveredFailuresContext.Provider value={recovered}>
      <div ref={element} className="m-tl-turn" data-turn-key={turn.key} data-settled={live ? undefined : true}>
        {turn.user && <UserMessage item={turn.user} unfold={unfold} />}
        {modelSwitch && <HandoffRow item={modelSwitch} />}
        {partial && <ReplyItem item={turn.replies[0]!} live={false} />}
        {behind.length > 0 && (
          <WorkStatus
            live={false}
            atWork={false}
            durationMs={partial && behind[0] === parts[0] ? undefined : behind.reduce((sum, { durationMs = 0 }) => sum + durationMs, 0) || undefined}
            fold={{ open: oldestOpen, onToggle: () => setOpened((open) => ({ ...open, oldest: oldestOpen ? undefined : flow[0]?.id })) }}
            foldedReplies={behind.filter(({ said }) => said.length).length}
          />
        )}
        {lined && inFull(0) && statusOf(0)}
        <div className="m-tl-answer">
          {(() => {
            const drawSegment = (segment: Segment, live: boolean) => {
              if (liveRun && segment === drawnSections.at(-1)![liveRun.index]) return null
              if (segment.kind === 'cards')
                return (
                  <div key={`${segment.items[0].id}-subagents`} data-testid="chat-item" data-role="tool">
                    <SubagentGroup items={segment.items} live={live} nested={nested} />
                  </div>
                )
              if (segment.kind === 'steers') return <SteerGroup key={`${steerRowKey(segment.items[0].id)}-steers`} items={segment.items} unfold={unfold} />
              return segment.kind === 'item' ? (
                <ReplyItem key={segment.item.id} item={segment.item} live={live} nested={nested.get(segment.item.id)} />
              ) : (
                <div key={`${segment.items[0].id}-group`} data-testid="chat-item" data-role="tool">
                  {renderGroup(segment.items, live)}
                </div>
              )
            }
            return parts.flatMap(({ id, end, items, segments, folded }, index) => {
              const rows: ReactNode[] = []
              if (!inFull(index)) {
                // An older answer: its row stands for what it says. What needs the person, and what they said, stays.
                let said: ChatItem[] = []
                const row = (last = false) => {
                  if (said.length && (views[index] === 'row' || oldestOpen))
                    rows.push(<AnswerRow key={`${said[0]!.id}-row`} name={id} said={said} end={last && !hideEnd && end?.turnEnd ? TURN_END_WORDS[end.turnEnd.cause].word : undefined} onOpen={() => openSection(index, 'answers')} />)
                  said = []
                }
                segments.forEach((segment, at) => {
                  const item = segment.kind === 'item' ? segment.item : undefined
                  if (folded[at] || (item && item.role === 'user' && isNoticeItem(item))) return
                  if (item && isSaid(item)) return void said.push(item)
                  row()
                  rows.push(drawSegment(segment, false))
                })
                row(true)
                return rows
              }
              const isLeft = [...left.open.work].some((id) => items.has(id))
              if (index && lined) {
                // Twice the gap above what a wake-up started: it is an answer of its own. What woke the thread stands
                // over the line, when it is in view.
                rows.push(<div key={`${id}-gap`} aria-hidden />)
                while (folded[0] === false && segments[0]!.kind === 'item' && segments[0]!.item.role === 'user' && !isWorkNotice(segments[0]!.item)) {
                  rows.push(drawSegment(segments[0]!, false))
                  segments = segments.slice(1)
                  folded = folded.slice(1)
                }
                rows.push(statusOf(index))
              }
              if (live && index === parts.length - 1) {
                rows.push(...segments.map((segment) => drawSegment(segment, true)))
                // What the agent does now, above the steers it has not taken yet.
                rows.splice(rows.length - segments.length + waitingSteersFrom(segments), 0, (
                  <TurnProgressRow
                    key="live"
                    replies={sections[index]!.items}
                    phase={phase}
                    waiting={waiting}
                    {...(now ? { now } : {})}
                    run={liveRun?.items}
                    nested={nested}
                    open={!!liveRunKey && openRuns.has(liveRunKey)}
                    onOpenChange={(open) => setRunOpen(liveRunKey, open)}
                  />
                ))
                return rows
              }
              // The work behind a line folds as one piece when it is one run of segments, as it usually is.
              const first = folded.indexOf(true)
              const last = folded.lastIndexOf(true)
              // Left open for its reader, its rows stay the elements they were: drawn anew, what is read could move.
              if (isLeft || first < 0 || !folded.slice(first, last + 1).every(Boolean))
                rows.push(...segments.map((segment, at) => (folded[at] && !isOpen({ items }) ? null : drawSegment(segment, false))))
              else
                rows.push(
                  ...segments.slice(0, first).map((segment) => drawSegment(segment, false)),
                  <GlideFold key={`${id}-worked-fold`} open={isOpen({ items })}><div className="m-tl-fold">{segments.slice(first, last + 1).map((segment) => drawSegment(segment, false))}</div></GlideFold>,
                  ...segments.slice(last + 1).map((segment) => drawSegment(segment, false)),
                )
              if (openedAnswer(index))
                rows.push(<button key={`${id}-less`} type="button" className="m-fold__toggle m-tl-older-less" onClick={(event) => closeAnswer(index, event.currentTarget)}><ChevronUp size={16} />Show less</button>)
              return rows
            })
          })()}
        </div>
        {!live && <EditSummary replies={turn.replies} />}
      </div>
    </RecoveredFailuresContext.Provider>
  )
})

export interface TimelineProps {
  items: ChatItem[]
  display: ThreadDisplayState
  /** True while the computer works on a turn in this thread. */
  active: boolean
  onApprovePlan?: (markdown: string) => Promise<void>
  /** Adds an applet's request to the message being written. */
  onAddToDraft?: TimelineActions['addToDraft']
  /** Send now on the steers the reply waits to take; resolves whether the computer did. */
  onSendSteersNow?: (wait: SteerWaitRef) => Promise<boolean>
  onAnswer?: (requestId: string, answers: QuestionAnswers) => Promise<void>
  onDismiss?: (requestId: string) => Promise<void>
  /** Opens the thread's browser full screen, for a step its agent asks for there. */
  onOpenBrowser?: () => void
  /** Answers on their way, or that did not go through, by request id (`useThread`). */
  answerStatus?: Readonly<Record<string, AnswerStatus>>
  /** The computer's name, for what a card says of an answer that has not gone yet. */
  computerName?: string
  /** Which conversation this is: message selection starts over when it changes. */
  selectionKey?: string
  /** The thread's secret request cards, drawn after its questions. */
  secretCards?: ReactNode
  /** A secret card waits: the "Waiting for your input on the computer" line is left out. */
  secretWaiting?: boolean
  /** Lets the thread draw older turns as the reader scrolls up, and drop them again at the latest. */
  windowRef?: Ref<TurnWindow>
  /** The reader is away from the end: nothing they may be reading is folded or left out. */
  away?: boolean
  /** A page of older messages is on its way from the computer. */
  loadingEarlier?: boolean
  /** A new thread's first message waits for the computer to set the thread up: its turn's live line reads "Starting…". */
  starting?: boolean
  /** The computer's lists say the thread's last run failed, and why ('' when they don't say): said at the end, also after a restart there. */
  failure?: string
  /** A notice below the thread says why the last run failed. */
  failureShown?: boolean
  /** Where the bar for a held message is drawn: the last thing among what is over the message box. */
  dock?: RefObject<HTMLElement | null>
}

/** The turns a long transcript draws: its newest ones, and older ones as the reader scrolls up to them. */
export interface TurnWindow {
  /** Draws older turns the phone holds, keeping what the reader sees in place. False when every one is drawn. */
  showEarlier(): boolean
  /** Draws the newest turns only again: the reader went to the latest, and older turns drawn on the way up go. */
  showLatest(): void
  /** Stops keeping what the reader saw in place: the view is sent elsewhere (a quote shown). */
  letGo(): void
  /**
   * Draws from the turn holding the item `itemId` (and the one before it, for context) in one step, with nothing kept
   * in place: the view is about to go to that item. Older turns drawn above it go. With `openFold`, the turn's Worked
   * fold opens too, so an item behind it gets a row; with `openItem`, an agent's message drawn as one line opens on its
   * words. The turn's key, or false when no turn holds it.
   */
  showTurnOf(itemId: string, options?: { openFold?: boolean; openItem?: boolean }): string | false
}

/**
 * Whether a timeline item can be selected, copied, shared and swiped: a sent message of yours with words, or a finished
 * reply with words. One rule for the gestures, the Select buttons and the bar.
 */
export function selectableItem(item: ChatItem): boolean {
  if (!item.text.trim()) return false
  if (item.role === 'user') return !item.id.startsWith('pending:')
  if (item.role !== 'assistant' || item.status === 'streaming' || item.incomplete) return false
  // The rows drawn as a reply message (ReplyItem), not plans, thoughts, tools or notices.
  return !item.kind || !['plan', 'thinking', 'tool', 'compaction', 'handoff', 'progress', 'warning'].includes(item.kind)
}

/** Puts a whole message in its conversation's composer as a reply quote (the swipe and the selection bar's Reply). */
function quoteWholeMessage(id: string, text: string, timeline: Element | null): void {
  // A message folded behind its turn's "Worked for" line has no row: the timeline finds the same composer.
  const row = document.querySelector(`[data-item-id="${CSS.escape(id)}"]`)
  const from = row ?? timeline
  const target = from && composerFor(from)
  // A reply of yours is quoted by its own words, not the quote it opens with.
  const quote = quoteTextOf(row?.getAttribute('data-role') === 'user' ? ownWords(text).trim() || text : text)
  if (!target || !quote) return
  const detail: ComposerQuoteDetail = { target, quote: { text: quote, sourceId: id, place: 'whole' } }
  window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail }))
}

/** Same members, so a context value built from it can keep its identity. */
function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const value of a) if (!b.has(value)) return false
  return true
}

function sameEntries(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false
  for (const [key, value] of a) if (b.get(key) !== value) return false
  return true
}

function sameImages(a: Array<{ src: string; name: string }>, b: Array<{ src: string; name: string }>): boolean {
  return a.length === b.length && a.every((image, index) => image.src === b[index].src && image.name === b[index].name)
}

/** Keeps the previous value while a new one is structurally the same, so memoized readers skip a render. */
function useStable<T>(value: T, same: (a: T, b: T) => boolean): T {
  const ref = useRef(value)
  if (ref.current !== value && !same(ref.current, value)) ref.current = value
  return ref.current
}

/** The same item, field for field: a copy made again with nothing changed (two thoughts merged anew on every update). */
function sameItem(a: ChatItem | undefined, b: ChatItem | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(a) as Array<keyof ChatItem>
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/**
 * Turns whose items did not change keep their object, so a streaming token re-renders only the
 * turn it lands in (TurnView is memoized on `turn`).
 */
function useStableTurns(items: ChatItem[]): Turn[] {
  const previous = useRef(new Map<string, Turn>())
  return useMemo(() => {
    const next = new Map<string, Turn>()
    const turns = groupTurns(items).map((turn) => {
      const old = previous.current.get(turn.key)
      const same = old && sameItem(old.user, turn.user) && old.replies.length === turn.replies.length && old.replies.every((item, index) => sameItem(item, turn.replies[index]))
      const kept = same ? old : turn
      next.set(turn.key, kept)
      return kept
    })
    previous.current = next
    return turns
  }, [items])
}

/**
 * A transcript longer than this many turns draws its newest ones first; older ones come TURN_STEP at a time as the
 * reader scrolls up (or taps Show earlier messages). Every turn drawn costs time to draw and memory to keep, so only
 * as many as the reader reaches are, as the native app's list does.
 */
export const TURN_WINDOW = 20
export const TURN_STEP = 10

/** Drawn alone, with no message box: the bar goes to the end of the page. */
const NO_DOCK: RefObject<HTMLElement | null> = { current: null }

export function Timeline({ items, display, active, onApprovePlan, onAddToDraft, onSendSteersNow, onAnswer, onDismiss, onOpenBrowser, answerStatus, computerName, selectionKey, secretCards, secretWaiting, windowRef, starting = false, failure, failureShown = false, away = false, loadingEarlier = false, dock = NO_DOCK }: TimelineProps) {
  const turns = useStableTurns(useMemo(() => collapseUsageLimits(items, !!display.pause), [items, display.pause]))
  const approvedPlansNow = useMemo(() => {
    const approved = new Set<string>()
    let open: string[] = []
    for (const item of items) {
      if (item.kind === 'plan' || item.tool?.name === 'PlanWrite') open.push(item.id)
      else if (item.role === 'user' && item.text.startsWith(PLAN_APPROVAL_PREFIX)) {
        for (const id of open) approved.add(id)
        open = []
      }
    }
    return approved
  }, [items])
  const approvedPlans = useStable<ReadonlySet<string>>(approvedPlansNow, sameSet)
  const actions = useMemo<TimelineActions>(
    () => ({ approvePlan: onApprovePlan, busy: active, approvedPlans, addToDraft: onAddToDraft, sendSteersNow: onSendSteersNow }),
    [onApprovePlan, active, approvedPlans, onAddToDraft, onSendSteersNow],
  )
  const images = useStable(useMemo(() => threadImages(items, safeHref), [items]), sameImages)
  // The provider each turn ran on, so its subagent rows keep that logo after the thread switches model.
  const ranOn = useMemo(() => turnProviders(turns), [turns])
  // The provider the turn that started each subagent ran on, for a notice about one that inherited it.
  const started = useStable(useMemo(() => subagentStarts(turns, ranOn), [turns, ranOn]), sameEntries)
  const eligible = useStable<ReadonlySet<string>>(useMemo(() => new Set(items.filter(selectableItem).map((item) => item.id)), [items]), sameSet)
  const selection = useMessageSelection(selectionKey, eligible)
  // Read through a ref so the reply callback, and with it the selection context, keeps its identity while a reply streams.
  const itemsRef = useRef(items)
  itemsRef.current = items
  const textOf = useCallback((id: string) => itemsRef.current.find((item) => item.id === id)?.text ?? '', [])
  const timelineRef = useRef<HTMLDivElement>(null)
  const opening = useOpening(timelineRef)
  // What a thread holds as it opens, or gets back once it is live again, was there before the reader: it is not written
  // out as if it came now.
  const replyPlace = useRef<ReplyPlace>({ stands: true, written: '' })
  const live = useRef<{ key?: string }>()
  replyPlace.current.stands = !!display.live || !live.current || live.current.key !== selectionKey
  useEffect(() => { live.current = display.live || !items.length ? undefined : { key: selectionKey } })
  const replyTo = useCallback((id: string) => quoteWholeMessage(id, textOf(id), timelineRef.current), [textOf])
  const selectionContext = useMemo(() => ({ selection, eligible, reply: replyTo }), [selection, eligible, replyTo])
  const picked = useMemo<SelectedMessage[]>(
    () => (selection.selecting ? items.filter((item) => selection.ids.has(item.id) && eligible.has(item.id)).map((item) => ({ id: item.id, text: item.role === 'user' ? copiedLinkText(item.text) : item.text })) : []),
    [items, selection, eligible],
  )
  // The replies' own Read aloud, by the thumb too.
  const readAloud = (message: SelectedMessage) => (items.some((item) => item.id === message.id && item.role === 'assistant') ? { speechKey: message.id, text: message.text } : undefined)
  // Long transcripts: the newest TURN_WINDOW turns, or from the oldest turn the reader reached (by its key, and how many
  // were drawn then, for a key that went away), plus any older turn holding a selected message. `jump`: drawn to send
  // the view to a message, not to add to what the reader sees.
  const [from, setFrom] = useState<{ key: string; count: number; jump?: true }>()
  useEffect(() => setFrom(undefined), [selectionKey])
  const fromIndex = from ? turns.findIndex((turn) => turn.key === from.key) : -1
  // While the reader is away from the end, new turns leave out none of those drawn: one of them may be what they read.
  const drawn = useRef<{ key?: string; from?: typeof from }>({})
  const newest = Math.max(0, turns.length - TURN_WINDOW)
  const kept = away && !from ? turns.findIndex((turn) => turn.key === drawn.current.key) : -1
  const firstShown = from ? (fromIndex >= 0 ? fromIndex : Math.max(0, turns.length - from.count)) : kept >= 0 ? Math.min(kept, newest) : newest
  useLayoutEffect(() => { drawn.current = { key: turns[firstShown]?.key, from } })
  const awayRef = useRef(away)
  awayRef.current = away
  const readIn = useCallback((turn: HTMLElement | null, from?: string) => {
    const scroller = awayRef.current ? scrollerOf(turn) : null
    if (!turn || !scroller) return false
    const view = scroller.getBoundingClientRect()
    return turn.getBoundingClientRect().bottom > view.top && ((from && rowOf(turn, from)) || turn).getBoundingClientRect().top < view.bottom
  }, [])
  const keptOpen = useRef({ opened: NONE, left: NONE })
  const [folds, setFolds] = useState(0)
  const keepMounted = useMemo(() => {
    const keep = new Set<number>()
    if (!firstShown) return keep
    const wanted = new Set(selection.ids)
    if (selection.textOf) wanted.add(selection.textOf)
    if (!wanted.size) return keep
    turns.slice(0, firstShown).forEach((turn, index) => {
      if ((turn.user && wanted.has(turn.user.id)) || turn.replies.some((item) => wanted.has(item.id))) keep.add(index)
    })
    return keep
  }, [turns, firstShown, selection.ids, selection.textOf])
  const windowState = useRef({ turns, firstShown })
  windowState.current = { turns, firstShown }
  const showEarlier = useCallback((): boolean => {
    const { turns: all, firstShown: first } = windowState.current
    if (first === 0) return false
    const next = Math.max(0, first - TURN_STEP)
    setFrom({ key: all[next]!.key, count: all.length - next })
    return true
  }, [])
  // What keeps the reader's message in place while older turns are drawn above it (KeepReading): the browser does that
  // itself, except at the very top, and except when it holds on to one of the new turns instead.
  const holding = useRef<() => void>()
  const letGo = useCallback(() => holding.current?.(), [])
  const showLatest = useCallback(() => {
    letGo()
    setFrom(undefined)
    setFolds((count) => count + 1)
  }, [letGo])
  // Turns a jump went to, by key: when it last asked, and the message it went to (its Worked fold opens if that is behind it).
  const [unfolded, setUnfolded] = useState<ReadonlyMap<string, Unfold>>(() => new Map())
  const showTurnOf = useCallback((itemId: string, options?: { openFold?: boolean; openItem?: boolean }): string | false => {
    const { turns: all } = windowState.current
    const index = all.findIndex((turn) => turn.user?.id === itemId || turn.replies.some((item) => item.id === itemId))
    if (index < 0) return false
    letGo()
    const next = Math.max(0, index - 1)
    setFrom({ key: all[next]!.key, count: all.length - next, jump: true })
    const key = all[index]!.key
    if (options?.openFold) setUnfolded((current) => new Map(current).set(key, { at: Date.now(), itemId, open: options.openItem }))
    return key
  }, [letGo])
  useImperativeHandle(windowRef, () => ({ showEarlier, showLatest, letGo, showTurnOf }), [showEarlier, showLatest, letGo, showTurnOf])
  // What stands above the rows drawn: the loading row, the button for older turns, and the oldest row itself. A page can
  // join the turn that was the oldest.
  const oldest = turns[firstShown]
  const oldestRow = oldest && [oldest.user, ...oldest.replies].find((item) => item && item.id !== EARLIER_NOTE_ID)
  const front = `${loadingEarlier} ${firstShown > 0} ${oldest?.key} ${oldestRow?.id}`
  const lastTurn = turns[turns.length - 1]
  // A message that already says the error, after the person's last one. A failed call says nothing of how the run ended.
  const lastHasError = !!lastTurn?.replies.slice(lastTurn.replies.map((item) => item.role).lastIndexOf('user') + 1)
    .some((item) => item.error || (item.status === 'error' && item.role !== 'tool' && item.kind !== 'tool'))
  const waiting = display.phase === 'awaiting_input' || display.questions.length > 0
  // A compaction a person started runs with no turn: the thread is at work, but the turn above it stays finished. Only
  // one that waits on the person or on a usage limit still goes on.
  const betweenTurns = !waiting && !display.pause && !!lastTurn?.replies.some((item) => item.compactionManual && item.status === 'streaming')
  const turnRuns = active && !betweenTurns
  const { setup, step } = display
  const turnNow = useMemo<TurnNow | undefined>(() => (setup || step || starting ? { ...(setup ? { setup } : {}), ...(step ? { step } : {}), ...(starting ? { starting } : {}) } : undefined), [setup, step, starting])
  // Under a message still on its way nothing says how the run before it ended.
  const ended = !turnRuns && !lastTurn?.user?.sending
  const stoppedAfterLast = display.phase === 'stopped' && ended
  const runFailed = display.phase === 'failed' || (failure !== undefined && display.phase !== 'stopped' && display.phase !== 'paused')
  const failed = runFailed && ended && !lastHasError && !failureShown
  const failedWhy = display.turnError || failure

  return (
    <TimelineActionsContext.Provider value={actions}>
      <MessageSelectionContext.Provider value={selectionContext}>
      <ImageGalleryContext.Provider value={images}>
      <OpeningContext.Provider value={opening}>
      <ReplyPlaceContext.Provider value={replyPlace}>
      {loadingEarlier && <div className="m-loading"><LoadingSpinner label="Loading earlier messages" /></div>}
      <KeepReading front={front} on={away && !(from?.jump && from !== drawn.current.from)} content={timelineRef} letGo={holding} />
      <div ref={timelineRef} className="m-tl" data-testid="timeline">
        {firstShown > 0 && (
          <button type="button" className="m-tl-earlier" data-testid="show-earlier-turns" onClick={() => showEarlier()}>
            Show earlier messages ({firstShown})
          </button>
        )}
        {turns.map((turn, index) => {
          if (index < firstShown && !keepMounted.has(index)) return null
          const last = index === turns.length - 1
          return (
            <TurnProvider key={turn.key} provider={ranOn[index]} started={started}>
              <TurnView
                turn={turn}
                live={last && turnRuns}
                startedAt={last && turnRuns ? display.turnStartedAt : undefined}
                endedBadly={last && (display.phase === 'failed' || display.phase === 'stopped')}
                phase={last && turnRuns ? display.phase : undefined}
                waiting={last && turnRuns && waiting}
                asking={last && turnRuns ? display.questions : undefined}
                {...(last && turnRuns && turnNow ? { now: turnNow } : {})}
                hideEnd={last && stoppedAfterLast}
                unfold={unfolded.get(turn.key)}
                readIn={readIn}
                folds={folds}
                running={last && turnRuns ? display.runId : undefined}
                keptOpen={keptOpen}
              />
            </TurnProvider>
          )
        })}
        {stoppedAfterLast && (
          <div className="m-tl-interrupted" data-testid="run-interrupted">
            <X size={12} /> Run interrupted
          </div>
        )}
        {failed && (isUsageLimitError({ message: failedWhy }) ? <UsageLimitNote error={{}} /> : <ErrorBox title="The run failed" message={failedWhy || 'The computer reported an error.'} />)}
        {display.connectionFailed && !active && ended && (
          <div className="m-tl-connection" role="alert" data-testid="connection-failed">
            <span className="m-tl-connection__title">Connection failed</span>
            <span className="m-tl-connection__detail">{display.connectionFailed} Retry from the computer, or send again.</span>
          </div>
        )}
        {waiting && display.questions.length === 0 && !secretWaiting && (
          <div className="m-tl-waiting" data-testid="awaiting-input">
            <span className="m-tl-waiting__dot" aria-hidden /> Waiting for your input on the computer
          </div>
        )}
        {/* An approval stands in the message box's place (ThreadComposer.tsx). */}
        {display.questions.filter((pending) => !isApprovalRequest(pending)).map((pending) => (
          <QuestionPrompt key={pending.requestId} pending={pending} onAnswer={onAnswer} onDismiss={onDismiss} onOpenBrowser={onOpenBrowser} status={answerStatus?.[pending.requestId]} computerName={computerName} />
        ))}
        {secretCards}
      </div>
      <MessageDock place={dock} selection={selection} picked={picked} readAloud={readAloud}
        {...(selection.selecting && timelineRef.current && composerFor(timelineRef.current) ? { onReply: (message: SelectedMessage) => quoteWholeMessage(message.id, message.text, timelineRef.current) } : {})}
        canPickText={(id) => !!timelineRef.current?.querySelector(`[data-item-id="${CSS.escape(id)}"]`)}
      />
      </ReplyPlaceContext.Provider>
      </OpeningContext.Provider>
      </ImageGalleryContext.Provider>
      </MessageSelectionContext.Provider>
    </TimelineActionsContext.Provider>
  )
}

/** Takes the reader back to where they were before a quote sent them to the message it quoted. */
export function BackToSpot({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="m-tl-jump m-tl-jump--back" data-testid="back-to-spot" onClick={onClick}>
      <ChevronRight size={14} className="m-tl-jump__icon" aria-hidden />
      <span>Back to where you were</span>
    </button>
  )
}
