// Dev-only previews of links in messages: made-up posts, by the kind of link, with pictures drawn here. Any YouTube,
// Instagram or Facebook link gets its site's one; a link with "gone" in it has none.
import { previewLinkOf, type LinkPreview, type LinkPreviewSite } from '../../connection/linkPreview'
import type { LinkPreviewsApi } from '../../connection/linkPreviews'

const POSTS: Readonly<Record<LinkPreviewSite, { wide: Omit<LinkPreview, 'site' | 'image'>; tall: Omit<LinkPreview, 'site' | 'image'>; sky: [string, string, string] }>> = {
  youtube: {
    wide: { title: 'Planting a balcony garden in ten minutes', author: 'Green Hands', seconds: 623, video: true },
    tall: { title: 'The quickest way to repot a fern', author: 'Green Hands', seconds: 41, video: true },
    sky: ['#ffd9a0', '#f08a5d', '#3f6f4e'],
  },
  instagram: {
    wide: { title: 'First rain of the year, from the kitchen window', author: 'monsoon.diary', video: false },
    tall: { title: 'Rain on the tin roof, and the tea nobody wanted to leave. Sound on for this one, it is worth it', author: 'monsoon.diary', video: true },
    sky: ['#b9c7e8', '#6f86b9', '#2f3f63'],
  },
  facebook: {
    wide: { title: 'The harbour lights, filmed from the evening ferry', author: 'Harbour Walks', video: true },
    tall: { title: 'Twelve seconds of harbour quiet', author: 'Harbour Walks', video: true },
    sky: ['#f6c6d0', '#a06a9c', '#33284f'],
  },
}

/** Hills under a sun, `width` by `height`; none where nothing can draw (tests). */
function drawn(width: number, height: number, [top, low, hills]: [string, string, string]): LinkPreview['image'] {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  let pen: CanvasRenderingContext2D | null = null
  try { pen = canvas.getContext('2d') } catch { /* jsdom has no canvas */ }
  if (!pen) return undefined
  const sky = pen.createLinearGradient(0, 0, 0, height)
  sky.addColorStop(0, top)
  sky.addColorStop(1, low)
  pen.fillStyle = sky
  pen.fillRect(0, 0, width, height)
  pen.fillStyle = 'rgb(255 255 255 / .75)'
  pen.beginPath()
  pen.arc(width * 0.72, height * 0.3, Math.min(width, height) * 0.11, 0, Math.PI * 2)
  pen.fill()
  for (const [rise, alpha] of [[0.42, 0.45], [0.3, 0.7], [0.17, 1]] as const) {
    pen.globalAlpha = alpha
    pen.fillStyle = hills
    pen.beginPath()
    pen.moveTo(0, height)
    for (let x = 0; x <= width; x += 8) pen.lineTo(x, height * (1 - rise) + Math.sin(x / width * 7 + rise * 20) * height * 0.05)
    pen.lineTo(width, height)
    pen.fill()
  }
  const [head, data] = canvas.toDataURL('image/webp', 0.8).split(',')
  return data ? { mime: head!.slice(5, head!.indexOf(';')), width, height, data } : undefined
}

export class FakeLinkPreviews implements LinkPreviewsApi {
  /** The addresses asked about, for tests. */
  readonly asked: string[] = []
  constructor(private readonly latencyMs = 0) {}

  async read(address: string): Promise<LinkPreview | null> {
    this.asked.push(address)
    await new Promise((resolve) => setTimeout(resolve, this.latencyMs))
    const link = previewLinkOf(address)
    if (!link || /gone/i.test(address)) return null
    const { wide, tall, sky } = POSTS[link.site]
    const image = link.tall ? drawn(360, 640, sky) : drawn(640, 360, sky)
    return { site: link.site, ...(link.tall ? tall : wide), ...(image ? { image } : {}) }
  }
}
