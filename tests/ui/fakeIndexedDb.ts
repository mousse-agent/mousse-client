/**
 * Just enough of IndexedDB for one object store: open with an upgrade, then get, put and delete by key, or clear it all; a
 * transaction completes after its request. `holdWrites`
 * keeps puts and deletes waiting, in order, until `releaseWrites`: a slow store.
 */
export function fakeIndexedDb() {
  const rows = new Map<string, unknown>()
  let created = false
  let held: Array<() => void> | undefined
  type Transaction = { oncomplete?: () => void; onabort?: () => void }
  // A transaction completes once its request is done, as one-request transactions do.
  const request = <T>(transaction: Transaction, result: () => T, write = false) => {
    const pending: { result?: T; onsuccess?: () => void; onerror?: () => void } = {}
    const settle = () => {
      pending.result = result()
      pending.onsuccess?.()
      queueMicrotask(() => transaction.oncomplete?.())
    }
    if (write && held) held.push(settle)
    else queueMicrotask(settle)
    return pending
  }
  const storeOf = (transaction: Transaction) => ({
    get: (key: string) => request(transaction, () => rows.get(key)),
    put: (value: unknown, key: string) => request(transaction, () => { rows.set(key, value); return key }, true),
    delete: (key: string) => request(transaction, () => { rows.delete(key); return undefined }, true),
    clear: () => request(transaction, () => { rows.clear(); return undefined }, true),
  })
  const db = {
    createObjectStore: () => { created = true; return storeOf({}) },
    transaction: () => {
      const transaction: Transaction & { objectStore?: () => ReturnType<typeof storeOf> } = {}
      transaction.objectStore = () => { if (!created) throw new Error('no store'); return storeOf(transaction) }
      return transaction
    },
  }
  return {
    rows,
    holdWrites: () => { held ??= [] },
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
