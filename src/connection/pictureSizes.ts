// The sizes the computer says a message's pictures have (a bot's message, `pictures`; a thread's reply, `shownPictures`),
// so each has its place before a byte of it arrives. By the picture's place: its path, or its address on the web.

export type PictureSizes = Record<string, { width: number; height: number }>

const side = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

/** The sizes in `entries`, each a place and what the computer says of the picture there; undefined when none has one. */
export function pictureSizes(entries: ReadonlyArray<readonly [unknown, unknown]>): PictureSizes | undefined {
  const sizes = entries.flatMap(([place, info]) => {
    const { width, height } = (info ?? {}) as { width?: unknown; height?: unknown }
    return typeof place === 'string' && place && side(width) && side(height) ? [[place, { width, height }] as const] : []
  })
  return sizes.length ? Object.fromEntries(sizes) : undefined
}

/** The sizes of the picture files a thread's reply shows, from what its computer keeps of them (`shownPictures`). */
export const shownPictureSizes = (value: unknown): PictureSizes | undefined =>
  Array.isArray(value) ? pictureSizes(value.map((picture) => [(picture as { path?: unknown } | null)?.path, picture])) : undefined
