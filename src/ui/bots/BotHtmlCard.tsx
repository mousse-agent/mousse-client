// A card of a bot's own HTML, drawn as a still picture is. After the desktop's BotHtmlCard.tsx:
//
// - It runs nothing and reaches nothing. It is drawn on a page of the app's own (cardPage.ts) in a closed frame. The
//   page loads no address: the bot's computer reads the card's pictures from the web (`webPicture`), only those written
//   out in its source, and the app hands them over.
// - It holds only what is read (cardClean.ts): text, tables, lists, pictures and drawings. Links, buttons, fields, other
//   frames and anything that names an address leave only their words.
// - It stays in its place. The frame clips it, and takes no touch, key or wheel, so the chat keeps them all.
// - It can't hold up the chat for good. One that has no size in time (`ANSWER_MS`) is taken out, and its words show. On a
//   phone the frame is laid out on the app's own thread, so one that was being drawn when the app last closed waits for a
//   tap from then on, as an applet does (AppletCard.tsx).
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { BotFile, BotHtmlCard as HtmlCard, ComputerBots } from '../../connection/bots'
import { Gate } from '../../connection/pagedRead'
import { SHOWN_IMAGE_TYPES } from '../../connection/threadPictures'
import { readAppletAppearance } from '../applets/appearance'
import { useNearView } from '../applets/nearView'
import { BoundedCache } from '../lib/boundedCache'
import { OpeningContext, wordsBelow } from '../lib/readingPlace'
import { freezeGuard, markStarting } from '../timeline/AppletCard'
import { BotLinkOpen } from './BotImages'
import { cardHtmlText, cardWebPictures, cardWithPictures } from './cardHtml'
import { cardPage, cardPageSize, cardPicturePlace, type CardPageInput } from './cardPage'

/** A card's page says how large it is well within this. */
const ANSWER_MS = 10_000
/** How long after that the app must go on running before the card counts as safe. */
const SETTLE_MS = 1_000
/** The most a card takes, in pixels: a layout that asks for more is cut, and the chat can still be scrolled past it. */
const MOST_HIGH = 8_000
const MOST_WIDE = 4_000

const NONCE = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), (value) => value.toString(16).padStart(2, '0')).join('')

// ---- Heights ----

/** The height each card last had, kept across app starts: a chat opened on it again shows with it at once. */
const HEIGHTS_KEY = 'mousse.cards.heights'
const HEIGHTS_MAX = 64
const heights = new Map<string, number>(readHeights())

function readHeights(): Array<[string, number]> {
  try {
    const kept: unknown = JSON.parse(globalThis.localStorage?.getItem(HEIGHTS_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((entry): entry is [string, number] => Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1]) && entry[1] >= 0) : []
  } catch {
    return []
  }
}

function keepHeight(key: string, height: number): void {
  heights.delete(key)
  heights.set(key, height)
  while (heights.size > HEIGHTS_MAX) heights.delete(heights.keys().next().value!)
  try {
    globalThis.localStorage?.setItem(HEIGHTS_KEY, JSON.stringify([...heights]))
  } catch {
    // Storage full or unavailable: it is measured again at the next start.
  }
}

// ---- Pictures ----

/** About as wide as a card is drawn, in device pixels: the computer draws its pictures no larger. */
const PICTURE_WIDTH = 960
/** Pictures come within a moment of each other: the card takes them together, not one by one. */
const TOGETHER_MS = 250
/** The pictures of the last few cards, so one scrolled back to has them at once. */
const pictures = new BoundedCache<string, Blob>(32, 16 * 1024 * 1024, (_key, picture) => picture.size)
const pictureReads = new Gate(3)
/** Reads on their way, by picture: a card drawn again, or after the link dropped, joins them. */
const onTheWay = new Map<string, Promise<Blob | undefined>>()
/** How many cards near the screen want each picture: one scrolled away from before its turn is not read. */
const wanted = new Map<string, number>()

/** Reads a card's picture from the bot's computer, or joins the read on its way. Undefined when it can't be had now. */
function readPicture(key: string, read: () => Promise<BotFile>): Promise<Blob | undefined> {
  const known = onTheWay.get(key)
  if (known) return known
  const reading = pictureReads.run(async () => {
    if (!wanted.has(key)) return undefined
    const file = await read()
    if (!SHOWN_IMAGE_TYPES.has(file.mime)) return undefined
    const picture = new Blob([file.bytes as BlobPart], { type: file.mime })
    pictures.set(key, picture)
    return picture
  }).catch(() => undefined).finally(() => { onTheWay.delete(key) })
  onTheWay.set(key, reading)
  return reading
}

const computers = new WeakMap<ComputerBots, number>()
let nextComputer = 0

function pictureKey(bots: ComputerBots, botId: string, messageId: string, address: string): string {
  let computer = computers.get(bots)
  if (computer === undefined) computers.set(bots, (computer = nextComputer++))
  return `${computer}\n${botId}\n${messageId}\n${address}`
}

/** A card's pictures from the web by address: always the same map, and how often what is in it changed. */
interface CardPictures { held: ReadonlyMap<string, Blob>; changes: number }

/** A card's pictures, as they come from the bot's computer while `near`. */
function useCardPictures(bots: ComputerBots, botId: string, messageId: string, html: string, near: boolean): CardPictures {
  const addresses = useMemo(() => cardWebPictures(html), [html])
  const [held] = useState(() => new Map<string, Blob>())
  const [changes, setChanges] = useState(0)
  const open = useContext(BotLinkOpen)
  useEffect(() => {
    if (!near || !addresses.length || !bots.webPicture) return undefined
    let live = true
    const keys = new Map(addresses.map((address) => [address, pictureKey(bots, botId, messageId, address)]))
    // With the link down none that still waits for its turn is read.
    if (open) for (const key of keys.values()) wanted.set(key, (wanted.get(key) ?? 0) + 1)
    const before = held.size
    const missing: string[] = []
    for (const [address, key] of keys) {
      if (held.has(address)) continue
      const picture = pictures.get(key)
      if (picture) held.set(address, picture)
      else missing.push(address)
    }
    let left = missing.length
    let soon: ReturnType<typeof setTimeout> | undefined
    const show = () => { clearTimeout(soon); soon = undefined; setChanges((count) => count + 1) }
    if (held.size !== before) show()
    for (const address of missing) {
      const key = keys.get(address)!
      const ask = () => (open && live ? readPicture(key, () => bots.webPicture!(botId, messageId, address, { width: PICTURE_WIDTH })) : undefined)
      // With the link down only what is already on its way: once it is back, this runs again and asks for the rest. A read
      // from before that ends in nothing is asked for once more.
      const coming = onTheWay.get(key)
      void Promise.resolve(coming ? coming.then((picture) => picture ?? ask()) : ask()).then((picture) => {
        left--
        if (!live) return
        if (picture) held.set(address, picture)
        if (picture && left) soon ??= setTimeout(show, TOGETHER_MS)
        else if (picture || (!left && soon)) show()
      })
    }
    return () => {
      live = false
      // What came and was still to be shown is, when this only starts over.
      if (soon) show()
      if (open) {
        for (const key of keys.values()) {
          const others = (wanted.get(key) ?? 1) - 1
          if (others) wanted.set(key, others)
          else wanted.delete(key)
        }
      }
    }
  }, [bots, botId, messageId, addresses, near, open])
  // Away from the screen, or as another card, it keeps none of its own: only the shared few are kept (`pictures`), however
  // many cards the chat has. Emptied rather than replaced: React may hold on to what a component had before.
  useEffect(() => () => held.clear(), [bots, botId, messageId, addresses, near])
  return { held, changes }
}

// ---- The card ----

/** One start of a card: its closed frame, what it is handed, and the size it says it has. */
function CardFrame({ guardKey, title, html, pictures, height, onSize, onLost }: {
  guardKey: string
  title: string
  html: string
  pictures: CardPictures
  height: number
  onSize(height: number): void
  onLost(): void
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  /** How often the frame's page has loaded: a page loaded again is empty. */
  const [loads, setLoads] = useState(0)
  const [page] = useState(() => cardPage(NONCE, readAppletAppearance().colorScheme))
  const handlers = useRef({ onSize, onLost })
  handlers.current = { onSize, onLost }

  // Noted before the frame's page is laid out: if that freezes the app, the note is still there at the next start.
  const safe = useRef<() => void>()
  useLayoutEffect(() => {
    const done = markStarting(guardKey)
    let settle: ReturnType<typeof setTimeout> | undefined
    safe.current = () => { settle ??= setTimeout(() => done(true), SETTLE_MS) }
    return () => { clearTimeout(settle); done(false) }
  }, [guardKey])

  // Its size, whenever its page says one. A layout wider than the chat gets its width and scrolls sideways in its box;
  // it is asked for once, at the chat's own width, or one that follows its frame's width would grow with it; and again
  // when what is in it is new.
  useEffect(() => {
    const missing = setTimeout(() => handlers.current.onLost(), ANSWER_MS)
    const hear = ({ source, data }: MessageEvent) => {
      const view = frame.current
      const size = view && source === view.contentWindow ? cardPageSize(data) : null
      if (!view || !size) return
      clearTimeout(missing)
      safe.current?.()
      handlers.current.onSize(Math.min(size.height, MOST_HIGH))
      const room = scroller.current?.clientWidth ?? 0
      if (size.fresh) view.style.minWidth = ''
      if (!view.style.minWidth && Math.abs(size.inner - room) <= 1 && size.width > size.inner) view.style.minWidth = `${Math.min(size.width, MOST_WIDE)}px`
    }
    window.addEventListener('message', hear)
    return () => { clearTimeout(missing); window.removeEventListener('message', hear) }
  }, [])

  // At another width of the chat (the phone turned), its own is asked for again.
  useEffect(() => {
    const box = scroller.current
    if (!box || typeof ResizeObserver === 'undefined') return undefined
    let room = box.clientWidth
    const watch = new ResizeObserver(() => {
      if (box.clientWidth === room) return
      room = box.clientWidth
      if (frame.current) frame.current.style.minWidth = ''
    })
    watch.observe(box)
    return () => watch.disconnect()
  }, [])

  const say = (input: CardPageInput) => frame.current?.contentWindow?.postMessage(input, '*')
  useEffect(() => {
    if (!loads) return undefined
    const dress = () => {
      const look = readAppletAppearance()
      const fontSize = scroller.current ? getComputedStyle(scroller.current).fontSize : look.fontSize
      say({ look: { ...look.tokens, 'color-scheme': look.colorScheme, '--card-font': look.fontFamily, '--card-font-size': fontSize } })
    }
    dress()
    const observer = new MutationObserver(dress)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] })
    return () => observer.disconnect()
  }, [loads])

  useEffect(() => {
    if (!loads) return undefined
    let gone = false
    void import('./cardClean').then(({ cardFont, cleanCard }) => {
      if (gone) return
      const held = [...pictures.held]
      const places = new Map(held.map(([address], index) => [address, cardPicturePlace(index)]))
      say({ font: cardFont, html: cleanCard(cardWithPictures(html, (address) => places.get(address))), pictures: held.map(([, picture]) => picture) })
    }, () => { if (!gone) handlers.current.onLost() })
    return () => { gone = true }
  }, [loads, html, pictures.changes])

  return (
    <div ref={scroller} className="bot-html-scroll" style={{ height }}>
      <iframe ref={frame} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={page} title={title} tabIndex={-1} style={{ height }} onLoad={() => setLoads((count) => count + 1)} />
    </div>
  )
}

export function BotHtmlCard({ card, bots, botId, messageId, place }: { card: HtmlCard; bots: ComputerBots; botId: string; messageId: string; place: number }) {
  const key = `card/${botId}/${messageId}/${place}`
  const section = useRef<HTMLElement>(null)
  const [near, setNear] = useNearView(section)
  /** Undefined until its page says one. */
  const [height, setHeight] = useState(() => heights.get(key))
  /** Its page never said how large it is. */
  const [lost, setLost] = useState(false)
  const [held, setHeld] = useState(() => freezeGuard().held.has(key))
  const read = useCardPictures(bots, botId, messageId, card.html, near && !held)

  // In the first view of a chat being opened: it is drawn at once, and the chat shows with its height.
  const waitFor = useContext(OpeningContext)
  const heightKnown = useRef<() => void>()
  useLayoutEffect(() => {
    if (held || height !== undefined) return
    heightKnown.current = waitFor(section.current!)
    if (heightKnown.current) setNear(true)
    // Only as it is first drawn.
  }, [])

  const size = (next: number) => {
    if (next !== height) {
      // What the reader has on screen stays where it is.
      const putBack = section.current ? wordsBelow(section.current) : undefined
      flushSync(() => setHeight(next))
      putBack?.()
      keepHeight(key, next)
    }
    heightKnown.current?.()
  }
  const lose = () => { setLost(true); heightKnown.current?.() }

  // It has nothing to see as it is now: a picture still to come, or an empty layout.
  const words = lost || held || height === 0
  return (
    <section ref={section} className="bot-card bot-html" aria-label={card.title ?? 'Card'}>
      {card.title && <p className="bot-card-title">{card.title}</p>}
      {words && <p className="bot-html-words">{cardHtmlText(card.html) || 'A drawing'}</p>}
      {held && <button type="button" className="bot-html-show" onClick={() => setHeld(false)}>Show as a card</button>}
      {!lost && !held && (near
        ? <CardFrame guardKey={key} title={card.title ?? 'Card'} html={card.html} pictures={read} height={height ?? 0} onSize={size} onLost={lose} />
        : <div style={{ height: height ?? 0 }} />)}
    </section>
  )
}
