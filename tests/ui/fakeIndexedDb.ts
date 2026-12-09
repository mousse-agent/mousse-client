/** Just enough of IndexedDB for one object store: open with an upgrade, then get, put and delete by key. */
export function fakeIndexedDb() {
  const rows = new Map<string, unknown>()
  let created = false
  const request = <T>(result: () => T) => {
    const pending: { result?: T; onsuccess?: () => void; onerror?: () => void } = {}
    queueMicrotask(() => {
      pending.result = result()
      pending.onsuccess?.()
    })
    return pending
  }
  const store = {
    get: (key: string) => request(() => rows.get(key)),
    put: (value: unknown, key: string) => request(() => { rows.set(key, value); return key }),
    delete: (key: string) => request(() => { rows.delete(key); return undefined }),
  }
  const db = {
    createObjectStore: () => { created = true; return store },
    transaction: () => ({ objectStore: () => { if (!created) throw new Error('no store'); return store } }),
  }
  return {
    rows,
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
