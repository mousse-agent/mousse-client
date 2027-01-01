// An image shown large over the whole screen, like the desktop's image-lightbox.tsx: tap anywhere, the close button or
// Back (Escape) closes it. Focus moves to Close and returns to the opener. Previous and Next step through
// every image the thread shows (image-gallery.tsx), with a swipe, the arrow keys and a "3 / 12" counter. Like the phone
// apps' picture viewer, a pinch or a double tap zooms in and a drag moves the zoomed picture; Zoom does it from a key.
// While a picture loads (fetched, read from a bot or decoded) a spinner shows in its place, or the small copy already
// on the phone with how far the read got; one that fails says so.
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, useState, type TouchEvent } from 'react'
import { useBackLayer } from '../state/backLayers'
import { createPortal } from 'react-dom'
import { Spinner } from '../components/primitives'
import type { IconComponent } from '../components/icons'
import { useToastFloor } from '../toast/ToastHost'
import { ChevronLeft, ChevronRight, Image as ImageIcon, Search, X } from './icons'
import { useResolvedGallery } from './replyImageSources'

export interface GalleryImage {
  src: string
  name: string
}

/** Something to do with the picture shown, such as Save: a button at the bottom, in reach of the thumb. */
export interface ImageAction {
  label: string
  icon: IconComponent
  run(image: GalleryImage): void
}

/** Every image the thread shows, in order: prompt attachments and images in replies, folded work included. */
export const ImageGalleryContext = createContext<readonly GalleryImage[]>([])

/** How far (px) a sideways swipe goes before it steps to the next image. */
const SWIPE_PX = 50
/** How far a double tap zooms in, and the most a pinch does. */
export const ZOOM_STEP = 2.5
export const ZOOM_MAX = 5
/** Two taps this close in time (ms) are a double tap; a touch that moves less than TAP_PX is a tap. */
const DOUBLE_TAP_MS = 300
const TAP_PX = 10
/** The second tap of a double tap lands at most this far (px) from the first. */
const DOUBLE_TAP_PX = 30
/** How far (px) an arrow key moves a zoomed picture. */
const PAN_KEY_PX = 48

export interface Zoom {
  scale: number
  x: number
  y: number
}
const UNZOOMED: Zoom = { scale: 1, x: 0, y: 0 }

/** Keeps a zoomed picture of `width` x `height` (as shown unzoomed) over its own frame: it never slides off screen. */
export function clampZoom(zoom: Zoom, width: number, height: number): Zoom {
  const scale = Math.min(Math.max(zoom.scale, 1), ZOOM_MAX)
  if (scale <= 1.01) return UNZOOMED
  const maxX = ((scale - 1) * width) / 2
  const maxY = ((scale - 1) * height) / 2
  return { scale, x: Math.min(Math.max(zoom.x, -maxX), maxX), y: Math.min(Math.max(zoom.y, -maxY), maxY) }
}

/** Zoomed in to `scale` so the point (`dx`, `dy`) from the picture's centre stays where it is. */
export function zoomAt(scale: number, dx: number, dy: number): Zoom {
  return { scale, x: -dx * (scale - 1), y: -dy * (scale - 1) }
}

const distance = (a: { clientX: number; clientY: number }, b: { clientX: number; clientY: number }) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)

const CANT_SHOW = "This image can't be shown"

/** Where a picture's load stands: still coming, shown, or failed. */
export type LightboxImageStatus = 'loading' | 'loaded' | 'error'

/**
 * `src` is undefined while the caller still fetches the picture (a bot's full-size file), and `failed` says that
 * fetch failed: the viewer opens at once and shows the spinner, then the picture or the error, in place. `preview`: a
 * small copy shown meanwhile, in the spinner's place, until the picture is decoded; `progress` (0 to 1): how far the
 * fetch got, shown as a bar. `onUnreadable`: `src` came but can't be drawn (the caller lets go of any copy it kept); `onDrawn`: it was decoded and
 * drawn (the caller may keep it).
 */
export function ImageLightbox({ src, name, onClose, failed = false, preview, progress, onUnreadable, onDrawn, actions = [] }: {
  src: string | undefined
  name: string
  onClose: () => void
  failed?: boolean
  preview?: string
  progress?: number
  onUnreadable?: () => void
  onDrawn?: () => void
  actions?: readonly ImageAction[]
}) {
  useBackLayer(true, onClose)
  const close = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  useToastFloor(bar)
  const gallery = useResolvedGallery(useContext(ImageGalleryContext))
  const start = src === undefined ? -1 : gallery.findIndex((image) => image.src === src)
  // An image that is not in the thread's set (or a set of one) shows alone, with no arrows or counter.
  const images = start === -1 ? [{ src: src ?? '', name }] : gallery
  const [index, setIndex] = useState(Math.max(0, start))
  const current = images[Math.min(index, images.length - 1)]
  const hasPrevious = index > 0
  const hasNext = index < images.length - 1
  /** Another picture cancels a pending close, and its first tap is a first tap again. */
  const step = (by: number) => {
    window.clearTimeout(closing.current)
    lastTap.current = undefined
    setIndex((value) => Math.min(Math.max(value + by, 0), images.length - 1))
  }
  const image = useRef<HTMLImageElement>(null)
  /**
   * Each time a picture comes on screen is a new visit with an image element of its own, so a picture shown again
   * loads afresh (the browser may have let it go, or it failed for a moment) and a late result from an earlier visit
   * never touches the one shown.
   */
  const [visit, setVisit] = useState({ index, src: current.src, count: 0 })
  if (visit.index !== index || visit.src !== current.src) setVisit({ index, src: current.src, count: visit.count + 1 })
  /** The visit on screen: a result from any other is dropped, so it can never overwrite the shown picture's. */
  const shown = useRef(visit.count)
  useLayoutEffect(() => {
    shown.current = visit.count
  }, [visit.count])
  /** How this visit's load ended; none yet means it is still loading. */
  const [settled, setSettled] = useState<{ visit: number; state: Exclude<LightboxImageStatus, 'loading'> }>()
  const settle = (at: number, state: Exclude<LightboxImageStatus, 'loading'>) => {
    if (at === shown.current) setSettled({ visit: at, state })
  }
  const outcome = settled?.visit === visit.count ? settled.state : undefined
  const status: LightboxImageStatus = failed ? 'error' : (current.src && outcome) || 'loading'
  const ready = status === 'loaded'
  /** The small copy shows only for the picture it is of (the one opened), until that one is decoded. */
  const previewShown = !!preview && status !== 'loaded' && start === -1 && index === 0
  /** A loaded picture shows once decoded, so it never appears half drawn; a decode that fails still shows what loaded. */
  const loaded = (element: HTMLImageElement, at: number) => {
    // Heard only for the caller's own picture, while it is still the one on screen and the viewer is open.
    const drawn = () => { if (current.src === src && open.current && at === shown.current) onDrawn?.() }
    if (typeof element.decode !== 'function') {
      drawn()
      return settle(at, 'loaded')
    }
    void element.decode().then(drawn, () => undefined).then(() => settle(at, 'loaded'))
  }
  // A picture already in the cache may be complete before its load event is heard: it shows at once, never stuck.
  useLayoutEffect(() => {
    const element = image.current
    if (current.src && element?.complete && element.naturalWidth > 0) settle(visit.count, 'loaded')
  }, [visit.count, current.src])
  const [zoom, setZoom] = useState<Zoom>(UNZOOMED)
  const [gesturing, setGesturing] = useState(false)
  const zoomed = zoom.scale > 1
  /**
   * The touch under way: where it started, the zoom it started from, and a pinch's starting finger distance.
   * `multi` stays set once a second finger joined, so the gesture is never a tap or swipe until every finger lifts.
   */
  const touch = useRef<{ x: number; y: number; zoom: Zoom; pinch?: number; moved: boolean; multi: boolean } | undefined>(undefined)
  /** The last single tap: when and where, so a second one close by in time and place zooms. */
  const lastTap = useRef<{ at: number; x: number; y: number } | undefined>(undefined)
  const closing = useRef<number | undefined>(undefined)
  /** A mouse drag of a zoomed picture: where it started, and whether it moved (then its click is no tap). */
  const mouse = useRef<{ x: number; y: number; zoom: Zoom; moved: boolean } | undefined>(undefined)
  const dragged = useRef(false)
  const bounded = (next: Zoom) => clampZoom(next, image.current?.clientWidth ?? 0, image.current?.clientHeight ?? 0)
  /** Zooms in on the point (clientX, clientY), or on the centre without one; zooms back out when zoomed. */
  const toggleZoom = (clientX?: number, clientY?: number) => {
    window.clearTimeout(closing.current)
    if (zoomed) return setZoom(UNZOOMED)
    // Nothing to zoom until the picture is there.
    if (!ready) return
    const box = image.current?.getBoundingClientRect()
    if (!box || clientX === undefined || clientY === undefined) return setZoom(bounded({ scale: ZOOM_STEP, x: 0, y: 0 }))
    setZoom(bounded(zoomAt(ZOOM_STEP, clientX - (box.left + box.width / 2), clientY - (box.top + box.height / 2))))
  }
  /** A second tap soon after the first zooms; a single tap closes an unzoomed picture once it is clear it was single. */
  const tap = (clientX: number, clientY: number) => {
    const now = Date.now()
    window.clearTimeout(closing.current)
    const last = lastTap.current
    if (ready && last && now - last.at < DOUBLE_TAP_MS && Math.hypot(clientX - last.x, clientY - last.y) <= DOUBLE_TAP_PX) {
      lastTap.current = undefined
      toggleZoom(clientX, clientY)
      return
    }
    lastTap.current = { at: now, x: clientX, y: clientY }
    if (!zoomed) closing.current = window.setTimeout(onClose, DOUBLE_TAP_MS)
  }
  /** Ends any touch gesture without acting on it (a cancelled touch). */
  const resetTouch = () => {
    touch.current = undefined
    lastTap.current = undefined
    window.clearTimeout(closing.current)
    setGesturing(false)
    setZoom((value) => bounded(value))
  }
  /** Whether the viewer is still open: a decode that ends after it closed reports nothing. */
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])
  useEffect(() => () => window.clearTimeout(closing.current), [])
  // Another picture starts unzoomed.
  useEffect(() => setZoom(UNZOOMED), [index])
  /** Keeps Tab and Shift+Tab on the viewer's own buttons while it is open. */
  const trapFocus = (event: KeyboardEvent) => {
    const buttons = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])
    if (buttons.length === 0) return
    const at = buttons.indexOf(document.activeElement as HTMLElement)
    const next = event.shiftKey ? (at <= 0 ? buttons.length - 1 : at - 1) : (at === -1 || at === buttons.length - 1 ? 0 : at + 1)
    event.preventDefault()
    buttons[next].focus()
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const pan = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key]
      if (event.key === 'Escape') onClose()
      else if (event.key === 'Tab') trapFocus(event)
      else if (zoomed && pan) {
        // A zoomed picture moves under the arrow keys, as a drag would show its other side.
        event.preventDefault()
        setZoom((value) => bounded({ ...value, x: value.x + pan[0] * PAN_KEY_PX, y: value.y + pan[1] * PAN_KEY_PX }))
      } else if (event.key === 'ArrowLeft') step(-1)
      else if (event.key === 'ArrowRight') step(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    close.current?.focus()
    // Focus goes back to what opened it, which may be partly out of view: the chat under it stays where it is.
    return () => opener?.focus({ preventScroll: true })
  }, [])
  // The images either side load in the background.
  useEffect(() => {
    for (const near of [images[index - 1], images[index + 1]]) if (near) new Image().src = near.src
  }, [images, index])
  // Buttons act on their own taps; the picture's gestures leave them alone.
  const own = { onTouchStart: (event: TouchEvent) => event.stopPropagation(), onTouchEnd: (event: TouchEvent) => event.stopPropagation() }
  const count = images.length > 1 && (
    <div className="m-tl-lightbox__count" aria-live="polite">
      {index + 1} / {images.length}
    </div>
  )
  // A portal keeps the overlay out of the paragraph or bubble that holds the image.
  return createPortal(
    <div
      ref={dialog}
      className="m-tl-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={current.name}
      data-zoomed={zoomed || undefined}
      data-actions={actions.length > 0 || undefined}
      onClick={(event) => {
        // A click from a key (detail 0) closes at once; a mouse click is a tap.
        if (event.detail === 0) onClose()
        else if (dragged.current) dragged.current = false
        else tap(event.clientX, event.clientY)
      }}
      onMouseDown={(event) => {
        if (event.button !== 0 || !zoomed) return
        mouse.current = { x: event.clientX, y: event.clientY, zoom, moved: false }
        setGesturing(true)
      }}
      onMouseMove={(event) => {
        const begun = mouse.current
        if (!begun) return
        const dx = event.clientX - begun.x
        const dy = event.clientY - begun.y
        if (Math.hypot(dx, dy) >= TAP_PX) {
          begun.moved = true
          lastTap.current = undefined
        }
        setZoom(bounded({ ...begun.zoom, x: begun.zoom.x + dx, y: begun.zoom.y + dy }))
      }}
      onMouseUp={() => {
        if (!mouse.current) return
        dragged.current = mouse.current.moved
        mouse.current = undefined
        setGesturing(false)
      }}
      onMouseLeave={() => {
        if (!mouse.current) return
        mouse.current = undefined
        setGesturing(false)
      }}
      onTouchStart={(event) => {
        window.clearTimeout(closing.current)
        const touches = event.touches
        if (touches.length === 2 && ready) {
          lastTap.current = undefined
          touch.current = { x: 0, y: 0, zoom, pinch: distance(touches[0], touches[1]), moved: true, multi: true }
        } else if (touches.length === 1) touch.current = { x: touches[0].clientX, y: touches[0].clientY, zoom, moved: false, multi: false }
        else touch.current = { x: 0, y: 0, zoom, moved: true, multi: true }
        setGesturing(true)
      }}
      onTouchMove={(event) => {
        const begun = touch.current
        if (!begun) return
        const touches = event.touches
        if (begun.pinch && touches.length === 2) {
          const scale = Math.min(Math.max((begun.zoom.scale * distance(touches[0], touches[1])) / begun.pinch, 1), ZOOM_MAX)
          const ratio = scale / begun.zoom.scale
          setZoom(bounded({ scale, x: begun.zoom.x * ratio, y: begun.zoom.y * ratio }))
        } else if (!begun.pinch && touches.length === 1) {
          const dx = touches[0].clientX - begun.x
          const dy = touches[0].clientY - begun.y
          if (Math.hypot(dx, dy) >= TAP_PX && !begun.moved) {
            begun.moved = true
            lastTap.current = undefined
          }
          if (begun.zoom.scale > 1) setZoom(bounded({ ...begun.zoom, x: begun.zoom.x + dx, y: begun.zoom.y + dy }))
        }
      }}
      onTouchCancel={resetTouch}
      onTouchEnd={(event) => {
        // The touch is handled here, so no click follows it.
        if (event.cancelable) event.preventDefault()
        const begun = touch.current
        if (event.touches.length > 0) {
          // A pinch that lifts one finger goes on as a drag from where it is.
          const rest = event.touches[0]
          touch.current = { x: rest.clientX, y: rest.clientY, zoom, moved: true, multi: true }
          return
        }
        touch.current = undefined
        setGesturing(false)
        setZoom((value) => bounded(value))
        // A gesture that ever had two fingers is a pinch and pan to its end: never a tap or a swipe.
        if (!begun || begun.multi) return
        const end = event.changedTouches[0]
        const dx = end.clientX - begun.x
        if (!begun.moved) tap(end.clientX, end.clientY)
        else if (begun.zoom.scale <= 1 && Math.abs(dx) >= SWIPE_PX) step(dx < 0 ? 1 : -1)
      }}
    >
      {/* The small copy, under where the picture comes: it goes once the picture is decoded. */}
      {previewShown && (
        <div className="m-tl-lightbox__preview" aria-hidden="true">
          <img src={preview} alt="" draggable={false} decoding="async" />
        </div>
      )}
      {current.src && status !== 'error' && (
        // Its own element per picture, so one load's events never land on the next.
        <img
          key={`${visit.count}:${current.src}`}
          ref={image}
          src={current.src}
          alt={current.name}
          decoding="async"
          draggable={false}
          data-gesturing={gesturing || undefined}
          data-loading={!ready || undefined}
          onLoad={(event) => loaded(event.currentTarget, visit.count)}
          onError={() => {
            if (current.src === src) onUnreadable?.()
            settle(visit.count, 'error')
          }}
          style={zoomed ? { transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` } : undefined}
        />
      )}
      {status !== 'loaded' && !(previewShown && status === 'loading') && (
        <div className={`m-tl-lightbox__state m-tl-lightbox__state--${status}${previewShown ? ' is-over' : ''}`} aria-hidden="true">
          {status === 'loading' ? <Spinner size={28} /> : <ImageIcon size={28} />}
          {status === 'error' && <span>{CANT_SHOW}</span>}
        </div>
      )}
      {status === 'loading' && progress !== undefined && (
        <div
          className="m-tl-lightbox__progress"
          role="progressbar"
          aria-label="Loading full picture"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <span style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      )}
      {/* Always there, so a screen reader hears the change even when a picture fails before the spinner shows. */}
      <div className="m-sr-only" role="status">
        {status === 'loading' ? 'Loading image' : status === 'error' ? CANT_SHOW : ''}
      </div>
      <button ref={close} type="button" className="m-tl-lightbox__close" aria-label="Close image" onClick={(event) => (event.stopPropagation(), onClose())} {...own}>
        <X size={20} />
      </button>
      <button
        type="button"
        className="m-tl-lightbox__zoom"
        aria-label={zoomed ? 'Zoom out' : 'Zoom in'}
        aria-pressed={zoomed}
        // Not disabled: a focused button that turns disabled drops focus out of the viewer.
        aria-disabled={!ready && !zoomed}
        onClick={(event) => (event.stopPropagation(), toggleZoom())}
        {...own}
      >
        <Search size={20} />
      </button>
      {images.length > 1 && !zoomed && (
        <>
          {hasPrevious && (
            <button type="button" className="m-tl-lightbox__nav m-tl-lightbox__nav--prev" aria-label="Previous image" onClick={(event) => (event.stopPropagation(), step(-1))} {...own}>
              <ChevronLeft size={22} />
            </button>
          )}
          {hasNext && (
            <button type="button" className="m-tl-lightbox__nav m-tl-lightbox__nav--next" aria-label="Next image" onClick={(event) => (event.stopPropagation(), step(1))} {...own}>
              <ChevronRight size={22} />
            </button>
          )}
          {!actions.length && count}
        </>
      )}
      {actions.length > 0 && (
        <div ref={bar} className="m-tl-lightbox__bar">
          {actions.map(({ label, icon: Icon, run }, at) => (
            <Fragment key={label}>
              {at === 1 && count}
              <button type="button" className="m-tl-lightbox__action" aria-label={label} aria-disabled={!ready} onClick={(event) => (event.stopPropagation(), ready && run(current))} {...own}>
                <Icon size={22} />
              </button>
            </Fragment>
          ))}
          {actions.length === 1 && count}
        </div>
      )}
    </div>,
    document.body,
  )
}
