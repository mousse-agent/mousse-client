// The order in which requests to one computer go out.

/** Runs at most `max` jobs at once; the rest wait their turn in order. One per computer keeps a big batch under its session's request limit. */
export function limiter(max: number): <T>(job: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting: Array<() => void> = []
  return async <T>(job: () => Promise<T>): Promise<T> => {
    // A slot is taken now, or handed over by a finished job: it is never free between the two for a newcomer to take.
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    else active += 1
    try {
      return await job()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active -= 1
    }
  }
}

/** Runs each key's jobs one after another, in the order asked: a thread's changes reach its computer in turn. */
export function serializer(): <T>(key: string, job: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>()
  return <T>(key: string, job: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(job, job)
    const tail = run.catch(() => undefined)
    tails.set(key, tail)
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
    return run
  }
}
