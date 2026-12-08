// A durable outbox for thread sends over an engine pairing. A send is saved with a stable request id and idem key
// before it leaves, so a reconnect can ask the computer whether it took it (`orchestrator.sendAccepted`, then the
// call's own result) and send it again only when it did not: never lost, never sent twice.
import { newId } from '../canonical'
import { NetError } from '../errors'
import type { RpcOptions } from '../session'

export interface OutboxEntry {
  /** The request id (`clientRequestId`), kept across retries. */
  id: string
  idem: string
  threadId: string
  params: Record<string, unknown>
  createdAt: number
  attempts: number
}

export interface OutboxStorage {
  load(): Promise<OutboxEntry[]>
  put(entry: OutboxEntry): Promise<void>
  delete(id: string): Promise<void>
}

export class MemoryOutboxStorage implements OutboxStorage {
  readonly entries = new Map<string, OutboxEntry>()
  async load(): Promise<OutboxEntry[]> {
    return [...this.entries.values()].map((entry) => structuredClone(entry))
  }
  async put(entry: OutboxEntry): Promise<void> {
    this.entries.set(entry.id, structuredClone(entry))
  }
  async delete(id: string): Promise<void> {
    this.entries.delete(id)
  }
}

/** The default storage: one IndexedDB object store, keyed by request id, per computer. */
export class IndexedDbOutboxStorage implements OutboxStorage {
  private db?: Promise<IDBDatabase>
  constructor(
    private readonly scope: string,
    private readonly factory: IDBFactory = indexedDB,
  ) {}

  async load(): Promise<OutboxEntry[]> {
    const all = await this.request<OutboxEntry[]>('readonly', (store) => store.getAll())
    return all.filter((entry) => (entry as OutboxEntry & { scope?: string }).scope === this.scope).map(({ ...entry }) => {
      delete (entry as { scope?: string }).scope
      delete (entry as { key?: string }).key
      return entry
    })
  }
  async put(entry: OutboxEntry): Promise<void> {
    await this.request('readwrite', (store) => store.put({ ...entry, scope: this.scope, key: `${this.scope}:${entry.id}` }))
  }
  async delete(id: string): Promise<void> {
    await this.request('readwrite', (store) => store.delete(`${this.scope}:${id}`))
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open('mousse-send-outbox', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('sends', { keyPath: 'key' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'))
    })
    return this.db
  }

  private async request<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await this.open()
    return new Promise<T>((resolve, reject) => {
      const request = run(db.transaction('sends', mode).objectStore('sends'))
      request.onsuccess = () => resolve(request.result as T)
      request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
    })
  }
}

export type OutboxRpc = (method: string, params: unknown, options?: RpcOptions) => Promise<unknown>

export interface SendOutboxOptions {
  storage: OutboxStorage
  /** Calls on the current link (`RoutedSessionLink.rpc`). */
  rpc: OutboxRpc
  /** The result of an earlier call by id (`EngineClient.rpcResult`), when the computer kept it. */
  rpcResult?: (id: string) => Promise<unknown>
  now?: () => number
  sendDeadlineMs?: number
}

/** Link losses: the send stays saved and is checked on reconnect. */
const UNSETTLED = new Set(['peer_offline', 'route_unreachable', 'deadline_exceeded', 'cancelled', 'rate_limited', 'outcome_uncertain'])

export class SendOutbox {
  private readonly inflight = new Map<string, Promise<unknown>>()
  constructor(private readonly options: SendOutboxOptions) {}

  /** Saves the send, then sends it. A link loss leaves it saved (it rejects); a refusal removes it. */
  async send(threadId: string, params: Record<string, unknown>): Promise<unknown> {
    const entry: OutboxEntry = {
      id: newId('rpc'),
      idem: crypto.randomUUID(),
      threadId,
      params: { ...params, threadId },
      createdAt: (this.options.now ?? Date.now)(),
      attempts: 0,
    }
    await this.options.storage.put(entry)
    return this.attempt(entry)
  }

  async pending(): Promise<OutboxEntry[]> {
    return (await this.options.storage.load()).sort((a, b) => a.createdAt - b.createdAt)
  }

  /**
   * After a reconnect: each saved send the computer already took is cleared; the others are sent again with their
   * own id and idem key, oldest first. Answers what each one became.
   */
  async recover(): Promise<Array<{ id: string; outcome: 'accepted' | 'sent' | 'failed' | 'kept'; error?: Error }>> {
    const report: Array<{ id: string; outcome: 'accepted' | 'sent' | 'failed' | 'kept'; error?: Error }> = []
    for (const entry of await this.pending()) {
      if (this.inflight.has(entry.id)) continue
      try {
        if (await this.accepted(entry)) {
          await this.options.storage.delete(entry.id)
          report.push({ id: entry.id, outcome: 'accepted' })
          continue
        }
        await this.attempt(entry)
        report.push({ id: entry.id, outcome: 'sent' })
      } catch (error) {
        const failure = error instanceof Error ? error : new NetError('internal')
        report.push({ id: entry.id, outcome: failure instanceof NetError && UNSETTLED.has(failure.code) ? 'kept' : 'failed', error: failure })
        // Later sends wait for this one so their order holds.
        if (failure instanceof NetError && UNSETTLED.has(failure.code)) break
      }
    }
    return report
  }

  private async accepted(entry: OutboxEntry): Promise<boolean> {
    try {
      const value = await this.options.rpc('orchestrator.sendAccepted', { threadId: entry.threadId, clientRequestId: entry.id })
      if (value && typeof value === 'object' && (value as { accepted?: unknown }).accepted === true) return true
      if (value === true) return true
      return false
    } catch (error) {
      if (error instanceof NetError && UNSETTLED.has(error.code)) throw error
      if (!this.options.rpcResult) return false
      try {
        await this.options.rpcResult(entry.id)
        return true
      } catch (inner) {
        if (inner instanceof NetError && UNSETTLED.has(inner.code)) throw inner
        return false
      }
    }
  }

  private attempt(entry: OutboxEntry): Promise<unknown> {
    const running = (async () => {
      entry.attempts += 1
      await this.options.storage.put(entry)
      try {
        const result = await this.options.rpc('orchestrator.send', entry.params, {
          id: entry.id,
          idem: entry.idem,
          ...(this.options.sendDeadlineMs ? { deadlineMs: this.options.sendDeadlineMs } : {}),
        })
        await this.options.storage.delete(entry.id)
        return result
      } catch (error) {
        if (!(error instanceof NetError && UNSETTLED.has(error.code))) await this.options.storage.delete(entry.id)
        throw error
      }
    })()
    this.inflight.set(entry.id, running)
    void running.then(
      () => this.inflight.delete(entry.id),
      () => this.inflight.delete(entry.id),
    )
    return running
  }
}
