// A bot's row in Chromium with the app's styles: the message has the row's whole width, the computer a line of its own
// under it, and Offline is never cut and stays readable. Its round face holds the whole
// head, as the glass in the chat's header does. Locally it runs when Playwright's Chromium is installed
// (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'
import { BOT_COLOUR_HEX, BOT_COLOURS } from '../../src/ui/bots/look'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

describe.skipIf(!ready)('a bot’s row with its computer', () => {
  let server: ViteDevServer
  let browser: Browser
  beforeAll(async () => {
    server = await createServer({ logLevel: 'error', server: { port: 0, strictPort: false } })
    await server.listen()
    browser = await chromium.launch()
  }, 60_000)
  afterAll(async () => {
    await browser?.close()
    await server?.close()
  }, 60_000)

  async function measure(width: number, theme: 'light' | 'dark') {
    const page = await browser.newPage({ viewport: { width, height: 640 }, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/botRow/index.html?${theme}`, server.resolvedUrls!.local[0]).href)
    await page.locator('.bot-list-row').nth(3).waitFor({ timeout: 60_000 })
    const seen = await page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      /** The colour these paint over each other, the last on top. */
      const painted = (...colours: string[]) => {
        for (const colour of ['#fff', ...colours]) { canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1) }
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3)
      }
      const light = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
      const under = getComputedStyle(document.querySelector('#root > div')!).backgroundColor
      const rows = Object.fromEntries([...document.querySelectorAll<HTMLElement>('.bot-list-row')].map((row, index) => {
        const part = (name: string) => row.querySelector<HTMLElement>(name)
        const box = (name: string) => part(name)!.getBoundingClientRect()
        const [text, said, computer, name] = ['.m-chat-row__text', '.bot-row-state', '.bot-row-computer', '.bot-row-computer__name'].map(box) as [DOMRect, DOMRect, DOMRect, DOMRect]
        const offline = part('.bot-row-computer__offline')
        const mark = offline?.getBoundingClientRect()
        const back = painted(under, getComputedStyle(row).backgroundColor)
        const [high, low] = offline ? [light(back), light(painted(under, getComputedStyle(row).backgroundColor, getComputedStyle(offline).color))].sort((a, b) => b - a) : [1, 0]
        return [['short', 'long', 'offline', 'open'][index]!, {
          wholeWidth: said.left === text.left && said.right === text.right,
          under: computer.top >= said.bottom,
          inside: text.top >= row.getBoundingClientRect().top && text.bottom <= row.getBoundingClientRect().bottom,
          nameCut: part('.bot-row-computer__name')!.scrollWidth > part('.bot-row-computer__name')!.clientWidth,
          offline: mark ? mark.left >= name.right && mark.right <= text.right + 0.5 && offline!.scrollWidth <= offline!.clientWidth : undefined,
          readable: offline ? (high! + 0.05) / (low! + 0.05) >= 4.5 : undefined,
        }]
      }))
      return { rows, sideways: document.documentElement.scrollWidth > innerWidth }
    })
    await page.close()
    return seen
  }

  it.each([320, 360, 412])('gives the message the whole width and keeps Offline in sight at %i px', async (width) => {
    const row = { wholeWidth: true, under: true, inside: true, nameCut: false, offline: undefined, readable: undefined }
    const rows = { short: row, long: { ...row, nameCut: true }, offline: { ...row, nameCut: true, offline: true, readable: true }, open: { ...row, offline: true, readable: true } }
    const [dark, light] = await Promise.all([measure(width, 'dark'), measure(width, 'light')])
    expect(dark).toEqual({ rows, sideways: false })
    expect(light).toEqual({ rows, sideways: false })
  }, 90_000)

  it('holds the head with both ears in its round face, awake and asleep: only the body meets the circle, which cuts it', async () => {
    const page = await browser.newPage({ viewport: { width: 560, height: 800 }, deviceScaleFactor: 3, reducedMotion: 'reduce' })
    await page.goto(new URL('tests/fixtures/botRow/index.html?faces', server.resolvedUrls!.local[0]).href)
    await page.locator('.bot-face--round').first().waitFor({ timeout: 60_000 })
    const faces = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      const scale = 4
      const seen: { face: string; outside: number; reach: number; body: boolean }[] = []
      for (const face of document.querySelectorAll<HTMLElement>('.bot-face--round')) {
        const circle = face.querySelector('.bot-face-clip')!.getBoundingClientRect()
        // The pictures as they lie over the circle, drawn with room around it and without its cut.
        canvas.width = canvas.height = Math.ceil(circle.width * 2 * scale)
        const middle = canvas.width / 2
        for (const picture of face.querySelectorAll('img')) {
          await picture.decode()
          const at = picture.getBoundingClientRect()
          const from = (edge: number, start: number, length: number) => middle + (edge - start - length / 2) * scale
          context.drawImage(picture, from(at.left, circle.left, circle.width), from(at.top, circle.top, circle.height), at.width * scale, at.height * scale)
        }
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
        const radius = (circle.width / 2) * scale
        let [outside, reach, body] = [0, 0, false]
        for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3]! < 60) continue
          const far = Math.hypot(x + 0.5 - middle, y + 0.5 - middle)
          // The head and ears are all above the circle's lower third; the body goes on under it.
          if (y < middle + radius / 3) { reach = Math.max(reach, far / radius); if (far > radius) outside++ }
          else if (far > radius) body = true
        }
        seen.push({ face: `${face.dataset.kind} ${face.dataset.state} ${face.dataset.accessory}`, outside, reach, body })
      }
      return seen
    })
    await page.close()
    expect(faces).toHaveLength(48)
    expect(faces.filter((face) => face.outside > 0)).toEqual([])
    // Large enough to fill the circle, whose cut is then the body's only edge.
    expect(faces.filter((face) => face.reach < 0.7 || !face.body)).toEqual([])
  }, 90_000)

  it.each(['dark', 'light'] as const)('fills the circle with one flat, solid tint of the bot’s own colour, with no rim and nothing past it (%s)', async (theme) => {
    const page = await browser.newPage({ viewport: { width: 560, height: 240 }, deviceScaleFactor: 3, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/botRow/index.html?colours&${theme}`, server.resolvedUrls!.local[0]).href)
    await page.locator('.bot-face--round').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => Promise.all([...document.images].map((picture) => picture.decode())))
    const faces = await page.locator('.bot-face--round').evaluateAll((all) => all.map((face) => {
      const { x, y, width } = face.getBoundingClientRect()
      return { name: `${(face as HTMLElement).dataset.colour} ${(face as HTMLElement).dataset.state}`, x, y, width }
    }))
    const withFaces = (await page.screenshot()).toString('base64')
    await page.evaluate(async () => {
      for (const part of document.querySelectorAll<HTMLElement>('.bot-face-clip, .bot-face-z')) part.style.visibility = 'hidden'
      // Painted by the second frame from here.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    const bare = (await page.screenshot()).toString('base64')
    // Over another colour, as a pressed or open row puts one under it.
    await page.evaluate(async () => {
      document.documentElement.style.background = '#c02fd0'
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    const over = (await page.screenshot()).toString('base64')
    const seen = await page.evaluate(async ({ shots, faces, hexes, scale }) => {
      const read = async (png: string) => {
        const picture = new Image()
        picture.src = `data:image/png;base64,${png}`
        await picture.decode()
        const canvas = document.createElement('canvas')
        ;[canvas.width, canvas.height] = [picture.width, picture.height]
        const context = canvas.getContext('2d', { willReadFrequently: true })!
        context.drawImage(picture, 0, 0)
        const { data } = context.getImageData(0, 0, picture.width, picture.height)
        return (x: number, y: number) => [0, 1, 2].map((part) => data[(y * picture.width + x) * 4 + part]!)
      }
      const [drawn, circle, over] = [await read(shots[0]!), await read(shots[1]!), await read(shots[2]!)]
      const apart = (a: number[], b: number[]) => Math.max(...a.map((part, i) => Math.abs(part - b[i]!)))
      const ground = circle(0, 0)
      return faces.map(({ name, x, y, width }) => {
        const hex = hexes[name.split(' ')[0]!]!
        const tint = ground.map((part, i) => part * 0.74 + parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) * 0.26)
        const [across, down, radius] = [(x + width / 2) * scale, (y + width / 2) * scale, (width / 2) * scale]
        let [uneven, spilled] = [0, 0]
        for (let py = Math.floor(down - radius - 12); py < down + radius + 12; py++) for (let px = Math.floor(across - radius - 12); px < across + radius + 12; px++) {
          const far = Math.hypot(px + 0.5 - across, py + 0.5 - down)
          if (far < radius - 1.5 && (apart(circle(px, py), tint) > 2 || apart(over(px, py), tint) > 2)) uneven++
          // The z floats over the top right, so the whole face is looked at under the middle only.
          if (far > radius + 1.5 && (apart(circle(px, py), ground) > 2 || (py > down && apart(drawn(px, py), ground) > 2))) spilled++
        }
        return { name, uneven, spilled }
      })
    }, { shots: [withFaces, bare, over], faces, hexes: BOT_COLOUR_HEX as Record<string, string>, scale: 3 })
    await page.close()
    expect(seen).toEqual(BOT_COLOURS.flatMap((colour) => ['idle', 'paused'].map((state) => ({ name: `${colour} ${state}`, uneven: 0, spilled: 0 }))))
  }, 90_000)

  /**
   * The bots of `?header`, `?page` or `?thread` in what frames each one's face, or the face itself where nothing does, as painted: how far the head and the body reach from
   * the frame's middle, and the face's edges from there. `cut` names the pictures that end in a straight line.
   */
  async function framed(screen: 'header' | 'page' | 'thread', frame: string, { height, scale } = { height: 1400, scale: 2 }) {
    const page = await browser.newPage({ viewport: { width: 1720, height }, deviceScaleFactor: scale, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/botRow/index.html?${screen}`, server.resolvedUrls!.local[0]).href)
    await page.locator(frame).first().waitFor({ timeout: 60_000 })
    // Without the pill, badge and z, which cover some of the face.
    await page.addStyleTag({ content: '.bot-header__name, .bot-header__status, .bot-sticker, .bot-face-z { visibility: hidden !important }' })
    const cut = await page.evaluate(async (frame) => {
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      const seen: string[] = []
      for (const picture of document.querySelectorAll<HTMLImageElement>(`${frame} img`)) {
        await picture.decode()
        const side = canvas.width = canvas.height = picture.naturalWidth
        context.drawImage(picture, 0, 0)
        const { data } = context.getImageData(0, 0, side, side)
        const drawn = (x: number, y: number) => data[(y * side + x) * 4 + 3]! >= 60
        // Something drawn right at the picture's top or sides goes on past it: a straight cut.
        for (let at = 0; at < side; at++) if (drawn(at, 0) || drawn(0, at) || drawn(side - 1, at)) { seen.push(new URL(picture.src).pathname); break }
      }
      return [...new Set(seen)]
    }, frame)
    const withFaces = (await page.screenshot()).toString('base64')
    await page.evaluate(async (frame) => {
      for (const face of document.querySelectorAll<HTMLElement>(`:is(${frame}) .bot-face-window`)) face.style.visibility = 'hidden'
      // Painted by the second frame from here.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }, frame)
    const without = (await page.screenshot()).toString('base64')
    const faces = await page.evaluate(async ({ shots, scale, frame }) => {
      const [face, empty] = await Promise.all(shots.map(async (png) => {
        const picture = new Image()
        picture.src = `data:image/png;base64,${png}`
        await picture.decode()
        const canvas = document.createElement('canvas')
        ;[canvas.width, canvas.height] = [picture.width, picture.height]
        const context = canvas.getContext('2d', { willReadFrequently: true })!
        context.drawImage(picture, 0, 0)
        return context.getImageData(0, 0, picture.width, picture.height)
      })) as [ImageData, ImageData]
      return [...document.querySelectorAll<HTMLElement>(frame)].map((element) => {
        const box = element.getBoundingClientRect()
        const [x, y] = [(box.left + box.width / 2) * scale, (box.top + box.height / 2) * scale]
        const { kind, state, accessory } = (element.matches('.bot-face') ? element : element.querySelector<HTMLElement>('.bot-face')!).dataset
        let [head, body, left, top, right, foot] = [0, 0, 0, 0, 0, 0]
        // As far as 12 px past the frame.
        const room = Math.round((box.width / 2 + 12) * scale)
        for (let down = -room; down < room; down++) for (let across = -room; across < room; across++) {
          const at = (Math.round(y + down) * face.width + Math.round(x + across)) * 4
          if (Math.max(...[0, 1, 2].map((part) => Math.abs(face.data[at + part]! - empty.data[at + part]!))) <= 8) continue
          const far = Math.hypot(across + 0.5, down + 0.5) / scale
          // The head ends about a sixth of the frame under its middle.
          if (down < (box.width * scale) / 6) head = Math.max(head, far)
          else body = Math.max(body, far)
          ;[left, top, right, foot] = [Math.max(left, -across / scale), Math.max(top, -down / scale), Math.max(right, (across + 1) / scale), Math.max(foot, (down + 1) / scale)]
        }
        return { face: `${kind} ${state} ${accessory}`, head, body, left, top, right, foot }
      })
    }, { shots: [withFaces, without], scale, frame })
    await page.close()
    expect(faces).toHaveLength(40)
    // The ear a tilted mouse swings out to the left, which went past the face's own square and was cut there.
    return { cut, faces, tilted: faces.filter((face) => /^mouse (paused|stuck) /.test(face.face)) }
  }

  it('shows the whole head in the glass of the chat header in every state, and the glass cuts the body inside its rim', async () => {
    const { cut, faces, tilted } = await framed('header', '.bot-header__glass')
    expect(cut).toEqual([])
    // The face is 60 px: its side is 30 px from the middle.
    expect(tilted).toHaveLength(8)
    expect(tilted.filter((face) => face.left <= 30.5)).toEqual([])
    // The glass is 76 px with a 1 px rim. The ears keep off it, and the body goes on down to it.
    expect(faces.filter((face) => face.head > 36 || face.head < 25)).toEqual([])
    expect(faces.filter((face) => face.body > 37.8 || face.body < 36)).toEqual([])
  }, 90_000)

  it('shows the whole head at the top of the bot’s own page in every state, in the same 48 px, and ends the body at the face’s foot', async () => {
    const { cut, faces, tilted } = await framed('page', '.bot-page__face')
    expect(cut).toEqual([])
    expect(faces.filter((face) => Math.max(face.left, face.top, face.right) > 24 || face.head < 16)).toEqual([])
    // The face is 40 px in the middle of its 48 px: its side is 20 px from the middle, and its foot 20 px under it.
    expect(tilted).toHaveLength(8)
    expect(tilted.filter((face) => face.left <= 20.5)).toEqual([])
    expect(faces.filter((face) => Math.abs(face.foot - 20) > 0.6)).toEqual([])
  }, 90_000)

  it('shows the whole head beside “Started by” over a thread in every state, clear of the arrow and the words', async () => {
    const { cut, faces, tilted } = await framed('thread', '.bot-thread-banner .bot-face', { height: 420, scale: 4 })
    expect(cut).toEqual([])
    // The face is 22 px, 11 px from its middle to its side, with 6 px to the arrow and the words.
    expect(faces.filter((face) => Math.max(face.left, face.top, face.right) > 14 || face.head < 9)).toEqual([])
    expect(faces.filter((face) => Math.abs(face.foot - 11) > 0.6)).toEqual([])
    expect(tilted).toHaveLength(8)
    expect(tilted.filter((face) => face.left <= 11.1)).toEqual([])
  }, 90_000)
})
