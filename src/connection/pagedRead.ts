// Reading a file from the computer in pages: once the first page names the size, the rest are asked for a few at once
// and handed over in order, as the desktop reads another computer's bot files (`remoteBotFiles.ts`, `rest`). One page
// at a time waits a whole round trip per page, which over a relay is most of the time a file takes.
import { Gate } from '../net/gate'

export { Gate }

/**
 * Asks for the page at each of `offsets` with `get`, up to `atOnce` at a time (and within `gate`), and hands each to
 * `use` in order. A page that fails stops the read with its error; pages still on their way are not waited for.
 */
export async function readInOrder<P>(
  offsets: readonly number[],
  get: (offset: number) => Promise<P>,
  use: (page: P, offset: number) => Promise<void> | void,
  options: { atOnce: number; gate?: Gate; first?: boolean; signal?: AbortSignal; stopped?: () => Error },
): Promise<void> {
  // Only the pages on their way are kept: one handed over is let go, so a long read holds no more than its window.
  const asked = new Map<number, Promise<P>>()
  let stop = false
  // The first page to fail ends the read at once, even while an earlier one is still on its way. Each wait has its own
  // way to be woken, dropped once it settles, so nothing keeps a page that was handed over.
  let failure: { error: unknown } | undefined
  let wake: ((error: unknown) => void) | undefined
  const fail = (error: unknown) => {
    failure ??= { error }
    wake?.(error)
  }
  const ask = (index: number) => {
    const offset = offsets[index]!
    // A read that already ended, or whose page just failed, asks for nothing more, even from a page queued behind the
    // gate: the failure is noted before the gate lets the next one in.
    const fetch = () =>
      stop
        ? Promise.reject(new Error('stopped'))
        : get(offset).catch((error: unknown) => {
            stop = true
            fail(error)
            throw error
          })
    const page = options.gate ? options.gate.run(fetch, options.first) : fetch()
    // Read in order below: one that fails before its turn is not left unheard.
    page.catch(() => undefined)
    asked.set(index, page)
  }
  const atOnce = Math.max(1, options.atOnce)
  try {
    for (let index = 0; index < Math.min(atOnce, offsets.length); index++) ask(index)
    for (let index = 0; index < offsets.length; index++) {
      if (options.signal?.aborted) throw options.stopped?.() ?? new Error('Stopped.')
      if (failure) throw failure.error
      const pending = asked.get(index)!
      asked.delete(index)
      let page: P
      try {
        page = await new Promise<P>((resolve, reject) => {
          wake = reject
          pending.then(resolve, reject)
        })
      } finally {
        wake = undefined
      }
      if (index + atOnce < offsets.length) ask(index + atOnce)
      await use(page, offsets[index]!)
    }
  } finally {
    stop = true
  }
}

/** The offsets of the pages after a first page of `step` bytes, to `size`. */
export function restOffsets(step: number, size: number): number[] {
  const offsets: number[] = []
  if (step <= 0) return offsets
  for (let offset = step; offset < size; offset += step) offsets.push(offset)
  return offsets
}
