// The Browser screen's live view: the thread agent's page filling the area under the top bar, edge to edge, drawn on one
// canvas with one draw matrix (viewTransform.ts), with pinch zoom and pan kept on the phone (useZoomPan.ts). The page is
// laid out at the box's size and asked again after a rotation settles; until the new size comes, the picture of the old
// one shows at its own shape with plain bars beside it, never stretched. Nothing here sends input to the page yet.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import type { BrowserNeed, BrowserPageSize, BrowserPicture, BrowserState, LiveBrowser, ThreadPanelsApi } from '../../connection/threadPanels'
import { BROWSER_PICTURE_CAP, BROWSER_VIEW_FPS, browserPageSize, keyboardShown, pageWhileTyping, pictureTakesInput, showsOtherPage } from '../../connection/threadPanels'
import { Maximize, Minimize } from '../components/icons'
import { IconButton, Notice, Spinner } from '../components/primitives'
import { decodePicture, decodesBitmaps, LatestPictureDecoder } from './frameDecoder'
import { drawnRect, pictureShape, type Size } from './viewTransform'
import { useZoomPan } from './useZoomPan'

/** How wide the page is laid out: the phone's width (1), or twice it for a site made for computers ("Wider page", 2). */
export type BrowserLayout = 1 | 2

/** How long the box must keep its size (a rotation settling) before the page is asked at the new size. */
export const PAGE_RESIZE_MS = 300

/**
 * Sizes the page for the Browser screen: the box the picture fills (`box`), as wide as the phone or twice (`layout`), at
 * the screen's pixel ratio. While the soft keyboard is open the size asked last stays, so the page is not laid out again
 * under it. The phone does not know its path here, so pictures keep to the relay's cap.
 */
class PageSizer {
  /** The tallest visible height seen at each window width: the keyboard is open when far under it. */
  private readonly tallest = new Map<number, number>()
  private asked?: BrowserPageSize

  need(box: HTMLElement | null, layout: BrowserLayout): BrowserNeed {
    const width = window.innerWidth || 360
    const visible = window.visualViewport?.height ?? window.innerHeight ?? 0
    const tallest = Math.max(this.tallest.get(width) ?? 0, visible)
    this.tallest.set(width, tallest)
    // The picture's own box once it shows; until then the area it will fill.
    const frame = box?.querySelector<HTMLElement>('.m-browser__frame') ?? box
    const size = { width: frame?.clientWidth || width, height: frame?.clientHeight || window.innerHeight || 640 }
    const page = pageWhileTyping(this.asked, browserPageSize(size, window.devicePixelRatio || 1, layout), keyboardShown(visible, tallest))
    this.asked = page
    // The picture keeps to the relay's cap even when the page is laid out wider (Wider page on a wide screen): the page
    // width sets the layout, the picture width only what is sent.
    return { width: Math.min(page.width * page.scale, BROWSER_PICTURE_CAP.relay), fps: BROWSER_VIEW_FPS, page }
  }
}

/** What a watch showed, once it ended: its picture stays, as what the page was, but nothing about it is live now. */
function suspended(live: LiveBrowser): LiveBrowser {
  return { ...live, live: false, ...(live.picture ? { stale: true } : {}) }
}

/**
 * What a new watch says, with what the one before it showed kept until the new one says its own: the picture (stale)
 * until it sends one, and the state until it answers. A new watch that fails before its first answer leaves the last
 * page shown, dimmed, while it opens again; any state it does give (a closed browser too) is what shows.
 */
function carried(previous: LiveBrowser | undefined, next: LiveBrowser): LiveBrowser {
  const picture = !next.picture && previous?.picture
  const state = !next.state && previous?.state
  if (!picture && !state) return next
  return { ...next, ...(state ? { state } : {}), ...(picture ? { picture, stale: true } : {}) }
}

/**
 * The thread's browser watched live while the panel shows and the app is in front (`shown`); `restart` opens it again.
 * The page is sized to `box`, and asked again once the box keeps a new size for `PAGE_RESIZE_MS`.
 */
export function useLiveBrowser(panels: ThreadPanelsApi, threadId: string, box: RefObject<HTMLElement | null>, shown: boolean, layout: BrowserLayout) {
  // What the watches of this thread showed: another thread's (or connection's) is never shown for this one.
  const [held, setHeld] = useState<{ panels: ThreadPanelsApi; threadId: string; live: LiveBrowser }>()
  const [attempt, setAttempt] = useState(0)
  const onResize = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!shown) return undefined
    const element = box.current
    const sizer = new PageSizer()
    const watch = panels.watchBrowser(threadId, sizer.need(element, layout), (next) =>
      setHeld((previous) => ({ panels, threadId, live: carried(previous?.panels === panels && previous.threadId === threadId ? previous.live : undefined, next) })))
    let timer: number | undefined
    const resized = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => watch.resize(sizer.need(element, layout)), PAGE_RESIZE_MS)
    }
    onResize.current = resized
    const observer = element && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resized) : undefined
    if (element) observer?.observe(element)
    window.visualViewport?.addEventListener('resize', resized)
    return () => {
      onResize.current = () => undefined
      window.clearTimeout(timer)
      observer?.disconnect()
      window.visualViewport?.removeEventListener('resize', resized)
      watch.stop()
      // The app went to the background, or Refresh opens a new watch: what this one showed is not live any more.
      setHeld((previous) => previous && { ...previous, live: suspended(previous.live) })
    }
  }, [panels, threadId, box, shown, attempt, layout])
  const restart = useCallback(() => setAttempt((count) => count + 1), [])
  /** The picture's box changed size (it first showed, a rotation, a note above it): the page is asked again. */
  const boxChanged = useCallback(() => onResize.current(), [])
  const live = held && held.panels === panels && held.threadId === threadId ? held.live : undefined
  return { live, restart, boxChanged }
}

/** A picture the panel can show: decoded to a bitmap, or (a WebView without bitmaps) the address its bytes show from. */
interface ShownPicture {
  picture: BrowserPicture
  url?: string
  bitmap?: ImageBitmap
}

/**
 * The picture the panel shows, with its address: the newest one once its address is made, the one before until then.
 * The address is made and given up in one effect, so an effect that runs twice (React's StrictMode) never leaves the
 * page an address already given up. The picture comes with its own address, so what the panel says of a picture (its
 * page, "Live") is said of the pixels it shows, never of a newer picture still on its way.
 */
function useShownPicture(picture: BrowserPicture | undefined): ShownPicture | undefined {
  const [shown, setShown] = useState<ShownPicture>()
  const bitmaps = decodesBitmaps()
  // One decoder for the view: one decode at a time and the newest picture waiting, each replaced bitmap freed.
  const [decoder, setDecoder] = useState<LatestPictureDecoder<ImageBitmap>>()
  useEffect(() => {
    if (!bitmaps) return undefined
    const made = new LatestPictureDecoder<ImageBitmap>(decodePicture, (decoded) => setShown({ picture: decoded.picture, bitmap: decoded.image }))
    setDecoder(made)
    return () => made.stop()
  }, [bitmaps])
  useEffect(() => {
    if (!bitmaps) return
    if (!picture) setShown(undefined)
    else decoder?.push(picture)
  }, [bitmaps, decoder, picture])
  useEffect(() => {
    if (bitmaps) return undefined
    if (!picture || typeof URL.createObjectURL !== 'function') {
      setShown(undefined)
      return undefined
    }
    const url = URL.createObjectURL(new Blob([picture.bytes as BlobPart], { type: picture.type }))
    setShown({ picture, url })
    return () => URL.revokeObjectURL(url)
  }, [picture])
  return shown
}

/**
 * The agent uses another of its browser's tabs than the one the view follows: Chromium does not paint that one, so its
 * picture is a still until it is in front again. A person who took the browser over always has theirs in front.
 */
const onAnotherTab = (state: BrowserState): boolean => state.behind === true && state.control !== 'owner'

/** What the view says of the browser in a word or two, as the desktop's view says it. */
function browserStatus(state: BrowserState, live: boolean | undefined, current: boolean): string {
  if (state.windowed) return 'In a window on the computer'
  if (live === false) return 'Not updating'
  if (onAnotherTab(state)) return 'On another tab'
  if (state.loading) return 'Loading…'
  if (state.control === 'owner') return 'Someone took it over'
  // Live only over a current picture: a watch can be answered before any picture comes (or before a new one after the
  // view opened again), and on a still page none may come for a while.
  return live && current ? 'Live' : ''
}

/** How long the panel waits for the first picture before it says why there is none yet. */
export const PICTURE_WAIT_MS = 2000

/**
 * What later input reads of the view: the page point under a screen point (undefined in the letterbox), and the number
 * of the picture on screen.
 */
export interface BrowserPageHandle {
  pageAt(clientX: number, clientY: number): { x: number; y: number } | undefined
  frameId(): number | undefined
}

/** A decoded picture drawn on the box's canvas through the view's draw matrix, at the screen's pixel ratio. */
function drawPicture(canvas: HTMLCanvasElement, bitmap: ImageBitmap | undefined, box: Size, page: Size | undefined, view: { z: number; panX: number; panY: number }): boolean {
  // No picture yet: the canvas is hidden, so there is nothing to draw.
  if (!bitmap || !page) return false
  const ratio = window.devicePixelRatio || 1
  const width = Math.max(1, Math.round(box.width * ratio))
  const height = Math.max(1, Math.round(box.height * ratio))
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  let context: CanvasRenderingContext2D | null = null
  try {
    context = canvas.getContext('2d')
  } catch {
    return false
  }
  if (!context) return false
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, box.width, box.height)
  const rect = drawnRect(box, page, view)
  context.imageSmoothingQuality = 'high'
  try {
    context.drawImage(bitmap, rect.left, rect.top, rect.width, rect.height)
    return true
  } catch {
    // A bitmap already freed (a newer one replaced it): the newer one draws next.
    return false
  }
}

/**
 * The live picture of the page, filling its box; a calm "Getting the page…" until the first one comes. The computer
 * sends a picture when the page paints: a still page that another view already watches sends none until it changes.
 */
function LivePage({ picture, shown, live, title, otherPage, inputReady, handle, onBox, onDrawn }: { picture?: BrowserPicture; shown?: ShownPicture; live: boolean; title: string; otherPage: boolean; inputReady: boolean; handle?: MutableRefObject<BrowserPageHandle | null>; onBox?: () => void; onDrawn?: (picture: BrowserPicture) => void }) {
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [waited, setWaited] = useState(false)
  const pictured = Boolean(picture)
  useEffect(() => {
    if (pictured) return undefined
    const timer = window.setTimeout(() => setWaited(true), PICTURE_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [pictured])
  const bitmap = shown?.bitmap
  const page = shown ? pictureShape(shown.picture) : undefined
  const frame = useRef<number | undefined>(undefined)
  // The picture the canvas last drew, or shows as an image: the one a touch is aimed at.
  const drawnPicture = useRef<BrowserPicture | undefined>(undefined)
  if (shown && !shown.bitmap) drawnPicture.current = shown.picture
  const latest = useRef<{ bitmap?: ImageBitmap; page?: Size; picture?: BrowserPicture; onDrawn?: (picture: BrowserPicture) => void }>({})
  latest.current = { ...(bitmap ? { bitmap } : {}), ...(page ? { page } : {}), ...(shown ? { picture: shown.picture } : {}), ...(onDrawn ? { onDrawn } : {}) }
  // Drawn once per animation frame at most, however often the view moves.
  const draw = useCallback(() => {
    if (frame.current !== undefined) return
    const run = () => {
      frame.current = undefined
      const element = canvas.current
      const now = latest.current
      // The picture counts as on screen only once the canvas really drew it.
      if (element && drawPicture(element, now.bitmap, zoom.box.current, now.page, zoom.view.current) && now.picture) {
        drawnPicture.current = now.picture
        now.onDrawn?.(now.picture)
      }
    }
    if (typeof requestAnimationFrame === 'function') frame.current = requestAnimationFrame(run)
    else run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const zoom = useZoomPan(stage, page, draw, onBox)
  useLayoutEffect(() => { draw() }, [bitmap, draw])
  useEffect(() => () => { if (frame.current !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.current) }, [])
  useEffect(() => {
    if (!handle) return undefined
    handle.current = { pageAt: zoom.pageAt, frameId: () => drawnPicture.current?.id }
    return () => { handle.current = null }
  }, [handle, zoom.pageAt])

  const waiting = !picture || !shown || otherPage
  const label = title ? `The page “${title}” in the thread’s browser` : 'The page in the thread’s browser'
  return (
    <div ref={stage} className="m-browser__frame" data-live={(live && !waiting) || undefined} data-input-ready={(inputReady && !waiting) || undefined} data-waiting={waiting || undefined}>
      {shown && !otherPage && (shown.bitmap ? null : <img src={shown.url} alt={label} draggable={false} />)}
      <canvas ref={canvas} role={bitmap && !otherPage ? 'img' : undefined} aria-label={bitmap && !otherPage ? label : undefined} aria-hidden={bitmap && !otherPage ? undefined : true} hidden={!bitmap || otherPage} />
      {waiting && (
        <div className="m-browser__wait">
          {waited && !picture
            ? <p className="m-pr__meta" role="status">No picture yet. It shows when the page next changes.</p>
            : <p className="m-pr__meta"><Spinner label="Getting the page…" /><span aria-hidden="true">Getting the page…</span></p>}
        </div>
      )}
    </div>
  )
}

export interface BrowserViewProps {
  state: BrowserState
  live?: boolean
  picture?: BrowserPicture
  stale?: boolean
  note?: string
  error?: string
  layout?: BrowserLayout
  onLayout?: (layout: BrowserLayout) => void
  /** Shown under the top bar: why the page can only be watched from here. */
  viewOnly?: string
  fullscreen?: boolean
  onFullscreen?: (fullscreen: boolean) => void
  handle?: MutableRefObject<BrowserPageHandle | null>
  /** The picture's box changed size. */
  onBox?: () => void
}

export function BrowserView({ state, live, picture, stale, note, error, layout, onLayout, viewOnly, fullscreen = false, onFullscreen, handle, onBox }: BrowserViewProps) {
  // The page, "Live" and the dimming are read from the picture on screen: a newer one counts once it shows.
  const decoded = useShownPicture(picture)
  // A decoded bitmap counts as shown only after the canvas drew it (a WebView without a canvas, or a draw that threw,
  // leaves it not current until a later draw works). A picture shown as an image counts at once.
  const [drawn, setDrawn] = useState<BrowserPicture>()
  const onDrawn = useCallback((each: BrowserPicture) => setDrawn((before) => (before === each ? before : each)), [])
  const shown = decoded && (!decoded.bitmap || drawn === decoded.picture) ? decoded : undefined
  // Every picture seen before the watch went stale is stale for good: the one received last, and an older one the
  // decoder may still show or hold. Only a picture that arrived after (from the stream now open) is current, so "Live"
  // and input readiness come back only once one of those is on screen.
  const [epochs] = useState(() => ({ now: 0, staleUpTo: -1, of: new WeakMap<BrowserPicture, number>() }))
  if (picture && !epochs.of.has(picture)) epochs.of.set(picture, epochs.now)
  if (stale && picture) {
    epochs.staleUpTo = epochs.now
    epochs.now += 1
  }
  const shownStale = shown !== undefined && (epochs.of.get(shown.picture) ?? epochs.now) <= epochs.staleUpTo
  const otherPage = shown !== undefined && showsOtherPage(state, shown.picture)
  // What the canvas draws, before it counts as shown: hidden while it is of another page than the state's.
  const drawing = decoded && !showsOtherPage(state, decoded.picture) ? decoded : undefined
  const status = browserStatus(state, live, Boolean(shown) && !shownStale && !otherPage)
  // Input may be aimed at the picture on screen only once its number and the page's size it shows are known. Nothing
  // sends input yet.
  const inputReady = Boolean(shown) && !otherPage && pictureTakesInput(shown?.picture, shownStale)
  const title = state.tab?.title || state.tab?.url || ''
  const showsPage = live !== undefined && !state.windowed
  const fullscreenButton = onFullscreen && showsPage
    ? <IconButton label={fullscreen ? 'Leave full screen' : 'Full screen'} onClick={() => onFullscreen(!fullscreen)}>{fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}</IconButton>
    : null
  return (
    <div className="m-browser" data-fullscreen={fullscreen || undefined}>
      {!fullscreen && (
        <div className="m-pr__head m-browser__head">
          <div className="m-browser__line">
            {state.tab && <h2>{title}</h2>}
            <p className="m-pr__meta m-browser__state">
              {status && <span className="m-browser__status" data-live={status === 'Live' || undefined}>{status}</span>}
              {status && state.control === 'bot' && <span aria-hidden="true">·</span>}
              {state.control === 'bot' && <span>The agent uses it</span>}
            </p>
          </div>
          <div className="m-browser__line">
            {state.tab && <p className="m-pr__meta m-browser__url">{state.tab.url}</p>}
            {onLayout && (
              <button type="button" className="m-browser__wider" aria-pressed={layout === 2} onClick={() => onLayout(layout === 2 ? 1 : 2)}>
                Wider page
              </button>
            )}
            {fullscreenButton}
          </div>
          {state.tabs.length > 1 && (
            <section className="m-browser__tabs" aria-label="Tabs">
              <ul>
                {state.tabs.map((tab) => (
                  <li key={tab.id} aria-current={tab.id === state.tabId || undefined} title={tab.url}>{tab.title || tab.url}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {!fullscreen && (
        <div className="m-browser__notes">
          {viewOnly && <p className="m-pr__meta m-browser__note">{viewOnly}</p>}
          {live !== undefined && onAnotherTab(state) && <p className="m-pr__meta m-browser__note">The agent is using another of its tabs. This picture updates when it’s back on this one.</p>}
          {state.asks && <Notice tone="info">{`The agent needs a person: ${state.asks}`}</Notice>}
          {state.problem && <Notice>{state.problem}</Notice>}
          {state.stalled && <Notice tone="info">{state.stalled}</Notice>}
          {error && <Notice>{error}</Notice>}
          {note && <p className="m-pr__meta m-browser__note">{note}</p>}
        </div>
      )}
      {showsPage && <LivePage live={Boolean(live) && Boolean(shown) && !shownStale && !onAnotherTab(state)} title={title} otherPage={decoded !== undefined && !drawing} inputReady={inputReady} onDrawn={onDrawn} {...(picture ? { picture } : {})} {...(decoded ? { shown: decoded } : {})} {...(handle ? { handle } : {})} {...(onBox ? { onBox } : {})} />}
      {fullscreen && fullscreenButton && <div className="m-browser__exit">{fullscreenButton}</div>}
    </div>
  )
}
