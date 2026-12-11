// A picked video's poster frame and length, read on the phone before it is sent: the video is opened from its object
// URL, sought a moment in, and that frame drawn small. A platform that cannot decode it (or takes too long) gets
// neither, and the tile shows a film glyph instead.

/** Shorter side of the poster, in pixels: sharp in an 88 px tile and in a bot chat's larger picture box. */
const POSTER_SIDE = 360
/** How long reading may take before the tile settles for the glyph. */
const READ_TIMEOUT_MS = 6000

export interface VideoPreview {
  poster?: string
  durationMs?: number
}

const previews = new WeakMap<Blob, Promise<VideoPreview>>()
const known = new WeakMap<Blob, VideoPreview>()

/**
 * A file's poster and length, read once however many places show it (the composer's tile, then the message on its way
 * and the sent message): the second asks find it ready.
 */
export function videoPreviewOf(file: Blob): Promise<VideoPreview> {
  let reading = previews.get(file)
  if (!reading) {
    reading = readVideoPreview(file).then((preview) => { known.set(file, preview); return preview })
    previews.set(file, reading)
  }
  return reading
}

/** What `videoPreviewOf` read of the file, once it has. */
export function knownVideoPreview(file: Blob): VideoPreview | undefined {
  return known.get(file)
}

export function readVideoPreview(file: Blob, timeoutMs = READ_TIMEOUT_MS): Promise<VideoPreview> {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return Promise.resolve({})
  const url = URL.createObjectURL(file)
  return readVideoPreviewAt(url, timeoutMs).finally(() => URL.revokeObjectURL(url))
}

/** A poster and length read from a video at an address the WebView plays (a file on the phone, a blob URL). */
export function readVideoPreviewAt(url: string, timeoutMs = READ_TIMEOUT_MS): Promise<VideoPreview> {
  return grabFrame(url, POSTER_SIDE, timeoutMs).then(({ canvas, durationMs }) => {
    const poster = canvas?.toDataURL('image/jpeg', 0.72)
    return { ...(poster?.startsWith('data:image/jpeg') ? { poster } : {}), ...(durationMs ? { durationMs } : {}) }
  })
}

/** The video's frame the poster shows, at its full size, as a PNG (Save frame); undefined when it can't be drawn. */
export async function videoFrame(url: string, timeoutMs = READ_TIMEOUT_MS * 2): Promise<Blob | undefined> {
  const { canvas } = await grabFrame(url, Infinity, timeoutMs)
  if (!canvas) return undefined
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? undefined), 'image/png'))
}

/** Opens the video, seeks a moment in and draws that frame with its shorter side at most `side` pixels. */
function grabFrame(url: string, side: number, timeoutMs: number): Promise<{ canvas?: HTMLCanvasElement; durationMs?: number }> {
  if (typeof document === 'undefined') return Promise.resolve({})
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  const found: { canvas?: HTMLCanvasElement; durationMs?: number } = {}
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      clearTimeout(timer)
      video.removeAttribute('src')
      video.load?.()
      resolve(found)
    }
    timer = setTimeout(finish, timeoutMs)
    video.addEventListener('error', finish)
    video.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(video.duration) && video.duration > 0) found.durationMs = Math.round(video.duration * 1000)
      // A moment in, past a black first frame, but never past a short clip's middle.
      const at = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(0.5, video.duration / 2) : 0
      try {
        video.currentTime = at
      } catch {
        finish()
      }
    })
    video.addEventListener('seeked', () => {
      try {
        const width = video.videoWidth
        const height = video.videoHeight
        if (width && height) {
          const scale = Math.min(1, side / Math.min(width, height))
          const canvas = document.createElement('canvas')
          canvas.width = Math.max(1, Math.round(width * scale))
          canvas.height = Math.max(1, Math.round(height * scale))
          const context = canvas.getContext('2d')
          if (context) {
            context.drawImage(video, 0, 0, canvas.width, canvas.height)
            found.canvas = canvas
          }
        }
      } catch {
        // A frame that cannot be drawn leaves the glyph.
      }
      finish()
    }, { once: true })
    video.src = url
  })
}
