// The account-free connection: paired computers come from the mousse-net engine (via the
// MousseNetPlugin control plane), and each opened computer rides a SessionLink built by an
// injected factory.
import { forgetShareComputer } from '../ui/share/shareShortcuts'
import type {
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
import { pluginPlusApi, type PlusApi } from '../plus/plusApi'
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
}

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

  constructor(deps: EngineConnectionDeps) {
    this.plugin = deps.plugin
    this.plus = pluginPlusApi(deps.plugin)
    this.openLink = deps.openSessionLink
    this.deviceName = deps.deviceName
    this.storage = deps.bootStorage
    this.forgotten = deps.forgotten
    this.now = deps.now ?? (() => Date.now())
    this.threads = deps.threadCache === null ? undefined : deps.threadCache ?? new ThreadCache(indexedDbThreadCacheBackend())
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
      const listed = await this.plugin.listComputers()
      this.applyComputers(listed.revision, listed.computers, true)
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
    this.computers = new Map(computers.filter((c) => c.kind !== 'removed').map((c) => [c.identity, c]))
    for (const c of computers) {
      if (c.kind === 'removed') {
        this.dropSession(c.identity)
        this.forgetHeld(c.identity)
        void this.threads?.clearComputer(ENGINE_CACHE_ACCOUNT, c.identity)
      }
    }
    // The engine's own list is the truth: a computer no longer paired keeps nothing on the phone.
    if (force && this.threads) void this.threads.retainComputers(ENGINE_CACHE_ACCOUNT, new Set(this.computers.keys()))
    updateBootCache((cache) => {
      const threads: typeof cache.threads = {}
      for (const id of this.computers.keys()) if (cache.threads[id]) threads[id] = cache.threads[id]
      return { ...cache, computers: [...this.computers.values()].map((c) => ({ nodeId: c.identity, name: c.name, online: c.kind === 'connected' })), threads }
    }, this.storage)
    for (const listener of this.computerListeners) listener()
    this.announcePaired()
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
    await this.plugin.forgetComputer({ identity })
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
