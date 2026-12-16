// The Browser screen's one draw matrix: where a point of the page shows in the box, and back. All in CSS pixels, with a
// top-left origin. A page point (x, y) shows at
//   screen = boxLeft + panX + (s0 * z) * x,   boxTop + panY + (s0 * z) * y
// where `s0` fits the picture's own page size (its viewport) whole into the box, and `z` (1 to 4) is the person's zoom.
// At z = 1 the pan centres the picture, so the bars beside or above it (the letterbox) are plain background. The
// picture is drawn with this matrix on a canvas, never moved with CSS transforms, and a touch maps back through the same
// numbers, so what is drawn and what a tap names can't drift apart.

export interface Size {
  width: number
  height: number
}

/** The view of one picture in one box: zoom `z` and the pan, in box pixels. */
export interface ViewTransform {
  z: number
  panX: number
  panY: number
}

export const MIN_ZOOM = 1
export const MAX_ZOOM = 4

/** The scale that fits a page of `page` whole into `box`, keeping the page's shape. */
export function fitScale(box: Size, page: Size): number {
  if (!(box.width > 0 && box.height > 0 && page.width > 0 && page.height > 0)) return 0
  return Math.min(box.width / page.width, box.height / page.height)
}

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(z) ? z : MIN_ZOOM))

/**
 * The pan kept within the picture: along an axis where the drawn page is narrower than the box it is centred; where it
 * is wider, the page always covers the box (no gap shows at an edge).
 */
export function clampPan(box: Size, page: Size, view: ViewTransform): ViewTransform {
  const z = clampZoom(view.z)
  const scale = fitScale(box, page) * z
  const axis = (pan: number, boxSide: number, pageSide: number) => {
    const drawn = pageSide * scale
    if (drawn <= boxSide) return (boxSide - drawn) / 2
    return Math.min(0, Math.max(boxSide - drawn, pan))
  }
  return { z, panX: axis(view.panX, box.width, page.width), panY: axis(view.panY, box.height, page.height) }
}

/** The whole page fitted and centred, as a picture first shows. */
export const fitted = (box: Size, page: Size): ViewTransform => clampPan(box, page, { z: 1, panX: 0, panY: 0 })

/** Where the page is drawn in the box: its top-left corner and its drawn size. */
export function drawnRect(box: Size, page: Size, view: ViewTransform): { left: number; top: number; width: number; height: number } {
  const scale = fitScale(box, page) * view.z
  return { left: view.panX, top: view.panY, width: page.width * scale, height: page.height * scale }
}

/**
 * The page point under a screen point (`clientX`, `clientY`), the inverse of the draw matrix; undefined in the letterbox
 * or outside the box. `boxRect` is where the box is on screen.
 */
export function pageAt(boxRect: { left: number; top: number; width: number; height: number }, page: Size, view: ViewTransform, clientX: number, clientY: number): { x: number; y: number } | undefined {
  const scale = fitScale(boxRect, page) * view.z
  if (!(scale > 0)) return undefined
  const inBoxX = clientX - boxRect.left
  const inBoxY = clientY - boxRect.top
  if (inBoxX < 0 || inBoxY < 0 || inBoxX > boxRect.width || inBoxY > boxRect.height) return undefined
  const x = (inBoxX - view.panX) / scale
  const y = (inBoxY - view.panY) / scale
  if (x < 0 || y < 0 || x > page.width || y > page.height) return undefined
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 }
}

/**
 * Zoom about a point: `start` was the view when two fingers went down, `from` their centre then (box pixels) and `to`
 * their centre now, `factor` how far apart they are now over then. The page point that was under `from` stays under
 * `to`, so the page follows the fingers; the zoom keeps to 1 to 4 and the pan to the picture.
 */
export function pinched(box: Size, page: Size, start: ViewTransform, from: { x: number; y: number }, to: { x: number; y: number }, factor: number): ViewTransform {
  const s0 = fitScale(box, page)
  if (!(s0 > 0)) return start
  const z = clampZoom(start.z * factor)
  const pointX = (from.x - start.panX) / (s0 * start.z)
  const pointY = (from.y - start.panY) / (s0 * start.z)
  return clampPan(box, page, { z, panX: to.x - s0 * z * pointX, panY: to.y - s0 * z * pointY })
}

/**
 * The view kept as the box changes height only (the soft keyboard opens or closes, a line above the page comes or
 * goes): the page stays the size it was drawn and where it was, its top where it was, rather than fitting the new box
 * whole. The zoom goes up as the box gets shorter (within 1 to 4). When `keep` (a page point, such as where the person
 * last touched) would end up out of view, the view moves just enough to show it, `margin` above the box's foot.
 */
export function heightChanged(before: Size, after: Size, page: Size, view: ViewTransform, keep?: { x: number; y: number }, margin = 0): ViewTransform {
  const s0 = fitScale(before, page)
  const s1 = fitScale(after, page)
  if (!(s0 > 0 && s1 > 0)) return fitted(after, page)
  const z = clampZoom((view.z * s0) / s1)
  // The page point at the box's left edge and at its top stay there.
  const scale = s1 * z
  const pointX = -view.panX / (s0 * view.z)
  const pointY = -view.panY / (s0 * view.z)
  let panY = -pointY * scale
  if (keep) {
    const y = keep.y * scale + panY
    const lowest = after.height - margin
    if (y > lowest) panY -= y - lowest
  }
  return clampPan(after, page, { z, panX: -pointX * scale, panY })
}

/** One finger moved the zoomed page by (dx, dy) box pixels; at zoom 1 nothing moves (the page itself scrolls later). */
export function panned(box: Size, page: Size, view: ViewTransform, dx: number, dy: number): ViewTransform {
  if (view.z <= MIN_ZOOM) return clampPan(box, page, view)
  return clampPan(box, page, { z: view.z, panX: view.panX + dx, panY: view.panY + dy })
}

/** The page's size a picture shows: the size the computer said, else the picture's own pixels' shape. */
export function pictureShape(picture: { width: number; height: number; viewport?: Size }): Size {
  return picture.viewport && picture.viewport.width > 0 && picture.viewport.height > 0 ? picture.viewport : { width: picture.width, height: picture.height }
}
