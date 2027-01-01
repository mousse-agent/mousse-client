// Pictures from the web in a bot's chat, for the demo build (`VITE_FAKE_CONNECTION=1`), behind `?picturesDemo`: the end
// of Pip's chat has a reply with pictures in its words (one its website doesn't give), a gallery, and cards of the bot's
// own HTML. `?picturesDemo=40` puts that many earlier replies above them, each with a picture or a card, to measure a
// long chat. Made-up words, places and pictures only: nothing is loaded from the web.
//   ?signedIn&picturesDemo&screen=bot:node-studio:bot-inbox
import { WebPictureError, type BotChatMessage, type BotFile } from '../../connection/bots'

/** How many earlier replies with pictures the chat has; undefined when the demo is off. */
export function picturesDemoCount(): number | undefined {
  const value = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('picturesDemo')
  return value === null ? undefined : Math.min(500, Number.parseInt(value, 10) || 0)
}

const AT = 'https://pictures.example/lakes/'
/** The made-up pictures: how large each is, and its colours (sky, hills, water). */
const SCENES: Record<string, { width: number; height: number; colours: [string, string, string, string] }> = {
  'dawn.jpg': { width: 1600, height: 1000, colours: ['#f7b267', '#f4845f', '#5b4b8a', '#2f6690'] },
  'pine.jpg': { width: 1200, height: 1200, colours: ['#bde0fe', '#ffe5b4', '#2d6a4f', '#40916c'] },
  'stone.jpg': { width: 1200, height: 900, colours: ['#cad2c5', '#f1faee', '#52796f', '#84a98c'] },
  'north.jpg': { width: 1200, height: 900, colours: ['#14213d', '#8338ec', '#1b263b', '#415a77'] },
  'path.jpg': { width: 900, height: 600, colours: ['#a2d2ff', '#fefae0', '#606c38', '#219ebc'] },
}

const WEEKEND = `<style>
.trip { display: grid; gap: 12px }
.trip img { width: 100%; height: 132px; object-fit: cover; border-radius: 10px }
.trip .days { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px }
.trip .day { padding: 10px; border-radius: 10px; background: var(--surface-soft) }
.trip .day.best { outline: 1.5px solid var(--accent) }
.trip b { display: block; font-size: 1.35em; line-height: 1.3 }
.trip small { color: var(--text-secondary) }
.trip svg { display: block; width: 100% }
</style>
<div class="trip">
<img src="${AT}path.jpg" alt="The path along the north side">
<div class="days">
<div class="day"><small>Friday</small><b>11°</b>Rain until four</div>
<div class="day best"><small>Saturday</small><b>14°</b>Dry, windy</div>
<div class="day"><small>Sunday</small><b>9°</b>Fog, then sun</div>
</div>
<svg viewBox="0 0 320 74" role="img" aria-label="Wind through Saturday">
<defs><linearGradient id="wind" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f9cf9" stop-opacity=".55"/><stop offset="1" stop-color="#4f9cf9" stop-opacity="0"/></linearGradient></defs>
<path d="M0 52 C40 50 60 40 100 30 S170 8 210 16 S280 44 320 48 V74 H0Z" fill="url(#wind)"/>
<path d="M0 52 C40 50 60 40 100 30 S170 8 210 16 S280 44 320 48" fill="none" stroke="#4f9cf9" stroke-width="2"/>
<text x="196" y="10" font-size="10" fill="currentColor">28 km/h at two</text>
</svg>
</div>`

const BUSES = `<table style="white-space:nowrap;width:100%"><thead><tr style="text-align:left;color:var(--text-secondary)"><th style="padding:4px 14px 4px 0">Leaves</th><th style="padding:4px 14px 4px 0">From</th><th style="padding:4px 14px 4px 0">Arrives</th><th style="padding:4px 14px 4px 0">Stop at the lake</th><th style="padding:4px 0">Back</th></tr></thead><tbody>
<tr><td>8:10</td><td>Market square</td><td>8:52</td><td>North landing</td><td>17:40</td></tr>
<tr><td>9:40</td><td>Station, bay 4</td><td>10:15</td><td>Café and boats</td><td>19:10</td></tr>
</tbody></table>`

/** `messages` with `count` replies with pictures, then the ones to look at. */
export function picturesDemoBotChat(messages: readonly BotChatMessage[], count: number, minutesAgo: (minutes: number) => string): BotChatMessage[] {
  const scenes = Object.keys(SCENES)
  const added: Array<Omit<BotChatMessage, 'seq'>> = []
  for (let n = 0; n < count; n++) {
    const at = 60 * 11 - n
    const scene = scenes[n % scenes.length]!
    added.push(
      { id: `pd-q${n}`, at: minutesAgo(at), author: 'owner', kind: 'text', text: `And lake number ${n + 1}?`, chips: [] },
      n % 3 === 2
        ? { id: `pd-a${n}`, at: minutesAgo(at), author: 'bot', kind: 'text', text: 'Here is how it looks that day.', chips: [], cards: [{ type: 'html', title: `Lake ${n + 1}`, html: WEEKEND }] }
        : { id: `pd-a${n}`, at: minutesAgo(at), author: 'bot', kind: 'text', text: `Lake ${n + 1} is quiet on weekdays.\n\n![Lake ${n + 1}](${AT}${scene}?n=${n})\n\nThe path around it takes two hours.`, chips: [] },
    )
  }
  const dawn = SCENES['dawn.jpg']!
  added.push(
    { id: 'pd-1', at: minutesAgo(9), author: 'owner', kind: 'text', text: 'Which lake is best for sunrise photos on Saturday?', chips: [] },
    {
      id: 'pd-2', at: minutesAgo(8), author: 'bot', kind: 'text', workedMs: 9000,
      text: `Elder Lake. The sun comes up over the hills on the far side, so the water lights up first:\n\n![Elder Lake at dawn](${AT}dawn.jpg)\n\nThe boat club has a photo from the tower too, but its website only shows it there:\n\n![From the tower](${AT}tower.jpg)`,
      chips: [{ icon: 'web', text: 'searched the web', highlight: 'Elder Lake sunrise' }],
      pictures: { [`${AT}dawn.jpg`]: { width: dawn.width, height: dawn.height } },
    },
    { id: 'pd-3', at: minutesAgo(6), author: 'owner', kind: 'text', text: 'Show me the others as well.', chips: [] },
    {
      id: 'pd-4', at: minutesAgo(5), author: 'bot', kind: 'text', text: 'These three are within an hour by bus.', chips: [],
      cards: [{ type: 'gallery', title: 'Lakes nearby', files: [
        { name: 'pine.jpg', caption: 'Pine Lake', web: `${AT}pine.jpg` },
        { name: 'stone.jpg', caption: 'Stone Lake', web: `${AT}stone.jpg` },
        { name: 'north.jpg', caption: 'North Lake', web: `${AT}north.jpg` },
      ] }],
    },
    { id: 'pd-5', at: minutesAgo(3), author: 'owner', kind: 'text', text: 'Elder Lake it is. How does the weekend look, and when are the buses?', chips: [] },
    {
      id: 'pd-6', at: minutesAgo(2), author: 'bot', kind: 'text', text: 'Saturday is the day for it. Bring a windbreaker.', chips: [],
      cards: [{ type: 'html', title: 'Elder Lake this weekend', html: WEEKEND }, { type: 'html', title: 'Buses on Saturday', html: BUSES }],
    },
  )
  const kept = messages.filter((message) => message.at < added[0]!.at)
  return [...kept, ...added].map((message, index) => ({ ...message, seq: index + 1 }))
}

/** A made-up picture drawn on this phone: a lake under hills. Undefined where a page can't draw. */
async function drawn(name: string, width: number): Promise<Uint8Array | undefined> {
  const scene = SCENES[name]
  if (!scene || typeof OffscreenCanvas !== 'function') return undefined
  const scale = Math.min(1, width / scene.width)
  const [w, h] = [Math.round(scene.width * scale), Math.round(scene.height * scale)]
  const canvas = new OffscreenCanvas(w, h)
  const draw = canvas.getContext('2d')!
  const [sky, sun, hills, water] = scene.colours
  draw.fillStyle = sky
  draw.fillRect(0, 0, w, h)
  const glow = draw.createRadialGradient(w * 0.66, h * 0.42, 0, w * 0.66, h * 0.42, w * 0.5)
  glow.addColorStop(0, sun)
  glow.addColorStop(1, `${sun}00`)
  draw.fillStyle = glow
  draw.fillRect(0, 0, w, h)
  for (const [lift, alpha] of [[0.3, 0.55], [0.42, 1]] as const) {
    draw.globalAlpha = alpha
    draw.fillStyle = hills
    draw.beginPath()
    draw.moveTo(0, h)
    for (let x = 0; x <= w; x += Math.max(1, w / 60)) draw.lineTo(x, h * (lift + 0.1 * Math.sin(x / w * 7 + lift * 20) + 0.05 * Math.sin(x / w * 17)))
    draw.lineTo(w, h)
    draw.fill()
  }
  draw.globalAlpha = 1
  draw.fillStyle = water
  draw.fillRect(0, h * 0.62, w, h)
  draw.fillStyle = sun
  for (let n = 0; n < 9; n++) {
    draw.globalAlpha = 0.5 - n * 0.045
    draw.fillRect(w * (0.66 - 0.05 - n * 0.012), h * (0.65 + n * 0.037), w * (0.1 + n * 0.024), h * 0.008)
  }
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer())
}

/** The picture at a made-up address, as the bot's computer reads it; `tower.jpg` is one its website doesn't give. */
export async function demoWebPicture(address: string, fallback: () => Uint8Array, width = Infinity): Promise<BotFile> {
  const name = new URL(address).pathname.split('/').pop()!
  await new Promise((done) => setTimeout(done, 250))
  if (!SCENES[name]) throw new WebPictureError('web_refused')
  const bytes = await drawn(name, width)
  return bytes ? { mime: 'image/jpeg', bytes, ...(width < SCENES[name]!.width ? { drawn: true as const } : {}) } : { mime: 'image/png', bytes: fallback() }
}
