// Last-known thread contents, so a thread shows at once, also with its computer offline, until the computer sends it.
// Recent threads stay in memory; the rest live in the webview's IndexedDB, per account, computer and thread, bounded
// by count and size. What a thread does now (its turn, its questions, its queue) is never saved.
import type { SavedThreadState } from './threadProjection'
import { utf8 } from '../net/bytes'

/** Bump when the saved shape changes: entries of another format are dropped, never read. */
export const THREAD_CACHE_FORMAT = 2
export const THREAD_CACHE_MAX_THREADS = 50
export const THREAD_CACHE_MAX_BYTES = 25 * 1024 * 1024
/** A thread larger than this stays in memory only. */
export const THREAD_CACHE_MAX_THREAD_BYTES = 8 * 1024 * 1024
export const THREAD_CACHE_MEMORY_THREADS = 16

/** One thread as the phone last saw it: its newest page. */
export interface CachedThread {
  state: SavedThreadState
  /** When the phone saved it, ms. */
  savedAt: number
}

/**
 * Whether a thread, as its computer describes it, may be saved on this phone: never a private, expiring or archived one,
 * nor one no longer shared. The same rule as on a computer (`mayKeep` in the desktop's attachedThreads.ts).
 */
export function mayKeepThread(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const thread = value as Record<string, unknown>
  return thread.localOnly !== true && thread.incognito !== true && thread.notShared !== true && !thread.archivedAt && thread.archived !== true && !thread.expiresAt
}

/** What the persistent store keeps about each entry, readable without loading the entry. */
export interface ThreadCacheRow {
  key: string
  format: number
  accountId: string
  nodeId: string
  threadId: string
  bytes: number
  usedAt: number
  savedAt: number
}

/** Where entries persist: IndexedDB in the app, memory in tests. Methods may throw; the cache absorbs it. */
export interface ThreadCacheBackend {
  rows(): Promise<ThreadCacheRow[]>
  get(key: string): Promise<string | undefined>
  put(row: ThreadCacheRow, data: string): Promise<void>
  touch(row: ThreadCacheRow): Promise<void>
  delete(keys: string[]): Promise<void>
}

/** One computer's threads for one account, as a session uses them. */
export interface ThreadCacheScope<T = CachedThread> {
  /** The thread from memory, without waiting. */
  peek(threadId: string): T | undefined
  /** The thread from memory or from the phone's storage. */
  read(threadId: string): Promise<T | undefined>
  /**
   * As `read`, but for a caller that joins what was saved to what it writes meanwhile: an entry written while the phone's
   * storage is read leaves the older one the answer. A removal or clear still brings nothing back.
   */
  stored(threadId: string): Promise<T | undefined>
  /**
   * Saves the entry, unless `since` (from `mark`) says a removal or clear came after the work that made it. `under` is the
   * request (from `begin`) whose answer the entry holds, so a refusal to an older request leaves it.
   */
  write(threadId: string, entry: T, since?: () => boolean, under?: number): void
  /** Whether no removal or clear of the entry (or the whole scope) has happened since this call: take it before asking the computer. */
  mark(threadId: string): () => boolean
  /** Numbers a request to the computer, in the order requests start: take it before asking. */
  begin(): number
  /**
   * The computer refused request `request` for lost access: drops every entry (or, with an id, that entry) except those
   * saved from an answer to a request that started after it. Nothing else (removals, unrelated writes) keeps one.
   */
  refused(request: number, threadId?: string): Promise<void>
  /**
   * Whether request `request` started before the latest refusal (or empty answer) for this computer or, with an id, for
   * that entry: its answer belongs to what was withdrawn, so it is neither shown nor saved.
   */
  outdated(request: number, threadId?: string): boolean
  remove(threadId: string): void
  /** Forgets every entry of this account and computer; the scope stays usable. */
  clear(): Promise<void>
  /** Forgets the entries of this account and computer that `keep` rejects. */
  retain(keep: (threadId: string) => boolean): Promise<void>
}

/**
 * How another kind of entry is kept in the same bounded store (bot chats use it): its own format
 * number, and how an entry is checked when read back. Rows name the entry in `threadId`.
 */
export interface CacheEntryKind<T extends { savedAt: number }> {
  format: number
  /** The entry from its saved JSON (`format` already checked), or undefined to drop it. */
  parse(value: Record<string, unknown>): T | undefined
}

export interface ThreadCacheOptions<T extends { savedAt: number } = CachedThread> {
  kind?: CacheEntryKind<T>
  maxThreads?: number
  maxBytes?: number
  maxThreadBytes?: number
  memoryThreads?: number
  now?: () => number
}

const keyOf = (accountId: string, nodeId: string, threadId: string) => JSON.stringify([accountId, nodeId, threadId])
const scopeOf = (accountId: string, nodeId: string) => JSON.stringify([accountId, nodeId])

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const THREAD_KIND: CacheEntryKind<CachedThread> = {
  format: THREAD_CACHE_FORMAT,
  parse(value) {
    if (!isObject(value.state) || !Array.isArray(value.state.messages) || typeof value.savedAt !== 'number') return undefined
    return { state: value.state as unknown as SavedThreadState, savedAt: value.savedAt }
  },
}

export class ThreadCache<T extends { savedAt: number } = CachedThread> {
  private readonly memory = new Map<string, T>()
  /** The newest entry written per key and not yet on the phone's storage; a removal drops it. */
  private readonly pending = new Map<string, T>()
  /** Raised for a key by every removal, so a read that started before it brings nothing back. */
  private readonly removals = new Map<string, number>()
  /** The last request number given out per account and computer (`begin`). */
  private readonly requests = new Map<string, number>()
  /** The request whose answer each entry written in this app run holds; saved copies from before hold 0. */
  private readonly savedUnder = new Map<string, number>()
  /** The latest refused request per account and computer, and per entry. */
  private readonly refusedAt = new Map<string, number>()
  /** Removals and clears whose deletion has not run yet: their old rows are not read back. */
  private readonly purging: Array<(key: string) => boolean> = []
  /** The keys each recent clear matched, by clear number, so a read that started before one that matched it brings nothing back. */
  private readonly clearLog: Array<(key: string) => boolean> = []
  private clears = 0
  private index?: Promise<Map<string, ThreadCacheRow>>
  /** Persistent writes and deletions run one at a time, in order. */
  private queue: Promise<void> = Promise.resolve()
  /** Raised by every clear, so sessions opened before it can no longer write. */
  private readonly revisions = new Map<string, number>()
  /** The scope of each account and computer until a clear ends it: asked for again, it is the same one. */
  private readonly scopes = new Map<string, { revision: string; scope: ThreadCacheScope<T> }>()
  private readonly maxThreads: number
  private readonly maxBytes: number
  private readonly maxThreadBytes: number
  private readonly memoryThreads: number
  private readonly now: () => number
  private readonly kind: CacheEntryKind<T>

  constructor(
    private readonly backend: ThreadCacheBackend | undefined,
    options: ThreadCacheOptions<T> = {},
  ) {
    this.kind = options.kind ?? (THREAD_KIND as unknown as CacheEntryKind<T>)
    this.maxThreads = options.maxThreads ?? THREAD_CACHE_MAX_THREADS
    this.maxBytes = options.maxBytes ?? THREAD_CACHE_MAX_BYTES
    this.maxThreadBytes = options.maxThreadBytes ?? THREAD_CACHE_MAX_THREAD_BYTES
    this.memoryThreads = options.memoryThreads ?? THREAD_CACHE_MEMORY_THREADS
    this.now = options.now ?? Date.now
  }

  scope(accountId: string, nodeId: string): ThreadCacheScope<T> {
    const revision = this.revision(accountId, nodeId)
    const open = this.scopes.get(scopeOf(accountId, nodeId))
    if (open?.revision === revision) return open.scope
    const scope = this.openScope(accountId, nodeId, revision)
    this.scopes.set(scopeOf(accountId, nodeId), { revision, scope })
    return scope
  }

  private openScope(accountId: string, nodeId: string, revision: string): ThreadCacheScope<T> {
    const current = () => this.revision(accountId, nodeId) === revision
    const outdated = (request: number, threadId?: string) =>
      request < (this.refusedAt.get(scopeOf(accountId, nodeId)) ?? 0) ||
      (threadId !== undefined && request < (this.refusedAt.get(keyOf(accountId, nodeId, threadId)) ?? 0))
    return {
      peek: (threadId) => (current() ? this.peek(keyOf(accountId, nodeId, threadId)) : undefined),
      read: async (threadId) => (current() ? this.read(keyOf(accountId, nodeId, threadId), current) : undefined),
      stored: async (threadId) => (current() ? this.read(keyOf(accountId, nodeId, threadId), current, true) : undefined),
      write: (threadId, entry, since, under) => {
        if (!current() || (since && !since())) return
        if (under !== undefined && outdated(under, threadId)) return
        // A copy saved from a later request is fresher than this answer.
        if (under !== undefined && (this.savedUnder.get(keyOf(accountId, nodeId, threadId)) ?? 0) > under) return
        this.write({ accountId, nodeId, threadId }, entry)
        this.savedUnder.set(keyOf(accountId, nodeId, threadId), under ?? 0)
      },
      mark: (threadId) => {
        const valid = this.mark(keyOf(accountId, nodeId, threadId))
        return () => current() && valid()
      },
      begin: () => {
        const scopeKey = scopeOf(accountId, nodeId)
        const next = (this.requests.get(scopeKey) ?? 0) + 1
        this.requests.set(scopeKey, next)
        return next
      },
      outdated: (request, threadId) => outdated(request, threadId),
      refused: (request, threadId) => {
        if (!current()) return Promise.resolve()
        // Recorded even when a newer copy survives: answers to requests that started earlier are withdrawn.
        const at = threadId === undefined ? scopeOf(accountId, nodeId) : keyOf(accountId, nodeId, threadId)
        this.refusedAt.set(at, Math.max(this.refusedAt.get(at) ?? 0, request))
        const newer = (id: string) => (this.savedUnder.get(keyOf(accountId, nodeId, id)) ?? 0) > request
        if (threadId === undefined) {
          // The copies kept are fixed now: a save made after the refusal changes nothing about what it drops.
          const prefix = scopeOf(accountId, nodeId).slice(0, -1) + ','
          const exempt = new Set<string>()
          for (const key of this.savedUnder.keys()) {
            if (!key.startsWith(prefix)) continue
            const id = (JSON.parse(key) as string[])[2]!
            if (newer(id)) exempt.add(id)
          }
          return this.clearScope(accountId, nodeId, (id) => exempt.has(id))
        }
        if (!newer(threadId)) this.remove([keyOf(accountId, nodeId, threadId)])
        return Promise.resolve()
      },
      remove: (threadId) => {
        if (current()) this.remove([keyOf(accountId, nodeId, threadId)])
      },
      clear: () => (current() ? this.clearScope(accountId, nodeId, () => false) : Promise.resolve()),
      retain: (keep) => (current() ? this.clearScope(accountId, nodeId, keep) : Promise.resolve()),
    }
  }

  private clearScope(accountId: string, nodeId: string, keep: (threadId: string) => boolean): Promise<void> {
    return this.clear(
      (row) => row.accountId === accountId && row.nodeId === nodeId && !keep(row.threadId),
      (key) => {
        const [account, node, id] = JSON.parse(key) as string[]
        return account === accountId && node === nodeId && !keep(id!)
      },
    )
  }

  /** Forgets every thread of the account, in memory and on the phone. */
  clearAccount(accountId: string): Promise<void> {
    this.bump(accountId)
    return this.clear((row) => row.accountId === accountId, (key) => JSON.parse(key)[0] === accountId)
  }

  /** Forgets every thread of one computer for the account. */
  clearComputer(accountId: string, nodeId: string): Promise<void> {
    this.bump(`${accountId}\n${nodeId}`)
    return this.clear(
      (row) => row.accountId === accountId && row.nodeId === nodeId,
      (key) => {
        const [account, node] = JSON.parse(key) as string[]
        return account === accountId && node === nodeId
      },
    )
  }

  /** Forgets every thread of the account's computers not in `keep`. */
  async retainComputers(accountId: string, keep: ReadonlySet<string>): Promise<void> {
    const nodes = new Set<string>()
    for (const row of (await this.rows()).values()) if (row.accountId === accountId && !keep.has(row.nodeId)) nodes.add(row.nodeId)
    for (const key of [...this.memory.keys(), ...this.pending.keys()]) {
      const [account, node] = JSON.parse(key) as string[]
      if (account === accountId && !keep.has(node!)) nodes.add(node!)
    }
    await Promise.all([...nodes].map((node) => this.clearComputer(accountId, node)))
  }

  /** Resolves once queued persistent writes have finished; for tests and measurements. */
  settle(): Promise<void> {
    return this.queue
  }

  /** Persisted sizes, for tests and measurements. */
  async usage(): Promise<{ threads: number; bytes: number }> {
    const rows = [...(await this.rows()).values()]
    return { threads: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0) }
  }

  private revision(accountId: string, nodeId: string): string {
    return `${this.revisions.get(accountId) ?? 0}:${this.revisions.get(`${accountId}\n${nodeId}`) ?? 0}`
  }

  private bump(key: string): void {
    this.revisions.set(key, (this.revisions.get(key) ?? 0) + 1)
  }

  private peek(key: string): T | undefined {
    const entry = this.memory.get(key)
    if (!entry) return undefined
    this.remember(key, entry)
    void this.touch(key)
    return entry
  }

  private async read(key: string, current: () => boolean, older = false): Promise<T | undefined> {
    const held = this.peek(key)
    if (held || !this.backend) return held
    // Being deleted: its old row must not come back into memory before the deletion runs.
    if (this.purging.some((match) => match(key))) return undefined
    const valid = this.mark(key)
    const stale = () => !valid()
    try {
      const row = (await this.rows()).get(key)
      if (!row) return undefined
      const text = await this.backend.get(key)
      const entry = text === undefined ? undefined : this.parse(text)
      if (!entry) {
        // The one written meanwhile replaces a broken one.
        if (!older || !this.memory.has(key)) this.remove([key])
        return undefined
      }
      if (!current() || stale()) return undefined
      // A write that landed while reading is newer.
      const newer = this.memory.get(key)
      if (newer) return older ? entry : newer
      this.remember(key, entry)
      void this.touch(key)
      return entry
    } catch {
      return undefined
    }
  }

  /** Whether no removal or clear has reached `key` since now: what started before one must not land after it. */
  private mark(key: string): () => boolean {
    const removals = this.removals.get(key) ?? 0
    const clears = this.clears
    return () =>
      (this.removals.get(key) ?? 0) === removals &&
      this.clears - clears <= this.clearLog.length &&
      !this.clearLog.slice(this.clearLog.length - (this.clears - clears)).some((match) => match(key))
  }

  private write(id: { accountId: string; nodeId: string; threadId: string }, entry: T): void {
    const key = keyOf(id.accountId, id.nodeId, id.threadId)
    const valid = this.mark(key)
    this.remember(key, entry)
    if (!this.backend) return
    const backend = this.backend
    this.pending.set(key, entry)
    this.enqueue(async () => {
      // A later write of the same thread replaces this one before it reaches the disk; a removal drops it.
      if (this.pending.get(key) !== entry) return
      this.pending.delete(key)
      const rows = await this.rows()
      // A removal or clear made while the index loaded wins over this write.
      if (!valid()) return
      const data = JSON.stringify({ ...entry, format: this.kind.format })
      const bytes = utf8(data).length
      if (bytes > this.maxThreadBytes) {
        if (rows.has(key)) {
          rows.delete(key)
          await backend.delete([key])
        }
        return
      }
      const row: ThreadCacheRow = { key, format: this.kind.format, ...id, bytes, usedAt: this.now(), savedAt: entry.savedAt }
      rows.set(key, row)
      await backend.put(row, data)
      await this.evict(rows, key)
    })
  }

  private remove(keys: string[]): void {
    for (const key of keys) {
      this.memory.delete(key)
      this.pending.delete(key)
      this.removals.set(key, (this.removals.get(key) ?? 0) + 1)
      this.savedUnder.delete(key)
    }
    if (!this.backend) return
    const backend = this.backend
    const removing = new Set(keys)
    const match = (key: string) => removing.has(key)
    this.purging.push(match)
    this.enqueue(async () => {
      try {
        const rows = await this.rows()
        for (const key of keys) rows.delete(key)
        await backend.delete(keys)
      } finally {
        this.settled(match)
      }
    })
  }

  private clear(matchRow: (row: ThreadCacheRow) => boolean, matchKey: (key: string) => boolean): Promise<void> {
    this.clears += 1
    this.purging.push(matchKey)
    this.clearLog.push(matchKey)
    if (this.clearLog.length > 64) this.clearLog.shift()
    for (const key of [...this.memory.keys()]) if (matchKey(key)) this.memory.delete(key)
    for (const key of [...this.pending.keys()]) if (matchKey(key)) this.pending.delete(key)
    for (const key of [...this.savedUnder.keys()]) if (matchKey(key)) this.savedUnder.delete(key)
    if (!this.backend) {
      this.settled(matchKey)
      return Promise.resolve()
    }
    const backend = this.backend
    return this.enqueue(async () => {
      try {
        const rows = await this.rows()
        const keys = [...rows.values()].filter(matchRow).map((row) => row.key)
        for (const key of keys) rows.delete(key)
        if (keys.length) await backend.delete(keys)
      } finally {
        this.settled(matchKey)
      }
    })
  }

  /** Drops least recently used threads until the count and size fit; `keep` was just written. */
  private async evict(rows: Map<string, ThreadCacheRow>, keep: string): Promise<void> {
    const ordered = [...rows.values()].filter((row) => row.key !== keep).sort((a, b) => a.usedAt - b.usedAt)
    let bytes = [...rows.values()].reduce((sum, row) => sum + row.bytes, 0)
    const drop: string[] = []
    while (ordered.length && (rows.size - drop.length > this.maxThreads || bytes > this.maxBytes)) {
      const row = ordered.shift()!
      drop.push(row.key)
      bytes -= row.bytes
    }
    if (!drop.length) return
    for (const key of drop) {
      rows.delete(key)
      this.memory.delete(key)
    }
    await this.backend!.delete(drop)
  }

  private touch(key: string): Promise<void> {
    if (!this.backend) return Promise.resolve()
    const backend = this.backend
    return this.enqueue(async () => {
      const row = (await this.rows()).get(key)
      if (!row) return
      row.usedAt = this.now()
      await backend.touch(row)
    })
  }

  /** Keeps the entry in memory as the most recent, dropping the oldest beyond the limit. */
  private remember(key: string, entry: T): void {
    this.memory.delete(key)
    this.memory.set(key, entry)
    while (this.memory.size > this.memoryThreads) this.memory.delete(this.memory.keys().next().value!)
  }

  private rows(): Promise<Map<string, ThreadCacheRow>> {
    if (!this.index) {
      const backend = this.backend
      this.index = (async () => {
        const rows = new Map<string, ThreadCacheRow>()
        if (!backend) return rows
        try {
          const stale: string[] = []
          for (const row of await backend.rows()) {
            if (row.format === this.kind.format && typeof row.key === 'string') rows.set(row.key, row)
            else if (typeof row.key === 'string') stale.push(row.key)
          }
          if (stale.length) await backend.delete(stale)
        } catch {
          // An unreadable store starts empty; writes try again.
        }
        return rows
      })()
    }
    return this.index
  }

  private parse(text: string): T | undefined {
    try {
      const value: unknown = JSON.parse(text)
      return isObject(value) && value.format === this.kind.format ? this.kind.parse(value) : undefined
    } catch {
      return undefined
    }
  }

  private settled(match: (key: string) => boolean): void {
    const index = this.purging.indexOf(match)
    if (index >= 0) this.purging.splice(index, 1)
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task).catch(() => undefined)
    this.queue = run
    return run
  }
}

/** Entries kept in plain maps: for tests, and when IndexedDB is unavailable. */
export function memoryThreadCacheBackend(): ThreadCacheBackend & { data: Map<string, string>; index: Map<string, ThreadCacheRow> } {
  const data = new Map<string, string>()
  const index = new Map<string, ThreadCacheRow>()
  return {
    data,
    index,
    rows: async () => [...index.values()].map((row) => ({ ...row })),
    get: async (key) => data.get(key),
    put: async (row, text) => {
      index.set(row.key, { ...row })
      data.set(row.key, text)
    },
    touch: async (row) => {
      if (index.has(row.key)) index.set(row.key, { ...row })
    },
    delete: async (keys) => {
      for (const key of keys) {
        index.delete(key)
        data.delete(key)
      }
    },
  }
}

export const THREAD_CACHE_DB = 'mousse-thread-cache'
/** Raising it drops every store on the next open. */
const DB_VERSION = 1
const ROWS = 'rows'
const DATA = 'data'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'))
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'))
  })
}

/** The webview's IndexedDB, or undefined when it has none. */
export function indexedDbThreadCacheBackend(factory: IDBFactory | undefined = safeIndexedDb(), name = THREAD_CACHE_DB): ThreadCacheBackend | undefined {
  if (!factory) return undefined
  let opened: Promise<IDBDatabase> | undefined
  const db = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(name, DB_VERSION)
      req.onupgradeneeded = () => {
        const database = req.result
        for (const name of [...database.objectStoreNames]) database.deleteObjectStore(name)
        database.createObjectStore(ROWS, { keyPath: 'key' })
        database.createObjectStore(DATA)
      }
      req.onsuccess = () => {
        const database = req.result
        // Another tab opening a newer version closes this one; the next call opens again.
        database.onversionchange = () => {
          database.close()
          opened = undefined
        }
        resolve(database)
      }
      req.onerror = () => reject(req.error ?? new Error('IndexedDB is unavailable.'))
      req.onblocked = () => reject(new Error('IndexedDB is blocked.'))
    })
    opened.catch(() => {
      opened = undefined
    })
    return opened
  }
  return {
    async rows() {
      const tx = (await db()).transaction(ROWS, 'readonly')
      return (await request(tx.objectStore(ROWS).getAll())) as ThreadCacheRow[]
    },
    async get(key) {
      const tx = (await db()).transaction(DATA, 'readonly')
      const value: unknown = await request(tx.objectStore(DATA).get(key))
      return typeof value === 'string' ? value : undefined
    },
    async put(row, data) {
      const tx = (await db()).transaction([ROWS, DATA], 'readwrite')
      tx.objectStore(ROWS).put(row)
      tx.objectStore(DATA).put(data, row.key)
      await done(tx)
    },
    async touch(row) {
      const tx = (await db()).transaction(ROWS, 'readwrite')
      tx.objectStore(ROWS).put(row)
      await done(tx)
    },
    async delete(keys) {
      const tx = (await db()).transaction([ROWS, DATA], 'readwrite')
      for (const key of keys) {
        tx.objectStore(ROWS).delete(key)
        tx.objectStore(DATA).delete(key)
      }
      await done(tx)
    },
  }
}

function safeIndexedDb(): IDBFactory | undefined {
  try {
    return typeof indexedDB === 'undefined' ? undefined : indexedDB
  } catch {
    return undefined
  }
}
