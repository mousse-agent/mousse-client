/**
 * Icons for the direct-share shortcuts, drawn as adaptive-icon PNGs: a bot's baked face (its idle head) on a tint of
 * its colour, or a chat bubble for a thread. Android masks them to the launcher's shape, so the art keeps to the
 * middle two thirds. Undefined where the page cannot draw (the native side then uses the app's icon).
 */
import { BubbleChatIcon } from '@hugeicons/core-free-icons'
import { BOT_COLOUR_HEX, normalizeBotLook, type BotLook } from '../bots/look'
import { bakedFaceLayers, bakedFaceUrl } from '../bots/face/bakedFaces'

/** 108 dp at 2x, Android's adaptive icon size. */
const SIDE = 216
/** The part a launcher's mask never cuts: 72 of 108 dp. */
const SAFE = 144
/** A face fills its whole picture, ears and hats to the edge: drawn a little inside the safe part. */
const FACE = 120

function canvas(): { element: HTMLCanvasElement; context: CanvasRenderingContext2D } | undefined {
  if (typeof document === 'undefined') return undefined
  const element = document.createElement('canvas')
  element.width = SIDE
  element.height = SIDE
  let context: CanvasRenderingContext2D | null = null
  try {
    context = element.getContext('2d')
  } catch {
    return undefined
  }
  return context ? { element, context } : undefined
}

function png(element: HTMLCanvasElement): string | undefined {
  try {
    const url = element.toDataURL('image/png')
    const at = url.indexOf('base64,')
    return url.startsWith('data:image/png') && at >= 0 ? url.slice(at + 'base64,'.length) : undefined
  } catch {
    return undefined
  }
}

function picture(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('icon layer'))
    image.src = url
  })
}

/** A light tint of a colour, as the icon's background. */
function tint(hex: string, amount = 0.22): string {
  const value = Number.parseInt(hex.replace('#', ''), 16)
  const mix = (shift: number) => Math.round(255 - (255 - ((value >> shift) & 255)) * amount)
  return `rgb(${mix(16)}, ${mix(8)}, ${mix(0)})`
}

export async function botShortcutIcon(look: BotLook | undefined): Promise<string | undefined> {
  const drawn = canvas()
  if (!drawn) return undefined
  const known = normalizeBotLook(look)
  const { context, element } = drawn
  context.fillStyle = tint(BOT_COLOUR_HEX[known.colour])
  context.fillRect(0, 0, SIDE, SIDE)
  try {
    const layers = await Promise.all(bakedFaceLayers(known, 'idle', 'head', 60).map((face) => picture(bakedFaceUrl(face))))
    const at = (SIDE - FACE) / 2
    for (const layer of layers) context.drawImage(layer, at, at, FACE, FACE)
  } catch {
    return undefined
  }
  return png(element)
}

export function threadShortcutIcon(): string | undefined {
  const drawn = canvas()
  if (!drawn || typeof Path2D === 'undefined') return undefined
  const { context, element } = drawn
  context.fillStyle = '#efe7f6'
  context.fillRect(0, 0, SIDE, SIDE)
  // The thread row's icon (a 24-unit outline), scaled into the safe area.
  const scale = (SAFE * 0.72) / 24
  context.save()
  context.translate(SIDE / 2 - 12 * scale, SIDE / 2 - 12 * scale)
  context.scale(scale, scale)
  context.strokeStyle = '#6f4c93'
  context.lineWidth = 1.6
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (const [, attrs] of BubbleChatIcon as unknown as Array<[string, { d?: string }]>) {
    if (attrs.d) context.stroke(new Path2D(attrs.d))
  }
  context.restore()
  return png(element)
}
