// The Browser screen's live view: the thread agent's page filling the area under the top bar, edge to edge, drawn on one
// canvas with one draw matrix (viewTransform.ts), with pinch zoom and pan kept on the phone (useZoomPan.ts). The page is
// laid out at the box's size and asked again after a rotation settles; until the new size comes, the picture of the old
// one shows at its own shape with plain bars beside it, never stretched. While this phone holds the browser, a finger
// on the page is input to it (PageTouchLayer.tsx), and the page's dialogs and dropdowns are answered in sheets.
import { AskTakeControl, BrowserControlButton, BrowserControlChip, BrowserControlNotice, browserUser, type BrowserControlHandle } from './BrowserControlBar'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from 'react'
import type { BrowserNeed, BrowserPageSize, BrowserPicture, BrowserState, BrowserWatch, LiveBrowser, BrowserSource } from '../../connection/threadPanels'
import { BROWSER_PICTURE_CAP, BROWSER_VIEW_FPS, browserPageSize, keyboardShown, pageWhileTyping, pictureTakesInput, showsOtherPage } from '../../connection/threadPanels'
import { Bot, Maximize, Minimize, Monitor, PictureInPicture, User } from '../components/icons'
import { IconButton, Notice, Spinner } from '../components/primitives'
import { decodePicture, decodesBitmaps, LatestPictureDecoder } from './frameDecoder'
import { drawnRect, fitScale, pageAt as pageAtView, pictureShape, type Size, type ViewTransform } from './viewTransform'
import { useZoomPan, type TouchHooks } from './useZoomPan'
import { HINT_TEXT, TouchMarks, usePageTouch, type TapMark } from './PageTouchLayer'
import { DialogSheet, PickerSheet } from './BrowserSheets'
import { useBrowserKeyboard } from './BrowserKeyboard'
import { AddressBar, useHeldHistory } from './AddressBar'
import { ReconnectChip } from './ReconnectChip'
import { BrowserTabs, type TabOpsHandle } from './BrowserTabs'

/** How wide the page is laid out: the phone's width (1), or twice it for a site made for computers ("Wider page", 2). */
export type BrowserLayout = 1 | 2

/** How long the box must keep its size (a rotation settling) before the page is asked at the new size. */
export const PAGE_RESIZE_MS = 300

/** A text field has focus (the page's hidden typing fields, the address): the soft keyboard is up or on its way. */
function editing(): boolean {
  const active = typeof document !== 'undefined' ? document.activeElement : null
  return active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && active.type !== 'button' && active.type !== 'checkbox')
}

/**
 * Sizes the page for the Browser screen: the box the picture fills (`box`), as wide as the phone or twice (`layout`), at
 * the screen's pixel ratio. While the soft keyboard is open, or a field has focus, the size asked last stays, so the
 * page is not laid out again under it. The phone does not know its path here, so pictures keep to the relay's cap.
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
    // Typing: the soft keyboard is up, or about to be (a field of the screen has focus).
    const typing = keyboardShown(visible, tallest) || editing()
    const page = pageWhileTyping(this.asked, browserPageSize(size, window.devicePixelRatio || 1, layout), typing)
    this.asked = page
    // The picture keeps to the relay's cap even when the page is laid out wider (Wider page on a wide screen): the page
    // width sets the layout, the picture width only what is sent.
    return { width: Math.min(page.width * page.scale, BROWSER_PICTURE_CAP.relay), fps: BROWSER_VIEW_FPS, page }
  }
}

/** What a watch showed, once it ended: its picture stays, as what the page was, but nothing about it is live now. */
function suspended(live: LiveBrowser): LiveBrowser {
  const { connected: _connected, ...rest } = live
  return { ...rest, live: false, ...(live.picture ? { stale: true } : {}) }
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
/**
 * How the watch asks the page's size. `always`: as the screen's size, from the first watch (an older computer, which
 * lays the page out for the screen that watches). Otherwise a watch opens without a page size (a computer with shared
 * pages lays a page out only for the view that holds it, and one not known yet is treated as one), and asks it only
 * while `viewId` names that same watch: a value kept from an earlier watch never sizes a fresh one.
 */
export interface PageSizing { always: boolean; viewId?: string }

export function useLiveBrowser(panels: BrowserSource, threadId: string, box: RefObject<HTMLElement | null>, shown: boolean, layout: BrowserLayout, pip = false, sizing: PageSizing = { always: true }) {
  // What the watches of this thread showed: another thread's (or connection's) is never shown for this one.
  const [held, setHeld] = useState<{ panels: BrowserSource; threadId: string; live: LiveBrowser }>()
  const [attempt, setAttempt] = useState(0)
  // The watch's view, with the source and browser it belongs to: another source's view is never this one's.
  const [view, setView] = useState<{ panels: BrowserSource; threadId: string; viewId?: string }>()
  const viewId = view && view.panels === panels && view.threadId === threadId ? view.viewId : undefined
  const onResize = useRef<() => void>(() => undefined)
  // The page size asked last outside picture-in-picture: a watch that opens again in PiP (the screen woke) asks it again.
  const lastNeed = useRef<BrowserNeed>(undefined)
  // In picture-in-picture the window is tiny: the page keeps the size asked before, and is asked once on the way out.
  const inPip = useRef(pip)
  const wasPip = useRef(pip)
  const watchRef = useRef<BrowserWatch | undefined>(undefined)
  const alwaysSize = useRef(sizing.always)
  alwaysSize.current = sizing.always
  // Whether the current watch asks the page's size; a new watch starts from `always` alone.
  const sizes = useRef(sizing.always)
  useEffect(() => {
    inPip.current = pip
    if (wasPip.current && !pip) onResize.current()
    wasPip.current = pip
  }, [pip])
  useEffect(() => {
    if (!shown) return undefined
    const element = box.current
    const sizer = new PageSizer()
    sizes.current = alwaysSize.current
    const sized = (need: BrowserNeed): BrowserNeed => {
      if (sizes.current) return need
      const { page: _page, ...rest } = need
      return rest
    }
    const first = inPip.current && lastNeed.current ? lastNeed.current : sizer.need(element, layout)
    if (!inPip.current) lastNeed.current = first
    const watch = panels.watchBrowser(threadId, sized(first), (next) =>
      setHeld((previous) => ({ panels, threadId, live: carried(previous?.panels === panels && previous.threadId === threadId ? previous.live : undefined, next) })))
    watchRef.current = watch
    setView({ panels, threadId, ...(watch.viewId ? { viewId: watch.viewId } : {}) })
    let timer: number | undefined
    const resized = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (inPip.current) return
        lastNeed.current = sizer.need(element, layout)
        watch.resize(sized(lastNeed.current))
      }, PAGE_RESIZE_MS)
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
      if (watchRef.current === watch) watchRef.current = undefined
      // The app went to the background, or Refresh opens a new watch: what this one showed is not live any more.
      setHeld((previous) => previous && { ...previous, live: suspended(previous.live) })
    }
  }, [panels, threadId, box, shown, attempt, layout])
  // Declared after the watch's effect: on the commit a watch opens, this sees it (and its `viewId`) and asks again only
  // when this watch's own sizing differs from how it opened.
  useEffect(() => {
    const watch = watchRef.current
    if (!watch) return
    // Compared with the watch open now, never with the id this render still shows (a new watch's id comes a render later).
    const want = sizing.always || (sizing.viewId !== undefined && sizing.viewId === watch.viewId)
    if (sizes.current === want) return
    sizes.current = want
    onResize.current()
  }, [sizing.always, sizing.viewId, viewId])
  const restart = useCallback(() => setAttempt((count) => count + 1), [])
  /** The picture's box changed size (it first showed, a rotation, a note above it): the page is asked again. */
  const boxChanged = useCallback(() => onResize.current(), [])
  const live = held && held.panels === panels && held.threadId === threadId ? held.live : undefined
  /** A tab operation's answer, applied to the watch this screen has now (none: nothing to apply it to). */
  const adopt = useCallback((state: BrowserState, forView: string, sentAt?: number) => {
    const watch = watchRef.current
    // Only into the watch it was asked for: never into a newer one that replaced it.
    if (watch && watch.viewId === forView) watch.adopt?.(state, sentAt)
  }, [])
  /** Where the watch's stream is now, as a tab call goes (`BrowserWatch.mark`). */
  const mark = useCallback((forView: string) => {
    const watch = watchRef.current
    return watch && watch.viewId === forView ? watch.mark?.() : undefined
  }, [])
  return { live, restart, boxChanged, viewId, adopt, mark }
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

/**
 * What the view says of the browser in a word or two, beside its title: only what is out of the ordinary. "Live" is a
 * green dot, who uses the page an icon (`browserUser`), and a page loading spins the Reload button.
 */
function browserStatus(state: BrowserState, live: boolean | undefined, current: boolean): string {
  if (state.windowed) return 'In a window on the computer'
  if (live === false) return 'Not updating'
  if (onAnotherTab(state)) return 'On another tab'
  // Live only over a current picture: a watch can be answered before any picture comes (or before a new one after the
  // view opened again), and on a still page none may come for a while.
  return live && current ? 'Live' : ''
}

/** The page asks for files: only Mousse on the computer answers that, from its own file dialog. */
export function chooserText(chooser: { multiple: boolean; site?: string }): string {
  const who = chooser.site ? `${chooser.site} asks` : 'The page asks'
  return `${who} for ${chooser.multiple ? 'files' : 'a file'}. Choose ${chooser.multiple ? 'them' : 'it'} in Mousse on the computer.`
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
  /** Screen pixels per page pixel of the picture on screen (`s0 * z`); 0 with none. */
  scale(): number
}

/**
 * The last picture really put on screen, with everything a touch needs to be aimed at it: its number, the page size it
 * shows, and the draw matrix and box it was drawn with. "Live", the page's label, input readiness, `pageAt()` and
 * `frameId()` all read this one record, so they never mix one picture's number with another's coordinates.
 */
export interface DrawReceipt {
  picture: BrowserPicture
  page: Size
  view: ViewTransform
  box: Size
}

/** The image fallback's CSS placing the page at the draw matrix: its own page size, moved and scaled from its corner. */
export function imageStyle(box: Size, page: Size, view: ViewTransform): { width: string; height: string; transform: string; transformOrigin: string } {
  const scale = fitScale(box, page) * view.z
  return { width: `${page.width}px`, height: `${page.height}px`, transform: `translate(${view.panX}px, ${view.panY}px) scale(${scale})`, transformOrigin: '0 0' }
}

/**
 * Draws a decoded picture on the box's canvas through the view's draw matrix, at the screen's pixel ratio. Says whether
 * it touched the canvas (resized or cleared it: what was on it is gone) and whether the picture is now on it.
 */
function drawPicture(canvas: HTMLCanvasElement, bitmap: ImageBitmap, box: Size, page: Size, view: ViewTransform): { touched: boolean; drawn: boolean } {
  const ratio = window.devicePixelRatio || 1
  const width = Math.max(1, Math.round(box.width * ratio))
  const height = Math.max(1, Math.round(box.height * ratio))
  let touched = false
  if (canvas.width !== width) { canvas.width = width; touched = true }
  if (canvas.height !== height) { canvas.height = height; touched = true }
  let context: CanvasRenderingContext2D | null = null
  try {
    context = canvas.getContext('2d')
  } catch {
    return { touched, drawn: false }
  }
  if (!context) return { touched, drawn: false }
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, box.width, box.height)
  const rect = drawnRect(box, page, view)
  context.imageSmoothingQuality = 'high'
  try {
    context.drawImage(bitmap, rect.left, rect.top, rect.width, rect.height)
    return { touched: true, drawn: true }
  } catch {
    // A bitmap already freed (a newer one replaced it): the newer one draws next.
    return { touched: true, drawn: false }
  }
}

/**
 * The live picture of the page, filling its box; a calm "Getting the page…" until the first one comes. The computer
 * sends a picture when the page paints: a still page that another view already watches sends none until it changes.
 */
function LivePage({ picture, shown, live, title, otherPage, inputReady, handle, onBox, onDrawn, stageRef, touch, marks, hint, overlay, notes }: { picture?: BrowserPicture; shown?: ShownPicture; live: boolean; title: string; otherPage: boolean; inputReady: boolean; handle?: MutableRefObject<BrowserPageHandle | null>; onBox?: () => void; onDrawn?: (receipt: DrawReceipt | undefined) => void; stageRef?: MutableRefObject<HTMLDivElement | null>; touch?: MutableRefObject<TouchHooks | null>; marks?: TapMark[]; hint?: boolean; overlay?: ReactNode; notes?: ReactNode }) {
  const ownStage = useRef<HTMLDivElement>(null)
  const stage = stageRef ?? ownStage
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
  const image = useRef<HTMLImageElement>(null)
  // The last picture really on screen, with how it was drawn.
  const receipt = useRef<DrawReceipt | undefined>(undefined)
  const latest = useRef<{ bitmap?: ImageBitmap; page?: Size; picture?: BrowserPicture; onDrawn?: (receipt: DrawReceipt | undefined) => void }>({})
  latest.current = { ...(bitmap ? { bitmap } : {}), ...(page ? { page } : {}), ...(shown ? { picture: shown.picture } : {}), ...(onDrawn ? { onDrawn } : {}) }
  const give = (next: DrawReceipt | undefined) => {
    receipt.current = next
    latest.current.onDrawn?.(next)
  }
  // Drawn once per animation frame at most, however often the view moves.
  const draw = useCallback(() => {
    if (frame.current !== undefined) return
    const run = () => {
      frame.current = undefined
      const now = latest.current
      const box = { ...zoom.box.current }
      const view = { ...zoom.view.current }
      if (!now.picture || !now.page) return
      if (now.bitmap) {
        const element = canvas.current
        if (!element) return
        // The picture counts as on screen only once the canvas really drew it; a draw that cleared it and failed takes
        // back what was on screen.
        const result = drawPicture(element, now.bitmap, box, now.page, view)
        if (result.drawn) give({ picture: now.picture, page: now.page, view, box })
        else if (result.touched && receipt.current) give(undefined)
        return
      }
      // Without bitmaps the picture is an image, placed by the same matrix.
      const element = image.current
      if (!element) return
      Object.assign(element.style, imageStyle(box, now.page, view))
      give({ picture: now.picture, page: now.page, view, box })
    }
    // An image is placed at once (no pixels to draw); a bitmap draws on the next animation frame.
    if (typeof requestAnimationFrame === 'function' && latest.current.bitmap) frame.current = requestAnimationFrame(run)
    else run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const zoom = useZoomPan(stage, page, draw, onBox, touch)
  const shownUrl = shown?.url
  // The image is made anew when it shows again after another page's picture: placed again before it paints.
  useLayoutEffect(() => { draw() }, [bitmap, shownUrl, otherPage, draw])
  useEffect(() => () => { if (frame.current !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.current) }, [])
  useEffect(() => {
    if (!handle) return undefined
    handle.current = {
      // Aimed through the matrix the picture on screen was drawn with, at that picture's number.
      pageAt: (clientX, clientY) => {
        const now = receipt.current
        const element = stage.current
        if (!now || !element) return undefined
        const rect = element.getBoundingClientRect()
        return pageAtView({ left: rect.left, top: rect.top, ...now.box }, now.page, now.view, clientX, clientY)
      },
      frameId: () => receipt.current?.picture.id,
      scale: () => {
        const now = receipt.current
        return now ? fitScale(now.box, now.page) * now.view.z : 0
      },
    }
    return () => { handle.current = null }
  }, [handle])

  const waiting = !picture || !shown || otherPage
  const label = title ? `The page “${title}” in the thread’s browser` : 'The page in the thread’s browser'
  return (
    <div ref={stage} className="m-browser__frame" data-live={(live && !waiting) || undefined} data-input-ready={(inputReady && !waiting) || undefined} data-waiting={waiting || undefined}>
      {shown && !otherPage && (shown.bitmap ? null : <img ref={image} src={shown.url} alt={label} draggable={false} />)}
      <canvas ref={canvas} role={bitmap && !otherPage ? 'img' : undefined} aria-label={bitmap && !otherPage ? label : undefined} aria-hidden={bitmap && !otherPage ? undefined : true} hidden={!bitmap || otherPage} />
      <TouchMarks marks={marks ?? []} />
      {overlay}
      {/* Short lines float over the foot of the page, so the page never moves or changes size as they come and go. */}
      {(hint || notes) && (
        <div className="m-browser__float">
          {hint && <p className="m-browser__float-line m-browser__hint" role="status">{HINT_TEXT}</p>}
          {notes}
        </div>
      )}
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

/** Resume: lets the agent go on from its ask on this page; the page is then given back. */
function ResumeButton({ resume }: { resume: { busy: boolean; run(): void } }) {
  return (
    <button type="button" className="m-browser__resume" aria-label="Resume: let the agent go on from here" disabled={resume.busy} onClick={resume.run}>
      {resume.busy ? 'Resuming…' : 'Resume'}
    </button>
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
  /** Take control / Hand back (`BrowserControlBar.tsx`), when this phone may use the page. */
  control?: BrowserControlHandle
  /** In picture-in-picture: only the page shows, fitted whole, and takes no input. */
  pip?: boolean
  /** Shrinks the app into picture-in-picture (Android, a live page); the button shows only when given. */
  onPip?: () => void
  /** The tab operations this phone may ask (`BrowserTabs.tsx`); without them the tabs are only listed. */
  tabs?: TabOpsHandle
  /** The deliberate Resume of the agent's ask on the page this phone holds, when the computer offers it for that ask. */
  resume?: { busy: boolean; run(): void }
}

export function BrowserView({ state, live, picture, stale, note, error, layout, onLayout, viewOnly, fullscreen = false, onFullscreen, handle, onBox, control, pip = false, onPip, tabs, resume }: BrowserViewProps) {
  // The page, "Live" and the dimming are read from the picture on screen: a newer one counts once it shows.
  const decoded = useShownPicture(picture)
  // A decoded bitmap counts as shown only after the canvas drew it (a WebView without a canvas, or a draw that threw,
  // leaves it not current until a later draw works). An image counts once it is placed by the same matrix.
  const [drawn, setDrawn] = useState<BrowserPicture>()
  const onDrawn = useCallback((receipt: DrawReceipt | undefined) => setDrawn(receipt?.picture), [])
  // The picture on screen: the last one the canvas drew (or the image placed). A newer one decoded but not drawn yet
  // leaves the older one on screen, so a refresh never opens a gap in which the page seems gone and a gesture ends.
  const shown = decoded ? drawn : undefined
  // Every picture seen before the watch went stale is stale for good: the one received last, and an older one the
  // decoder may still show or hold. Only a picture that arrived after (from the stream now open) is current, so "Live"
  // and input readiness come back only once one of those is on screen.
  const [epochs] = useState(() => ({ now: 0, staleUpTo: -1, of: new WeakMap<BrowserPicture, number>() }))
  if (picture && !epochs.of.has(picture)) epochs.of.set(picture, epochs.now)
  if (stale && picture) {
    epochs.staleUpTo = epochs.now
    epochs.now += 1
  }
  const shownStale = shown !== undefined && (epochs.of.get(shown) ?? epochs.now) <= epochs.staleUpTo
  const otherPage = shown !== undefined && showsOtherPage(state, shown)
  // What the canvas draws, before it counts as shown: hidden while it is of another page than the state's.
  const drawing = decoded && !showsOtherPage(state, decoded.picture) ? decoded : undefined
  const status = browserStatus(state, live, Boolean(shown) && !shownStale && !otherPage)
  // Input may be aimed at the picture on screen only once its number and the page's size it shows are known. Nothing
  // sends input yet.
  // While a newer picture of another page waits to be drawn, the canvas is hidden behind the wait: nothing is aimed then.
  const canvasHidden = decoded !== undefined && !drawing
  // Nothing is aimed in picture-in-picture: no input is possible in its small window.
  // While a tab operation is on its way the picture may be of the tab before: nothing is aimed at it until it answers.
  const switching = Boolean(tabs?.pending)
  const inputReady = !pip && !switching && Boolean(shown) && !otherPage && !canvasHidden && pictureTakesInput(shown, shownStale)
  const title = state.tab?.title || state.tab?.url || ''
  // The agent's ask is said on its own page only: one that names another tab waits there (the tab strip marks it).
  const shownAsk = state.ask ? (state.ask.tabId === state.tabId ? state.asks : undefined) : state.asks
  // Input goes to the page only once the picture on screen takes it: the one drawn, of the page shown, current.
  const controller = control?.control
  useEffect(() => controller?.setInputReady(inputReady), [controller, inputReady])
  // A finger on the page: input while this phone holds the browser; a hint to take control while it doesn't.
  const ownHandle = useRef<BrowserPageHandle | null>(null)
  const pageHandle = handle ?? ownHandle
  const stage = useRef<HTMLDivElement | null>(null)
  const touch = usePageTouch(controller, inputReady, pageHandle, stage, state.tab?.pageKey ?? state.tab?.url)
  const held = control?.state.phase === 'held'
  // Pages seen while held: kept here, so full screen (which hides the address bar) doesn't forget them.
  const heldHistory = useHeldHistory(held, state.tab?.url)
  // The page's dialog, answered once: the sheet closes at the answer, before the computer says it closed.
  // Keyed by the opening's number, not its text: the same question asked again is a new opening and shows again.
  const [answered, setAnswered] = useState<string>()
  const dialogKey = state.dialog ? (state.dialog.instance !== undefined ? `#${state.dialog.instance}` : JSON.stringify(state.dialog)) : undefined
  useEffect(() => { if (!dialogKey) setAnswered(undefined) }, [dialogKey])
  // Control taken again: whatever was answered under the last hold is forgotten.
  useEffect(() => { if (held) return; setAnswered(undefined) }, [held])
  // A leave question this view is asked through its close (`closePrompt`) is answered in the tabs, never twice here.
  const closeAsks = state.dialog?.type === 'beforeunload' && state.closePrompt?.reason === 'beforeunload' && state.closePrompt.tabId === state.tabId
  const dialog = held && state.dialog && !closeAsks && dialogKey !== answered ? state.dialog : undefined
  const showsPage = live !== undefined && !state.windowed
  // Typing: the icon goes in the bar, its lines over the page, its hidden fields at the screen's root. None of it in
  // picture-in-picture, where the page only shows.
  const keyboard = useBrowserKeyboard({ control: controller, usable: Boolean(showsPage && !pip && held && control?.state.typable), focus: control?.state.focus, focusChecks: control?.focusChecks, focusPending: control?.state.focusPending === true, ...(control?.state.tabEpoch !== undefined ? { tabEpoch: control.state.tabEpoch } : {}) })
  const typingFields = showsPage && control && !pip ? keyboard.fields : null
  const fullscreenButton = onFullscreen && showsPage
    ? <IconButton label={fullscreen ? 'Leave full screen' : 'Full screen'} onClick={() => onFullscreen(!fullscreen)}>{fullscreen ? <Minimize size={18} /> : <Maximize size={18} />}</IconButton>
    : null
  const pipButton = onPip && showsPage ? <IconButton label="Picture in picture" onClick={onPip}><PictureInPicture size={18} /></IconButton> : null
  const controlButton = control ? <BrowserControlButton handle={control} asks={Boolean(state.asks) && state.tabOperations === undefined} /> : null
  // Lines that come and go float over the page: the page keeps its size and place under them.
  const floating = control || keyboard.notes ? <>{control && <BrowserControlChip handle={control} />}{keyboard.notes}</> : null
  // In picture-in-picture the page only shows: no touch, marks or hint (and no input: inputReady is off).
  const livePage = showsPage && <LivePage live={Boolean(live) && Boolean(shown) && !shownStale && !onAnotherTab(state)} title={title} otherPage={canvasHidden} inputReady={inputReady} onDrawn={onDrawn} {...(picture ? { picture } : {})} {...(decoded ? { shown: decoded } : {})} handle={pageHandle} stageRef={stage} {...(pip ? {} : { touch: touch.hooks, marks: touch.marks, hint: touch.hint, overlay: <ReconnectChip lost={live === false || shownStale} />, notes: floating })} {...(onBox ? { onBox } : {})} />
  // In picture-in-picture only the page shows, filling the small window; its box changing size fits it whole again.
  if (pip) return <div className="m-browser" data-pip="">{livePage}</div>
  const user = browserUser(state, Boolean(held))
  return (
    <div className="m-browser" data-fullscreen={fullscreen || undefined}>
      {!fullscreen && (
        <div className="m-pr__head m-browser__head">
          {state.tab && (
            <AddressBar
              url={state.tab.url}
              loading={state.loading}
              held={held}
              backActive={!fullscreen}
              send={(input) => { controller?.send(input) }}
              hint={touch.showHint}
              history={heldHistory}
              readOnly={!controller || control?.state.phase === 'unsupported'}
            />
          )}
          {/* One line: the page's title with who uses it, then the page's tools as icons and the control button. */}
          <div className="m-browser__line">
            {state.tab && <h2>{title}</h2>}
            <p className="m-pr__meta m-browser__state">
              {status === 'Live'
                ? <span className="m-browser__status" data-live=""><span className="m-sr-only">Live</span></span>
                : status && <span className="m-browser__status">{status}</span>}
              {showsPage && (
                <span className="m-browser__user" data-who={user.who} role="img" aria-label={user.label} title={user.label}>
                  {user.who === 'agent' ? <Bot size={16} /> : <User size={16} />}
                </span>
              )}
            </p>
            <span className="m-browser__actions">
              {onLayout && (
                <IconButton label="Wider page" className="m-browser__wider" aria-pressed={layout === 2} onClick={() => onLayout(layout === 2 ? 1 : 2)}>
                  <Monitor size={18} />
                </IconButton>
              )}
              {keyboard.button}
              {pipButton}
              {fullscreenButton}
              {resume && <ResumeButton resume={resume} />}
              {controlButton}
            </span>
          </div>
          <BrowserTabs state={state} {...(tabs ? { ops: tabs } : {})} />
        </div>
      )}
      {!fullscreen && (
        <div className="m-browser__notes">
          {viewOnly && <p className="m-pr__meta m-browser__note">{viewOnly}</p>}
          {live !== undefined && onAnotherTab(state) && <p className="m-pr__meta m-browser__note">The agent is using another of its tabs. This picture updates when it’s back on this one.</p>}
          {control && <BrowserControlNotice handle={control} />}
          {shownAsk && <Notice tone="info">{`The agent needs a person: ${shownAsk}`}{control && <AskTakeControl handle={control} />}</Notice>}
          {state.dialog && !held && !closeAsks && <p className="m-pr__meta m-browser__note">{controller ? 'The page shows a dialog. Take control to answer it.' : 'The page shows a dialog. It’s answered in Mousse on the computer.'}</p>}
          {state.problem && <Notice tone="info">{state.problem}</Notice>}
          {state.chooser && <p className="m-pr__meta m-browser__note" role="status">{chooserText(state.chooser)}</p>}
          {state.stalled && <Notice tone="info">{state.stalled}</Notice>}
          {error && <Notice>{error}</Notice>}
          {note && <p className="m-pr__meta m-browser__note">{note}</p>}
        </div>
      )}
      {livePage}
      {typingFields}
      <DialogSheet dialog={dialog} onAnswer={(accept, text) => {
        const key = dialogKey
        setAnswered(key)
        const sent = controller?.send({ kind: 'dialog', accept, ...(text !== undefined ? { text } : {}) })
        // Refused or lost on the way: the dialog is still open on the page, so the sheet shows again.
        void sent?.done.then((ack) => {
          if (ack.status === 'refused') setAnswered((now) => (now === key ? undefined : now))
        })
      }} />
      <PickerSheet picker={held ? touch.picker : undefined} onPick={touch.pick} onClose={touch.closePicker} />
      {fullscreen && fullscreenButton && <div className="m-browser__exit">{resume && <ResumeButton resume={resume} />}{keyboard.button}{controlButton}{fullscreenButton}</div>}
    </div>
  )
}
