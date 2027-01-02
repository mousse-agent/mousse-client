import { LinkPreviewsContext } from '../links/LinkPreview'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react'
import { mayWrite, refusalText } from '../../net/accessByPerson'
import { LinkDownError, type ChatItem, type ComputerSession } from '../../connection/types'
import { RECONNECTING_HINT_MS, THREAD_SEND, type ComputerStore, type ThreadSendMeta } from '../../connection/computerStore'
import type { OutboxItem } from '../../connection/outbox'
import type { BackgroundJob } from '../../connection/backgroundWork'
import { useThread } from '../hooks/useThread'
import { copyReferences } from '../lib/threadReference'
import type { SeekResult } from '../lib/seekEarlier'
import { useSpeech } from '../hooks/connection'
import { useHeldFor } from '../hooks/useHeldFor'
import { useThreadQueue } from '../hooks/useThreadQueue'
import { replyTakesSteer, STEER_ROW_PREFIX, withSteersOnTheWay } from '../lib/steersOnTheWay'
import { SEND_ROW_PREFIX, sendRows, withRowsOnTheWay } from '../lib/sendsOnTheWay'
import { useFollowEnd } from '../hooks/useFollowEnd'
import { THREAD_BUBBLES, useSentPop, type SentRow } from '../hooks/useSentPop'
import { risingWay } from '../lib/endGlide'
import { RiseContext } from '../timeline/ReplyText'
import { keepInPlace } from '../lib/keepInPlace'
import { rowOf, topRow, useKeptPlace, type ReadingPlace } from '../lib/readingPlace'
import { BackToSpot, Timeline, type TurnWindow } from '../timeline/Timeline'
import { JumpToLatest } from '../components/JumpToLatest'
import { ThreadPicturesProvider } from '../timeline/ReplyImages'
import { OfflineComputerContext, planApprovalText, type AddToDraftOptions } from '../timeline/context'
import { ThreadComposer, type ThreadMenu } from '../components/ThreadComposer'
import { SecretSharesContext, useSecretShares, type SecretSharesSource } from '../bots/SecretShareChip'
import { ThreadTitleBar, type ForkInMode, type ThreadHeader, type ThreadLiveState } from '../components/ThreadTitleBar'
import { useThreadSettings } from '../hooks/useThreadSettings'
import { saveThreadSettings } from '../lib/composerPrefs'
import { useContextUsage } from '../hooks/useContextUsage'
import { useIsWide } from '../hooks/useMediaQuery'
import { QueuedMessages } from '../components/QueuedMessages'
import { OutboxText, OutgoingRowsContext, useOutgoingRows } from '../timeline/OutgoingMessages'
import { markNewThread } from '../../perf/newThread'
import { PausedRunNotice } from '../components/PausedRunNotice'
import { SetupFailureNotice } from '../components/SetupFailureNotice'
import { ThreadWelcome } from '../components/ThreadWelcome'
import { Button, Notice, Spinner } from '../components/primitives'
import { SpeechProvider, useReadAloudRow } from '../speech/readAloud'
import { BoxBar, BubbleRoom, failedItem, linkItem, type BoxBarItem } from '../components/BoxBar'
import { ShowQuotedContext } from '../components/SentQuotes'
import { findQuoted, ownWords, type QuoteRef } from '../lib/quoteMatch'
import { bringInView, lightUp } from '../lib/lightUp'
import { QUOTE_SOURCE_ATTRIBUTE, SelectionActions } from '../components/SelectionReplyButton'
import { backgroundItem, useBackgroundJobs } from '../components/BackgroundWork'
import { SubagentProvidersContext, type SubagentProviders } from '../lib/subagentProvider'
import { dismissToast, showToast } from '../toast/toastStore'
import { useToastFloor } from '../toast/ToastHost'
import type { AnswerSender } from '../../connection/answerSender'
import type { SecretAnswerSender, SecretChoice, SecretRequestView } from '../../connection/secretRequests'
import { useSecretRequests } from '../hooks/useSecretRequests'
import { ThreadSecretRequests } from '../timeline/SecretRequestCard'

export interface ThreadViewProps {
  session: ComputerSession
  connected?: boolean
  store?: ComputerStore
  threadId: string
  /** Called when a turn starts or ends so lists can refresh their indicators. */
  onActivityChange?(active: boolean): void
  /** The computer's name, for the model sheet's permission note. */
  computerName?: string
  /** The title bar: the thread's title and place, with the model button the thread view adds to it. */
  header?: ThreadHeader
  /** Opens another thread of this computer: a subagent's, from the background work above the composer. */
  onOpenThread?(threadId: string): void
  /** The computer's answer sender (`ComputerStore.answers`): an answer keeps going while this view is closed. */
  answers?: AnswerSender
  /** The computer's secret answer sender (`ComputerStore.secrets`). */
  secrets?: SecretAnswerSender
  /** The thread's options in the list, for `/rename` and `/archive`; absent for a thread that has none. */
  menu?: ThreadMenu
  /** Opens the thread's Browser screen full screen, with Take control ready (a needs-you chip's Open page). */
  onOpenBrowser?(): void
  /** The computer cannot be reached (`connectionProblem`): what the thread was doing may be over by now. */
  offline?: boolean
  /** Where the reader is, kept across the views of this thread: this one starts there, not at the end. */
  place?: MutableRefObject<ReadingPlace | undefined>
}

/** How far from the top (in screens) older turns the phone holds start to be drawn: far enough that a fast fling does not reach the top first. */
const EARLIER_AHEAD = 3

/** Where the reader was before a quote sent them to the message it quoted: following the latest, or a row and its top. */
type BackSpot = { following: boolean; id?: string; at?: number; turns?: string[]; turnAt?: number }

/**
 * The turn of the reader's top row, where its top was, and the turns drawn after it, nearest first: where to go back to
 * if the row is gone.
 */
function turnsFrom(scroller: HTMLElement, id: string | undefined): { turns?: string[]; turnAt?: number } {
  const own = id ? rowOf(scroller, id)?.closest<HTMLElement>('.m-tl-turn[data-turn-key]') : null
  if (!own) return {}
  const turns = Array.from(scroller.querySelectorAll<HTMLElement>('.m-tl-turn[data-turn-key]'))
  const first = turns.indexOf(own)
  return { turns: turns.slice(first, first + 20).map((turn) => turn.dataset.turnKey!), turnAt: own.getBoundingClientRect().top }
}

/** What a quote's words are looked for in: a message's words; a person's without the quotes it replied with. */
const quotableWords = (item: ChatItem) => {
  if ((item.kind ?? 'message') !== 'message' || (item.role !== 'user' && item.role !== 'assistant')) return ''
  return item.role === 'user' ? ownWords(item.text) : item.text
}

/** The message among `items` a quote came from, by its words, nearest before the message quoting it; else undefined. */
export function quotedItem(items: readonly ChatItem[], quote: QuoteRef): string | undefined {
  const at = quote.from ? items.findIndex((item) => item.id === quote.from) : -1
  const index = findQuoted(items, quotableWords, quote.text, at < 0 ? items.length : at)
  return index < 0 ? undefined : items[index]!.id
}

/** Said when a quote's message is not in the thread (removed, or further back than a search reads). */
export const ORIGINAL_NOT_FOUND = 'Original not found'

/** A search for a quoted message shorter than this shows nothing. */
export const FINDING_HINT_MS = 300
/** The jump itself moves the view: "Back to where you were" stays at least this long. */
const BACK_ARM_MS = 600
/** Scrolled back this close to where they were, the button goes. */
const NEAR_BACK_PX = 48
/** Frames Back waits for the saved row (a fold opening) before it settles for the row's turn. */
const BACK_ROW_FRAMES = 5

const nextFrame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()) })

/**
 * The composer's key: the computer and the thread, since thread ids are only unique on one computer. A shared file
 * still being read stays bound to its own chat, and is let go rather than added to another computer's thread.
 */
export function threadComposerKey(nodeId: string, threadId: string): string {
  return `${nodeId}.${threadId}`
}

const NO_SENDS: readonly OutboxItem[] = []
export function ThreadView({ session, connected = true, store, threadId, onActivityChange, computerName, header, onOpenThread, answers, secrets, onOpenBrowser, menu, offline = false, place }: ThreadViewProps) {
  const writes = mayWrite(session.access)
  const shutOut = session.access?.level === 'off'
  const thread = useThread(session, threadId, answers, connected, store)
  const secretRequests = useSecretRequests(session, threadId, thread.items, secrets)
  const secretAnswer = secretRequests.answer
  const answerSecret = useCallback((request: SecretRequestView, choice: SecretChoice) => { void secretAnswer(request, choice) }, [secretAnswer])
  // The secrets shared here with `/secform`: read while a line of one shows, and again once a reply ended.
  // The next session of the same computer reads them again, and what shows stays meanwhile.
  const sharesNow = useRef(session.secretShares)
  sharesNow.current = session.secretShares
  const readsShares = !!session.secretShares
  const sharesSource = useMemo((): SecretSharesSource | undefined => (readsShares ? {
    list: async () => (await sharesNow.current?.list(threadId)) ?? [],
    revoke: (shareId) => sharesNow.current?.revoke(threadId, shareId) ?? Promise.reject(new LinkDownError()),
  } : undefined), [readsShares, threadId])
  const sharesAfter = useMemo(() => ({ session, active: thread.active }), [session, thread.active])
  const shareLines = useMemo(() => thread.items.flatMap((item) => item.secretShare?.shareId ?? []).join(' '), [thread.items])
  const shares = useSecretShares(sharesSource, shareLines, sharesAfter)
  const speech = useSpeech(session.speech, session.nodeId)
  // What the thread runs in the background, above the composer: subagents, commands, monitors, wake-ups.
  const background = useBackgroundJobs(session, threadId)
  // Out of reach, none of it is known to still run: the jobs stay, with no ring turning and no time counting up.
  const jobs = useMemo(() => (offline ? background.jobs.map((job) => ({ ...job, working: false, since: undefined, ...(job.working ? { stateWord: 'computer offline' } : {}) })) : background.jobs), [offline, background.jobs])
  const stopBackground = useCallback((job: BackgroundJob) => session.background?.stop(threadId, job) ?? Promise.resolve(), [session, threadId])
  // The context ring shows only on a wide screen, so only there is the context read.
  const wide = useIsWide()
  const settings = useThreadSettings(session, threadId)
  const fork: ForkInMode = async (permissionMode, clientRequestId, onto) => {
    const id = await session.forkThread(threadId, { permissionMode, ...(onto ? { model: onto } : {}), clientRequestId })
    const model = onto ?? settings.choice
    // Known before the computer is asked, so a message sent at once carries the mode too.
    saveThreadSettings(`${session.nodeId}.${id}`, { ...(model ? { model } : {}), permissionMode, firstSendPending: true })
    return () => onOpenThread?.(id)
  }
  const shownModel = settings.choice ? `${settings.choice.instanceId}\u0000${settings.choice.model}` : undefined
  const usage = useContextUsage(session, threadId, wide && !!header && !!settings.options, thread.active, shownModel)
  // The thread's provider, for the logo of a subagent that inherited it, the computer's providers, to name an account's,
  // and the thread's subagents, for the logo of a notice about one.
  const providers = settings.options?.providers
  const listed = background.subagents
  const subagentProviders = useMemo<SubagentProviders>(
    () => ({
      ...(settings.choice ? { inherited: settings.choice.instanceId } : {}),
      ...(providers ? { providers } : {}),
      ...(listed.length ? { subagents: new Map(listed.map((subagent) => [subagent.childThreadId, subagent])) } : {}),
    }),
    [settings.choice?.instanceId, providers, listed],
  )
  // The title bar's state: a running reply; else a question or approval waiting (here, or in the computer's lists); else
  // a failed last turn as the lists say it.
  const liveState = useMemo((): ThreadLiveState | undefined => {
    if (header?.status?.secret) return { kind: 'waiting', secret: true }
    if (thread.replying && !offline) return { kind: 'working' }
    if (thread.display.questions.length > 0 || header?.status?.state === 'awaiting_input') return { kind: 'waiting' }
    if (header?.status?.state === 'failed') return { kind: 'failed', ...(header.status.error ? { error: header.status.error } : {}) }
    return undefined
  }, [thread.replying, offline, thread.display.questions.length, header?.status?.state, header?.status?.error, header?.status?.secret])
  const setupFailure = header?.setupFailure
  // While a compaction the person started runs it holds the queue; Send now on the first message skips it. One the agent
  // makes inside its turn holds nothing: the queue waits for the turn, as ever (the desktop's `compactionRunning`).
  const compacting = !offline && thread.items.some((item) => item.kind === 'compaction' && item.status === 'streaming' && item.compactionManual)
  const hold = useMemo(() => (compacting ? {} : null), [compacting])
  // A steer sent from here shows at the end of the running reply at once, until the computer's copy replaces it.
  const takesSteer = replyTakesSteer(thread.active, thread.display.phase)
  const waitingMessages = thread.display.queue
  const queueThread = useMemo(() => ({ items: thread.items, takesSteer, queue: waitingMessages }), [thread.items, takesSteer, waitingMessages])
  const queue = useThreadQueue(session, threadId, thread.active, hold, queueThread, store?.threadSendSignal(threadId))
  const outbox = store?.outbox
  const subscribe = useCallback((notify: () => void) => outbox?.subscribe(notify) ?? (() => undefined), [outbox])
  const sends = useSyncExternalStore(subscribe, () => outbox?.items() ?? NO_SENDS)
  const textSends = useMemo(() => sends.filter((send): send is OutboxItem<ThreadSendMeta> => (
    send.kind === THREAD_SEND && (send.meta as ThreadSendMeta).threadId === threadId
  )), [sends, threadId])
  const queueView = useRef({ store, threadId, queue })
  queueView.current = { store, threadId, queue }
  const accessLost = Boolean(thread.display.accessError)
  // What shows is older than the computer's: said once it takes a while, unless the connection notice says why.
  const behind = useHeldFor(connected && !accessLost && !thread.loading && !!thread.display.live, RECONNECTING_HINT_MS)
  const problem = connected && thread.items.length > 0 ? thread.display.problem : undefined
  // The person's messages on their way show at once where their copies will be (words alone, and those with pictures or
  // files as they go up), so the reply's Thinking comes under them, never above them.
  const sendScope = `${session.nodeId}.${threadId}`
  // The link has been down for a moment: what waits for it says so, each with Delete, instead of the clock of one going.
  const linkWaits = useHeldFor(!connected, RECONNECTING_HINT_MS)
  // They show together then, in the order they go, below everything the computer has.
  const waitingKeys = useMemo(() => new Set(linkWaits ? textSends.filter((item) => item.state === 'waiting').map((item) => item.key) : []), [textSends, linkWaits])
  const outgoing = useOutgoingRows(sendScope, thread.items, waitingKeys)
  const { steerWait, steersTaken } = thread.display
  const sendsGoing = useMemo(() => thread.sendsOnTheWay.filter((send) => !waitingKeys.has(send.key)), [thread.sendsOnTheWay, waitingKeys])
  const queueGoing = useMemo(() => (waitingKeys.size ? { ...queue, items: queue.items.filter((item) => !item.clientRequestId || !waitingKeys.has(item.clientRequestId)) } : queue), [queue, waitingKeys])
  const steersGoing = useMemo(() => queue.steersOnTheWay.filter((steer) => !waitingKeys.has(steer.key)), [queue.steersOnTheWay, waitingKeys])
  const shownItems = useMemo(
    () => withRowsOnTheWay(withSteersOnTheWay(thread.items, steersGoing, { steerWait, steersTaken }), [...sendRows(sendsGoing, thread.items), ...outgoing.rows]),
    [thread.items, steersGoing, steerWait, steersTaken, sendsGoing, outgoing.rows],
  )
  const unshown = textSends.filter(({ key }) => waitingKeys.has(key) || !(outgoing.keys.has(key) || queue.has(key)
    || [...thread.sendsOnTheWay, ...queue.steersOnTheWay].some((send) => send.key === key)))
  const waitingHere = textSends.some((item) => item.state === 'waiting' && !unshown.includes(item))
  // A new thread's first message is all the thread has until the computer has set it up (made its worktree) and saved
  // its copy: the thread shows it at once, before its first read, as a running turn whose live line says "Starting…" or
  // what the computer's setup does.
  const startingFirst = useMemo(() => !linkWaits && [...outgoing.context.byRow.values()].some((message) => message.first && message.state !== 'failed'), [outgoing.context, linkWaits])
  // A thread started from this phone: when its screen opened, when the computer showed its message, and its first
  // reply (the speed log).
  useEffect(() => markNewThread(threadId, 'opened'), [threadId])
  useEffect(() => {
    if (thread.items.some((item) => item.role === 'user')) markNewThread(threadId, 'shown')
    if (thread.items.some((item) => item.role !== 'user')) markNewThread(threadId, 'reply')
  }, [thread.items, threadId])
  // A passing error (a Stop that failed, an answer too late, a queued message already gone) is a toast; one that needs
  // the person to act (a message that did not send) stays above the composer until they do.
  const { error: threadError, errorNeedsAction, clearError: clearThreadError } = thread
  useEffect(() => {
    if (!threadError || errorNeedsAction) return
    showToast({ key: `thread-error:${threadId}`, tone: 'error', message: threadError })
    clearThreadError()
  }, [threadError, errorNeedsAction, clearThreadError, threadId])
  const queueError = queue.error
  const clearQueueError = useRef(queue.clearError)
  clearQueueError.current = queue.clearError
  useEffect(() => {
    if (!queueError) return
    showToast({ key: `queue-error:${threadId}`, tone: 'error', message: queueError })
    clearQueueError.current()
  }, [queueError, threadId])
  // Toasts sit just above the composer (and Go to latest rises above them).
  const composerArea = useRef<HTMLDivElement>(null)
  useToastFloor(composerArea)
  const scroller = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  // Follow the stream while the reader is at the end; leave them alone once they move up, even a little. A long reply
  // is read from its top: the newest row, when it is the agent's message.
  // A steer drawn at the end of the reply is the newest row: the view follows to it, not to the reply above it.
  const items = useRef(shownItems)
  items.current = shownItems
  const newest = useCallback(() => {
    const item = items.current.at(-1)
    if (!item) return undefined
    const reply = item.role === 'assistant' && (item.kind ?? 'message') === 'message'
    return { id: item.id, reply: reply && scroller.current ? rowOf(scroller.current, item.id) : null }
  }, [])
  /** While the reader's place is put back: the turns around it are not at their real heights yet, so nothing is read from the view. */
  const resuming = useRef(false)
  const { following, away, setFollowing, toEnd: followToEnd, land, restart, glide } = useFollowEnd(scroller, transcript, newest, resuming)
  const rise = useCallback((speed: number) => glide(risingWay(speed)), [glide])
  const sent = useMemo((): SentRow[] => [
    ...sendsGoing.map(({ key, at }) => ({ id: `${SEND_ROW_PREFIX}${key}`, at })),
    ...steersGoing.flatMap(({ key, at, agent }) => (agent ? [] : [{ id: `${STEER_ROW_PREFIX}${key}`, at }])),
    ...outgoing.rows.map(({ item }) => ({ id: item.id, at: item.createdAt })),
  ], [sendsGoing, steersGoing, outgoing.rows])
  useSentPop(transcript, sent, THREAD_BUBBLES, glide)
  // A long thread draws its newest turns, and older ones as the reader scrolls up to them.
  const turnWindow = useRef<TurnWindow>(null)
  // Words to add to the draft (Add to draft on a reply), for the thread they came from: the composer is made again for
  // another thread, and must not add them there.
  const [addition, setAddition] = useState<AddToDraftOptions & { text: string; key: number; append: true; threadId: string }>()
  const [draftLength, setDraftLength] = useState(0)
  /** Lets go of the reader's place being put back (`place`). */
  const letGo = useRef<() => void>()
  useEffect(() => () => letGo.current?.(), [])
  // Going to the end (Go to latest, a message sent) lets go of it first, and drops the older turns drawn on the way up.
  const toEnd = useCallback(() => {
    letGo.current?.()
    turnWindow.current?.showLatest()
    followToEnd()
  }, [followToEnd])
  // The view this one took the place of was away from the end: the reader goes on where they were. Its turn may be older
  // than those drawn, and is drawn first.
  // Read once this view is in: the one before notes its place as it goes. Null until then.
  const resume = useRef<ReadingPlace | null | undefined>(null)
  const [turnAsked, askTurn] = useState<string>()
  useLayoutEffect(() => {
    if (resume.current === null) resume.current = place?.current?.threadId === threadId ? place.current : undefined
    const element = scroller.current
    const spot = resume.current
    if (!element || !spot || !shownItems.length) return
    const row = rowOf(element, spot.id)
    const turn = row || turnAsked ? undefined : turnWindow.current?.showTurnOf(spot.id)
    if (turn) return askTurn(turn)
    resume.current = undefined
    // Its row may be behind a fold now: its turn instead.
    const at = row ?? (turnAsked && element.querySelector(`.m-tl-turn[data-turn-key="${CSS.escape(turnAsked)}"]`))
    if (!at) return
    setFollowing(false)
    resuming.current = true
    letGo.current = keepInPlace(element, at, spot.at, transcript.current, undefined, () => { resuming.current = false })
  })
  useKeptPlace(place, scroller, threadId, following, () => !!resume.current || resuming.current)
  const oldest = thread.items.find((entry) => entry.id !== 'local-earlier')?.id
  const addToDraft = useCallback((text: string, options?: AddToDraftOptions) => setAddition({ text, key: Date.now(), append: true, ...options, threadId }), [threadId])
  const send = thread.send
  const { access, accessOpen, started } = settings
  const approvePlan = useCallback(async (markdown: string) => {
    // Like the desktop's plan card: approve, then build. As a fork's first message it carries the access shown.
    await send(planApprovalText(markdown), { mode: 'build', ...(accessOpen && access ? { permissionMode: access, accepted: () => started(access) } : {}) })
  }, [send, access, accessOpen, started])
  useEffect(() => { onActivityChange?.(thread.active) }, [thread.active, onActivityChange])

  // A view that follows the end stays on it as the conversation changes. A page of older messages comes in front, out of
  // sight above the turns drawn: a reader still near the top sees it come in. The timeline keeps their place (KeepReading).
  const readBefore = useRef<string>()
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    if (readBefore.current && readBefore.current !== oldest) {
      readBefore.current = undefined
      if (!following.current && element.scrollTop < element.clientHeight * EARLIER_AHEAD) turnWindow.current?.showEarlier()
    }
    land()
  }, [shownItems, thread.display, thread.loadingEarlier, queue.items, oldest, following, land])

  // Scrolling up a long thread: the older turns the phone holds are drawn well before the reader reaches the top, then
  // near the top the page before the oldest message comes from the computer.
  const loadEarlier = thread.loadEarlier
  const earlierLoadable = thread.display.earlier?.loadable === true
  const readEarlier = useCallback(() => {
    const element = scroller.current
    if (!element || resuming.current) return
    if (element.scrollTop < element.clientHeight * EARLIER_AHEAD && turnWindow.current?.showEarlier()) return
    if (!loadEarlier || !earlierLoadable || thread.loadingEarlier) return
    if (element.scrollTop > 200) return
    readBefore.current = oldest
    void loadEarlier()
  }, [loadEarlier, earlierLoadable, thread.loadingEarlier, oldest])
  // A thread shorter than the screen has nothing to scroll: read on until it fills the screen or nothing is left. So
  // does a reader at the top: what came may all be behind a finished turn's line, which moves nothing.
  useEffect(() => {
    const element = scroller.current
    if (element && (element.scrollHeight <= element.clientHeight || (!following.current && element.scrollTop <= 200))) readEarlier()
  }, [thread.items, readEarlier, following])

  // Another thread: its own rows set where new replies start, never the last thread's.
  const opened = useRef(threadId)
  useEffect(() => {
    if (opened.current === threadId) return
    opened.current = threadId
    restart()
    setAddition(undefined)
  }, [threadId, restart])

  // A sent reply's quote goes to the message it quoted. One not held yet is found first: older pages are read back to
  // back, in big pages, and only then is the thread drawn, from that message's turn, in one step. A button then takes
  // the reader back to where they were.
  const latest = useRef(thread)
  latest.current = thread
  const [back, setBack] = useState<BackSpot>()
  const backArmed = useRef(0)
  /**
   * Each quote search's owner: the token changes with the thread or session, on a send and when the view closes. A
   * search whose token is no longer current reads no further page and shows nothing.
   */
  const searchToken = useRef(0)
  /** The token of the search running now; a tap waits only for a search of the thread on screen. */
  const seeking = useRef<number>()
  useEffect(() => {
    searchToken.current += 1
    setBack(undefined)
    return () => { searchToken.current += 1 }
  }, [threadId, session])
  const showQuoted = useCallback(async (quote: QuoteRef) => {
    const element0 = scroller.current
    if (!element0 || seeking.current === searchToken.current) return
    const token = searchToken.current
    const current = () => searchToken.current === token
    seeking.current = token
    const top = topRow(element0)
    const spot: BackSpot = { following: following.current === true, ...top, ...turnsFrom(element0, top?.id) }
    let finding: number | undefined
    const timer = window.setTimeout(() => { if (current()) finding = showToast({ key: 'quote-seek', message: 'Finding it…', durationMs: 20_000 }) }, FINDING_HINT_MS)
    let element: HTMLElement | null = null
    let result: SeekResult = 'stale'
    let id = quote.id
    try {
      // By its id when known; by its words when not, or when no message has that id (removed since).
      if (id) result = await latest.current.seekEarlier(id, current)
      if (!id || result === 'end') {
        id = undefined
        result = await latest.current.seekEarlier((items) => (id = quotedItem(items, quote)) !== undefined, current)
      }
      if (result === 'found' && id) {
        // The items are held; the turn holding the message is drawn once the timeline has them.
        // A message behind its turn's Worked line gets its row once the fold opens.
        let turnKey: string | false | undefined = false
        const found = id
        for (let frame = 0; frame < 20 && current() && !(turnKey = turnWindow.current?.showTurnOf(found, { openFold: true, openItem: true })); frame += 1) await nextFrame()
        for (let frame = 0; frame < 20 && current() && !(element = rowOf(element0, found) as HTMLElement | null); frame += 1) await nextFrame()
        // Found but drawn with no row of its own: its turn instead. A found message never reads as not found.
        if (!element && turnKey) element = element0.querySelector<HTMLElement>(`.m-tl-turn[data-turn-key="${CSS.escape(turnKey)}"]`)
      }
    } finally {
      if (seeking.current === token) seeking.current = undefined
      window.clearTimeout(timer)
      if (finding !== undefined) dismissToast(finding)
    }
    if (!current()) return
    if (!element) {
      // A read that failed is the thread's error, which shows already; not finding it is something else.
      if (result !== 'failed') showToast({ key: 'quote-seek', message: ORIGINAL_NOT_FOUND })
      return
    }
    letGo.current?.()
    setFollowing(false)
    bringInView(element, element0)
    lightUp(element)
    backArmed.current = Date.now() + BACK_ARM_MS
    setBack(spot)
  }, [setFollowing, following])
  const goBack = useCallback(async () => {
    const spot = back
    setBack(undefined)
    const element = scroller.current
    if (!spot || !element) return
    if (spot.following || !spot.id) return toEnd()
    // A send (or another thread) while Back waits for its row: the view stays where that put it.
    const token = searchToken.current
    // A row behind a Worked line that closed when its turn was drawn anew: the fold opens again.
    if (!turnWindow.current?.showTurnOf(spot.id, { openFold: true }) && !spot.turns?.some((key) => turnWindow.current?.showTurnOf(key))) return toEnd()
    for (let frame = 0; frame < 20; frame += 1) {
      await nextFrame()
      if (searchToken.current !== token) return
      const row = rowOf(element, spot.id)
      if (row) {
        element.scrollTop += row.getBoundingClientRect().top - (spot.at ?? 0)
        return
      }
      // Still no row after a few frames: its turn, or the next one drawn, instead.
      if (frame < BACK_ROW_FRAMES) continue
      const turnIndex = (spot.turns ?? []).findIndex((key) => element.querySelector(`.m-tl-turn[data-turn-key="${CSS.escape(key)}"]`))
      const turn = turnIndex >= 0 ? element.querySelector(`.m-tl-turn[data-turn-key="${CSS.escape(spot.turns![turnIndex]!)}"]`) : null
      if (turn) {
        // Its own turn goes back where it was; a later one, where the row was.
        element.scrollTop += turn.getBoundingClientRect().top - (turnIndex === 0 ? spot.turnAt ?? spot.at ?? 0 : spot.at ?? 0)
        return
      }
    }
  }, [back, toEnd])
  const onGoBack = useCallback(() => { void goBack() }, [goBack])
  // Back where they were by themselves: the button goes.
  const checkBack = useCallback((element: HTMLElement) => {
    if (!back || Date.now() < backArmed.current) return
    if (back.following || !back.id) {
      if (element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BACK_PX) setBack(undefined)
      return
    }
    const row = rowOf(element, back.id)
    if (row && Math.abs(row.getBoundingClientRect().top - (back.at ?? 0)) < NEAR_BACK_PX) setBack(undefined)
  }, [back])
  const onSend = useCallback(() => {
    searchToken.current += 1
    setBack(undefined)
    toEnd()
  }, [toEnd])
  const onShowQuoted = useCallback((quote: QuoteRef) => { void showQuoted(quote) }, [showQuoted])
  const goToRead = (key: string) => (thread.items.some((item) => item.id === key) ? () => onShowQuoted({ id: key, text: '' }) : undefined)
  /** The bar above the message box; `items`: what the message box itself has to say there. */
  const bar = (items: readonly (BoxBarItem | undefined)[]) => (
    <ThreadBoxBar
      items={[
        ...items,
        thread.error && thread.errorNeedsAction ? failedItem('error', thread.error, thread.clearError) : undefined,
        linkItem(behind, problem, thread.retry),
        backgroundItem({ jobs, threadId, onStop: stopBackground, ...(onOpenThread ? { onOpenThread } : {}) }),
      ]}
      goTo={goToRead}
    />
  )
  // The bar for a held message stands in the message box's place.
  const dock = useRef<HTMLDivElement>(null)

  return (
    <SpeechProvider speech={accessLost ? undefined : speech} scope={threadId}>
    <ShowQuotedContext.Provider value={onShowQuoted}>
    <SubagentProvidersContext.Provider value={subagentProviders}>
    <LinkPreviewsContext.Provider value={session?.linkPreviews}>
    <OfflineComputerContext.Provider value={offline ? computerName ?? 'The computer' : undefined}>
    <SecretSharesContext.Provider value={shares}>
    <div className="m-thread m-thread--timeline">
      {header && <ThreadTitleBar header={header} scroller={scroller} settings={settings} onFork={fork} onCopyReference={() => void copyReferences([{ nodeId: session.nodeId, threadId }])} usage={usage} state={liveState} wide={wide} />}
      <div
        ref={scroller}
        className="m-thread__scroll"
        data-overscroll=""
        {...{ [QUOTE_SOURCE_ATTRIBUTE]: '' }}
        onScroll={(event) => {
          readEarlier()
          checkBack(event.currentTarget)
        }}
      >
        <div ref={transcript} className="m-transcript" role="log" aria-live="polite" aria-busy={(thread.replying && !offline) || undefined}>
          {connected && thread.loading && !startingFirst && <div className="m-loading m-loading--late"><Spinner label="Loading thread" /></div>}
          {!thread.loading && thread.openError && thread.items.length === 0 && (
            <div className="m-empty" role="alert">
              <h2 className="m-empty__title">Could not open this thread</h2>
              <p className="m-empty__body">{shutOut ? refusalText(session.access) : thread.openError}</p>
              {!shutOut && <div className="m-empty__actions"><Button onClick={thread.retry}>Try again</Button></div>}
            </div>
          )}
          {!thread.loading && !thread.openError && shownItems.length === 0 && (
            <div className="m-start-hero">
              <ThreadWelcome key={threadId} seed={threadId} draftLength={draftLength} />
            </div>
          )}
          {!accessLost && (!thread.loading || !connected || startingFirst) && (shownItems.length > 0 || thread.display.questions.length > 0) && (
            <OutgoingRowsContext.Provider value={outgoing.context}>
            <RiseContext.Provider value={rise}>
            <ThreadPicturesProvider session={session} threadId={threadId} computerName={computerName} applets={store?.applets()}>
            <Timeline
              items={shownItems}
              display={thread.display}
              active={thread.replying || startingFirst}
              starting={startingFirst}
              {...(writes ? { onApprovePlan: approvePlan, onAddToDraft: addToDraft } : {})}
              onSendSteersNow={queue.sendSteersNow}
              onAnswer={thread.answer}
              onDismiss={thread.dismiss}
              {...(onOpenBrowser ? { onOpenBrowser } : {})}
              answerStatus={thread.answerStatus}
              computerName={computerName}
              selectionKey={threadId}
              secretWaiting={secretRequests.requests.length > 0 || secretRequests.elsewhere.length > 0}
              secretCards={
                <ThreadSecretRequests requests={secretRequests.requests} status={secretRequests.status} support={secretRequests.support}
                  elsewhere={secretRequests.elsewhere} computerName={computerName} scope={`${session.nodeId}:${threadId}`} threadId={threadId} onAnswer={answerSecret}
                />
              }
              windowRef={turnWindow}
              away={away}
              dock={dock}
              loadingEarlier={thread.loadingEarlier}
              {...(header?.status?.state === 'failed' ? { failure: header.status.error ?? '' } : {})}
              failureShown={!!setupFailure && !setupFailure.passed}
            />
            </ThreadPicturesProvider>
            </RiseContext.Provider>
            </OutgoingRowsContext.Provider>
          )}
          {!accessLost && (thread.replying || startingFirst) && <div className="m-tl-reply-gap" data-reply-gap aria-hidden />}
          {!accessLost && !thread.loading && thread.display.phase === 'paused' && thread.display.pause && (
            <PausedRunNotice pause={thread.display.pause} queued={queue.items.length > 0} onAction={thread.pauseAction} />
          )}
          {!accessLost && !thread.loading && (
            <SetupFailureNotice failure={thread.replying ? undefined : setupFailure} threadId={threadId} computerName={computerName} {...(writes && thread.retrySetup ? { onRetry: thread.retrySetup } : {})} />
          )}
          {!accessLost && !thread.loading && (
            <ThreadPicturesProvider session={session} threadId={threadId} computerName={computerName}>
              <QueuedMessages queue={queueGoing} />
            </ThreadPicturesProvider>
          )}
          {!accessLost && unshown.map((item) => (
            <OutboxText key={item.key} store={store} scope={sendScope} item={item} waiting={item.state === 'waiting'} onSent={() => {
              const current = queueView.current
              if (current.store === store && current.threadId === threadId) current.queue.refresh()
            }} />
          ))}
          {!accessLost && waitingHere && <div className="m-conn-notice m-conn-notice--quiet" role="status">Waiting to send</div>}
        </div>
      </div>
      {!accessLost && <div ref={composerArea} className="m-thread__composer">
        {thread.items.length > 0 && <JumpToLatest live={thread.replying && !offline} shown={away && !back} onClick={toEnd} />}
        {back && <BackToSpot onClick={onGoBack} />}
        <BubbleRoom on={jobs.length > 0} conversation={transcript} land={land} />
        {writes && <SelectionActions source={scroller} />}
        {!writes && bar([])}
        {!writes ? <p className="m-read-only">{refusalText(session.access)}</p> : <ThreadComposer key={threadComposerKey(session.nodeId, threadId)} session={session} connected={connected} store={store} threadId={threadId} thread={thread} queue={queue} settings={settings} onFork={fork} computerName={computerName} addition={addition?.threadId === threadId ? addition : undefined} onDraftLength={setDraftLength} onSend={onSend} secrets={secrets} sharesKeys={!!secretRequests.support?.share} menu={menu} onOpenThread={onOpenThread} bar={bar} />}
        <div ref={dock} className="m-message-dock-place" />
      </div>}
    </div>
    </SecretSharesContext.Provider>
    </OfflineComputerContext.Provider>
    </LinkPreviewsContext.Provider>
    </SubagentProvidersContext.Provider>
    </ShowQuotedContext.Provider>
    </SpeechProvider>
  )
}

/** The thread's bar above its message box, with what is read aloud: its own component, so reading draws only this again. */
function ThreadBoxBar({ items, goTo }: { items: readonly (BoxBarItem | undefined)[]; goTo(speechKey: string): (() => void) | undefined }) {
  return <BoxBar items={[...items, useReadAloudRow(goTo)]} />
}
