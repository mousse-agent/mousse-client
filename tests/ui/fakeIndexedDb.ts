/**
 * Just enough of IndexedDB for one object store: open with an upgrade, then get, put, delete and count by key, list the keys, or clear it all; a
 * transaction completes after its request. `holdWrites`
 * keeps puts and deletes waiting, in order, until `releaseWrites`: a slow store. `holdReads` answers reads with what
 * the store held when they were made, once `releaseReads` is called: a slow read, made before what changes the store after.
 *
 * `ordered`: transactions run one at a time, in the order they were made, each with all its requests (also those made
 * from a request's `onsuccess`), as IndexedDB runs transactions on one store when one of them writes. Not with `holdWrites`.
 */
export function fakeIndexedDb({ ordered = false }: { ordered?: boolean } = {}) {
  const rows = new Map<string, unknown>()
  let created = false
  let held: Array<() => void> | undefined
  let heldReads: Array<() => void> | undefined
  type Transaction = { oncomplete?: () => void; onabort?: () => void; waiting: Array<() => void>; running?: boolean; closing?: boolean }
  /** Ordered: the transactions not done yet, the first one running. */
  const line: Transaction[] = []
  const step = (transaction: Transaction) => {
    if (line[0] !== transaction || transaction.running || transaction.closing) return
    const next = transaction.waiting.shift()
    if (next) {
      transaction.running = true
      queueMicrotask(next)
      return
    }
    transaction.closing = true
    queueMicrotask(() => {
      transaction.closing = false
      if (transaction.waiting.length) return step(transaction)
      line.shift()
      transaction.oncomplete?.()
      if (line[0]) step(line[0])
    })
  }
  // A transaction completes once its request is done, as one-request transactions do.
  const request = <T>(transaction: Transaction, result: () => T, write = false) => {
    const pending: { result?: T; onsuccess?: () => void; onerror?: () => void } = {}
    const settle = () => {
      pending.result = result()
      pending.onsuccess?.()
      if (ordered) {
        transaction.running = false
        step(transaction)
      } else queueMicrotask(() => transaction.oncomplete?.())
    }
    if (ordered) {
      transaction.waiting.push(settle)
      step(transaction)
    } else if (write && held) held.push(settle)
    else if (!write && heldReads) {
      const value = result()
      heldReads.push(() => {
        pending.result = value
        pending.onsuccess?.()
        queueMicrotask(() => transaction.oncomplete?.())
      })
    } else queueMicrotask(settle)
    return pending
  }
  const storeOf = (transaction: Transaction) => ({
    get: (key: string) => request(transaction, () => rows.get(key)),
    put: (value: unknown, key: string) => request(transaction, () => { rows.set(key, value); return key }, true),
    delete: (key: string) => request(transaction, () => { rows.delete(key); return undefined }, true),
    getAllKeys: () => request(transaction, () => [...rows.keys()]),
    count: (key: string) => request(transaction, () => (rows.has(key) ? 1 : 0)),
    clear: () => request(transaction, () => { rows.clear(); return undefined }, true),
  })
  const db = {
    createObjectStore: () => { created = true; return storeOf({ waiting: [] }) },
    transaction: () => {
      const transaction: Transaction & { objectStore?: () => ReturnType<typeof storeOf> } = { waiting: [] }
      if (ordered) line.push(transaction)
      transaction.objectStore = () => { if (!created) throw new Error('no store'); return storeOf(transaction) }
      return transaction
    },
  }
  return {
    rows,
    holdWrites: () => { held ??= [] },
    holdReads: () => { heldReads ??= [] },
    releaseReads: () => {
      const waiting = heldReads ?? []
      heldReads = undefined
      for (const settle of waiting) settle()
    },
    releaseWrites: () => {
      const waiting = held ?? []
      held = undefined
      for (const settle of waiting) settle()
    },
    factory: {
      open: () => {
        const opening: { result?: typeof db; onupgradeneeded?: () => void; onsuccess?: () => void } = {}
        queueMicrotask(() => {
          opening.result = db
          if (!created) opening.onupgradeneeded?.()
          opening.onsuccess?.()
        })
        return opening
      },
    },
  }
}
