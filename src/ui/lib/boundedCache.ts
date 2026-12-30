/**
 * A small least-recently-used cache with an entry limit and a size budget (in whatever unit `sizeOf`
 * counts, usually string length). Used to reuse parsed Markdown and highlighted code when the same
 * text is drawn again after its view was unmounted, without letting a long session grow memory.
 */
export class BoundedCache<K, V> {
  private readonly entries = new Map<K, { value: V; size: number }>()
  private total = 0

  constructor(
    readonly maxEntries: number,
    readonly maxSize: number,
    private readonly sizeOf: (key: K, value: V) => number,
  ) {}

  get size(): number { return this.entries.size }
  get totalSize(): number { return this.total }

  keys(): K[] { return [...this.entries.keys()] }

  get(key: K): V | undefined {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  /** Keeps the value unless it alone is over the size budget; the least recently used go first. */
  set(key: K, value: V): void {
    const size = this.sizeOf(key, value)
    this.delete(key)
    if (size > this.maxSize) return
    this.entries.set(key, { value, size })
    this.total += size
    for (const [oldest, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.total <= this.maxSize) break
      this.entries.delete(oldest)
      this.total -= entry.size
    }
  }

  delete(key: K): void {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.total -= entry.size
  }

  clear(): void {
    this.entries.clear()
    this.total = 0
  }
}
