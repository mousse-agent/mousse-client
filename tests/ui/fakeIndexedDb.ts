/**
 * Just enough of IndexedDB for one object store: open with an upgrade, then get, put and delete by key. `holdWrites`
 * keeps puts and deletes waiting, in order, until `releaseWrites`: a slow store.
 */
export function fakeIndexedDb() {
  const rows = new Map<string, unknown>()
  let created = false
  let held: Array<() => void> | undefined
  const request = <T>(result: () => T, write = false) => {
    const pending: { result?: T; onsuccess?: () => void; onerror?: () => void } = {}
    const settle = () => {
      pending.result = result()
      pending.onsuccess?.()
    }
    if (write && held) held.push(settle)
    else queueMicrotask(settle)
    return pending
  }
  const store = {
    get: (key: string) => request(() => rows.get(key)),
    put: (value: unknown, key: string) => request(() => { rows.set(key, value); return key }, true),
    delete: (key: string) => request(() => { rows.delete(key); return undefined }, true),
  }
  const db = {
    createObjectStore: () => { created = true; return store },
    transaction: () => ({ objectStore: () => { if (!created) throw new Error('no store'); return store } }),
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
