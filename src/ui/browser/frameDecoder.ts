// Decodes the Browser screen's pictures off the bytes, bounded: at most one decode at a time, and only the newest
// picture waits for it. Pictures come faster than a slow phone decodes them at 15 to 30 a second; the ones in between
// are skipped, never queued. Each picture is acked when its bytes are whole (`ThreadViewStream`), not here.
import type { BrowserPicture } from '../../connection/threadPanels'

/** A decoded image that holds memory until closed (an `ImageBitmap`). */
export interface Closable {
  close?(): void
}

/** A picture on screen: its record (number, page, stillness, the page's size it shows) and its decoded image. */
export interface DecodedPicture<T extends Closable> {
  picture: BrowserPicture
  image: T
}

export class LatestPictureDecoder<T extends Closable> {
  private busy = false
  private waiting?: BrowserPicture
  private shown?: DecodedPicture<T>
  private stopped = false

  constructor(
    private readonly decode: (picture: BrowserPicture) => Promise<T>,
    private readonly show: (shown: DecodedPicture<T>) => void,
  ) {}

  /** A new picture: decoded now, or kept as the one next in place of any older one still waiting. */
  push(picture: BrowserPicture): void {
    if (this.stopped) return
    if (this.busy) {
      this.waiting = picture
      return
    }
    void this.run(picture)
  }

  /** Stops decoding and frees the image on screen. */
  stop(): void {
    this.stopped = true
    this.waiting = undefined
    this.shown?.image.close?.()
    this.shown = undefined
  }

  private async run(picture: BrowserPicture): Promise<void> {
    this.busy = true
    let image: T | undefined
    try {
      image = await this.decode(picture)
    } catch {
      // A picture that does not decode is skipped; the next one shows.
    }
    this.busy = false
    if (this.stopped) {
      image?.close?.()
      return
    }
    if (image) {
      // Newer than the one on screen: it shows, and the one it replaces is freed.
      const replaced = this.shown
      this.shown = { picture, image }
      this.show(this.shown)
      if (replaced && replaced.image !== image) replaced.image.close?.()
    }
    const next = this.waiting
    this.waiting = undefined
    if (next) void this.run(next)
  }
}

/** Decodes a picture to an `ImageBitmap`; a type it cannot read from bytes (the demo's SVG) goes through an image. */
export async function decodePicture(picture: BrowserPicture): Promise<ImageBitmap> {
  const blob = new Blob([picture.bytes as BlobPart], { type: picture.type })
  try {
    return await createImageBitmap(blob)
  } catch (error) {
    if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') throw error
    const url = URL.createObjectURL(blob)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      return await createImageBitmap(image)
    } finally {
      URL.revokeObjectURL(url)
    }
  }
}

/** Whether this WebView decodes pictures to bitmaps; without it the screen shows each from an object address. */
export const decodesBitmaps = (): boolean => typeof createImageBitmap === 'function'
