// The account-free connection: paired computers come from the mousse-net engine (via the
// MousseNetPlugin control plane), and each opened computer rides a SessionLink built by an
// injected factory.
import { forgetShareComputer } from '../ui/share/shareShortcuts'
import type {
  AccountDevice,
  EngineComputerStatus,
  EngineConnectionInfo,
  EnginePerfSpan,
  EngineReach,
  MousseNetListenerHandle,
  MousseNetPluginInterface,
  ParsedPairingInput,
  PairingUpdateEvent,
} from '../net/engine/contract'
import { HeldThreads } from '../net/engine/heldThreads'
import { plusErrorCode, pluginPlusApi, type PlusApi } from '../plus/plusApi'
import {
  accountComputerName,
  cleanComputerName,
  loadAccountComputers,
  loadAccountUrl,
  loadStoppedAccountComputers,
  saveAccountComputers,
  saveAccountUrl,
  saveStoppedAccountComputers,
  savedComputerName,
  type AccountComputer,
  type AccountComputerStorage,
  type AccountComputersApi,
} from './accountComputers'
import type { SessionLink } from '../net/session'
import { readBootCache, updateBootCache, type BootStorage } from './bootCache'
import { RealComputerSession } from './computerSession'
import { indexedDbThreadCacheBackend, ThreadCache, type CachedThread } from './threadCache'
import { ThreadProjection } from './threadProjection'
import type {
  ChatItem,
  Computer,
  ComputerSession,
  MousseConnection,
} from './types'
import { isUnreachable } from './types'
import { NetError } from '../net/errors'

const REMOVED_CODES = new Set(['revoked', 'not_member'])

export interface EngineConnectionDeps {
  plugin: MousseNetPluginInterface
  /** `held`: the computer's held thread streams, the same for every session to it. */
  openSessionLink: (identity: string, held: HeldThreads) => Promise<SessionLink>
  deviceName?: string
  bootStorage?: BootStorage
  now?: () => number
  /** Saved thread contents; `null` keeps none. Defaults to the webview's IndexedDB. */
  threadCache?: ThreadCache | null
  /** Told when a computer is forgotten here, after the engine forgot it (its computer id pin goes too). */
  forgotten?: (identity: string) => void | Promise<void>
  /** Where the connected account computers are kept; the webview's localStorage by default. */
  accountStorage?: AccountComputerStorage
}

/** An account computer added again at start that the engine refuses for good: the phone is signed out. */
/** How long after forgetting the account computers the engine's list is read again (for ones paired too). */
export const RELIST_AFTER_FORGET_MS = 1000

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


export class EngineMousseConnection implements MousseConnection {
  private readonly plugin: MousseNetPluginInterface
  private readonly openLink: (identity: string, held: HeldThreads) => Promise<SessionLink>
  /** Each computer's held thread streams: they outlive a session, so a reconnect still closes the ones left. */
  private readonly held = new Map<string, HeldThreads>()
  private readonly deviceName?: string
  private readonly storage?: BootStorage
  private readonly forgotten?: (identity: string) => void | Promise<void>
  private readonly now: () => number
  private computers = new Map<string, EngineComputerStatus>()
  private revision = -1
  private readonly computerListeners = new Set<() => void>()
  private readonly pairingListeners = new Set<(event: PairingUpdateEvent) => void>()
  private readonly pairedListeners = new Set<(nodeId: string) => void>()
  /** Computers paired again whose new pairing is not told yet: the engine does not list them yet. */
  private readonly newlyPaired = new Set<string>()
  private readonly sessions = new Map<string, Promise<ComputerSession>>()
  private readonly jsSpans: JsPerfSpan[] = []
  private readonly threads?: ThreadCache
  private handles: MousseNetListenerHandle[] = []
  private started?: Promise<void>
  /** Mousse Plus sign-in and status, through the same plugin (src/ui/hooks/plus.tsx). */
  readonly plus: PlusApi
  /** The Plus account's computers, reached with no pairing (accountComputers.ts). */
  readonly accounts: AccountComputersApi
  private readonly accountStorage?: AccountComputerStorage
  /** The account computers connected here, added to the engine again after each start. */
  private accountComputers: AccountComputer[]
  private readonly accountListeners = new Set<() => void>()
  /** Account computers this phone stopped reaching: not connected again on their own (`joinAccountComputers`). */
  private stoppedAccounts: Set<string>
  /** A `joinAccountComputers` running, and whether another should follow it. */
  private joining?: Promise<void>
  private joinAgain = false
  /**
   * Goes up when the account's computers are dropped (a sign-out, another Plus URL): a connect that started before
   * belongs to the old account and saves nothing.
   */
  private accountEpoch = 0
  /** Account calls still running, per identity (`inOrder`). */
  private readonly accountQueue = new Map<string, Promise<void>>()

  constructor(deps: EngineConnectionDeps) {
    this.plugin = deps.plugin
    this.plus = pluginPlusApi(deps.plugin)
    this.openLink = deps.openSessionLink
    this.deviceName = deps.deviceName
    this.storage = deps.bootStorage
    this.forgotten = deps.forgotten
    this.now = deps.now ?? (() => Date.now())
    this.threads = deps.threadCache === null ? undefined : deps.threadCache ?? new ThreadCache(indexedDbThreadCacheBackend())
    this.accountStorage = deps.accountStorage
    this.accountComputers = loadAccountComputers(this.accountStorage)
    this.stoppedAccounts = loadStoppedAccountComputers(this.accountStorage)
    this.accounts = this.accountApi()
    // Paint from the boot cache until the engine answers.
    for (const c of readBootCache(this.storage).computers) {
      this.computers.set(c.nodeId, { identity: c.nodeId, name: c.name, kind: 'offline' })
    }
  }

  /** Starts the engine and follows its computer list. Safe to call more than once. */
  start(): Promise<void> {
    this.started ??= this.span('engine.start', '', async () => {
      await this.plugin.start()
      this.handles.push(await this.plugin.addListener('computersChanged', (event) => this.applyComputers(event.revision, event.computers)))
      this.handles.push(await this.plugin.addListener('pairingUpdate', (event) => {
        // A new pairing of a computer this phone knew (one that removed it, say) is a new grant: a session opened
        // under the old one is refused or stale, so the next open starts fresh.
        if (event.phase === 'paired' && event.identity) {
          this.dropSession(event.identity)
          this.newlyPaired.add(event.identity)
        }
        for (const listener of this.pairingListeners) listener(event)
        this.announcePaired()
      }))
      // A build without account trust has nothing to tell.
      await Promise.resolve()
        .then(() => this.plugin.addListener('accountChanged', () => {
          this.announceAccounts()
          void this.joinAccountComputers()
        }))
        .then((handle) => { if (handle) this.handles.push(handle) }, () => undefined)
      // Signed out: the engine stops reaching the account's computers, and they are forgotten here too.
      await Promise.resolve()
        .then(() => this.plugin.addListener('plusChanged', (event) => {
          if (event.kind === 'link' && event.state === 'unlinked') this.forgetAccountComputers()
          // Another Plus URL is another account: its computers are not these.
          else if (event.kind === 'status') void this.checkAccountUrl()
        }))
        .then((handle) => { if (handle) this.handles.push(handle) }, () => undefined)
      // Before the list is read: the engine lists account computers only once they are added again.
      await this.readdAccountComputers()
      const listed = await this.plugin.listComputers()
      this.applyComputers(listed.revision, listed.computers, true)
      // The account's computers this phone isn't reaching yet (one that joined the account while the app was closed).
      void this.joinAccountComputers()
    })
    return this.started
  }

  async stop(): Promise<void> {
    const handles = this.handles
    this.handles = []
    await Promise.all(handles.map((h) => h.remove()))
    for (const session of this.sessions.values()) void session.then((s) => s.close(), () => undefined)
    this.sessions.clear()
    this.started = undefined
    await this.plugin.stop()
  }

  private applyComputers(revision: number, computers: EngineComputerStatus[], force = false) {
    if (!force && revision <= this.revision) return
    this.revision = Math.max(this.revision, revision)
    this.computers = new Map(computers.filter((c) => c.kind !== 'removed').map((c) => [c.identity, this.withSaidName(c)]))
    for (const c of computers) {
      if (c.kind === 'removed') {
        this.dropSession(c.identity)
        this.forgetHeld(c.identity)
        void this.threads?.clearComputer(ENGINE_CACHE_ACCOUNT, c.identity)
      }
    }
    // The engine's own list is the truth: a computer no longer paired keeps nothing on the phone.
    if (force && this.threads) {
      const kept = new Set([...this.computers.keys(), ...this.accountComputers.map((c) => c.identity)])
      void this.threads.retainComputers(ENGINE_CACHE_ACCOUNT, kept)
    }
    this.computersChanged()
    this.announceAccounts()
    this.announcePaired()
  }

  /** The boot cache and the screens follow the computer list as it is now. */
  private computersChanged(): void {
    updateBootCache((cache) => {
      const threads: typeof cache.threads = {}
      for (const id of this.computers.keys()) if (cache.threads[id]) threads[id] = cache.threads[id]
      return { ...cache, computers: [...this.computers.values()].map((c) => ({ nodeId: c.identity, name: c.name, online: c.kind === 'connected' })), threads }
    }, this.storage)
    for (const listener of this.computerListeners) listener()
  }

  /** `status` under the name its account computer said itself, when it has: the engine has only the platform's. */
  private withSaidName(status: EngineComputerStatus): EngineComputerStatus {
    const said = this.accountComputers.find((c) => c.identity === status.identity)?.said
    return said && said !== status.name ? { ...status, name: said } : status
  }

  // --- Account computers ---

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
    // A later sign-in reaches every computer of its account again.
    this.setStopped(() => this.stoppedAccounts.clear())
    const gone = this.accountComputers
    if (!gone.length) return
    this.saveAccounts([])
    // Gone at once, not when the engine's list next comes: a phone signed out with no pairing goes back to the
    // first screen.
    let listed = false
    for (const computer of gone) {
      this.dropSession(computer.identity)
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

  private setStopped(change: () => unknown): void {
    change()
    saveStoppedAccountComputers(this.stoppedAccounts, this.accountStorage)
  }

  /**
   * Reaches every computer of the Plus account this phone isn't reaching yet, as after Connect: signed in to the
   * account, the phone reaches its computers with no pairing, and each computer asks its owner once (account trust
   * design, P1). Without this the owner's Allow led nowhere: the phone dialled only a computer someone tapped Connect
   * on. Paired computers, ones this phone stopped reaching and ones already reached are left alone. Runs one at a
   * time; a change while it runs reads the list again after it.
   */
  private joinAccountComputers(): Promise<void> {
    if (this.joining) {
      this.joinAgain = true
      return this.joining
    }
    this.joining = (async () => {
      do {
        this.joinAgain = false
        await this.joinAccountComputersOnce()
      } while (this.joinAgain)
    })().finally(() => { this.joining = undefined })
    return this.joining
  }

  private async joinAccountComputersOnce(): Promise<void> {
    if (!this.plugin.accountDevices || !this.plugin.accountConnect) return
    // The list is the account's of this moment: a sign-out or another Plus URL meanwhile ends the pass.
    const epoch = this.accountEpoch
    const url = await this.plusUrlNow()
    if (url === undefined) return
    let devices: AccountDevice[]
    try {
      devices = await this.accounts.devices()
    } catch {
      return
    }
    for (const device of devices) {
      if (epoch !== this.accountEpoch) return
      try {
        await this.connectAccount(device.identity.toLowerCase(), accountComputerName(device), { epoch, url })
      } catch {
        /* Signed out meanwhile, or the engine refused it: Connect in Your computers still offers it. */
      }
    }
  }

  /**
   * Connect, by hand or (`auto`) from `joinAccountComputersOnce`, in order with the other calls for `identity`. An
   * automatic one decides in that order whether it still applies: a Cancel queued before it wins, and so do a
   * pairing, a sign-out and another Plus URL. Only Connect by hand ends a stop by hand.
   */
  private connectAccount(identity: string, name: string, auto?: { epoch: number; url: string }): Promise<void> {
    return this.inOrder(identity, async () => {
      if (auto && (auto.epoch !== this.accountEpoch || this.accounts.has(identity) || this.stoppedAccounts.has(identity) || this.computers.has(identity))) return
      const call = this.plugin.accountConnect?.bind(this.plugin)
      if (!call) throw Object.assign(new Error('Your account’s computers aren’t in this version of the app.'), { code: 'UNIMPLEMENTED' })
      const epoch = this.accountEpoch
      const url = await this.plusUrlNow()
      if (auto && url !== auto.url) return
      // Connected here before: the name it said itself then stays (Plus's list names only its platform).
      const said = this.accountComputers.find((c) => c.identity === identity)?.said
      await call({ identity, name: said ?? name })
      // Read again after the engine took it: a Plus URL switched meanwhile leaves no saved computer to compare with,
      // so the epoch alone would keep the old account's computer as joined.
      const now = url === undefined ? undefined : await this.plusUrlNow()
      const otherUrl = now !== undefined && now !== url
      if (epoch !== this.accountEpoch || otherUrl) {
        // Signed out, or another Plus URL opened, while the engine took it: it belonged to the old account.
        await this.plugin.accountDisconnect?.({ identity }).catch(() => undefined)
        if (auto) return
        if (otherUrl) throw Object.assign(new Error('Mousse Plus changed while connecting. Try Connect again.'), { code: 'plus_changed' })
        throw Object.assign(new Error('This phone isn’t signed in to Mousse ID.'), { code: 'not_linked' })
      }
      this.dropSession(identity)
      const saved = loadAccountUrl(this.accountStorage)
      if (url !== undefined && url !== saved) {
        // The first computer of another Plus URL: the old URL's ones are not this account's.
        if (saved !== undefined) this.saveAccounts([])
        saveAccountUrl(url, this.accountStorage)
      }
      const still = this.accountComputers.find((c) => c.identity === identity)?.said
      this.saveAccounts([...this.accountComputers.filter((c) => c.identity !== identity), { identity, name, ...(still ? { said: still } : {}) }])
      if (!auto) this.setStopped(() => this.stoppedAccounts.delete(identity))
      this.announceAccounts()
    })
  }

  /** The saved account computers go to the engine again; one it refuses as signed out is forgotten. */
  private async readdAccountComputers(): Promise<void> {
    if (!this.plugin.accountConnect) return
    await this.checkAccountUrl()
    for (const computer of [...this.accountComputers]) {
      try {
        await this.plugin.accountConnect({ identity: computer.identity, name: savedComputerName(computer) })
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
    // Stopped by hand (Cancel, Stop trying, Forget): it stays stopped until Connect.
    this.setStopped(() => this.stoppedAccounts.add(identity))
    this.dropSession(identity)
    this.announceAccounts()
  }

  private accountApi(): AccountComputersApi {
    const need = <K extends 'accountConnect' | 'accountDisconnect' | 'accountShortId' | 'accountDevices' | 'accountRefresh'>(name: K) => {
      const method = this.plugin[name]
      if (typeof method !== 'function') throw Object.assign(new Error('Your account’s computers aren’t in this version of the app.'), { code: 'UNIMPLEMENTED' })
      return method.bind(this.plugin) as NonNullable<MousseNetPluginInterface[K]>
    }
    return {
      devices: async () => (await need('accountDevices')()).devices.filter((d) => d.kind === 'computer'),
      refresh: async () => { await need('accountRefresh')() },
      shortId: async () => (await need('accountShortId')()).shortId,
      name: (identity) => this.accountComputers.find((c) => c.identity === identity)?.said,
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
   * An account computer said its name in its hello answer: it is kept, and shown from now on in place of the one made
   * from its platform. Anything else (a paired computer, an empty name) changes nothing.
   */
  accountComputerSaid(identity: string, said: string): void {
    const name = cleanComputerName(said)
    const saved = this.accountComputers.find((c) => c.identity === identity)
    if (!name || !saved || saved.said === name) return
    this.saveAccounts(this.accountComputers.map((c) => (c.identity === identity ? { ...c, said: name } : c)))
    const status = this.computers.get(identity)
    if (status) {
      this.computers.set(identity, this.withSaidName(status))
      this.computersChanged()
    }
    this.announceAccounts()
  }

  private dropSession(identity: string) {
    const session = this.sessions.get(identity)
    this.sessions.delete(identity)
    void session?.then((s) => s.close(), () => undefined)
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
      entry.error = error instanceof Error ? error.message : String(error)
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

  async listComputers(): Promise<Computer[]> {
    return [...this.computers.values()].map((c) => ({
      nodeId: c.identity,
      name: c.name,
      kind: 'computer',
      online: c.kind === 'connected',
      enrolled: true,
    }))
  }

  onComputersChange(listener: () => void): () => void {
    this.computerListeners.add(listener)
    return () => {
      this.computerListeners.delete(listener)
    }
  }

  async openComputer(nodeId: string): Promise<ComputerSession> {
    if (!this.computers.has(nodeId)) throw new Error('This computer is not paired.')
    const existing = this.sessions.get(nodeId)
    if (existing) {
      const session = await existing.catch(() => undefined)
      if (session && session.state() !== 'closed') return session
    }
    const opening = this.span('session.open', nodeId, async () => {
      let held = this.held.get(nodeId)
      if (!held) this.held.set(nodeId, (held = new HeldThreads()))
      const leaf = await this.openLink(nodeId, held)
      return new RealComputerSession({
        nodeId,
        leaf,
        privateThreadStreams: true,
        routedStop: true,
        // A drop that only lost the path (the app sent to the background, the network, the computer
        // asleep) reconnects quietly; a removal clears the computer; a refusal or a closed session ends it.
        endReason: (error) =>
          error instanceof NetError && REMOVED_CODES.has(error.code) ? 'removed' : isUnreachable(error) ? 'lost' : 'ended',
        onClose: () => this.sessions.delete(nodeId),
        ...(this.threads ? { threadCache: this.threads.scope(ENGINE_CACHE_ACCOUNT, nodeId) } : {}),
      }) as ComputerSession
    })
    this.sessions.set(nodeId, opening)
    opening.catch(() => this.sessions.delete(nodeId))
    return opening
  }

  /** The saved copy's items: from memory at once when held there, else read from the phone's storage. */
  savedThread(nodeId: string, threadId: string): ChatItem[] | Promise<ChatItem[] | undefined> | undefined {
    if (!this.threads || !this.computers.has(nodeId)) return undefined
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

  startPairing(raw: string, code?: string, scanned = false): Promise<{ attemptId: string }> {
    return this.span('pair.start', '', () => this.plugin.startPairing({ raw, ...(code ? { code } : {}), scanned, ...(this.deviceName ? { deviceName: this.deviceName } : {}) }))
  }

  pairWithIp(host: string, code: string, port?: number): Promise<{ attemptId: string }> {
    return this.span('pair.ip', host, () => this.plugin.pairWithIp({ host, code, ...(port ? { port } : {}), ...(this.deviceName ? { deviceName: this.deviceName } : {}) }))
  }

  cancelPairing(attemptId: string): Promise<void> {
    return this.plugin.cancelPairing({ attemptId })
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

  private forgetHeld(identity: string): void {
    this.held.get(identity)?.clear()
    this.held.delete(identity)
  }

  async forgetComputer(identity: string): Promise<void> {
    // Decided in order with the account calls for it: a join still on its way lands first, and once saved the
    // computer is an account computer, disconnected as one.
    await this.inOrder(identity, async () => {
      if (this.isAccountComputer(identity)) {
        // The engine stops reaching it through the account; a pairing of the same computer goes too, if there is one.
        await this.disconnectAccountNow(identity)
        await this.plugin.forgetComputer({ identity }).catch(() => undefined)
      } else {
        await this.plugin.forgetComputer({ identity })
        // On the account too, it isn't reached through the account instead on its own: Connect brings it back.
        this.setStopped(() => this.stoppedAccounts.add(identity))
      }
    })
    try {
      await this.forgotten?.(identity)
    } catch {
      /* The pin of a forgotten pairing is only a name; the next pairing has a new enrollment anyway. */
    }
    this.dropSession(identity)
    this.forgetHeld(identity)
    await this.threads?.clearComputer(ENGINE_CACHE_ACCOUNT, identity)
    if (this.computers.delete(identity)) {
      updateBootCache((cache) => {
        const threads = { ...cache.threads }
        delete threads[identity]
        return { ...cache, computers: cache.computers.filter((c) => c.nodeId !== identity), threads }
      }, this.storage)
      for (const listener of this.computerListeners) listener()
    }
    // Its chats leave Android's share sheet; with the last computer of either kind, every shortcut goes.
    await forgetShareComputer(identity, this.noComputerLeft())
  }
}
