// The account-free connection: paired computers come from the mousse-net engine (via the
// MousseNetPlugin control plane), and each opened computer rides a SessionLink over the connection
// the engine names for it.
import { ProvedCandidates } from './provedCandidates'
import { forgetShareComputer } from '../ui/share/shareShortcuts'
import { composersOfComputer, savedInComposers } from '../ui/lib/composerPrefs'
import { keepsDraftAttachments } from '../ui/lib/draftAttachments'
import type {
  AccountDevice,
  BytePathEndpoint,
  EngineComputerStatus,
  EngineConnection,
  EngineConnectionInfo,
  EnginePerfSpan,
  EngineReach,
  MousseNetListenerHandle,
  MousseNetPluginInterface,
  ParsedPairingInput,
  PairingUpdateEvent,
  PeerConnectionState,
  PeerSnapshot,
  RouteEdit,
  AddRouteKind,
} from '../net/engine/contract'
import { Capacitor } from '@capacitor/core'
import { RoutedSessionLink } from '../net/engine/routedSession'
import { EngineClient, type HelloAnswer } from '../net/engine/client'
import { LoopbackPipeClient } from '../net/engine/pipe'
import { publishPeerStates } from '../net/engine/peerState'
import { appComputerIdentity, appComputerPins, phoneProofPort, withoutPairing } from './computerProofPort'
import { LiveViews } from './liveViews'
import type { Access } from '../net/accessByPerson'
import { plusErrorCode, pluginPlusApi, type PlusApi } from '../plus/plusApi'
import {
  accountComputerName,
  loadAccountComputers,
  loadAccountUrl,
  loadStoppedAccountComputers,
  saveAccountComputers,
  saveAccountUrl,
  saveStoppedAccountComputers,
  type AccountComputer,
  type AccountComputerStorage,
  type AccountComputersApi,
} from './accountComputers'
import type { SessionLink } from '../net/session'
import { UntoldComputers, type UntoldComputersStorage } from './untoldComputers'
import { clearForgottenIsMe, keepForgottenIsMe, readBootCache, readForgottenIsMe, updateBootCache, type BootStorage } from './bootCache'
import { RealComputerSession } from './computerSession'
import { botChatCache, type CachedBotChat } from './botChatCache'
import { indexedDbThreadCacheBackend, ThreadCache, type CachedThread } from './threadCache'
import { ThreadProjection } from './threadProjection'
import type {
  ChatItem,
  Computer,
  ComputerSession,
  MousseConnection,
} from './types'
import { isComputerAccessLoss, isUnreachable, unreachable, type AccessListener } from './types'
import { NetError } from '../net/errors'

/** An account computer's own name, or what it is (`Linux computer`) while the account has none. */
export function accountComputerLabel(device: AccountDevice): string {
  return (device.nameSource === 'label' ? device.declaredName?.trim() : undefined) || accountComputerName(device)
}

const accessRefused = (reason: unknown) => reason === 'access_denied' || reason === 'awaiting_approval'

export interface EngineConnectionDeps {
  plugin: MousseNetPluginInterface
  /** Opens a session on the connection the engine names; the app's hello by default. */
  openSessionLink?: (connection: EngineConnection) => Promise<SessionLink>
  deviceName?: string
  bootStorage?: BootStorage
  now?: () => number
  /** Saved thread contents; `null` keeps none. Defaults to the webview's IndexedDB. */
  threadCache?: ThreadCache | null
  botChatCache?: ThreadCache<CachedBotChat> | null
  /** Told when a computer is forgotten here, after the engine forgot it (its computer id pin goes too). */
  forgotten?: (identity: string) => void | Promise<void>
  /** Where the computers still to be told that they were forgotten are kept. Without it, none is told later. */
  untoldStorage?: UntoldComputersStorage
  /** Where the connected account computers are kept; the webview's localStorage by default. */
  accountStorage?: AccountComputerStorage
}

/** An account computer added again at start that the engine refuses for good: the phone is signed out. */
/** How long after forgetting the account computers the engine's list is read again (for ones paired too). */
export const RELIST_AFTER_FORGET_MS = 1000

/** How soon a connected computer that didn't say it heard that it was forgotten is told again. */
export const TELL_AGAIN_MS = 10_000

const SIGNED_OUT_CODES = new Set(['not_linked', 'plus_off'])

/** Saved threads live under one account key. */
export const ENGINE_CACHE_ACCOUNT = 'engine'

/** A JS-side timing span, kept beside the engine's own spans for the diagnostics screen. */
export interface JsPerfSpan {
  name: string
  subject: string
  startedAtMs: number
  durationMs?: number
  error?: string
}

const MAX_JS_SPANS = 50


/**
 * Whether anything of a computer's message boxes is saved on the phone: a draft, its flags, held words or attachments.
 * Undefined when the attachments can't be read now.
 */
async function keepsComposers(identity: string): Promise<boolean | undefined> {
  const matches = composersOfComputer(identity)
  return savedInComposers(matches) || keepsDraftAttachments(matches)
}

export class EngineMousseConnection implements MousseConnection {
  private readonly plugin: MousseNetPluginInterface
  private readonly openLink: (connection: EngineConnection) => Promise<SessionLink>
  /** Each computer's live views: they outlive a session, and go on over the next one. */
  private readonly views = new Map<string, LiveViews>()
  /** This phone's name, as pairing and each hello give it to a computer: the engine's name for it (`Pixel 8`) once started. */
  private deviceName?: string
  private readonly storage?: BootStorage
  private readonly forgotten?: (identity: string) => void | Promise<void>
  private readonly now: () => number
  private computers = new Map<string, EngineComputerStatus>()
  private revision = -1
  private readonly computerListeners = new Set<() => void>()
  private readonly peerListeners = new Set<() => void>()
  private readonly pairingListeners = new Set<(event: PairingUpdateEvent) => void>()
  private readonly accessListeners = new Set<AccessListener>()
  private readonly sharedListeners = new Set<(nodeId: string, threadIds: ReadonlySet<string>) => void>()
  private readonly accessEnded = new Set<string>()
  /** What each computer's owner gave this phone, as last heard. */
  private readonly access = new Map<string, Access>()
  /** What each computer runs, as the account's device list last said (`Computer.platform`). */
  private readonly platforms = new Map<string, string>()
  /** The newest read of them; an older one that answers later is dropped (`readPlatforms`). */
  private platformsRead = 0
  private readonly pairedListeners = new Set<(nodeId: string) => void>()
  /** Computers paired again whose new pairing is not told yet: the engine does not list them yet. */
  private readonly newlyPaired = new Set<string>()
  private readonly sessions = new Map<string, { generation: string; opening: Promise<ComputerSession>; leaf?: SessionLink }>()
  /** Each computer's dropped session until it has closed: the next open waits for it (`dropSession`). */
  private readonly leaving = new Map<string, Promise<void>>()
  /** Forgotten here, and still to be told: the engine lists them, the app doesn't. */
  private readonly untold: UntoldComputers
  /** The ones being told now. */
  private readonly telling = new Set<string>()
  /** Pairings under way: a computer paired again meanwhile must not be told that it was forgotten. */
  private startingPairings = 0
  private readonly pairings = new Set<string>()
  /** Ended before `startPairing` answered with their id. */
  private readonly endedPairings = new Set<string>()
  /** The engine's last states, with the computers still to be told. */
  private snapshot?: PeerSnapshot
  private control?: LoopbackPipeClient
  /** Settles once `control` brought the engine's first list, or closed without it. */
  private listed?: Promise<void>
  private controlEndpoint?: BytePathEndpoint
  private peerStates?: Map<string, PeerConnectionState>
  private readonly candidates = new Set<string>()
  /** Candidates the app's hello proved: the session on that generation takes the client instead of a second hello. */
  private readonly proved = new ProvedCandidates<EngineClient, Awaited<ReturnType<EngineClient['hello']>>>()
  private readonly jsSpans: JsPerfSpan[] = []
  private readonly threads?: ThreadCache
  private readonly botChats?: ThreadCache<CachedBotChat>
  private handles: MousseNetListenerHandle[] = []
  private started?: Promise<void>
  /** Mousse Plus sign-in and status, through the same plugin (src/ui/hooks/plus.tsx). */
  readonly plus: PlusApi
  /** The Plus account's computers, reached with no pairing (accountComputers.ts). */
  readonly accounts: AccountComputersApi
  private readonly accountStorage?: AccountComputerStorage
  /** The account computers connected here, added to the engine again after each start. */
  private accountComputers: AccountComputer[]
  private readonly legacyStopped: Set<string>
  private readonly accountListeners = new Set<() => void>()
  /**
   * Goes up when the account's computers are dropped (a sign-out, another Plus URL): a connect that started before
   * belongs to the old account and saves nothing.
   */
  private accountEpoch = 0
  /** Times what was kept of forgotten computers went with the account (`forgetForgottenIsMe`). */
  private forgottenResets = 0
  /** Times a forget kept whose the phone was: a start's pruning leaves what was kept since it looked (`keepWhoseItWas`). */
  private forgottenKept = 0
  /** Account calls still running, per identity (`inOrder`). */
  private readonly accountQueue = new Map<string, Promise<void>>()

  constructor(deps: EngineConnectionDeps) {
    this.plugin = deps.plugin
    this.plus = pluginPlusApi(deps.plugin)
    this.openLink = deps.openSessionLink ?? ((connection) => this.sayHello(connection))
    this.deviceName = deps.deviceName
    this.storage = deps.bootStorage
    this.forgotten = deps.forgotten
    this.untold = new UntoldComputers(deps.untoldStorage)
    this.now = deps.now ?? (() => Date.now())
    this.threads = deps.threadCache === null ? undefined : deps.threadCache ?? new ThreadCache(indexedDbThreadCacheBackend())
    this.botChats = deps.botChatCache === null ? undefined : deps.botChatCache ?? botChatCache()
    this.accountStorage = deps.accountStorage
    this.legacyStopped = new Set([...loadStoppedAccountComputers(this.accountStorage)].map((id) => id.toLowerCase()))
    const unique = new Map<string, AccountComputer>()
    for (const computer of loadAccountComputers(this.accountStorage)) {
      const identity = computer.identity.toLowerCase()
      if (!this.legacyStopped.has(identity)) unique.set(identity, { ...computer, identity })
    }
    this.accountComputers = [...unique.values()]
    this.accounts = this.accountApi()
    // Paint from the boot cache until the engine answers.
    for (const c of readBootCache(this.storage).computers) {
      this.computers.set(c.nodeId, { identity: c.nodeId, name: c.name, kind: 'offline' })
      if (c.access) this.access.set(c.nodeId, c.access)
      if (c.platform) this.platforms.set(c.nodeId, c.platform)
    }
    // In the background: it only tidies, and never holds up connecting.
    void this.pruneForgottenIsMe()
  }

  /** Starts the engine and follows its computer list. Safe to call more than once. */
  start(): Promise<void> {
    this.started ??= this.span('engine.start', '', async () => {
      // Before the engine lists anything: those are not shown.
      await this.untold.load()
      const started = await this.plugin.start()
      this.controlEndpoint = started.bytePath
      this.deviceName ??= started.deviceName?.trim() || undefined
      this.ensurePeerControl()
      this.handles.push(await this.plugin.addListener('computersChanged', (event) => {
        this.ensurePeerControl()
        this.applyComputers(event.revision, event.computers)
      }))
      this.handles.push(await this.plugin.addListener('pairingUpdate', (event) => {
        // A new pairing of a computer this phone knew (one that removed it, say) is a new grant: a session opened
        // under the old one is refused or stale, so the next open starts fresh.
        if (event.phase === 'paired' && event.identity) {
          this.endAccess(event.identity)
          this.newlyPaired.add(event.identity)
          this.showAgain(event.identity)
        }
        for (const listener of this.pairingListeners) listener(event)
        this.announcePaired()
        if (event.phase === 'paired' || event.phase === 'failed' || event.phase === 'cancelled') this.pairingOver(event.attemptId)
      }))
      // A build without account trust has nothing to tell.
      await Promise.resolve()
        .then(() => this.plugin.addListener('accountChanged', () => {
          this.announceAccounts()
          void this.readPlatforms()
        }))
        .then((handle) => { if (handle) this.handles.push(handle) }, () => undefined)
      // Signed out: the engine stops reaching the account's computers, and they are forgotten here too.
      await Promise.resolve()
        .then(() => this.plugin.addListener('plusChanged', (event) => {
          if (event.kind === 'link' && event.state === 'unlinked') {
            this.forgetForgottenIsMe()
            this.forgetAccountComputers()
          }
          // Another Plus URL is another account: its computers are not these.
          else if (event.kind === 'status') void this.checkAccountUrl()
        }))
        .then((handle) => { if (handle) this.handles.push(handle) }, () => undefined)
      // Before the list is read: the engine lists account computers only once they are added again.
      await this.readdAccountComputers()
      const listed = await this.plugin.listComputers()
      this.applyComputers(listed.revision, listed.computers, true)
      void this.readPlatforms()
    })
    return this.started
  }

  async stop(): Promise<void> {
    const handles = this.handles
    this.handles = []
    this.platformsRead++
    await Promise.all(handles.map((h) => h.remove()))
    this.controlEndpoint = undefined
    this.control?.close()
    this.control = undefined
    this.snapshot = undefined
    if (this.peerStates) {
      this.peerStates = undefined
      publishPeerStates(undefined)
      for (const listener of this.peerListeners) listener()
    }
    this.candidates.clear()
    for (const { opening } of this.sessions.values()) void opening.then((s) => s.close(), () => undefined)
    this.sessions.clear()
    this.started = undefined
    await this.plugin.stop()
  }

  private ensurePeerControl(): void {
    if (!this.controlEndpoint || this.control) return
    const pipe = new LoopbackPipeClient(this.controlEndpoint, { supervise: true })
    this.control = pipe
    const lost = () => {
      if (this.control !== pipe) return
      this.control = undefined
      this.snapshot = undefined
      this.candidates.clear()
      // Their clients closed with the pipe.
      this.proved.retain(new Set())
      if (this.peerStates) {
        this.peerStates = undefined
        publishPeerStates(undefined)
        for (const listener of this.peerListeners) listener()
        this.ensurePeerControl()
      }
    }
    pipe.onClose(lost)
    pipe.onPeerSnapshot((snapshot) => this.applyPeerStates(pipe, snapshot))
    this.listed = pipe.connect()
    void this.listed.catch(() => { pipe.close(); lost() })
  }

  private applyPeerStates(pipe: LoopbackPipeClient, snapshot: PeerSnapshot): void {
    if (this.control !== pipe) return
    this.snapshot = snapshot
    const previous = this.peerStates
    const first = !previous
    const peers = new Map(snapshot.computers.filter((state) => !this.untold.has(state.identity)).map((state) => [state.identity, state]))
    this.peerStates = peers
    for (const [identity, state] of peers) {
      if (state.state === 'removed' || accessRefused(state.reason)) this.endAccess(identity)
      else if (state.state === 'connected' && previous?.get(identity)?.state !== 'connected') this.accessAvailable(identity)
    }
    this.tellViews((identity) => peers.get(identity)?.state)
    for (const [identity, session] of this.sessions) {
      const current = peers.get(identity)
      if (current?.generation !== session.generation) {
        this.dropSession(identity)
      }
    }
    publishPeerStates(peers, { retry: (identity) => pipe.retryPeer(identity), open: (identity) => this.openComputer(identity) })
    const offers = new Set<string>()
    for (const [identity, state] of peers) {
      for (const generation of [state.candidate, state.companion]) {
        if (!generation) continue
        offers.add(generation)
        if (this.candidates.has(generation)) continue
        this.candidates.add(generation)
        void this.proveCandidate(pipe, identity, generation, generation === state.candidate)
      }
    }
    for (const generation of this.candidates) {
      if (!offers.has(generation)) this.candidates.delete(generation)
    }
    // A proved candidate that became the live connection stays for its session to take; one native dropped closes.
    this.proved.retain(new Set([...offers, ...[...peers.values()].map((state) => state.generation).filter((g): g is string => !!g)]))
    for (const listener of this.peerListeners) listener()
    if (first) this.announceAccounts()
    this.tellUntold()
  }

  private proofFor(identity: string) {
    const port = phoneProofPort({ plugin: this.plugin, ...appComputerIdentity(this.plugin), log: (line) => console.info(`[mousse] ${line}`) })
    return this.isAccountComputer(identity) ? withoutPairing(port) : port
  }

  private async proveCandidate(pipe: LoopbackPipeClient, identity: string, generation: string, keep: boolean): Promise<void> {
    const client = new EngineClient(pipe.candidate(identity, generation))
    try {
      const about = { version: __APP_VERSION__, platform: Capacitor.getPlatform() }
      const hello = await client.hello(this.deviceName ?? 'Phone', 4_000, about, this.proofFor(identity))
      // The authenticated hello is the proof: the session on this generation reuses it.
      if (keep) {
        this.proved.keep(generation, client, hello)
        return
      }
    } catch {
      // Native probation expires and discards this candidate.
    }
    client.close()
  }

  private async openPeer(identity: string, generation: string, pipe: LoopbackPipeClient): Promise<SessionLink> {
    const proved = this.proved.take(generation)
    if (proved) {
      const { client, hello } = proved
      this.heard(identity, hello)
      return new RoutedSessionLink(client, hello)
    }
    return this.openLink(pipe.connectionAt(identity, generation))
  }

  /** Keeps the computer id a plain hello said, for the references that name that computer. */
  private heard(identity: string, hello: HelloAnswer): void {
    if (hello.saidComputer) void appComputerPins().say(identity, hello.saidComputer)
  }

  private async sayHello(connection: EngineConnection): Promise<SessionLink> {
    const client = new EngineClient(connection)
    try {
      const about = { version: __APP_VERSION__, platform: Capacitor.getPlatform() }
      const hello = await client.hello(this.deviceName ?? 'Phone', undefined, about, this.proofFor(connection.peer))
      this.heard(connection.peer, hello)
      return new RoutedSessionLink(client, hello)
    } catch (error) {
      client.close()
      throw error
    }
  }

  peerSnapshot = (): ReadonlyMap<string, PeerConnectionState> | undefined => this.peerStates

  onPeerStatesChange = (listener: () => void): (() => void) => {
    this.peerListeners.add(listener)
    return () => this.peerListeners.delete(listener)
  }

  async editRoute(identity: string, id: string, edit: RouteEdit): Promise<void> {
    if (!this.control) throw new NetError('route_unreachable', 'The local engine is unavailable.')
    await this.control.editRoute(identity, id, edit)
  }

  async addRoute(identity: string, kind: AddRouteKind, address: string): Promise<void> {
    if (!this.control) throw new NetError('route_unreachable', 'The local engine is unavailable.')
    await this.control.addRoute(identity, kind, address)
  }

  private applyComputers(revision: number, computers: EngineComputerStatus[], force = false) {
    if (!force && revision <= this.revision) return
    this.revision = Math.max(this.revision, revision)
    const previous = this.computers
    computers = computers.filter((c) => !this.untold.has(c.identity))
    this.computers = new Map(computers.filter((c) => c.kind !== 'removed').map((c) => [c.identity, c]))
    for (const identity of previous.keys()) if (!this.computers.has(identity)) this.endAccess(identity)
    for (const c of computers) {
      if (c.kind === 'removed' || accessRefused(c.reason)) this.endAccess(c.identity)
      else if (!this.peerStates && c.kind === 'connected' && previous.get(c.identity)?.kind !== 'connected') this.accessAvailable(c.identity)
    }
    if (!this.peerStates) this.tellViews((identity) => this.computers.get(identity)?.kind)
    // The engine's own list is the truth: a computer no longer paired keeps nothing on the phone.
    if (force) {
      const kept = new Set([...this.computers.keys(), ...this.accountComputers.map((c) => c.identity)])
      void this.threads?.retainComputers(ENGINE_CACHE_ACCOUNT, kept)
      void this.botChats?.retainComputers(ENGINE_CACHE_ACCOUNT, kept)
    }
    updateBootCache((cache) => {
      const threads: typeof cache.threads = {}
      for (const id of this.computers.keys()) if (cache.threads[id]) threads[id] = cache.threads[id]
      return { ...cache, computers: [...this.computers.values()].map((c) => ({ nodeId: c.identity, name: c.name, online: c.kind === 'connected', access: this.access.get(c.identity), platform: this.platforms.get(c.identity) })), threads }
    }, this.storage)
    for (const listener of this.computerListeners) listener()
    this.announceAccounts()
    this.announcePaired()
  }

  // --- Account computers ---

  /**
   * Reads what the account's computers run. One the list no longer names keeps what it said: a computer that is paired
   * too stays after a sign-out, and still runs the same.
   */
  private async readPlatforms(): Promise<void> {
    const read = ++this.platformsRead
    let devices: AccountDevice[]
    try {
      devices = (await this.plugin.accountDevices?.())?.devices ?? []
    } catch {
      // Signed out, or a build without account trust: there is nothing to read.
      return
    }
    if (read !== this.platformsRead) return
    let listed = false
    for (const { identity, platform = '' } of devices) {
      if ((this.platforms.get(identity) ?? '') === platform) continue
      if (platform) this.platforms.set(identity, platform)
      else this.platforms.delete(identity)
      listed ||= this.computers.has(identity)
    }
    if (!listed) return
    updateBootCache((cache) => ({ ...cache, computers: cache.computers.map((c) => ({ ...c, platform: this.platforms.get(c.nodeId) })) }), this.storage)
    for (const listener of this.computerListeners) listener()
  }

  private announceAccounts(): void {
    for (const listener of [...this.accountListeners]) listener()
  }

  private saveAccounts(next: AccountComputer[]): void {
    this.accountComputers = next
    saveAccountComputers(next, this.accountStorage)
  }

  /** The open Plus URL, or undefined when it can't be read now. */
  private async plusUrlNow(): Promise<string | undefined> {
    try {
      return (await this.plus.status()).url ?? ''
    } catch {
      return undefined
    }
  }

  /** Forgets the saved account computers when they were connected through another Plus URL than the open one. */
  private async checkAccountUrl(): Promise<void> {
    if (!this.accountComputers.length) return
    const url = await this.plusUrlNow()
    if (url === undefined) return
    const saved = loadAccountUrl(this.accountStorage)
    if (saved === undefined) saveAccountUrl(url, this.accountStorage)
    else if (url !== saved) this.forgetAccountComputers()
  }

  /**
   * Runs account calls for `identity` one after another, in the order they were made: a Cancel during a Connect
   * lands after it, so the computer stays forgotten.
   */
  private inOrder<T>(identity: string, work: () => Promise<T>): Promise<T> {
    const previous = this.accountQueue.get(identity) ?? Promise.resolve()
    const next = previous.then(work, work)
    const settled = next.then(() => undefined, () => undefined)
    this.accountQueue.set(identity, settled)
    void settled.then(() => { if (this.accountQueue.get(identity) === settled) this.accountQueue.delete(identity) })
    return next
  }

  private forgetAccountComputers(): void {
    this.accountEpoch++
    const gone = this.accountComputers
    if (!gone.length) return
    this.saveAccounts([])
    // Gone at once, not when the engine's list next comes: a phone signed out with no pairing goes back to the
    // first screen.
    let listed = false
    for (const computer of gone) {
      this.endAccess(computer.identity)
      listed = this.computers.delete(computer.identity) || listed
    }
    if (listed) for (const listener of this.computerListeners) listener()
    this.announceAccounts()
    // A computer that is paired too comes back: the engine keeps its pairing, and its list is read again once it has
    // dropped the account computers (it does so as the sign-out returns, well within this wait).
    if (listed) setTimeout(() => void this.relist(), RELIST_AFTER_FORGET_MS)
  }

  /** Reads the engine's computer list again and applies it, whatever its revision. */
  private async relist(): Promise<void> {
    try {
      const listed = await this.plugin.listComputers()
      this.applyComputers(listed.revision, listed.computers, true)
    } catch {
      /* The next change lists them again. */
    }
  }

  /** Reach an account computer after Connect, in order with Cancel and Forget. */
  private connectAccount(identity: string, name: string): Promise<void> {
    return this.inOrder(identity, async () => {
      const call = this.plugin.accountConnect?.bind(this.plugin)
      if (!call) throw Object.assign(new Error('Your account’s computers aren’t in this version of the app.'), { code: 'UNIMPLEMENTED' })
      const epoch = this.accountEpoch
      const url = await this.plusUrlNow()
      const devices = await this.control?.accountDescriptors().catch(() => undefined)
      const declared = devices?.find((device) => device.identity === identity && device.nameSource === 'label')
      const label = declared ? accountComputerLabel(declared) : name
      if (epoch !== this.accountEpoch) throw Object.assign(new Error('This phone isn’t signed in to Mousse ID.'), { code: 'not_linked' })
      await call({ identity, name: label })
      // Read again after the engine took it: a Plus URL switched meanwhile leaves no saved computer to compare with,
      // so the epoch alone would keep the old account's computer as joined.
      const now = url === undefined ? undefined : await this.plusUrlNow()
      const otherUrl = now !== undefined && now !== url
      if (epoch !== this.accountEpoch || otherUrl) {
        // Signed out, or another Plus URL opened, while the engine took it: it belonged to the old account.
        await this.plugin.accountDisconnect?.({ identity }).catch(() => undefined)
        if (otherUrl) throw Object.assign(new Error('Mousse Plus changed while connecting. Try Connect again.'), { code: 'plus_changed' })
        throw Object.assign(new Error('This phone isn’t signed in to Mousse ID.'), { code: 'not_linked' })
      }
      const saved = loadAccountUrl(this.accountStorage)
      if (url !== undefined && url !== saved) {
        // The first computer of another Plus URL: the old URL's ones are not this account's.
        if (saved !== undefined) this.saveAccounts([])
        // Nor is what was kept of computers forgotten under it. No URL is Plus not answering (`PlusStatus::off`), not
        // another account.
        if (saved && url) this.forgetForgottenIsMe()
        saveAccountUrl(url, this.accountStorage)
      }
      if (this.legacyStopped.delete(identity)) saveStoppedAccountComputers(this.legacyStopped, this.accountStorage)
      this.saveAccounts([...this.accountComputers.filter((c) => c.identity !== identity), { identity, name: label }])
      this.showAgain(identity)
      this.announceAccounts()
    })
  }

  /** The saved account computers go to the engine again; one it refuses as signed out is forgotten. */
  private async readdAccountComputers(): Promise<void> {
    if (!this.plugin.accountConnect) return
    await this.checkAccountUrl()
    for (const computer of [...this.accountComputers]) {
      try {
        await this.plugin.accountConnect({ identity: computer.identity, name: computer.name })
      } catch (cause) {
        const code = plusErrorCode(cause)
        if (code && SIGNED_OUT_CODES.has(code)) this.saveAccounts(this.accountComputers.filter((c) => c.identity !== computer.identity))
      }
    }
  }

  /** Disconnect by hand, run in order with the other calls for `identity` (`inOrder`). */
  private async disconnectAccountNow(identity: string): Promise<void> {
    const disconnect = this.plugin.accountDisconnect?.bind(this.plugin)
    if (!disconnect) throw Object.assign(new Error('Your account’s computers aren’t in this version of the app.'), { code: 'UNIMPLEMENTED' })
    await disconnect({ identity })
    this.saveAccounts(this.accountComputers.filter((c) => c.identity !== identity))
    this.endAccess(identity)
    this.announceAccounts()
  }

  private accountApi(): AccountComputersApi {
    const need = <K extends 'accountConnect' | 'accountDisconnect' | 'accountShortId' | 'accountDevices' | 'accountRefresh'>(name: K) => {
      const method = this.plugin[name]
      if (typeof method !== 'function') throw Object.assign(new Error('Your account’s computers aren’t in this version of the app.'), { code: 'UNIMPLEMENTED' })
      return method.bind(this.plugin) as NonNullable<MousseNetPluginInterface[K]>
    }
    return {
      devices: async () => {
        const devices = await this.control?.accountDescriptors().catch(() => undefined)
          ?? (await need('accountDevices')()).devices
        return devices.filter((d) => d.kind === 'computer')
      },
      refresh: async () => { await need('accountRefresh')() },
      shortId: async () => (await need('accountShortId')()).shortId,
      connect: (identity, name) => this.connectAccount(identity, name),
      disconnect: (identity) => this.inOrder(identity, () => this.disconnectAccountNow(identity)),
      status: (identity) => this.computers.get(identity),
      has: (identity) => this.accountComputers.some((c) => c.identity === identity),
      onChange: (listener) => {
        this.accountListeners.add(listener)
        return () => { this.accountListeners.delete(listener) }
      },
    }
  }

  /**
   * Whether `identity` was connected through the Plus account. It may be paired too: the engine then uses the
   * pairing, so the hello still proves this phone's computer where the pairing has an enrollment.
   */
  isAccountComputer(identity: string): boolean {
    return this.accounts.has(identity)
  }

  /**
   * Lets go of the computer's session. One still saying its hello ends that first: the computer refuses another hello on
   * the connection meanwhile, and closing it closes every stream the app has there.
   */
  private dropSession(identity: string) {
    const session = this.sessions.get(identity)
    if (!session) return
    this.sessions.delete(identity)
    const left = session.opening.then((s) => s.close(), () => undefined)
    this.leaving.set(identity, left)
    void left.then(() => { if (this.leaving.get(identity) === left) this.leaving.delete(identity) })
  }

  // --- Perf ---

  private async span<T>(name: string, subject: string, work: () => Promise<T>): Promise<T> {
    const startedAtMs = this.now()
    const entry: JsPerfSpan = { name, subject, startedAtMs }
    this.jsSpans.push(entry)
    if (this.jsSpans.length > MAX_JS_SPANS) this.jsSpans.shift()
    const markName = `mousse:${name}:${subject}:${startedAtMs}`
    try { performance.mark(`${markName}:start`) } catch { /* no perf API */ }
    try {
      return await work()
    } catch (error) {
      // For the copied diagnostics, not a screen: the code and the reason say more there than the words.
      const { code, reason, message } = Object(error) as { code?: string; reason?: string; message?: string }
      entry.error = [code, reason ?? message].filter(Boolean).join(': ') || String(error)
      throw error
    } finally {
      entry.durationMs = this.now() - startedAtMs
      try {
        performance.mark(`${markName}:end`)
        performance.measure(`mousse:${name}`, `${markName}:start`, `${markName}:end`)
      } catch { /* no perf API */ }
    }
  }

  jsPerfSpans(): JsPerfSpan[] {
    return this.jsSpans.map((s) => ({ ...s }))
  }

  async perfSpans(): Promise<{ engine: EnginePerfSpan[]; js: JsPerfSpan[] }> {
    const { spans } = await this.plugin.perfSpans()
    return { engine: spans, js: this.jsPerfSpans() }
  }

  // --- Computers ---

  /** No paired computer is left. */
  private noComputerLeft(): boolean {
    return this.computers.size === 0
  }

  hasPairedComputers(): boolean {
    return this.computers.size > 0
  }

  async listComputers({ fresh = false }: { fresh?: boolean } = {}): Promise<Computer[]> {
    // The privacy check on a report must see a successful read from the engine rather than the UI's boot cache.
    const computers = fresh ? (await this.plugin.listComputers()).computers : [...this.computers.values()]
    return computers.filter((c) => c.kind !== 'removed').map((c) => {
      const platform = this.platforms.get(c.identity)
      return {
        nodeId: c.identity,
        name: c.name,
        kind: 'computer',
        online: c.kind === 'connected',
        enrolled: true,
        ...(platform ? { platform } : {}),
      }
    })
  }

  onComputersChange(listener: () => void): () => void {
    this.computerListeners.add(listener)
    return () => {
      this.computerListeners.delete(listener)
    }
  }

  async openComputer(nodeId: string): Promise<ComputerSession> {
    // Only the engine's list says which connection a computer is on. A session opened before it would be opened again
    // when it comes, and the computer refuses a second hello on a connection while the first is under way.
    if (!this.peerStates) {
      this.ensurePeerControl()
      await this.listed
    }
    if (this.accessEnded.has(nodeId)) throw new NetError('revoked', 'This phone no longer has access to the computer.')
    if (!(this.peerStates ?? this.computers).has(nodeId)) throw new Error('This computer is not paired.')
    const pipe = this.control
    const generation = this.peerStates?.get(nodeId)?.generation
    if (!pipe || !generation) throw new NetError('peer_offline', 'This computer is not connected.')
    const existing = this.sessions.get(nodeId)
    if (existing?.generation === generation) return existing.opening
    if (existing) this.dropSession(nodeId)
    const leaving = this.leaving.get(nodeId)
    let opening: Promise<ComputerSession>
    const changed = () => unreachable(new NetError('peer_offline', 'The computer changed connection while opening.'))
    const forget = () => {
      if (this.sessions.get(nodeId)?.opening === opening) this.sessions.delete(nodeId)
    }
    opening = this.span('session.open', nodeId, async () => {
      if (leaving) {
        await leaving
        if (this.sessions.get(nodeId)?.opening !== opening) throw changed()
      }
      const leaf = await this.openPeer(nodeId, generation, pipe)
      const entry = this.sessions.get(nodeId)
      if (entry?.opening !== opening) {
        leaf.close()
        throw changed()
      }
      entry.leaf = leaf
      if (!this.sameAccess(nodeId, leaf.access)) {
        leaf.close()
        throw changed()
      }
      const session = new RealComputerSession({
        nodeId,
        leaf,
        views: this.viewsOf(nodeId),
        routedStop: true,
        endReason: (error) =>
          error instanceof NetError && isComputerAccessLoss(error.code) ? 'removed' : isUnreachable(error) ? 'lost' : 'ended',
        onClose: () => {
          if (this.sessions.get(nodeId)?.opening !== opening) return
          if (session.endReason() === 'removed') this.endAccess(nodeId)
          else forget()
        },
        ...(this.threads ? { threadCache: this.threads.scope(ENGINE_CACHE_ACCOUNT, nodeId) } : {}),
        botChatCache: this.botChats?.scope(ENGINE_CACHE_ACCOUNT, nodeId),
        onShared: (threadIds) => { for (const listener of this.sharedListeners) listener(nodeId, threadIds) },
      })
      leaf.onAccessChange?.((access) => {
        // The same level may still cover other projects than before: what was refused is asked for again.
        if (this.sessions.get(nodeId)?.opening === opening && this.sameAccess(nodeId, access)) this.views.get(nodeId)?.accessChanged()
      })
      return session
    })
    this.sessions.set(nodeId, { generation, opening })
    void opening.catch((error: unknown) => {
      if (this.sessions.get(nodeId)?.opening !== opening) return
      if (error instanceof NetError && isComputerAccessLoss(error.code)) this.endAccess(nodeId)
      else forget()
    })
    return opening
  }

  /** Offline is what the engine says of a computer, never a link that dropped; one it does not list now says nothing. */
  private tellViews(stateOf: (identity: string) => EngineComputerStatus['kind'] | undefined): void {
    for (const [identity, views] of this.views) {
      const state = stateOf(identity)
      if (state) views.setOnline(state !== 'offline' && state !== 'removed')
    }
  }

  private viewsOf(nodeId: string): LiveViews {
    let views = this.views.get(nodeId)
    if (!views) this.views.set(nodeId, (views = new LiveViews()))
    return views
  }

  /** The saved copy's items: from memory at once when held there, else read from the phone's storage. */
  savedThread(nodeId: string, threadId: string): ChatItem[] | Promise<ChatItem[] | undefined> | undefined {
    if (!this.threads || !this.computers.has(nodeId) || this.accessEnded.has(nodeId)) return undefined
    const scope = this.threads.scope(ENGINE_CACHE_ACCOUNT, nodeId)
    const toItems = (saved: CachedThread | undefined): ChatItem[] | undefined => {
      if (!saved) return undefined
      const projection = new ThreadProjection(threadId)
      return projection.restore(saved.state) ? projection.items() : undefined
    }
    const held = scope.peek(threadId)
    if (held) return toItems(held)
    return scope.read(threadId).then(toItems, () => undefined)
  }

  // --- Engine extras ---

  async engineProtocol(): Promise<{ protocol: string; minor: number }> {
    return this.plugin.engineProtocol()
  }

  parsePairingInput(raw: string): Promise<ParsedPairingInput> {
    return this.plugin.parsePairingInput({ raw })
  }

  startPairing(raw: string, code?: string, scanned = false, confirmed?: string): Promise<{ attemptId: string }> {
    return this.pairing(() => this.span('pair.start', '', () => this.plugin.startPairing({ raw, ...(code ? { code } : {}), scanned, ...(confirmed ? { confirmed } : {}), ...(this.deviceName ? { deviceName: this.deviceName } : {}) })))
  }

  pairWithIp(host: string, code: string, port?: number): Promise<{ attemptId: string }> {
    return this.pairing(() => this.span('pair.ip', host, () => this.plugin.pairWithIp({ host, code, ...(port ? { port } : {}), ...(this.deviceName ? { deviceName: this.deviceName } : {}) })))
  }

  private async pairing(start: () => Promise<{ attemptId: string }>): Promise<{ attemptId: string }> {
    this.startingPairings++
    try {
      const attempt = await start()
      if (!this.endedPairings.delete(attempt.attemptId)) this.pairings.add(attempt.attemptId)
      return attempt
    } finally {
      this.startingPairings--
      this.tellUntold()
    }
  }

  private pairingOver(attemptId: string): void {
    if (!this.pairings.delete(attemptId) && this.startingPairings) this.endedPairings.add(attemptId)
    this.tellUntold()
  }

  cancelPairing(attemptId: string): Promise<void> {
    return this.plugin.cancelPairing({ attemptId })
  }

  onComputerAccessChange(listener: AccessListener): () => void {
    this.accessListeners.add(listener)
    return () => this.accessListeners.delete(listener)
  }

  onSharedThreads(listener: (nodeId: string, threadIds: ReadonlySet<string>) => void): () => void {
    this.sharedListeners.add(listener)
    return () => this.sharedListeners.delete(listener)
  }

  /** `handedOver`: the owner gave the phone to somebody else, or took it back (`sameAccess`). */
  private endAccess(identity: string, handedOver = false): void {
    if (this.accessEnded.has(identity)) return
    this.accessEnded.add(identity)
    this.dropSession(identity)
    this.views.get(identity)?.close()
    this.views.delete(identity)
    void this.threads?.clearComputer(ENGINE_CACHE_ACCOUNT, identity).catch(() => undefined)
    void this.botChats?.clearComputer(ENGINE_CACHE_ACCOUNT, identity).catch(() => undefined)
    for (const listener of this.accessListeners) listener(identity, 'ended', handedOver ? { handedOver: true } : undefined)
  }

  accessTo(nodeId: string): Access | undefined {
    const access = this.access.get(nodeId)
    return access && { ...access, generation: this.accessGenerations.get(nodeId) ?? 0 }
  }

  /** How many times whose the phone is, or its level, changed on each computer as this phone saw it. */
  private readonly accessGenerations = new Map<string, number>()

  /**
   * Takes what a computer says this phone may do there. Another level than what is kept here was read under is a new
   * grant: everything kept goes, and a session opens anew. So is a phone the owner gave to somebody else, or took back
   * (`isMe` changed, both said): nothing of one person waits to go out as the other's. Returns whether the access was the same.
   */
  private sameAccess(identity: string, access: Access | undefined): boolean {
    if (!access) return true
    const was = this.access.get(identity)
    // Whose the phone was last known to be, also on a computer forgotten here before a restart (`keepWhoseItWas`).
    const isMe = was && !was.isMeUnknown ? was.isMe : readForgottenIsMe(this.storage).get(identity)
    const said = !access.isMeUnknown
    // Not said keeps whose the phone was last known to be, so a change on either side of it is still seen.
    if (!said && isMe !== undefined) access = { level: access.level, isMe }
    const before = was?.level ?? 'full'
    const handedOver = isMe !== undefined && !access.isMeUnknown && isMe !== access.isMe
    if ((was && was.level !== access.level) || handedOver) this.accessGenerations.set(identity, (this.accessGenerations.get(identity) ?? 0) + 1)
    this.access.set(identity, access)
    updateBootCache((cache) => ({ ...cache, computers: cache.computers.map((c) => (c.nodeId === identity ? { ...c, access } : c)) }), this.storage)
    // Compared once it is said: what was kept of a forgotten computer is used up.
    if (said) keepForgottenIsMe(identity, undefined, this.storage)
    if (before === access.level && !handedOver) return true
    this.endAccess(identity, handedOver)
    this.accessAvailable(identity)
    return false
  }

  private accessAvailable(identity: string): void {
    if (this.accessEnded.delete(identity))
      for (const listener of this.accessListeners) listener(identity, 'available')
  }

  onComputerPaired(listener: (nodeId: string) => void): () => void {
    this.pairedListeners.add(listener)
    return () => this.pairedListeners.delete(listener)
  }

  /** Tells of a new pairing once the engine lists the computer again, so a session can open to it. */
  private announcePaired(): void {
    for (const identity of [...this.newlyPaired]) {
      if (!this.computers.has(identity)) continue
      this.newlyPaired.delete(identity)
      this.accessAvailable(identity)
      for (const listener of [...this.pairedListeners]) listener(identity)
    }
  }

  onPairingUpdate(listener: (event: PairingUpdateEvent) => void): () => void {
    this.pairingListeners.add(listener)
    return () => this.pairingListeners.delete(listener)
  }

  connectionInfo(identity: string): Promise<EngineConnectionInfo> {
    return this.plugin.connectionInfo({ identity })
  }

  async reaches(identity: string): Promise<EngineReach[]> {
    return (await this.plugin.reaches({ identity })).reaches
  }

  probeDirectNow(identity: string): Promise<void> {
    return this.span('probe.direct', identity, () => this.plugin.probeDirectNow({ identity }))
  }

  // --- Forgetting ---

  /** Every computer still to be told that it was forgotten is told, if it is connected now. */
  private tellUntold(): void {
    for (const state of this.snapshot?.computers ?? []) if (this.untold.has(state.identity)) void this.tellForgotten(state)
  }

  /**
   * Tells `state`'s computer that this phone forgot it, so that it takes the phone off its list, and then lets the
   * engine drop the pairing. One that removed this phone itself has nothing to hear.
   */
  private async tellForgotten({ identity, state, reason, generation }: PeerConnectionState): Promise<void> {
    const pipe = this.control
    const pairing = () => this.startingPairings > 0 || this.pairings.size > 0
    if (!pipe || this.telling.has(identity) || pairing()) return
    const removedThere = state === 'removed' || accessRefused(reason)
    if (!removedThere && (state !== 'connected' || !generation)) return
    this.telling.add(identity)
    const heard = removedThere || await this.sayForgotten(identity, generation!, pipe)
    this.telling.delete(identity)
    if (!this.untold.has(identity)) return
    if (heard && !pairing()) {
      try {
        await this.dropPairing(identity)
        this.untold.delete(identity)
        return
      } catch {
        /* The engine could not save it: tried again below. */
      }
    }
    setTimeout(() => this.tellUntold(), TELL_AGAIN_MS)
  }

  private async sayForgotten(identity: string, generation: string, pipe: LoopbackPipeClient): Promise<boolean> {
    let leaf: SessionLink | undefined
    try {
      // The app's own session closes first: a computer takes one hello at a time on a connection.
      await this.leaving.get(identity)
      leaf = await this.openPeer(identity, generation, pipe)
      return (await leaf.sayForgotten?.()) ?? false
    } catch (error) {
      return error instanceof NetError && isComputerAccessLoss(error.code)
    } finally {
      leaf?.close()
    }
  }

  /** The pairing goes from the engine, and the computer id it proved with it. */
  private async dropPairing(identity: string): Promise<void> {
    await this.plugin.forgetComputer({ identity })
    await this.forgetProof(identity)
  }

  private async forgetProof(identity: string): Promise<void> {
    try {
      await this.forgotten?.(identity)
    } catch {
      /* The pin of a forgotten pairing is only a name; the next pairing has a new enrollment anyway. */
    }
  }

  /** A computer forgotten here is paired or connected again before it heard so. */
  private showAgain(identity: string): void {
    if (!this.untold.delete(identity)) return
    if (this.control && this.snapshot) this.applyPeerStates(this.control, this.snapshot)
    void this.relist()
  }

  async forgetComputer(identity: string): Promise<void> {
    const resets = this.forgottenResets
    // Decided in order with the account calls for it: a join still on its way lands first, and once saved the
    // computer is an account computer, disconnected as one.
    await this.inOrder(identity, async () => {
      const ofAccount = this.isAccountComputer(identity)
      // The engine stops reaching it through the account; a pairing of the same computer goes too, if there is one.
      if (ofAccount) await this.disconnectAccountNow(identity)
      // On the account too, it isn't reached through the account instead on its own: Connect brings it back.
      if ((!ofAccount || await this.isPaired(identity)) && await this.untold.add(identity)) return this.forgetProof(identity)
      await this.dropPairing(identity).catch((error: unknown) => { if (!ofAccount) throw error })
    })
    this.endAccess(identity)
    if (this.computers.delete(identity)) {
      updateBootCache((cache) => {
        const threads = { ...cache.threads }
        delete threads[identity]
        return { ...cache, computers: cache.computers.filter((c) => c.nodeId !== identity), threads }
      }, this.storage)
      for (const listener of this.computerListeners) listener()
    }
    await this.keepWhoseItWas(identity, resets)
    if (this.control && this.snapshot) this.applyPeerStates(this.control, this.snapshot)
    // Its chats leave Android's share sheet; with the last computer of either kind, every shortcut goes.
    await forgetShareComputer(identity, this.noComputerLeft())
  }

  /**
   * A computer forgotten here loses its row in the boot cache, and with it whose the phone was there. While something of
   * its message boxes stays saved, that alone is kept, so pairing it again after a restart still sees a phone handed to
   * somebody else meanwhile (`sameAccess`), and the last person's words go. Kept only while there is something to
   * protect: nothing once nothing is known to be saved, and nothing after the account went (`forgetForgottenIsMe`) or a
   * hello meanwhile. What can't be read is taken as saved.
   */
  private async keepWhoseItWas(identity: string, resets: number): Promise<void> {
    const access = this.access.get(identity)
    // Read again after the wait: a send the forget cut off may have put its words back meanwhile.
    const saved = (await keepsComposers(identity)) !== false || savedInComposers(composersOfComputer(identity))
    if (resets !== this.forgottenResets || this.access.get(identity) !== access) return
    const isMe = access && !access.isMeUnknown ? access.isMe : readForgottenIsMe(this.storage).get(identity)
    if (saved && isMe !== undefined) this.forgottenKept++
    keepForgottenIsMe(identity, saved ? isMe : undefined, this.storage)
  }

  /**
   * What is kept of a forgotten computer whose message boxes are known to keep nothing any more goes, at each start. One
   * kept a while longer only makes its next hello compare with it.
   */
  private async pruneForgottenIsMe(): Promise<void> {
    for (const identity of readForgottenIsMe(this.storage).keys()) {
      const kept = this.forgottenKept
      if ((await keepsComposers(identity)) !== false) continue
      // A forget meanwhile may have kept it again, for what it found saved since.
      if (kept === this.forgottenKept) keepForgottenIsMe(identity, undefined, this.storage)
    }
  }

  /** The account went, or another took its place: what was kept of forgotten computers goes, also from a forget on its way. */
  private forgetForgottenIsMe(): void {
    this.forgottenResets++
    clearForgottenIsMe(this.storage)
  }

  /** Whether this phone is paired with `identity`, and not only reaches it through the account. */
  private async isPaired(identity: string): Promise<boolean> {
    return !!(await Promise.resolve(this.plugin.proofContext?.({ identity })).catch(() => undefined))
  }
}
