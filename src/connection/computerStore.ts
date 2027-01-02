import type { EngineComputerReason, PeerConnectionState } from '../net/engine/contract'
import { followPeerState, openSupervisedPeer, retrySupervisedPeer } from '../net/engine/peerState'
// One computer as the phone's screens see it: the shared session, its connection state, and the
// lists (projects, threads, chats, run status). Lists come from memory first, then from what the
// phone saved last time, and then live from the computer, so screens never wait to draw them.
import type { LiveState } from '../net/liveReader'
import type { Access } from '../net/accessByPerson'
import type { ComputerLists, ComputerSession, ListsHandlers, ListThread, SendOptions, SentTile, SessionEndReason, SteerQueued, ThreadStatus } from './types'
import { isComputerAccessLoss, isLinkDown, isUnreachable, LinkDownError } from './types'
import type { NetworkSignals } from './networkSignals'
import { parseBots, type BotSendOptions, type ComputerBots } from './bots'
import { BOT_BROWSER_READS, type BotBrowsers } from './botBrowser'
import { ThreadBrowserWatch, type ThreadPanelsApi } from './threadPanels'
import { THREAD_GIT_READS, type ThreadGitApi } from './threadGit'
import type { ThreadAppletStates } from './appletStates'
import { CommitRuns } from './commitRuns'
import { NetError } from '../net/errors'
import { isTakenBack, Outbox, type OutboxItem } from './outbox'
import { holdUpload } from './uploadKeepAlive'
import { AnswerSender, answerRefusal } from './answerSender'
import { SecretAnswerSender } from './secretRequests'
import { liveApi, NOT_CONNECTED } from './liveApi'
import { LeafComputerSpeech, type ComputerSpeech } from './speech'
import { accessEnded, viewFailed } from './liveViews'
import { keptThreadChanges, ThreadChanges, type KeptThreadChanges } from './threadChanges'

export type LinkState = 'idle' | 'connecting' | 'open' | 'closed' | 'removed' | 'error'

export interface ComputerView {
  nodeId: string
  link: LinkState
  /** Set while the link is open. */
  session?: ComputerSession
  /** Why the link failed or dropped, when known. */
  error?: string
  /** The computer is out of reach. Saved thread content can still be shown during and after retries. */
  unreachable?: true
  /** What the computer's owner gave this phone, as last heard; unknown means this phone writes nothing there. */
  access?: Access
  /** Changes when the previous grant ends, even if a new one is ready before the screen next draws. */
  grant?: number
  lists?: ComputerLists
  /** Where the lists' live view stands. Until it is live, the lists shown are the last known ones. */
  listsState: LiveState
  /** Why the computer does not give the lists, in words that follow "Could not load threads from Studio: ". */
  listsError?: string
  /**
   * Set while a link that was open has been reconnecting for longer than `RECONNECTING_HINT_MS`: screens may show a
   * small "Reconnecting…" line. Shorter blips never set it. A tap on Retry sets it at once.
   */
  reconnecting?: true
}

export const THREAD_SEND = 'thread.send'

export interface ThreadSendMeta {
  threadId: string
  text: string
  /** Its pictures, videos and files, as they show while it waits. */
  files?: readonly SentTile[]
}

/** How a message joins its thread: as the next turn, behind what waits in the thread's queue, or into the reply `steer`. */
export type ThreadSendWay = 'send' | 'queue' | { steer: string | undefined }

/** Whether a message goes through its thread's line in the outbox. A command or a skill is an action, never kept for later. */
export function waitsInLine(text: string, options?: SendOptions): boolean {
  return !!options?.tiles?.length || (typeof options?.mode !== 'object' && !text.trimStart().startsWith('/'))
}

/** Last-known lists, kept per account and computer between app starts. */
export interface ListsCache {
  read(accountId: string, nodeId: string): ComputerLists | undefined
  write(accountId: string, nodeId: string, lists: ComputerLists): void
  /** Forgets the lists and the changes. */
  remove(accountId: string, nodeId: string): void
  clearAccount(accountId: string): void
  /** Changes to threads that the computer does not have yet (`threadChanges.ts`). */
  readChanges(accountId: string, nodeId: string): KeptThreadChanges
  writeChanges(accountId: string, nodeId: string, changes: KeptThreadChanges): void
}

const PREFIX = 'mousse.lists.v2'
/** Lists saved by the app before live views: removed, never read. */
const OLD_PREFIX = 'mousse.lists.v1:'
const keyOf = (accountId: string, nodeId: string) => `${PREFIX}:${accountId}:${nodeId}`
const CHANGES_PREFIX = 'mousse.threadChanges.v1'
const changesKeyOf = (accountId: string, nodeId: string) => `${CHANGES_PREFIX}:${accountId}:${nodeId}`

function validLists(value: unknown): value is ComputerLists {
  if (typeof value !== 'object' || value === null) return false
  const lists = value as Record<string, unknown>
  return (
    Array.isArray(lists.projects) &&
    Array.isArray(lists.threads) &&
    Array.isArray(lists.chats) &&
    typeof lists.status === 'object' &&
    lists.status !== null &&
    typeof lists.receivedAt === 'number'
  )
}

/** What one computer's saved lists may hold: enough for the sidebar at a cold start, never the whole history. */
export const SAVED_LISTS_LIMITS = { threads: 400, chats: 100, projects: 300, bots: 64, bytes: 512 * 1024 } as const

const newestFirst = <T extends { updatedAt?: number }>(a: T, b: T) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)

/**
 * The lists as saved: pinned threads first, then started ones, then the most recently
 * updated, within the count limits. Projects of the kept threads go first. While the text is over
 * the size limit, the collection taking the most room is halved; pinned threads are trimmed
 * only once nothing else is left, and at worst the lists are saved empty. Threads no list shows are not saved.
 * `cut` says whether threads were left out, so a project without any is not taken for an empty one.
 */
export function encodeBoundedLists(
  { unlisted: _unlisted, ...lists }: ComputerLists,
  limits: Record<keyof typeof SAVED_LISTS_LIMITS, number> = SAVED_LISTS_LIMITS,
): string {
  const rank = (thread: ListThread) => (thread.pinned ? 1 : thread.started ? 2 : 3)
  const threads = [...lists.threads].sort((a, b) => rank(a) - rank(b) || newestFirst(a, b))
  const kept = threads.filter((thread) => rank(thread) <= 1).length
  const chats = [...lists.chats].sort(newestFirst)
  const caps = { threads: limits.threads, chats: limits.chats, projects: limits.projects, bots: limits.bots }
  for (;;) {
    const saved = threads.slice(0, caps.threads)
    const ids = new Set(saved.map((thread) => thread.id))
    const used = new Set(saved.map((thread) => thread.projectId))
    const parts = {
      threads: saved,
      chats: chats.slice(0, caps.chats),
      projects: [...lists.projects].sort((a, b) => Number(used.has(b.id)) - Number(used.has(a.id))).slice(0, caps.projects),
      bots: lists.bots.slice(0, caps.bots),
    }
    const status = Object.fromEntries(Object.entries(lists.status).filter(([id]) => ids.has(id)))
    const text = JSON.stringify({ ...lists, ...parts, status, cut: !!lists.cut || saved.length < threads.length })
    // Counted in UTF-16 units, which is how localStorage measures its quota.
    if (text.length <= limits.bytes) return text
    // The room each collection takes beyond its protected rows (pinned threads).
    const room = {
      threads: JSON.stringify(saved.slice(Math.min(kept, saved.length))).length - 2,
      chats: JSON.stringify(parts.chats).length - 2,
      projects: JSON.stringify(parts.projects).length - 2,
      bots: JSON.stringify(parts.bots).length - 2,
    }
    const largest = (Object.keys(room) as Array<keyof typeof room>).filter((key) => room[key] > 0).sort((x, y) => room[y] - room[x])[0]
    if (largest === 'threads') caps.threads = Math.max(kept, Math.floor(saved.length / 2))
    else if (largest) caps[largest] = Math.floor(parts[largest].length / 2)
    else if (caps.threads > 0) caps.threads = Math.floor(Math.min(caps.threads, saved.length) / 2)
    else return JSON.stringify({ ...lists, threads: [], chats: [], projects: [], bots: [], status: {}, cut: true })
  }
}

/** Stores with a save waiting for its timer. */
const dirtyStores = new Set<{ flushSave(): void }>()
let watchedDocument: Document | undefined
let watchedWindow: Window | undefined
let watchingPause = false

/** Writes every waiting save at once. Called when the app is hidden, paused or its page is unloaded. */
export function flushSavedLists(): void {
  for (const store of [...dirtyStores]) store.flushSave()
}

function watchAppHidden(): void {
  if (typeof document !== 'undefined' && watchedDocument !== document) {
    const page = (watchedDocument = document)
    page.addEventListener('visibilitychange', () => { if (page.visibilityState === 'hidden') flushSavedLists() })
  }
  if (typeof window !== 'undefined' && watchedWindow !== window) {
    watchedWindow = window
    window.addEventListener('pagehide', flushSavedLists)
  }
  if (watchingPause) return
  watchingPause = true
  // Android and iOS may stop a paused app without another event reaching the page.
  void import('@capacitor/app').then(({ App }) => App.addListener('pause', flushSavedLists)).catch(() => undefined)
}

/** A cache in the webview's localStorage, which Capacitor keeps across app starts. Never throws. */
export function storageListsCache(storage: Storage | undefined = safeLocalStorage()): ListsCache {
  const removeAll = (prefix: string): void => {
    try {
      const keys = Array.from({ length: storage?.length ?? 0 }, (_, index) => storage!.key(index))
      for (const key of keys) if (key?.startsWith(prefix)) storage!.removeItem(key)
    } catch {
      // Nothing to clean up.
    }
  }
  removeAll(OLD_PREFIX)
  return {
    read(accountId, nodeId) {
      try {
        const text = storage?.getItem(keyOf(accountId, nodeId))
        if (!text) return undefined
        const value: unknown = JSON.parse(text)
        // Saved bots are read again like fresh ones, so one saved by an older build in another shape can't reach the UI.
        if (!validLists(value)) return undefined
        // Lists saved before `cut` was do not say, so they may be.
        const { cut, ...lists } = value as Omit<ComputerLists, 'cut'> & { cut?: unknown }
        return { ...lists, bots: parseBots(lists.bots), ...(cut === false ? {} : { cut: true as const }) }
      } catch {
        return undefined
      }
    },
    write(accountId, nodeId, lists) {
      try {
        storage?.setItem(keyOf(accountId, nodeId), encodeBoundedLists(lists))
      } catch {
        // Full or unavailable storage only costs the next cold start its instant lists.
      }
    },
    remove(accountId, nodeId) {
      try {
        storage?.removeItem(keyOf(accountId, nodeId))
        storage?.removeItem(changesKeyOf(accountId, nodeId))
      } catch {
        // Nothing to clean up.
      }
    },
    clearAccount: (accountId) => {
      removeAll(`${PREFIX}:${accountId}:`)
      removeAll(`${CHANGES_PREFIX}:${accountId}:`)
    },
    readChanges(accountId, nodeId) {
      try {
        return keptThreadChanges(JSON.parse(storage?.getItem(changesKeyOf(accountId, nodeId)) ?? '{}'))
      } catch {
        return {}
      }
    },
    writeChanges(accountId, nodeId, changes) {
      try {
        if (Object.keys(changes).length) storage?.setItem(changesKeyOf(accountId, nodeId), JSON.stringify(changes))
        else storage?.removeItem(changesKeyOf(accountId, nodeId))
      } catch {
        // Full or unavailable storage: they last as long as the app runs.
      }
    },
  }
}

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

/** A cache that forgets on reload, for tests and for when storage is unavailable. */
export function memoryListsCache(): ListsCache {
  const entries = new Map<string, ComputerLists>()
  const changes = new Map<string, KeptThreadChanges>()
  return {
    read: (accountId, nodeId) => entries.get(keyOf(accountId, nodeId)),
    write: (accountId, nodeId, lists) => void entries.set(keyOf(accountId, nodeId), lists),
    remove: (accountId, nodeId) => {
      entries.delete(keyOf(accountId, nodeId))
      changes.delete(keyOf(accountId, nodeId))
    },
    clearAccount: (accountId) => {
      for (const map of [entries, changes]) for (const key of [...map.keys()]) if (key.startsWith(`${PREFIX}:${accountId}:`)) map.delete(key)
    },
    readChanges: (accountId, nodeId) => changes.get(keyOf(accountId, nodeId)) ?? {},
    writeChanges: (accountId, nodeId, kept) => void changes.set(keyOf(accountId, nodeId), kept),
  }
}

/** What a computer says of its speech: asked again once the link is there, as other reads are. */
const SPEECH_READS: ReadonlySet<string> = new Set(['speech.options', 'providers.speechConnections'])

/**
 * Waits before each automatic reconnect. After the last one the phone keeps trying at the last wait
 * for as long as a screen shows the computer, and at once when the network changes or the app returns.
 */
export const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000]
/** The shortest wait after the relay refused a connection for the account's hourly budget. */
export const QUOTA_RETRY_MS = 60_000
/**
 * How long the phone keeps reconnecting without saying so after it could not reach the computer: a return from
 * the background, a relay restart or a network change heals within this time. A
 * failure that is not about reaching the computer, or one still there after this time, is shown.
 */
export const QUIET_RECONNECT_MS = 45_000
/** How long a link that was open must stay down before screens hear `reconnecting`, so short blips never show. */
export const RECONNECTING_HINT_MS = 3_000
/**
 * How long a failure told after the app came back, or after the engine started, may still be news from before: it does
 * not stay on screen once the engine dials.
 */
const OLD_NEWS_MS = 3_000
/**
 * The bot calls that only read, which wait for the link while it reconnects. Sends go through the outbox; every other
 * bot action needs the link open at the moment it is asked for (see `liveApi`).
 */
const BOT_READS: ReadonlySet<string> = new Set([
  'chat', 'get', 'memory', 'attachment', 'attachmentPicture', 'file', 'folder', 'filePicture', 'webPicture', 'fileInfo', 'filePieces', 'appletSource', 'appletState', 'canReact', 'fileLimit', 'models', 'talkUsage', 'folders',
  'systemInstructions', 'sandbox', 'fileAccess', 'secretShares', 'secretShareResult', 'newBotChoices', 'newBotHost',
])
/**
 * Whether a bot call only reads. `sandbox(botId, true)` restarts the sandbox first, and `markRead` writes a read
 * receipt: those are actions (a chat marks its messages read again once the link is back and lists arrive).
 */
export function isBotRead(name: string, args: readonly unknown[]): boolean {
  return BOT_READS.has(name) && !(name === 'sandbox' && args[1] === true)
}
/** The longest a call waits for the link before it gives up, past the quiet window. */
const WAIT_FOR_LINK_EXTRA_MS = 15_000
/**
 * How long a link must stay open before the reconnect waits start again from the shortest one. A
 * link that opens and drops again at once keeps backing off instead of redialling every second.
 */
export const STABLE_OPEN_MS = 30_000
/** How long one call of a recording waits for the link before the recording asks again. */
const RECORDING_LINK_WAIT_MS = 5_000
/** Why the engine can't use a computer that is there, in words that follow "Lost the connection to Studio: ". */
const WHY_OFFLINE: Partial<Record<EngineComputerReason, string>> = {
  update_needed: 'Update Mousse on this computer to connect.',
  route_not_allowed: 'It doesn’t allow this phone over this route.',
}
/** It keeps this phone out for a reason that waiting does not mend. Another route or network can mend a refused route. */
const turnedAway = (peer: PeerConnectionState | undefined): boolean => !!peer?.reason && peer.reason !== 'route_not_allowed'
/** What a recording's calls get from a computer that removed this phone: no access there any more. */
const removedFromComputer = (): NetError => new NetError('revoked', 'This computer removed this phone.')
const SAVE_DELAY_MS = 500
/** Routine saves are at least this far apart: a busy computer changes its lists every second. */
export const SAVE_EVERY_MS = 5_000

export interface ComputerStoreOptions {
  nodeId: string
  accountId: string
  cache: ListsCache
  /** Opens or reuses the session to the computer. */
  open(): Promise<ComputerSession>
  /** What the computer last said this phone may do there. */
  access?(): Access | undefined
  /** Closes and forgets the shared session, so the next open starts a new one. */
  drop(): void
  /**
   * Takes the words of a message that had failed in a thread this phone lost access to: no message box holds them.
   * `maybeSent`: it was being sent again, and may have arrived.
   */
  unsent?(threadId: string, text: string, maybeSent: boolean): void
  reconnectDelaysMs?: number[]
  quietReconnectMs?: number
  stableOpenMs?: number
  reconnectingHintMs?: number
  /** Network changes and app resumes, which reconnect a dropped link at once. */
  network?: NetworkSignals
}

/** Whether an outbox item carries pictures or files (a bot message with files). */
function carriesFiles(meta: unknown): boolean {
  return typeof meta === 'object' && meta !== null && Array.isArray((meta as { files?: unknown }).files) && (meta as { files: unknown[] }).files.length > 0
}

export class ComputerStore {
  private current: ComputerView
  /** What screens see: `current`, with `held` over it while the link is connecting, and `threadChanges` over its lists. */
  private shown: ComputerView
  /** The failed try screens were told of. It stays while the phone dials again, until the link is open. */
  private held?: Pick<ComputerView, 'link' | 'error' | 'reconnecting'>
  private holdFrom = 0
  private readonly listeners = new Set<() => void>()
  /** Listeners that follow the view without connecting, such as a list of computers that are offline. */
  private readonly watchers = new Set<() => void>()
  private attached?: { session: ComputerSession; stop: () => void }
  private supervised = false
  private peer?: PeerConnectionState
  private triedGeneration?: string
  private readonly offPeer: () => void
  private retryTimer?: ReturnType<typeof setTimeout>
  /** Runs once an open link has stayed up for `STABLE_OPEN_MS`; until then a drop keeps backing off. */
  private stableTimer?: ReturnType<typeof setTimeout>
  /** No automatic attempt starts before this time: the relay refused one for the account's hourly budget. */
  private notBefore = 0
  private saveTimer?: ReturnType<typeof setTimeout>
  private lastSaveAt = -Infinity
  /** The latest lists from the computer: what is saved. */
  private confirmed?: ComputerLists
  /** Threads archived too long ago for the live lists, once `loadArchived` read them: they show among the others. */
  private older: ListThread[] = []
  private attempts = 0
  private opening = 0
  /** An open started by `connect` has not settled yet. */
  private inFlight = false
  private disposed = false
  private grant = 0
  /** Times the phone changed hands: a send on its way from before puts no words back after. */
  private handovers = 0
  private sendGrant = new AbortController()
  private readonly threadSendGrants = new Map<string, AbortController>()
  /** While set, an open link dropped and reconnect attempts that cannot reach the computer stay quiet until then. */
  private quietUntil?: number
  /** Whether a return to the app already renewed the current quiet window. */
  private quietRenewed = false
  private readonly offNetwork?: () => void
  /** The last session that opened: screens keep using its parts (through `liveApi`) while the link reconnects. */
  private lastSession?: ComputerSession
  private hintTimer?: ReturnType<typeof setTimeout>
  /** Calls waiting for the link: settled when it opens, or when its failure is real. */
  private waiters: Array<{ patient: boolean; resolve(session: ComputerSession): void; reject(error: Error): void }> = []
  private botsApi?: ComputerBots
  /** Messages and actions sent while the link is down, sent in order once it is back. */
  readonly outbox: Outbox = new Outbox({
    openNow: () => this.current.link === 'open' && !this.disposed,
    whenOpen: (retry) => this.whenOpen(retry, undefined, true),
  })
  /**
   * Answers to the computer's approvals and questions, sent again quietly with one key while it is busy, offline or
   * slow, for up to half an hour. Each try waits for the link, so an answer goes as soon as the computer is back, even
   * when its thread was closed meanwhile.
   */
  readonly answers: AnswerSender = new AnswerSender({
    attempt: async (answer, key, { urgent, wanted, signal, notAfter }) => {
      if (this.disposed || this.current.link === 'removed') throw new Error(this.downError().message)
      // Only a try the person is waiting on wakes a link shown as failed; the background ones wait for the store's own
      // reconnects, so a pending answer never dials more often than the link would by itself.
      const session = await this.whenOpen(urgent)
      if (!wanted()) throw new Error('The answer was withdrawn.')
      if (!session.answerQuestions) throw Object.assign(new Error('This computer does not take answers from the phone yet.'), { code: 'unknown_method' })
      return session.answerQuestions(answer.threadId, answer.requestId, answer.answers, { key, signal, notAfter })
    },
    // A try may still be waiting for the link when the card is told: say why it waits.
    delayNow: () => (this.current.link === 'open' ? undefined : 'offline'),
    describe: answerRefusal,
  })

  /**
   * Answers to a thread's requests for a secret, sent again quietly with one key while the computer is busy, offline or
   * slow. Like `answers`, each try waits for the link. The value lives only in the try until it settles.
   */
  readonly secrets: SecretAnswerSender = new SecretAnswerSender({
    attempt: async (answer, attempt) => {
      if (this.disposed || this.current.link === 'removed') throw new Error(this.downError().message)
      const session = await this.whenOpen(attempt.urgent)
      if (attempt.signal?.aborted) throw Object.assign(new Error('The answer was withdrawn.'), { code: 'cancelled' })
      if (!session.secretRequests) return { ok: false, code: 'unknown_method' }
      attempt.onSent?.()
      return session.secretRequests.send(answer, attempt)
    },
    delayNow: () => (this.current.link === 'open' ? undefined : 'offline'),
  })

  /** Commits on their way to a push or a pull request: they go on over the next link, whatever is on screen. */
  readonly commits: CommitRuns = new CommitRuns({
    git: async (signal) => {
      const { git } = await this.whenOpen(false, signal, true)
      if (!git) throw new Error('This computer no longer takes commits from the phone.')
      return git
    },
    hold: () => holdUpload(`commit.${this.options.nodeId}`, { title: 'Sending your changes', text: 'Your computer is working on it' }),
  })

  /**
   * The holds that keep the app going while sends with files wait in the outbox or go (`holdUpload`), by each item's
   * key: the same key its bytes are reported by, so one message counts once.
   */
  private readonly uploadHolds = new Map<string, () => void>()
  private readonly offOutbox: () => void
  /** Pins, archives and renames: shown at once, sent now or once the computer is back. */
  readonly threadChanges: ThreadChanges

  constructor(private readonly options: ComputerStoreOptions) {
    this.offNetwork = options.network?.onChange((returned) => this.resume(returned))
    // A send with files that waits for the link, or goes, keeps the app going in the background until it is done.
    this.offOutbox = this.outbox.subscribe(() => {
      const busy = new Set(this.outbox.items().filter((item) => item.state !== 'failed' && carriesFiles(item.meta)).map((item) => item.key))
      for (const key of busy) if (!this.uploadHolds.has(key)) this.uploadHolds.set(key, holdUpload(key))
      for (const [key, release] of this.uploadHolds) if (!busy.has(key)) {
        release()
        this.uploadHolds.delete(key)
      }
    })
    const saved = options.cache.read(options.accountId, options.nodeId)
    this.threadChanges = new ThreadChanges({
      saved: options.cache.readChanges(options.accountId, options.nodeId),
      save: (changes) => options.cache.writeChanges(options.accountId, options.nodeId, changes),
      menu: () => (this.current.link === 'open' && !this.disposed ? this.current.session?.threadMenu : undefined),
      lists: () => this.current.lists,
      taken: (threadId, change) => void this.updateThread(threadId, change),
      changed: () => this.set({}),
    })
    this.current = { nodeId: options.nodeId, link: 'idle', listsState: 'loading', access: options.access?.(), ...(saved ? { lists: saved } : {}) }
    this.shown = saved ? { ...this.current, lists: this.threadChanges.over(saved) } : this.current
    this.offPeer = followPeerState(options.nodeId, (peer, supervised) => this.nativeState(peer, supervised))
  }

  private nativeState(peer: PeerConnectionState | undefined, supervised: boolean): void {
    const before = this.peer
    if (!supervised && !this.supervised) return
    if (supervised && !this.supervised) this.holdFrom = Date.now() + OLD_NEWS_MS
    this.supervised = supervised
    this.peer = peer
    // Route metadata can change while the same session is opening, backing off or refused.
    // Preserve its timer and failure state until the supervisor actually changes the connection.
    if (peer?.state === 'connected' && before?.state === 'connected' && before.generation === peer.generation) return
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    if (before?.generation !== peer?.generation || peer?.state !== 'connected') {
      this.opening++
      this.inFlight = false
      this.triedGeneration = undefined
      this.detach()
    }
    if (this.current.link === 'removed') return
    if (!supervised) {
      this.set({ link: 'idle', session: undefined, unreachable: this.lastSession ? true : undefined })
      if (this.listeners.size) this.connect()
      return
    }
    if (peer?.state === 'connected') {
      if (this.current.link !== 'open' || before?.generation !== peer.generation) {
        this.set({ link: 'connecting', session: undefined, error: undefined, unreachable: this.lastSession ? true : undefined })
        if (this.listeners.size || this.waiters.length || this.lastSession) this.connect()
      }
      return
    }
    // It doesn't let this phone in. Told as an event too, but a store made after that event only sees it here.
    if (peer?.reason === 'access_denied') return this.endAccess()
    // A disappearing native row may be a foreground restart or a user edit.
    // The existing removal signal owns cache/outbox disposal.
    this.set({
      link: peer?.state === 'connecting' ? 'connecting' : 'closed',
      session: undefined,
      unreachable: turnedAway(peer) ? undefined : true,
      error: peer?.reason ? WHY_OFFLINE[peer.reason] : undefined,
    })
  }

  /** The same object until something changes, for useSyncExternalStore. */
  view(): ComputerView {
    return this.shown
  }

  /**
   * The first listener connects; the link and lists then stay up while the app runs. A screen that
   * mounts while a reconnect is waiting leaves that wait alone: mounting is not a request to retry.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    if (this.retryTimer === undefined) this.connect()
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Follows the view without connecting: the saved lists, and the live ones while something else keeps the link up. */
  watch(listener: () => void): () => void {
    this.watchers.add(listener)
    return () => {
      this.watchers.delete(listener)
    }
  }

  /**
   * This phone was paired with the computer again: a removal seen before belonged to the old pairing, so the link starts
   * over and connects while a screen shows the computer. A removal not followed by a new pairing stays final.
   */
  paired(): void {
    if (this.disposed || this.current.link !== 'removed') return
    this.sendGrant = new AbortController()
    this.triedGeneration = undefined
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.attempts = 0
    this.quietUntil = undefined
    this.quietRenewed = false
    this.notBefore = 0
    this.set({ link: 'idle', error: undefined, access: this.options.access?.() })
    if (this.listeners.size) this.connect()
  }

  /** Connects unless connected, already opening, or removed from the computer. */
  connect(): void {
    if (this.disposed || this.inFlight || ['open', 'removed'].includes(this.current.link)) return
    if (this.supervised) {
      const generation = this.peer?.generation
      if (this.peer?.state !== 'connected' || !generation || generation === this.triedGeneration) return
    }
    // The relay refused a connection for the account's budget: no automatic attempt starts before the
    // wait is over, also when the refusal came while no screen showed the computer.
    const held = this.notBefore - Date.now()
    if (held > 0) {
      if (this.retryTimer === undefined && this.listeners.size) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = undefined
          this.connect()
        }, held)
      }
      return
    }
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    if (this.supervised) this.triedGeneration = this.peer?.generation ?? undefined
    const attempt = ++this.opening
    this.inFlight = true
    this.set({ link: 'connecting', error: undefined })
    const nativeOpen = this.supervised ? openSupervisedPeer(this.options.nodeId) : undefined
    const opening = nativeOpen ?? this.options.open()
    void opening.then(
      (session) => {
        if (this.disposed || attempt !== this.opening) return
        this.inFlight = false
        this.attach(session)
      },
      (error: unknown) => {
        if (this.disposed || attempt !== this.opening) return
        this.inFlight = false
        if (isComputerAccessLoss((error as { code?: unknown } | null)?.code)) return this.endAccess()
        if (this.supervised && !isUnreachable(error)) {
          this.set({ link: 'closed', unreachable: undefined, error: error instanceof Error ? error.message : undefined })
          return
        }
        this.triedGeneration = undefined
        // A computer out of reach is tried again quietly first, also on the first attempt (a return from the
        // background often finds the path still waking up). The window starts once, and is not renewed here.
        if (isUnreachable(error)) {
          this.quietUntil ??= Date.now() + (this.options.quietReconnectMs ?? QUIET_RECONNECT_MS)
          if (this.quietRetry({ unreachable: true })) return
        }
        // An expired quiet window stays until a link proves stable or the user retries, so it is not renewed.
        // Each attempt uses one of the account's relay connections for the hour: after a refusal
        // for that, quick retries would only keep the account over its budget.
        const hold = this.holdForQuota((error as { code?: unknown } | null)?.code)
        this.set({ link: 'error', unreachable: isUnreachable(error) ? true : undefined, error: error instanceof Error && error.message ? error.message : 'Could not connect.' })
        this.scheduleRetry(hold)
      },
    )
  }

  /** Starts over now, with a new session, because the person asked: a failure on screen makes way for "Reconnecting…". */
  retry(): void {
    if (this.held) this.held = { link: 'connecting', reconnecting: true }
    this.redial()
  }

  private redial(): void {
    if (this.disposed || this.current.link === 'removed') return
    if (this.supervised) {
      this.triedGeneration = undefined
      if (this.peer?.state === 'connected') this.connect()
      else {
        if (this.peer && !turnedAway(this.peer)) this.set({ link: 'connecting', error: undefined })
        retrySupervisedPeer(this.options.nodeId)
      }
      return
    }
    this.quietUntil = undefined
    this.quietRenewed = false
    this.notBefore = 0
    this.inFlight = false
    this.detach()
    this.options.drop()
    this.attempts = 0
    this.set({ link: 'idle', session: undefined })
    this.connect()
  }

  /** Called when the app returns to the foreground or the network changes: reconnect at once if the link dropped. */
  resume(returned = false): void {
    // Whatever failed before the app came back says nothing about now.
    if (returned) {
      this.holdFrom = Date.now() + OLD_NEWS_MS
      this.held = undefined
      this.set({})
    }
    if (this.supervised) return
    // A refusal for the account's budget is not healed by a network change; each early dial would use more of it.
    if (Date.now() < this.notBefore) return
    const waiting = this.current.link === 'connecting' && !this.inFlight && this.retryTimer !== undefined
    if (this.current.link === 'closed' || this.current.link === 'error' || waiting) {
      // A link lost while the app was away (often for longer than the window) gets a fresh quiet
      // window on return, so coming back reconnects without a banner.
      // Renewed once per drop: frequent network notifications must not keep an unreachable computer quiet forever.
      if (this.quietUntil !== undefined && !this.quietRenewed) {
        this.quietRenewed = true
        this.held = undefined
        this.quietUntil = Date.now() + (this.options.quietReconnectMs ?? QUIET_RECONNECT_MS)
      }
      this.attempts = 0
      this.connect()
    }
  }

  /**
   * Shows a change to one thread at once, before the computer's lists confirm it; the next lists from the computer
   * replace it. Returns a function that puts the thread back as it was, for a change the computer refused.
   */
  updateThread(threadId: string, patch: Partial<Omit<ListThread, 'id'>>): () => void {
    const lists = this.current.lists
    const before = lists?.threads.find((thread) => thread.id === threadId)
    if (!lists || !before) return () => undefined
    const after = { ...before, ...patch }
    this.older = this.older.map((thread) => (thread.id === threadId ? after : thread))
    this.set({ lists: { ...lists, threads: lists.threads.map((thread) => (thread.id === threadId ? after : thread)) } })
    return () => {
      this.older = this.older.map((thread) => (thread === after ? before : thread))
      const now = this.current.lists
      // Only while the row still shows this change: newer lists, or a newer change on the phone, already say how it is.
      if (now && now.threads.find((thread) => thread.id === threadId) === after && now.receivedAt === lists.receivedAt)
        this.set({ lists: { ...now, threads: now.threads.map((thread) => (thread.id === threadId ? before : thread)) } })
    }
  }

  /**
   * Shows a thread's run status changed (or cleared, with `undefined`) at once, as `updateThread` does for its row;
   * returns how to put it back while nothing newer has arrived.
   */
  updateStatus(threadId: string, status: ThreadStatus | undefined): () => void {
    const lists = this.current.lists
    if (!lists) return () => undefined
    const before = lists.status[threadId]
    const next = { ...lists.status }
    if (status) next[threadId] = status
    else delete next[threadId]
    this.set({ lists: { ...lists, status: next } })
    return () => {
      const now = this.current.lists
      if (!now || now.receivedAt !== lists.receivedAt || now.status[threadId] !== status) return
      const back = { ...now.status }
      if (before) back[threadId] = before
      else delete back[threadId]
      this.set({ lists: { ...now, status: back } })
    }
  }

  dispose(): void {
    this.disposed = true
    this.offNetwork?.()
    this.offPeer()
    this.offOutbox()
    for (const release of this.uploadHolds.values()) release()
    this.uploadHolds.clear()
    clearTimeout(this.retryTimer)
    clearTimeout(this.stableTimer)
    clearTimeout(this.hintTimer)
    this.flushSave()
    this.detach()
    this.unfollowLists()
    this.threadChanges.dispose()
    this.answers.cancelAll()
    this.secrets.cancelAll()
    this.commits.dropAll()
    this.abortThreadSends()
    this.outbox.clear(new LinkDownError())
    this.listeners.clear()
    this.watchers.clear()
    this.settleWaiters()
  }

  /**
   * Resolves with the open session. While the link reconnects quietly it waits; it rejects with a `LinkDownError`
   * once the failure is real (shown as `closed`, `error` or `removed`), or after the quiet window and a little more.
   * With `retry`, a link already shown as failed gets one fresh attempt first: a send or an action is the person asking
   * for it. Work that was already waiting (the outbox's own retries) passes false and sees the failure as it is.
   * `patient`: a message the person sent waits as long as the computer is only out of reach, and rejects when the link
   * will not come back by itself (it refuses this phone, or needs an update).
   */
  whenOpen(retry = true, signal?: AbortSignal, patient = false): Promise<ComputerSession> {
    // A disposed store no longer follows its session, so a view that still says open may hold a closed one.
    if (this.disposed || signal?.aborted) return Promise.reject(this.downError())
    if (this.current.link === 'idle') this.connect()
    else if (retry && (this.current.link === 'error' || this.current.link === 'closed')) {
      if (this.supervised) this.redial()
      else this.resume()
    }
    const now = this.current
    if (now.link === 'open' && now.session) return Promise.resolve(now.session)
    if (now.link !== 'connecting' && !(patient && this.outOfReach())) return Promise.reject(this.downError())
    return new Promise<ComputerSession>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const clean = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
      }
      const waiter = {
        patient,
        resolve: (session: ComputerSession) => { clean(); resolve(session) },
        reject: (error: Error) => { clean(); reject(error) },
      }
      const cancel = () => {
        this.waiters = this.waiters.filter((entry) => entry !== waiter)
        waiter.reject(this.downError())
      }
      if (!patient) timer = setTimeout(cancel, (this.options.quietReconnectMs ?? QUIET_RECONNECT_MS) + WAIT_FOR_LINK_EXTRA_MS)
      this.waiters.push(waiter)
      if (signal?.aborted) cancel()
      else signal?.addEventListener('abort', cancel, { once: true })
    })
  }

  /** The open session, or the last one while the link is down. */
  latestSession(): ComputerSession | undefined {
    return this.current.session ?? this.lastSession
  }

  /**
   * Sends a message to a thread: all of them, with files or a steer too, wait in one line per thread and go in the order
   * they were written. Resolves with a steer the reply did not take (it is queued there), and rejects with why not sent
   * (`unsentStays`).
   */
  sendToThread(threadId: string, text: string, options: SendOptions & { clientRequestId: string }, way: ThreadSendWay): Promise<SteerQueued | void> {
    const signal = this.threadSendSignal(threadId)
    if (signal.aborted) return Promise.reject(new LinkDownError())
    const { tiles, ...rest } = options
    const meta: ThreadSendMeta = { threadId, text, ...(tiles?.length ? { files: tiles } : {}) }
    return this.keptUp(this.outbox.enqueue<SteerQueued | void>(THREAD_SEND, options.clientRequestId, meta, async (id) => {
      if (signal.aborted) throw new LinkDownError()
      const session = this.current.session ?? await this.whenOpen(false, signal)
      if (signal.aborted) throw new LinkDownError()
      if (this.current.session !== session || session.state() !== 'open') throw new NetError('peer_offline')
      const sendOptions = { ...rest, clientRequestId: id, signal }
      if (way === 'send') return session.send(threadId, text, { ...sendOptions, waitForAcceptance: true })
      if (way !== 'queue') return session.steer(threadId, text, { ...sendOptions, runId: way.steer })
      await session.enqueue(threadId, text, sendOptions)
    }, `${THREAD_SEND}.${threadId}`))
  }

  /** The computer's link goes on reconnecting until `work` settles, also with no screen that follows it. */
  private keptUp<T>(work: Promise<T>): Promise<T> {
    const done = this.subscribe(() => undefined)
    work.then(done, done)
    return work
  }

  /** Whether messages to the thread still wait here or are on their way: the next one goes behind them. */
  threadSendsWait(threadId: string): boolean {
    return this.outbox.items().some((item) => item.state !== 'failed' && item.kind === THREAD_SEND && (item.meta as ThreadSendMeta).threadId === threadId)
  }

  /**
   * After `sendToThread` failed: true when nothing goes back to the message box, as the message shows as not sent with
   * Retry, or the person took it back. One the computer refused leaves the line.
   */
  unsentStays(key: string, cause: unknown): boolean {
    if (isTakenBack(cause) || ((isLinkDown(cause) || isUnreachable(cause)) && this.outbox.items().some((item) => item.key === key))) return true
    this.outbox.forget(THREAD_SEND, key)
    return false
  }

  allowThread(threadId: string): void {
    if (this.threadSendGrants.get(threadId)?.signal.aborted) this.threadSendGrants.delete(threadId)
  }

  /** One grant across sessions, aborted before work can move to a replacement grant. */
  threadSendSignal(threadId?: string): AbortSignal {
    if (threadId === undefined || this.sendGrant.signal.aborted) return this.sendGrant.signal
    let grant = this.threadSendGrants.get(threadId)
    if (!grant) this.threadSendGrants.set(threadId, (grant = new AbortController()))
    return grant.signal
  }

  withdrawThread(threadId: string): void {
    if (this.threadSendSignal(threadId).aborted) return
    this.threadSendGrants.get(threadId)?.abort()
    this.clearOutbox('This phone lost access to the thread.', (item) => item.kind === THREAD_SEND && (item.meta as ThreadSendMeta).threadId === threadId)
  }

  /** `handedOver`: the words were the last person's, so none go back to a message box (`endAccess`). */
  private clearOutbox(why: string, matches?: (item: OutboxItem) => boolean, handedOver = false): void {
    const failed = handedOver ? [] : this.outbox.items().filter((item) => item.kind === THREAD_SEND && item.state === 'failed' && (!matches || matches(item)))
    this.outbox.clear(new LinkDownError(why), matches)
    for (const { meta } of failed) this.options.unsent?.((meta as ThreadSendMeta).threadId, (meta as ThreadSendMeta).text, false)
  }

  private abortThreadSends(): void {
    this.sendGrant.abort()
    for (const grant of this.threadSendGrants.values()) grant.abort()
    this.threadSendGrants.clear()
  }

  /** Sends a message that failed again, at the end of its thread's line; false when none did. */
  retryThreadSend(key: string): Promise<unknown> | false {
    const sending = this.outbox.retry(THREAD_SEND, key)
    return sending && this.keptUp(sending)
  }

  retryThreadText(key: string, sent: () => void): void {
    const held = () => this.outbox.items().find((item) => item.kind === THREAD_SEND && item.key === key)
    const meta = held()?.meta as ThreadSendMeta | undefined
    const handovers = this.handovers
    const sending = this.retryThreadSend(key)
    if (sending) void sending.then(sent, (cause: unknown) => {
      if (meta && !isTakenBack(cause) && !held() && handovers === this.handovers) this.options.unsent?.(meta.threadId, meta.text, true)
    })
  }

  /**
   * The computer's bots, the same object across reconnects: calls wait for the link, and sends go through the outbox
   * with their `clientRequestId` as the idempotency key. Undefined until a session that offers bots has opened.
   */
  bots(): ComputerBots | undefined {
    if (!this.latestSession()?.bots) return undefined
    this.botsApi ??= liveApi<ComputerBots>(
      this.source(),
      (session) => session.bots,
      this.outbox,
      {
        send: (args) => {
          const [botId, text, replyTo, clientRequestId, files, options] = args as [string, string, string | undefined, string | undefined, unknown, BotSendOptions | undefined]
          const key = clientRequestId ?? crypto.randomUUID()
          const attached = Array.isArray(files) ? (files as Array<{ name?: string; type?: string }>) : []
          return {
            kind: 'bot.send',
            key,
            // Enough to show the message while it waits, and to offer it again after a failure.
            meta: {
              botId,
              text,
              ...(replyTo ? { replyTo } : {}),
              ...(options?.after !== undefined ? { after: options.after } : {}),
              ...(attached.length ? { files: attached, attachments: attached.map((file) => ({ name: file.name || 'file', ...(file.type ? { mime: file.type } : {}) })) } : {}),
            },
            // Every attempt, a retry too, carries the same options (a voice chat message stays spoken).
            args: (id) => (options !== undefined ? [botId, text, replyTo, id, files, options] : files === undefined ? [botId, text, replyTo, id] : [botId, text, replyTo, id, files]),
          }
        },
      },
      isBotRead,
    )
    const bots = this.botsApi
    // The bots' browsers, through the same layer: their reads wait for the link like the other bot reads. A chat that is
    // followed goes on over the next link by itself (`LiveViews`).
    const follow: ComputerBots['follow'] = (botId, onChat) => this.latestSession()!.bots!.follow(botId, onChat)
    // Hears the same view, so it answers its stop at once like `follow`: a call through `liveApi` answers a promise.
    const onVoiceAsk: NonNullable<ComputerBots['onVoiceAsk']> = (botId, listener) => this.latestSession()?.bots?.onVoiceAsk?.(botId, listener) ?? (() => undefined)
    this.botsView ??= new Proxy(bots, {
      get: (target, prop) => (prop === 'follow' ? follow : prop === 'onVoiceAsk' ? onVoiceAsk : prop === 'browsers' ? (this.latestSession()?.bots?.browsers ? this.botBrowsers() : undefined) : Reflect.get(target, prop)),
    })
    return this.botsView
  }

  private gitApi?: ThreadGitApi
  private changesApi?: Pick<ThreadPanelsApi, 'changedFiles' | 'changedFile'>

  /** Git of the threads' folders, the same object across reconnects: reads wait for the link, a choice of files does not. */
  git(): ThreadGitApi | undefined {
    if (!this.latestSession()?.git) return undefined
    return (this.gitApi ??= liveApi<ThreadGitApi>(this.source(), (session) => session.git, this.outbox, {}, (name) => THREAD_GIT_READS.has(name)))
  }

  /** What the threads changed, read over whichever link is open. */
  changes(): Pick<ThreadPanelsApi, 'changedFiles' | 'changedFile'> | undefined {
    if (!this.latestSession()?.panels) return undefined
    return (this.changesApi ??= liveApi<Pick<ThreadPanelsApi, 'changedFiles' | 'changedFile'>>(this.source(), (session) => session.panels, this.outbox, {}, () => true))
  }

  private appletsApi?: ThreadAppletStates

  /**
   * What was done in the threads' applets, read and saved over whichever link is open. Like every action, a save acts
   * only on a link open now; what could not be saved waits with the applet (`appletStates.ts`).
   */
  applets(): ThreadAppletStates | undefined {
    if (!this.latestSession()?.applets) return undefined
    return (this.appletsApi ??= liveApi<ThreadAppletStates>(this.source(), (session) => session.applets, this.outbox, {}, (name) => name === 'appletState'))
  }

  private source() {
    return {
      latest: () => this.latestSession(),
      whenOpen: () => this.whenOpen(),
      openNow: () => (this.current.link === 'open' && !this.disposed ? this.current.session : undefined),
    }
  }

  private speechApi?: ComputerSpeech

  /**
   * The computer's dictation and read aloud, the same object across reconnects. Its options wait for the link like other
   * reads; read aloud and every action act only on a link open now. The calls of a recording wait a moment, and the
   * recording makes them again until they get through (`RecordingSender`), so the store keeps reconnecting meanwhile.
   */
  speech(): ComputerSpeech | undefined {
    const latest = this.latestSession()?.speech
    if (!latest?.rpc) return latest
    return (this.speechApi ??= new LeafComputerSpeech(async (method, params, options) => {
      const recording = method === 'speech.listen' || method === 'speech.upload'
      const keep = recording ? this.subscribe(() => undefined) : undefined
      const giveUp = new AbortController()
      /** The call went out to the computer: what became of it is not known from a removal after that. */
      let dispatched = false
      const timer = recording ? setTimeout(() => giveUp.abort(), RECORDING_LINK_WAIT_MS) : undefined
      try {
        const now = this.current.link === 'open' && !this.disposed ? this.current.session : undefined
        const session = now ?? (recording || SPEECH_READS.has(method) ? await this.whenOpen(!recording, giveUp.signal) : undefined)
        clearTimeout(timer)
        if (!session?.speech?.rpc) throw this.current.link === 'removed' && recording ? removedFromComputer() : new LinkDownError(NOT_CONNECTED)
        // Last, once the link is there: a recording asks whose the phone is now (it may have changed while it waited).
        const { beforeSend, ...rest } = options ?? {}
        beforeSend?.()
        dispatched = true
        return await session.speech.rpc(method, params, rest)
      } catch (error) {
        // A recording on a computer that removed this phone before the call went has no access there, not a link that
        // dropped. A call that already went keeps its own failure: its sound may be there, and the sender counts it so.
        if (recording && !dispatched && this.current.link === 'removed' && (isLinkDown(error) || (error instanceof NetError && error.code === 'cancelled'))) throw removedFromComputer()
        throw error
      } finally {
        clearTimeout(timer)
        keep?.()
      }
    }, () => (this.current.link === 'open' && !this.disposed ? this.current.session : undefined), () => this.holder()))
  }

  /**
   * Whose the phone is on this computer, and every change seen to it: also each time this computer removed the phone,
   * so a removal and a new grant as the same person still counts as a change to a recording that began before.
   */
  holder(): Access | undefined {
    const access = this.options.access?.() ?? this.current.access
    return access && { ...access, generation: (access.generation ?? 0) + this.grant }
  }

  private botsView?: ComputerBots
  private browsersApi?: BotBrowsers

  /**
   * A computer's bots' browsers across reconnects: reads wait for the link (`BOT_BROWSER_READS`), hold and input act
   * only on a link open now, and each live view opens its stream on the session open at that time, so a view that
   * lost its stream opens it again on the next session, quietly, as a thread's does.
   */
  private botBrowsers(): BotBrowsers {
    if (this.browsersApi) return this.browsersApi
    const source = this.source()
    const calls = liveApi<BotBrowsers>(source, (session) => session.bots?.browsers, this.outbox, {}, (name) => BOT_BROWSER_READS.has(name))
    this.browsersApi = {
      offered: () => calls.offered(),
      browser: (botId) => calls.browser(botId),
      browserControl: () => calls.browserControl(),
      browserFocusChecks: () => calls.browserFocusChecks(),
      holdBrowser: (botId, viewId, request) => calls.holdBrowser(botId, viewId, request),
      sendBrowser: (botId, viewId, holdId, inputs) => calls.sendBrowser(botId, viewId, holdId, inputs),
      // Older sessions have no tab operations: the tabs are only listed.
      browserTabs: () => (calls.browserTabs ? calls.browserTabs() : Promise.resolve(false)),
      browserResume: () => (calls.browserResume ? calls.browserResume() : Promise.resolve(false)),
      // An action: only on a link open now, never queued, retried or replayed.
      resumeBrowser: (botId, viewId, holdId, requestId) => calls.resumeBrowser!(botId, viewId, holdId, requestId),
      // An action: only on a link open now, never queued or replayed.
      tabBrowser: (botId, viewId, request) => calls.tabBrowser!(botId, viewId, request),
      watchBrowser: (botId, need, listener) => {
        // A session whose bots' browsers open no view streams of their own (no engine link) watches as it can.
        const latest = this.latestSession()?.bots?.browsers
        if (latest && !latest.openView) return latest.watchBrowser(botId, need, listener)
        return new ThreadBrowserWatch(botId, need, listener, (id, watchId, handlers) => {
          const session = source.openNow()
          if (!session) throw new NetError('peer_offline')
          const open = session.bots?.browsers?.openView
          if (!open) throw new NetError('not_supported')
          return open(id, watchId, handlers)
        })
      },
    }
    return this.browsersApi
  }

  private downError(): LinkDownError {
    const view = this.current
    if (view.link === 'removed') return new LinkDownError('This computer removed this phone.')
    return new LinkDownError(view.error ?? 'The computer is not connected.')
  }

  /** The link is down only because the computer can't be reached now: it comes back by itself. */
  private outOfReach(): boolean {
    return this.current.unreachable === true && this.current.link !== 'removed'
  }

  /** Something the person sent still waits for the link, so it goes on reconnecting with no screen that follows it. */
  private sendsWait(): boolean {
    return !!this.answers.pending() || !!this.secrets.pending() || this.commits.busy() || this.outbox.items().some((item) => item.state !== 'failed')
  }

  /** Settles calls waiting for the link with how it is now. */
  private settleWaiters(): void {
    if (!this.waiters.length) return
    const view = this.current
    const open = view.link === 'open' && view.session && !this.disposed
    if (!open && !this.disposed && !['closed', 'error', 'removed'].includes(view.link)) return
    const waiting = this.waiters
    this.waiters = !open && !this.disposed && this.outOfReach() ? waiting.filter((waiter) => waiter.patient) : []
    for (const waiter of waiting) {
      if (this.waiters.includes(waiter)) continue
      if (open) waiter.resolve(view.session!)
      else waiter.reject(this.downError())
    }
  }

  private attach(session: ComputerSession): void {
    this.detach()
    if (session.state() === 'closed') {
      this.closed(session.endReason() ?? 'ended', session.endMessage?.(), session.endCode?.())
      return
    }
    const stopState = session.onStateChange((state) => {
      if (state === 'closed' && this.attached?.session === session) this.closed(session.endReason() ?? 'ended', session.endMessage?.(), session.endCode?.())
    })
    const stopAccess = session.onThreadAccessEnd?.((threadId) => {
      if (this.attached?.session === session) this.withdrawThread(threadId)
    })
    this.attached = { session, stop: () => { stopState(); stopAccess?.() } }
    this.lastSession = session
    // The waits and the quiet window start over only once the link has proven it stays up: one that
    // drops right after opening (a relay or computer closing it again) would otherwise loop every second.
    this.stableTimer = setTimeout(() => {
      this.stableTimer = undefined
      this.attempts = 0
      this.quietUntil = undefined
      this.quietRenewed = false
      this.notBefore = 0
    }, this.options.stableOpenMs ?? STABLE_OPEN_MS)
    this.set({ link: 'open', session, access: session.access, error: undefined, unreachable: undefined })
    // Before the last session lets go of them: the lists' view goes on over this one.
    const before = this.stopLists
    this.stopLists = session.watchLists(this.listsHandlers)
    before?.()
  }

  /** Follows the lists over whichever session there is, also while the link is down: they stay as they are then. */
  private readonly listsHandlers: ListsHandlers = {
    lists: (lists) => {
      if (lists === this.confirmed) return
      this.confirmed = lists
      this.set({ lists: this.withOlder(lists) })
      this.save()
    },
    state: (state, error) => {
      const gone = state === 'refused' && accessEnded(error)
      if (gone) this.forgetLists()
      this.set({
        listsState: state,
        listsError: gone ? error?.message : state === 'refused' ? 'update Mousse on it.' : viewFailed(error) ? 'it could not read them.' : undefined,
        ...(gone ? { lists: undefined } : {}),
      })
      // Only over lists the computer gave just now, which say what became of the threads meanwhile.
      if (state === 'live') void this.threadChanges.flush()
    },
  }
  private stopLists?: () => void

  /** Reads the archived threads the live lists leave out (archived long ago), for the Archived section and a search. */
  async loadArchived(): Promise<void> {
    const older = await this.latestSession()?.archivedThreads()
    const lists = this.current.lists
    if (!older || !lists) return
    const before = new Set(this.older.map((thread) => thread.id))
    this.older = older
    this.set({ lists: this.withOlder({ ...lists, threads: lists.threads.filter((thread) => !before.has(thread.id)) }) })
  }

  private withOlder(lists: ComputerLists): ComputerLists {
    if (!this.older.length) return lists
    const listed = new Set(lists.threads.map((thread) => thread.id))
    this.older = this.older.filter((thread) => !listed.has(thread.id))
    return { ...lists, threads: [...lists.threads, ...this.older] }
  }

  private unfollowLists(): void {
    this.stopLists?.()
    this.stopLists = undefined
  }

  /** Nothing of the computer's lists stays on the phone, nor is a waiting save written after this. */
  private forgetLists(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    dirtyStores.delete(this)
    this.confirmed = undefined
    this.older = []
    this.threadChanges.clear()
    this.options.cache.remove(this.options.accountId, this.options.nodeId)
  }

  private detach(): void {
    clearTimeout(this.stableTimer)
    this.stableTimer = undefined
    const attached = this.attached
    this.attached = undefined
    attached?.stop()
  }

  /** `message` says why the link dropped, when the session knows; `code` is the error code it closed with. */
  private closed(reason: SessionEndReason, message?: string, code?: string): void {
    const wasOpen = this.current.link === 'open'
    this.detach()
    if (reason === 'removed' || isComputerAccessLoss(code)) return this.endAccess()
    if (this.supervised && reason !== 'lost') {
      this.set({ link: 'closed', session: undefined, error: message, unreachable: undefined })
      return
    }
    this.triedGeneration = undefined
    // A link that was up and only lost its path reconnects without a banner: the lists stay on
    // screen and the computer reads "Connectingâ€¦" until it is back.
    // A link that keeps dropping right after it opens stays inside the window its first drop started,
    // so a flapping link is reported once that window is over instead of reconnecting quietly forever.
    // A link lost while it was still opening stays inside the window already running, if any.
    if (reason === 'lost') {
      if (wasOpen) this.quietUntil ??= Date.now() + (this.options.quietReconnectMs ?? QUIET_RECONNECT_MS)
      if (this.quietRetry({ session: undefined, unreachable: true })) return
    }
    // The window, now over, is kept until a link stays up or the user retries: a link that keeps
    // flapping stays reported instead of starting a fresh quiet window on its next short open.
    const hold = this.holdForQuota(code)
    this.set({ link: 'closed', session: undefined, error: message, unreachable: reason === 'lost' ? true : undefined })
    // A drop may heal at once: it stays on screen only when a try fails after it.
    if (reason === 'lost') this.held = undefined
    this.scheduleRetry(hold)
  }

  /** `handedOver`: the owner gave the phone to somebody else, or took it back; nothing of the last person's comes back. */
  endAccess({ handedOver = false }: { handedOver?: boolean } = {}): void {
    if (this.disposed || this.current.link === 'removed') return
    this.grant += 1
    if (handedOver) this.handovers += 1
    this.abortThreadSends()
    this.opening += 1
    this.inFlight = false
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.detach()
    this.options.drop()
    this.unfollowLists()
    this.forgetLists()
    this.lastSession = undefined
    this.clearOutbox('This computer removed this phone.', undefined, handedOver)
    this.answers.cancelAll()
    this.secrets.cancelAll()
    this.commits.dropAll()
    this.set({ link: 'removed', session: undefined, lists: undefined, listsState: 'loading', listsError: undefined, unreachable: undefined, grant: this.grant })
  }

  /**
   * Records the wait after a refusal for the account's budget before any listener hears of the failure,
   * so a screen or app resume that reacts to it cannot dial early. Returns the wait, or 0.
   */
  private holdForQuota(code: unknown): number {
    if (code !== 'quota_exceeded') return 0
    this.notBefore = Math.max(this.notBefore, Date.now() + QUOTA_RETRY_MS)
    return QUOTA_RETRY_MS
  }

  /**
   * Schedules the next attempt and keeps the link "connecting" without an error, while the quiet
   * window lasts and that attempt starts inside it. Returns false when the failure must show.
   */
  private quietRetry(change: Partial<ComputerView> = {}): boolean {
    const delay = this.nextDelay()
    const left = this.quietUntil === undefined ? 0 : this.quietUntil - Date.now()
    if (delay === undefined || left <= 0) return false
    this.set({ ...change, link: 'connecting', error: undefined })
    // The last quiet attempt goes when the window ends, so the failure shows only after the whole window.
    this.scheduleRetry(0, left)
    return true
  }

  private nextDelay(): number | undefined {
    const delays = this.options.reconnectDelaysMs ?? RECONNECT_DELAYS_MS
    // A screen that follows the link, or something still being sent (its background tries wait for these reconnects).
    if (this.disposed || (!this.listeners.size && !this.sendsWait()) || !delays.length) return undefined
    return delays[Math.min(this.attempts, delays.length - 1)]
  }

  private scheduleRetry(atLeastMs = 0, atMostMs = Infinity): void {
    const next = this.nextDelay()
    if (next === undefined) return
    const delay = Math.max(Math.min(next, atMostMs), atLeastMs)
    this.attempts++
    clearTimeout(this.retryTimer)
    // Kept only for something still being sent (no screen follows the link): gone by then, the dial is not made.
    const forSends = !this.listeners.size
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      if (forSends && !this.listeners.size && !this.sendsWait()) return
      this.connect()
    }, delay)
  }

  private save(): void {
    clearTimeout(this.saveTimer)
    dirtyStores.add(this)
    watchAppHidden()
    const delay = Math.max(SAVE_DELAY_MS, this.lastSaveAt + SAVE_EVERY_MS - Date.now())
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.writeNow()
    }, delay)
  }

  private writeNow(): void {
    dirtyStores.delete(this)
    // What the computer sent, never a change shown before it confirmed it (which it may refuse).
    if (!this.confirmed) return
    this.lastSaveAt = Date.now()
    this.options.cache.write(this.options.accountId, this.options.nodeId, withoutLiveStatus(this.confirmed))
  }

  /** Writes a waiting save now; the app is going to the background and may be stopped there. */
  flushSave(): void {
    if (this.saveTimer === undefined) return
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    this.writeNow()
  }

  private set(patch: Partial<ComputerView>): void {
    const next = { ...this.current, ...patch }
    // Debounced: `reconnecting` shows only once a link that was open stays down past the hint's wait.
    if (next.link === 'connecting' && this.lastSession) {
      if (this.hintTimer === undefined && !next.reconnecting) {
        this.hintTimer = setTimeout(() => {
          this.hintTimer = undefined
          if (this.current.link === 'connecting') this.set({ reconnecting: true })
        }, this.options.reconnectingHintMs ?? RECONNECTING_HINT_MS)
      }
    } else {
      clearTimeout(this.hintTimer)
      this.hintTimer = undefined
      next.reconnecting = undefined
    }
    for (const key of Object.keys(next) as Array<keyof ComputerView>) if (next[key] === undefined) delete next[key]
    if (!sameView(this.current, next)) this.current = next
    const { link, error } = next
    if (link === 'open' || link === 'removed') this.held = undefined
    if ((link === 'closed' || link === 'error') && Date.now() >= this.holdFrom) this.held = { link, ...(error ? { error } : {}) }
    const { reconnecting: _hint, ...dialling } = this.current
    const linked = link === 'connecting' && this.held ? { ...dialling, ...this.held } : this.current
    const lists = this.current.lists && this.threadChanges.over(this.current.lists)
    const shown = lists === linked.lists ? linked : { ...linked, lists }
    if (!sameView(this.shown, shown)) {
      this.shown = shown
      for (const listener of [...this.listeners, ...this.watchers]) listener()
    }
    this.settleWaiters()
  }
}

function sameView(a: ComputerView, b: ComputerView): boolean {
  return (Object.keys({ ...a, ...b }) as Array<keyof ComputerView>).every((key) => a[key] === b[key])
}

/**
 * The lists as the phone keeps them: without each bot's live status words. They say what a running turn does now, mean
 * nothing once it ends, and are the bot's own words, so they are shown while live and never written to storage.
 */
export function withoutLiveStatus(lists: ComputerLists): ComputerLists {
  if (!lists.bots.some((bot) => bot.status !== undefined)) return lists
  return { ...lists, bots: lists.bots.map(({ status: _status, ...bot }) => bot) }
}
