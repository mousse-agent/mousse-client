// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { clampPan, clampZoom, drawnRect, fitScale, fitted, heightChanged, pageAt, panned, pictureShape, pinched } from '../../src/ui/browser/viewTransform'

const box = { width: 360, height: 640 }
const rect = (left = 0, top = 0, size = box) => ({ left, top, ...size })

describe('the Browser screen’s draw matrix', () => {
  it('maps a tap back to the page at zoom 1', () => {
    const page = { width: 360, height: 640 }
    const view = fitted(box, page)
    expect(view).toEqual({ z: 1, panX: 0, panY: 0 })
    expect(pageAt(rect(), page, view, 100, 200)).toEqual({ x: 100, y: 200 })
    // The box's own place on screen is taken off.
    expect(pageAt(rect(10, 56), page, view, 110, 256)).toEqual({ x: 100, y: 200 })
  })

  it('maps a tap at zoom 2 with a pan: 360×640 box, 720×1280 page, panX −100, clientX 180 is page x 280', () => {
    const page = { width: 720, height: 1280 }
    expect(fitScale(box, page)).toBe(0.5)
    const view = clampPan(box, page, { z: 2, panX: -100, panY: -50 })
    expect(view).toEqual({ z: 2, panX: -100, panY: -50 })
    expect(pageAt(rect(), page, view, 180, 300)).toEqual({ x: 280, y: 350 })
    // The inverse of where the page point is drawn.
    const drawn = drawnRect(box, page, view)
    expect(drawn.left + 280 * (drawn.width / page.width)).toBe(180)
  })

  it('ignores a tap in the letterbox and centres the picture in it', () => {
    // A wide page in a tall box: bars above and below.
    const page = { width: 1280, height: 720 }
    const view = fitted(box, page)
    const drawn = drawnRect(box, page, view)
    expect(drawn.width).toBeCloseTo(360)
    expect(drawn.height).toBeCloseTo(202.5)
    expect(view.panY).toBeCloseTo((640 - 202.5) / 2)
    expect(pageAt(rect(), page, view, 180, 20)).toBeUndefined()
    expect(pageAt(rect(), page, view, 180, 630)).toBeUndefined()
    expect(pageAt(rect(), page, view, 180, 320)).toEqual({ x: 640, y: 360 })
    // Outside the box altogether.
    expect(pageAt(rect(), page, view, -1, 320)).toBeUndefined()
  })

  it('keeps the zoom from 1 to 4', () => {
    expect(clampZoom(0.5)).toBe(1)
    expect(clampZoom(9)).toBe(4)
    expect(clampZoom(Number.NaN)).toBe(1)
    const page = { width: 360, height: 640 }
    const start = fitted(box, page)
    expect(pinched(box, page, start, { x: 180, y: 320 }, { x: 180, y: 320 }, 10).z).toBe(4)
    expect(pinched(box, page, start, { x: 180, y: 320 }, { x: 180, y: 320 }, 0.2).z).toBe(1)
  })

  it('zooms about the pinch centre: the page point under it stays under it', () => {
    const page = { width: 720, height: 1280 }
    const start = fitted(box, page)
    const centre = { x: 100, y: 200 }
    const before = pageAt(rect(), page, start, centre.x, centre.y)!
    const view = pinched(box, page, start, centre, centre, 2)
    expect(view.z).toBe(2)
    expect(pageAt(rect(), page, view, centre.x, centre.y)).toEqual(before)
  })

  it('keeps the pan to the picture, and pans nothing at zoom 1', () => {
    const page = { width: 720, height: 1280 }
    const zoomed = { z: 2, panX: 0, panY: 0 }
    // Drawn 720×1280 in a 360×640 box: the pan stays within −360…0 and −640…0.
    expect(panned(box, page, zoomed, 50, 50)).toEqual({ z: 2, panX: 0, panY: 0 })
    expect(panned(box, page, zoomed, -1000, -1000)).toEqual({ z: 2, panX: -360, panY: -640 })
    expect(panned(box, page, zoomed, -40, -60)).toEqual({ z: 2, panX: -40, panY: -60 })
    expect(panned(box, page, fitted(box, page), -40, -60)).toEqual(fitted(box, page))
  })

  it('after a rotation, draws the old picture at its own shape, letterboxed, until the new page size comes', () => {
    const portraitPage = { width: 360, height: 640 }
    const landscape = { width: 640, height: 360 }
    // The picture of the portrait page in the landscape box: bars beside it, never stretched.
    const view = fitted(landscape, portraitPage)
    const drawn = drawnRect(landscape, portraitPage, view)
    expect(drawn.width / drawn.height).toBeCloseTo(360 / 640)
    expect(drawn.height).toBeCloseTo(360)
    expect(drawn.left).toBeCloseTo((640 - drawn.width) / 2)
    expect(pageAt(rect(0, 0, landscape), portraitPage, view, 10, 180)).toBeUndefined()
    // The page laid out again at the landscape size fills the box.
    const next = { width: 640, height: 360 }
    expect(drawnRect(landscape, next, fitted(landscape, next))).toEqual({ left: 0, top: 0, width: 640, height: 360 })
  })

  it('takes a picture’s page size from its viewport, else from its own pixels', () => {
    expect(pictureShape({ width: 1440, height: 2560, viewport: { width: 360, height: 640 } })).toEqual({ width: 360, height: 640 })
    expect(pictureShape({ width: 640, height: 400 })).toEqual({ width: 640, height: 400 })
  })
})

describe('the page as the box changes height only (the soft keyboard)', () => {
  const page = { width: 360, height: 640 }
  const tall = { width: 360, height: 640 }
  const short = { width: 360, height: 340 }

  it('keeps the page the size it was drawn, its top where it was, and fits it again once the keyboard goes', () => {
    const open = heightChanged(tall, short, page, fitted(tall, page))
    // Drawn as wide and as tall as before: nothing shrinks or jumps under the person's finger.
    expect(drawnRect(short, page, open)).toEqual({ left: 0, top: 0, width: 360, height: 640 })
    expect(pageAt(rect(0, 0, short), page, open, 100, 200)).toEqual({ x: 100, y: 200 })
    const closed = heightChanged(short, tall, page, open)
    expect(closed).toEqual(fitted(tall, page))
  })

  it('moves just enough to keep the field last touched in view above the keyboard', () => {
    // A field at page y 500 would end up under a keyboard that leaves 340 px.
    const open = heightChanged(tall, short, page, fitted(tall, page), { x: 100, y: 500 }, 56)
    const drawn = drawnRect(short, page, open)
    expect(drawn.width).toBe(360)
    expect(drawn.top + 500).toBe(340 - 56)
    // A field already in view keeps the page where it is.
    expect(heightChanged(tall, short, page, fitted(tall, page), { x: 100, y: 120 }, 56).panY).toBe(0)
  })

  it('keeps a zoom the person chose, within 4', () => {
    const zoomed = clampPan(tall, page, { z: 2, panX: -100, panY: -200 })
    const open = heightChanged(tall, short, page, zoomed)
    expect(drawnRect(short, page, open).width).toBe(720)
    expect(open.panX).toBe(-100)
    expect(open.panY).toBe(-200)
    expect(heightChanged(tall, { width: 360, height: 100 }, page, clampPan(tall, page, { z: 4, panX: 0, panY: 0 })).z).toBe(4)
  })
})
