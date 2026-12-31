// The box of a picture in a reply, the same in a thread and in a bot's chat (`.m-md-picture`, replyImages.css).
import { useContext, useState, type CSSProperties, type SyntheticEvent } from 'react'
import { BoundedCache } from '../lib/boundedCache'
import { ReplyPictures } from './replyImageSources'

/** A picture's own size, in pixels. */
export interface PictureSize {
  width: number
  height: number
}

/** A picture up to this tall is an icon or a badge: it stays in its line of words. */
export const IN_LINE_HEIGHT = 48

/**
 * The box of a picture of `size`: a line of its own in the picture's shape, or a place in the line for a tiny one.
 * Without a size, a fixed box the picture is fitted into whole.
 */
export function pictureFrame(size?: PictureSize): { className: string; style?: CSSProperties } {
  if (!size) return { className: 'm-md-picture' }
  return {
    className: `m-md-picture is-sized${size.height <= IN_LINE_HEIGHT ? ' is-in-line' : ''}`,
    style: { '--w': size.width, '--h': size.height } as CSSProperties,
  }
}

/** Sizes of the pictures threads showed, by picture. */
const shownSizes = new BoundedCache<string, PictureSize>(500, 200_000, (key) => key.length)

/** Addresses that usually are a badge or an icon: the computer says no size for a picture from the web. */
export const LIKELY_IN_LINE = /\.svg\b|badge|shields\.io|favicon|\bicons?\b/i

/**
 * The box of a thread's picture, which keeps its place while it is read, once shown and when it can't be. Its shape is
 * the one its reply says it has (`ReplyPictures`, by `path`), or the one it had when last shown. One neither knows (a
 * reply from before the computer kept sizes, a picture from the web) keeps the fixed box once drawn (`is-drawn`), unless
 * it is tiny or its reply was still being written. `src`, for one from the web: a likely badge waits in its line, and
 * takes a line of its own only if it turns out large.
 */
export function useShownFrame(key: string, { src = '', path = '' }: { src?: string; path?: string }) {
  const reply = useContext(ReplyPictures)
  const [writing] = useState(reply.writing)
  // Chosen for good once the picture is drawn: null is the fixed box.
  const [chosen, setChosen] = useState<PictureSize | null | undefined>(() => shownSizes.get(key))
  const size = chosen === undefined ? reply.sizes?.[path] : chosen ?? undefined
  const inLine = !size && LIKELY_IN_LINE.test(src)
  return {
    ...(inLine ? { className: 'm-md-picture is-in-line' } : chosen === null ? { className: 'm-md-picture is-drawn' } : pictureFrame(size)),
    onLoad({ currentTarget: { naturalWidth: width, naturalHeight: height } }: SyntheticEvent<HTMLImageElement>) {
      if (!width || !height) return
      shownSizes.set(key, { width, height })
      if (chosen === undefined) setChosen(size ?? (inLine || writing || height <= IN_LINE_HEIGHT ? { width, height } : null))
    },
  }
}
