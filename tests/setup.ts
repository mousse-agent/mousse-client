export {}

if (typeof window !== 'undefined') {
  await import('@testing-library/jest-dom/vitest')
  // Toasts live in one module-wide stack: each test starts with none.
  const { afterEach } = await import('vitest')
  const { resetToasts } = await import('../src/ui/toast/toastStore')
  // Thread messages on their way live in one module-wide store too, and so do upload progress counts.
  const { resetOutgoing } = await import('../src/ui/lib/outgoingMessages')
  const { resetUploads } = await import('../src/connection/uploadProgress')
  afterEach(() => {
    resetToasts()
    resetOutgoing()
    resetUploads()
  })
  if (!window.crypto || !window.crypto.subtle) {
    Object.defineProperty(window, 'crypto', {
      value: globalThis.crypto,
      writable: true,
      configurable: true
    })
  }
  if (!window.WebSocket && typeof globalThis.WebSocket !== 'undefined') {
    Object.defineProperty(window, 'WebSocket', {
      value: globalThis.WebSocket,
      writable: true,
      configurable: true
    })
  }
  // Newer Node versions ship their own localStorage getter, which can shadow jsdom's and throw.
  // Fall back to an in-memory Storage when the one we see does not work.
  const storageWorks = (): boolean => {
    try {
      const storage = window.localStorage
      if (!storage || typeof storage.getItem !== 'function') return false
      storage.setItem('__probe__', '1')
      storage.removeItem('__probe__')
      storage.clear()
      return true
    } catch {
      return false
    }
  }
  if (!storageWorks()) {
    class MemoryStorage implements Storage {
      private items = new Map<string, string>()
      get length(): number { return this.items.size }
      clear(): void { this.items.clear() }
      getItem(key: string): string | null { return this.items.get(String(key)) ?? null }
      key(index: number): string | null { return [...this.items.keys()][index] ?? null }
      removeItem(key: string): void { this.items.delete(String(key)) }
      setItem(key: string, value: string): void { this.items.set(String(key), String(value)) }
    }
    const storage = new MemoryStorage()
    for (const target of [window, globalThis]) {
      Object.defineProperty(target, 'localStorage', { value: storage, writable: true, configurable: true })
    }
  }
}
