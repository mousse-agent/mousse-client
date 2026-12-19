import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FLING_MS, LONG_PRESS_MS, PageTouch, TAP_MS, type TouchClock, type TouchTarget } from '../../src/ui/browser/touchInput'
import { pageAt, type ViewTransform } from '../../src/ui/browser/viewTransform'
import { markState } from '../../src/ui/browser/PageTouchLayer'
import { DialogSheet, PickerSheet } from '../../src/ui/browser/BrowserSheets'
import type { BrowserAck, BrowserInput } from '../../src/connection/browserInput'

const BOX = { left: 0, top: 0, width: 360, height: 640 }
const PAGE = { width: 360, height: 640 }

const clock: TouchClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); return { clear: () => clearTimeout(t) } },
  frame: (fn) => { const t = setTimeout(fn, 16); return { clear: () => clearTimeout(t) } },
}

function setup(options: { view?: ViewTransform; usable?: boolean } = {}) {
  const view = options.view ?? { z: 1, panX: 0, panY: 0 }
  const sent: Array<{ input: BrowserInput; picture?: number }> = []
  const marks: Array<[number, number]> = []
  let hints = 0
  let usable = options.usable ?? true
  const target: TouchTarget = {
    pageAt: (x, y) => pageAt(BOX, PAGE, view, x, y),
    frameId: () => 42,
    scale: () => view.z,
  }
  const touch = new PageTouch(target, {
    usable: () => usable,
    send: (input, picture) => {
      sent.push({ input, ...(picture !== undefined ? { picture } : {}) })
      return { done: Promise.resolve<BrowserAck>({ seq: sent.length, status: 'applied' }) }
    },
    hint: () => { hints += 1 },
    mark: (x, y) => { marks.push([x, y]) },
  }, clock)
  return { touch, sent, marks, hints: () => hints, setUsable: (next: boolean) => { usable = next } }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('a finger on the thread browser’s page', () => {
  it('lands a tap within 2 page px at zoom 1 and at zoom 3 with a pan', () => {
    const flat = setup()
    flat.touch.down(1, 120, 300)
    flat.touch.up(1)
    const click = flat.sent[0]!.input as unknown as { x: number; y: number }
    expect(Math.abs(click.x - 120)).toBeLessThan(2)
    expect(Math.abs(click.y - 300)).toBeLessThan(2)

    // Zoom 3, panned so page point (150, 250) is under screen (60, 90): 60 = -390 + 3 * 150, 90 = -660 + 3 * 250.
    const zoomed = setup({ view: { z: 3, panX: -390, panY: -660 } })
    zoomed.touch.down(1, 60, 90)
    zoomed.touch.up(1)
    const at = zoomed.sent[0]!.input as unknown as { x: number; y: number }
    expect(Math.abs(at.x - 150)).toBeLessThan(2)
    expect(Math.abs(at.y - 250)).toBeLessThan(2)
    expect(zoomed.sent[0]!.picture).toBe(42)
  })

  it('tells a tap, a slow tap, a long-press and a drag apart', async () => {
    const tap = setup()
    tap.touch.down(1, 10, 10)
    await vi.advanceTimersByTimeAsync(TAP_MS - 50)
    tap.touch.up(1)
    expect(tap.sent.map((s) => s.input.kind)).toEqual(['click'])
    expect(tap.marks).toEqual([[10, 10]])

    // A real tap often lasts 250 to 400 ms: any release before the long-press is a tap.
    const slow = setup()
    slow.touch.down(1, 10, 10)
    await vi.advanceTimersByTimeAsync(TAP_MS + 100)
    slow.touch.up(1)
    expect(slow.sent.map((s) => s.input.kind)).toEqual(['click'])
    expect(slow.marks).toEqual([[10, 10]])

    const press = setup()
    press.touch.down(1, 10, 10)
    await vi.advanceTimersByTimeAsync(LONG_PRESS_MS)
    expect(press.sent.map((s) => s.input)).toEqual([{ kind: 'pointer', type: 'down', x: 10, y: 10, button: 'left', buttons: 1, clicks: 1 }])
    press.touch.up(1)
    expect(press.sent.at(-1)!.input).toMatchObject({ kind: 'pointer', type: 'up', button: 'left' })

    const drag = setup()
    drag.touch.down(1, 10, 100)
    drag.touch.move(1, 10, 120, { dx: 0, dy: 20 })
    await vi.advanceTimersByTimeAsync(LONG_PRESS_MS)
    expect(drag.sent.every((s) => s.input.kind === 'scroll')).toBe(true)
  })

  it('sends a held press’s up when the gesture is cancelled', async () => {
    const { touch, sent } = setup()
    touch.down(1, 30, 40)
    await vi.advanceTimersByTimeAsync(LONG_PRESS_MS)
    touch.cancel()
    expect(sent.map((s) => (s.input as { type?: string }).type)).toEqual(['down', 'up'])
  })

  it('scrolls by -finger / (s0 * z), merged per frame, then flings for at most 400 ms', async () => {
    const { touch, sent } = setup({ view: { z: 2, panX: 0, panY: 0 } })
    touch.down(1, 100, 300)
    touch.move(1, 100, 290, { dx: 0, dy: -10 })
    touch.move(1, 100, 280, { dx: 0, dy: -10 })
    await vi.advanceTimersByTimeAsync(16)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.input).toMatchObject({ kind: 'scroll', deltaX: 0, deltaY: 10, x: 50, y: 150 })
    touch.up(1)
    await vi.advanceTimersByTimeAsync(FLING_MS + 200)
    const fling = sent.slice(1).map((s) => (s.input as unknown as { deltaY: number }).deltaY)
    expect(fling.length).toBeGreaterThan(3)
    expect(fling[0]).toBeCloseTo(10 * 0.95, 1)
    for (let i = 1; i < fling.length; i++) expect(fling[i]!).toBeLessThan(fling[i - 1]!)
    expect(fling.length).toBeLessThanOrEqual(Math.ceil(FLING_MS / 16) + 1)
  })

  it('asks to take control on a slow tap too', async () => {
    const { touch, hints } = setup({ usable: false })
    touch.down(1, 10, 10)
    await vi.advanceTimersByTimeAsync(TAP_MS + 100)
    touch.up(1)
    expect(hints()).toBe(1)
  })

  it('sends the last scroll at this drag’s own point and picture', async () => {
    let picture = 1
    const sent: Array<{ input: BrowserInput; picture?: number }> = []
    const view = { z: 1, panX: 0, panY: 0 }
    const touch = new PageTouch({ pageAt: (x, y) => pageAt(BOX, PAGE, view, x, y), frameId: () => picture, scale: () => 1 }, {
      usable: () => true,
      send: (input, at) => { sent.push({ input, ...(at !== undefined ? { picture: at } : {}) }); return { done: Promise.resolve<BrowserAck>({ seq: 1, status: 'applied' }) } },
      hint: () => undefined,
      mark: () => undefined,
    }, clock)
    // First drag: lifted before any frame ran, so all of it is the remainder.
    touch.down(1, 100, 300)
    touch.move(1, 100, 280, { dx: 0, dy: -20 })
    touch.up(1)
    expect(sent[0]).toEqual({ input: { kind: 'scroll', x: 100, y: 300, deltaX: 0, deltaY: 20 }, picture: 1 })
    await vi.advanceTimersByTimeAsync(1000)
    // A second drag elsewhere, on a newer picture: its remainder goes there, not at the first drag's point.
    sent.length = 0
    picture = 2
    touch.down(1, 50, 500)
    touch.move(1, 50, 490, { dx: 0, dy: -10 })
    touch.up(1)
    expect(sent[0]).toEqual({ input: { kind: 'scroll', x: 50, y: 500, deltaX: 0, deltaY: 10 }, picture: 2 })
  })

  it('does not fling when the finger rested before it lifted', async () => {
    const { touch, sent } = setup()
    touch.down(1, 100, 300)
    touch.move(1, 100, 280, { dx: 0, dy: -20 })
    await vi.advanceTimersByTimeAsync(16)
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    touch.up(1)
    await vi.advanceTimersByTimeAsync(FLING_MS + 200)
    expect(sent).toHaveLength(1)
  })

  it('sends nothing without control or a fresh picture, and asks to take control on a tap', async () => {
    const { touch, sent, hints } = setup({ usable: false })
    touch.down(1, 10, 10)
    touch.up(1)
    touch.down(1, 10, 10)
    await vi.advanceTimersByTimeAsync(LONG_PRESS_MS)
    touch.move(1, 10, 60, { dx: 0, dy: 50 })
    touch.up(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual([])
    expect(hints()).toBe(1)
  })

  it('ignores a tap in the letterbox', () => {
    const { touch, sent, hints } = setup({ view: { z: 1, panX: 0, panY: 100 } })
    touch.down(1, 50, 40)
    touch.up(1)
    expect(sent).toEqual([])
    expect(hints()).toBe(0)
  })

  it('says why on a tap off the picture while the page can’t take one, but not on a drag', () => {
    const { touch, sent, hints } = setup({ view: { z: 1, panX: 0, panY: 100 }, usable: false })
    touch.down(1, 50, 40)
    touch.up(1)
    expect(hints()).toBe(1)
    touch.down(1, 50, 40)
    touch.move(1, 50, 90, { dx: 0, dy: 50 })
    touch.up(1)
    expect(hints()).toBe(1)
    expect(sent).toEqual([])
  })
})

describe('a held press that moves', () => {
  it('lets the button up where the finger is, on its first picture, on release and on cancel', () => {
    for (const end of ['up', 'cancel'] as const) {
      const { touch, sent } = setup()
      touch.down(1, 30, 40)
      vi.advanceTimersByTime(LONG_PRESS_MS)
      touch.move(1, 90, 100)
      if (end === 'up') touch.up(1)
      else touch.cancel()
      expect(sent.at(-1)).toEqual({ input: { kind: 'pointer', type: 'up', x: 90, y: 100, button: 'left', buttons: 0 }, picture: 42 })
    }
  })
})

describe('tap marks', () => {
  it('shows applied, "Tap again" for a page that moved, and a quiet miss otherwise', () => {
    expect(markState({ seq: 1, status: 'applied' })).toBe('applied')
    expect(markState({ seq: 1, status: 'refused', reason: 'page-changed' })).toBe('again')
    expect(markState({ seq: 1, status: 'refused', reason: 'dialog' })).toBe('refused')
  })
})

describe('the page’s dialog and dropdown sheets', () => {
  it('keeps a prompt’s draft while the sheet hides for an answer, and starts afresh only for a new opening', () => {
    vi.useRealTimers()
    const prompt = (instance: number) => ({ type: 'prompt' as const, message: 'Name?', defaultPrompt: 'Ada', instance })
    const { rerender } = render(<DialogSheet dialog={prompt(1)} onAnswer={() => undefined} />)
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Grace' } })
    // Answered: hidden while the answer waits, then refused and shown again.
    rerender(<DialogSheet dialog={undefined} onAnswer={() => undefined} />)
    rerender(<DialogSheet dialog={prompt(1)} onAnswer={() => undefined} />)
    expect(screen.getByLabelText('Answer')).toHaveValue('Grace')
    // A new opening of the same prompt starts from its default.
    rerender(<DialogSheet dialog={prompt(2)} onAnswer={() => undefined} />)
    expect(screen.getByLabelText('Answer')).toHaveValue('Ada')
  })

  it('answers a confirm and a prompt', () => {
    vi.useRealTimers()
    const answers: Array<[boolean, string | undefined]> = []
    const { rerender } = render(<DialogSheet dialog={{ type: 'confirm', message: 'Leave?' }} onAnswer={(accept, text) => answers.push([accept, text])} />)
    expect(screen.getByText('Leave?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    rerender(<DialogSheet dialog={{ type: 'prompt', message: 'Name?', defaultPrompt: 'Ada' }} onAnswer={(accept, text) => answers.push([accept, text])} />)
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Grace' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(answers).toEqual([[false, undefined], [true, undefined], [true, 'Grace']])
  })

  it('picks an option of a dropdown', () => {
    vi.useRealTimers()
    const picks: Array<[number, string]> = []
    render(<PickerSheet picker={{ selected: 0, options: [{ index: 0, label: 'India' }, { index: 1, label: 'Japan' }, { index: 2, label: 'Gone', disabled: true }] }} onPick={(index, label) => picks.push([index, label])} onClose={() => undefined} />)
    fireEvent.click(screen.getByRole('button', { name: 'Japan' }))
    expect(screen.getByRole('button', { name: 'Gone' })).toBeDisabled()
    expect(picks).toEqual([[1, 'Japan']])
    // The current choice is told to assistive tech, not only by its check mark.
    expect(screen.getByRole('button', { name: 'India', pressed: true })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Japan', pressed: false })).toBeInTheDocument()
  })
})

describe('the dialog sheet in the Browser screen', () => {
  it('shows the dialog again when its answer is refused', async () => {
    vi.useRealTimers()
    const { BrowserView } = await import('../../src/ui/browser/BrowserView')
    let answer: (ack: BrowserAck) => void = () => undefined
    const sent: BrowserInput[] = []
    const control = {
      send: (input: BrowserInput) => {
        sent.push(input)
        return { seq: 1, done: new Promise<BrowserAck>((resolve) => { answer = resolve }) }
      },
      setInputReady: () => undefined,
      current: { phase: 'held', health: 'ok', usable: true },
    }
    const handle = { state: { phase: 'held' as const, health: 'ok' as const, usable: true, typable: true }, control: control as never }
    const state = { open: true, control: 'owner' as const, tabs: [], loading: false, windowed: false, holder: 'this-view' as const, dialog: { type: 'confirm' as const, message: 'Leave?' } }
    render(<BrowserView state={state} live control={handle} />)
    expect(await screen.findByText('Leave?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(sent).toEqual([{ kind: 'dialog', accept: true }])
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'OK' })).toBeNull())
    answer({ seq: 1, status: 'refused', reason: 'not-held' })
    expect(await screen.findByRole('button', { name: 'OK' })).toBeInTheDocument()
  })
})

describe('the dialog sheet, opening by opening', () => {
  async function view() {
    vi.useRealTimers()
    const { BrowserView } = await import('../../src/ui/browser/BrowserView')
    const sent: BrowserInput[] = []
    const control = {
      send: (input: BrowserInput) => { sent.push(input); return { seq: 1, done: new Promise<BrowserAck>(() => undefined) } },
      setInputReady: () => undefined,
      current: { phase: 'held', health: 'ok', usable: true },
    }
    const handleOf = (phase: 'held' | 'idle') => ({ state: { phase, health: 'ok' as const, usable: phase === 'held' }, control: control as never }) as never
    const stateOf = (instance: number) => ({ open: true, control: 'owner' as const, tabs: [], loading: false, windowed: false, holder: 'this-view' as const, dialog: { type: 'confirm' as const, message: 'Again?', instance } })
    return { BrowserView, sent, handleOf, stateOf }
  }

  it('shows the same question again when the page asks it a second time, even when both reach one render', async () => {
    const { BrowserView, sent, handleOf, stateOf } = await view()
    const { rerender } = render(<BrowserView state={stateOf(1)} live control={handleOf('held')} />)
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'OK' })).toBeNull())
    // The close and the second opening come together: no render without a dialog in between.
    rerender(<BrowserView state={stateOf(2)} live control={handleOf('held')} />)
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }))
    expect(sent).toEqual([{ kind: 'dialog', accept: true }, { kind: 'dialog', accept: true }])
  })

  it('forgets what it answered once control is taken again', async () => {
    const { BrowserView, handleOf, stateOf } = await view()
    const { rerender } = render(<BrowserView state={stateOf(1)} live control={handleOf('held')} />)
    fireEvent.click(await screen.findByRole('button', { name: 'OK' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'OK' })).toBeNull())
    rerender(<BrowserView state={stateOf(1)} live control={handleOf('idle')} />)
    rerender(<BrowserView state={stateOf(1)} live control={handleOf('held')} />)
    expect(await screen.findByRole('button', { name: 'OK' })).toBeInTheDocument()
  })
})

describe('the dropdown list, kept to the touch that opened it', () => {
  it('clears when control ends or the page changes, and a late list never comes back', async () => {
    vi.useRealTimers()
    const { usePageTouch } = await import('../../src/ui/browser/PageTouchLayer')
    const { act } = await import('@testing-library/react')
    const answers: Array<(ack: BrowserAck) => void> = []
    const sent: BrowserInput[] = []
    const controlOf = (usable: boolean) => ({
      send: (input: BrowserInput) => { sent.push(input); return { seq: 1, done: new Promise<BrowserAck>((resolve) => { answers.push(resolve) }) } },
      current: { phase: usable ? 'held' : 'view', health: 'ok', usable },
    }) as never
    const target = { current: { pageAt: (x: number, y: number) => ({ x, y }), frameId: () => 1, scale: () => 1 } }
    const box = { current: null }
    let api: ReturnType<typeof usePageTouch> | undefined
    function Probe({ control, page }: { control: never; page: string }) {
      api = usePageTouch(control, true, target, box, page)
      return null
    }
    const picker = { selected: 0, options: [{ index: 0, label: 'A' }, { index: 1, label: 'B' }] }
    const held = controlOf(true)
    const { rerender } = render(<Probe control={held} page="p1" />)
    const tap = () => act(() => { api!.hooks.current!.down(1, 10, 10); api!.hooks.current!.up(1) })
    tap()
    await act(async () => { answers.at(-1)!({ seq: 1, status: 'applied', picker }) })
    expect(api!.picker).toEqual(picker)
    // Control ends: the list goes, and a pick of it sends nothing.
    rerender(<Probe control={controlOf(false)} page="p1" />)
    expect(api!.picker).toBeUndefined()
    rerender(<Probe control={held} page="p1" />)
    expect(api!.picker).toBeUndefined()
    // A tap whose list comes late, after the page changed: it never shows.
    tap()
    rerender(<Probe control={held} page="p2" />)
    await act(async () => { answers.at(-1)!({ seq: 2, status: 'applied', picker }) })
    expect(api!.picker).toBeUndefined()
    act(() => api!.pick(1, 'B'))
    expect(sent.filter((input) => input.kind === 'pick')).toEqual([])
  })
})
