// A PDF's pages one under the other, drawn with pdf.js as they come near the screen and let go once far from it, so a
// long PDF never holds all its pages. A pinch or a double tap zooms: the pages widen in place, keeping the point under
// the fingers, and are drawn again sharp when the fingers lift.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { loadPdfJs, PDF_OPTIONS } from '../lib/pdfThumb'
import { Spinner } from './primitives'

const ZOOM_MAX = 4
/** How far a double tap zooms in. */
const ZOOM_STEP = 2.5
/** The widest a page is drawn, in pixels: a page this wide takes some 30 MB. */
const DRAWN_MAX = 2400
/** Two taps this close in time (ms) and place (px) are a double tap. */
const DOUBLE_TAP_MS = 300
const DOUBLE_TAP_PX = 30

export default function PdfPages({ name, bytes, onFailed }: { name: string; bytes: Uint8Array; onFailed(): void }) {
  const [opened, setOpened] = useState<{ doc: PDFDocumentProxy; ratio: number }>()
  const scroller = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const latest = useRef(onFailed)
  latest.current = onFailed

  useEffect(() => {
    let live = true
    let close: (() => Promise<void>) | undefined
    void (async () => {
      const lib = await loadPdfJs()
      if (!live) return
      // pdf.js takes the bytes it is given away; a copy keeps these for another go.
      const task = lib.getDocument({ data: bytes.slice(), ...PDF_OPTIONS })
      close = () => task.destroy()
      const doc = await task.promise
      const { width, height } = (await doc.getPage(1)).getViewport({ scale: 1 })
      if (live) setOpened({ doc, ratio: width / height })
    })().catch(() => { if (live) latest.current() })
    return () => {
      live = false
      void close?.().catch(() => undefined)
    }
  }, [bytes])

  useZoom(scroller, zoom, setZoom, !!opened)

  if (!opened) return <div className="m-loading m-loading--late"><Spinner label="Opening file" /></div>
  return (
    <div ref={scroller} className="m-pdf" role="region" aria-label={name} tabIndex={0}>
      <div className="m-pdf__pages" style={{ width: `${zoom * 100}%` }}>
        {Array.from({ length: opened.doc.numPages }, (_, index) => (
          <Page key={index} doc={opened.doc} number={index + 1} ratio={opened.ratio} zoom={zoom} scroller={scroller} />
        ))}
      </div>
    </div>
  )
}

/** One page: an empty sheet of the first page's shape until it is near the screen. */
function Page({ doc, number, ratio, zoom, scroller }: { doc: PDFDocumentProxy; number: number; ratio: number; zoom: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  const sheet = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [shape, setShape] = useState(ratio)
  useEffect(() => {
    // One screen above and below.
    const observer = new IntersectionObserver((entries) => setNear(entries[entries.length - 1]!.isIntersecting), { root: scroller.current, rootMargin: '100% 0px' })
    observer.observe(sheet.current!)
    return () => observer.disconnect()
  }, [scroller])
  useEffect(() => {
    const at = sheet.current!
    if (!near) return at.replaceChildren()
    let live = true
    let stop: (() => void) | undefined
    void (async () => {
      const page = await doc.getPage(number)
      const base = page.getViewport({ scale: 1 })
      if (!live) return
      setShape(base.width / base.height)
      const viewport = page.getViewport({ scale: Math.min(DRAWN_MAX, at.clientWidth * (window.devicePixelRatio || 1)) / base.width })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      const drawing = page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport })
      stop = () => drawing.cancel()
      await drawing.promise
      // The page drawn before stays until this one is whole.
      if (live) at.replaceChildren(canvas)
    })().catch(() => undefined)
    return () => {
      live = false
      stop?.()
    }
  }, [doc, number, near, zoom])
  return <div ref={sheet} className="m-pdf__page" role="img" aria-label={`Page ${number}`} style={{ aspectRatio: String(shape) }} />
}

/** A pinch and a double tap on `scroller`: its content's width follows the fingers, and `onZoom` hears where it ends. */
function useZoom(scroller: React.RefObject<HTMLDivElement | null>, zoom: number, onZoom: (zoom: number) => void, ready: boolean): void {
  const now = useRef(zoom)
  // Where a double tap wants the pages once they have their new width.
  const land = useRef<{ x: number; y: number }>(undefined)
  useLayoutEffect(() => {
    now.current = zoom
    if (land.current) scroller.current?.scrollTo(land.current.x, land.current.y)
    land.current = undefined
  }, [zoom])
  useEffect(() => {
    const at = scroller.current
    const pages = at?.firstElementChild as HTMLElement | null | undefined
    if (!at || !pages) return undefined
    let pinch: { distance: number; zoom: number; x: number; y: number } | undefined
    let tap: { time: number; x: number; y: number } | undefined
    let moved = false
    const middle = (touches: TouchList) => {
      const box = at.getBoundingClientRect()
      const [a, b] = [touches[0]!, touches[1] ?? touches[0]!]
      return { x: (a.clientX + b.clientX) / 2 - box.left, y: (a.clientY + b.clientY) / 2 - box.top, distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }
    }
    const start = (event: TouchEvent) => {
      moved = event.touches.length > 1
      if (event.touches.length !== 2) return
      const { x, y, distance } = middle(event.touches)
      // The point under the fingers, as a share of the pages at zoom 1.
      pinch = { distance: Math.max(1, distance), zoom: now.current, x: (at.scrollLeft + x) / now.current, y: (at.scrollTop + y) / now.current }
    }
    const move = (event: TouchEvent) => {
      moved = true
      if (!pinch || event.touches.length !== 2) return
      event.preventDefault()
      const { x, y, distance } = middle(event.touches)
      now.current = Math.min(ZOOM_MAX, Math.max(1, (pinch.zoom * distance) / pinch.distance))
      pages.style.width = `${now.current * 100}%`
      at.scrollTo(pinch.x * now.current - x, pinch.y * now.current - y)
    }
    const end = (event: TouchEvent) => {
      if (pinch) {
        if (event.touches.length < 2) {
          pinch = undefined
          onZoom(now.current)
        }
        return
      }
      const touch = event.changedTouches[0]
      if (moved || !touch) { tap = undefined; return }
      const again = tap && event.timeStamp - tap.time < DOUBLE_TAP_MS && Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) < DOUBLE_TAP_PX
      tap = again ? undefined : { time: event.timeStamp, x: touch.clientX, y: touch.clientY }
      if (!again) return
      const box = at.getBoundingClientRect()
      const to = now.current > 1 ? 1 : ZOOM_STEP
      const [x, y] = [touch.clientX - box.left, touch.clientY - box.top]
      land.current = { x: ((at.scrollLeft + x) / now.current) * to - x, y: ((at.scrollTop + y) / now.current) * to - y }
      onZoom(to)
    }
    at.addEventListener('touchstart', start, { passive: true })
    at.addEventListener('touchmove', move, { passive: false })
    at.addEventListener('touchend', end)
    at.addEventListener('touchcancel', end)
    return () => {
      at.removeEventListener('touchstart', start)
      at.removeEventListener('touchmove', move)
      at.removeEventListener('touchend', end)
      at.removeEventListener('touchcancel', end)
    }
  }, [ready])
}
