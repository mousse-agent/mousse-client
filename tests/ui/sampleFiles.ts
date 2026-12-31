import type { SampleFile } from './atlasChat'

// Pictures drawn here for the walkthrough: the two posters of the story, and a photo of one in a window.
const W = 900
function boats(c: CanvasRenderingContext2D, h: number) {
  const sky = c.createLinearGradient(0, 0, 0, h)
  sky.addColorStop(0, '#f7c98b'); sky.addColorStop(.55, '#ef8d6b'); sky.addColorStop(.56, '#2f6f8f'); sky.addColorStop(1, '#17405e')
  c.fillStyle = sky; c.fillRect(0, 0, W, h)
  c.fillStyle = '#fff1d0'; c.beginPath(); c.arc(W * .7, h * .3, 90, 0, 7); c.fill()
  for (const [x, y, s, colour] of [[250, .62, 1.5, '#ffffff'], [620, .7, 1.1, '#ffe08a'], [360, .84, .8, '#f3b0a1']] as const) {
    const at = y * h, sail = 150 * s
    c.fillStyle = colour; c.beginPath(); c.moveTo(x, at - sail); c.lineTo(x - sail * .7, at); c.lineTo(x + sail * .7, at); c.fill()
    c.fillStyle = 'rgba(0,0,0,.16)'; c.beginPath(); c.moveTo(x, at - sail); c.lineTo(x, at); c.lineTo(x + sail * .7, at); c.fill()
    c.fillStyle = colour; c.beginPath(); c.moveTo(x - sail, at); c.lineTo(x + sail, at); c.lineTo(x + sail * .6, at + sail * .45); c.lineTo(x - sail * .6, at + sail * .45); c.fill()
  }
  c.fillStyle = '#2b2333'; c.textAlign = 'center'; c.font = '700 92px Georgia'; c.fillText('Paper boats', W / 2, h * .12); c.font = '400 44px Georgia'; c.fillText('Saturday, 10 to 4', W / 2, h * .17)
}
function lettering(c: CanvasRenderingContext2D, h: number) {
  c.fillStyle = '#1f3d36'; c.fillRect(0, 0, W, h)
  c.fillStyle = '#f2e7cf'; c.textAlign = 'center'
  for (const [words, y, size] of [['FOLD', .3, 270], ['A', .46, 170], ['BOAT', .68, 270]] as const) { c.font = `900 ${size}px Impact, "Arial Black", sans-serif`; c.fillText(words, W / 2, h * y) }
  c.fillStyle = '#e0744f'; c.fillRect(W * .12, h * .76, W * .76, 12); c.font = '600 46px Georgia'; c.fillStyle = '#f2e7cf'; c.fillText('Saturday, 10 to 4', W / 2, h * .85)
}
function inWindow(c: CanvasRenderingContext2D, h: number) {
  const wall = c.createLinearGradient(0, 0, W, h)
  wall.addColorStop(0, '#6d7b85'); wall.addColorStop(1, '#39444d')
  c.fillStyle = wall; c.fillRect(0, 0, W, h)
  c.fillStyle = '#cfe0e6'; c.fillRect(W * .1, h * .08, W * .8, h * .8)
  c.save(); c.translate(W * .33, h * .16); c.scale(.34, .34); boats(c, 1270); c.restore()
  c.strokeStyle = '#f4f1ea'; c.lineWidth = 26; c.strokeRect(W * .1, h * .08, W * .8, h * .8)
  c.fillStyle = 'rgba(255,255,255,.18)'; c.beginPath(); c.moveTo(W * .2, h * .08); c.lineTo(W * .42, h * .08); c.lineTo(W * .16, h * .88); c.lineTo(W * .1, h * .88); c.fill()
}
const PICTURES = { boats: [boats, 1270], lettering: [lettering, 1270], window: [inWindow, 675] } as const

export async function samplePhoto(which: keyof typeof PICTURES, name: string): Promise<File> {
  const canvas = document.createElement('canvas'), [draw, height] = PICTURES[which]
  canvas.width = W; canvas.height = height
  draw(canvas.getContext('2d')!, height)
  return new File([await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/jpeg', .95))], name, { type: 'image/jpeg' })
}

export async function sampleFiles(): Promise<SampleFile[]> {
  const of = async (which: keyof typeof PICTURES, name: string, words: string, alone = false): Promise<SampleFile> =>
    ({ of: words, alone, name, type: 'image/jpeg', bytes: new Uint8Array(await (await samplePhoto(which, name)).arrayBuffer()) })
  return [
    await of('boats', 'boats.jpg', 'Both posters are in the shared folder.'), await of('lettering', 'lettering.jpg', 'Both posters are in the shared folder.'),
    { of: 'I checked with the print shop too. A3 is fine, and they need the file by 11.', name: 'Print shop prices.pdf', type: 'application/pdf', bytes: new Uint8Array(248_000) },
    await of('window', 'window.jpg', 'I can put it up on Friday evening once we have picked one.', true),
  ]
}
