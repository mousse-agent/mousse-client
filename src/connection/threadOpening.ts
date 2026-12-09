import type { ThreadOpening } from './types'

/** An open that settles with `opened`, and can be left before it does with `release`. */
export function withRelease(opened: Promise<() => void>, release: () => void): ThreadOpening {
  return Object.assign(opened, { release })
}
