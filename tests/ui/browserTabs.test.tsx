import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NetError } from '../../src/net/errors'
import { LinkDownError } from '../../src/connection/types'
import type { BrowserHold, HoldRequest } from '../../src/connection/browserControl'
import type { BrowserNeed, BrowserSource, BrowserState, BrowserTabAnswer, BrowserTabRequest, LiveBrowser } from '../../src/connection/threadPanels'
import { BrowserPanel } from '../../src/ui/screens/ThreadPanelViews'
import { BrowserView } from '../../src/ui/browser/BrowserView'
import { TabCountButton, TabGridSheet, TAB_NOT_LIVE_TEXT, TAB_VIEW_ONLY_TEXT } from '../../src/ui/browser/BrowserTabs'
import { installMatchMedia } from './helpers'
import { CONTROL_VIEW_ONLY_TEXT } from '../../src/connection/browserControl'
import { browserStateOf, ThreadBrowserWatch } from '../../src/connection/threadPanels'
import type { ThreadViewHandlers } from '../../src/net/engine/threadView'

const TABS = [{ id: 't1', url: 'https://a.test/', title: 'Alpha' }, { id: 't2', url: 'https://b.test/', title: 'Beta' }]
const PILOT: BrowserState = { open: true, control: 'bot', tab: { url: 'https://a.test/', title: 'Alpha', pageKey: 'a' }, tabId: 't1', tabs: TABS, loading: false, windowed: false, tabOperations: ['show', 'new', 'close'] }

interface Deferred<T> { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void }
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/** A computer's browser source the test drives: its watch's listener, what it was asked, and each answer by hand. */
function source(options: { row?: boolean; control?: boolean | 'never'; withTabs?: boolean; answers?: boolean; access?: 'use' | 'view' | 'unknown' } = {}) {
  let watches = 0
  const needs: BrowserNeed[] = []
  const adopted: BrowserState[] = []
  const tabCalls: Array<{ id: string; viewId: string; request: BrowserTabRequest }> = []
  const holds: HoldRequest[] = []
  const sent: string[] = []
  const answers: Array<Deferred<BrowserTabAnswer>> = []
  let listener: (live: LiveBrowser) => void = () => undefined
  let current: LiveBrowser = { live: false }
  const emit = (next: LiveBrowser) => act(() => { current = next; listener(next) })
  const panels: BrowserSource = {
    browser: async () => PILOT,
    watchBrowser: (_id, need, listen) => {
      needs.push(need)
      listener = listen
      return {
        viewId: `view-${++watches}`,
        resize: (next) => needs.push(next),
        adopt: (state) => { adopted.push(state); current = { ...current, state }; listener(current) },
        stop: () => undefined,
      }
    },
    browserControl: () => (options.control === 'never' ? new Promise<boolean>(() => undefined) : Promise.resolve(options.control ?? true)),
    browserFocusChecks: async () => true,
    holdBrowser: async (_id, _view, request): Promise<{ hold?: BrowserHold }> => {
      holds.push(request)
      return request.op === 'take' ? { hold: { id: 'h-take', lastSeq: 0 } } : {}
    },
    sendBrowser: async (_id, _view, _hold, inputs) => (sent.push(...inputs.map((input) => ('input' in input ? input.input.kind : 'skip'))), { acks: inputs.map((input) => ({ seq: input.seq, status: 'applied' as const })), lastSeq: inputs.at(-1)?.seq ?? 0 }),
    ...(options.withTabs === false ? {} : {
      ...(options.answers === false ? {} : { answersClosePrompts: true }),
      ...(options.access ? { browserAccess: async () => options.access! } : {}),
      browserTabs: async () => options.row ?? true,
      tabBrowser: (id: string, viewId: string, request: BrowserTabRequest) => {
        tabCalls.push({ id, viewId, request })
        const answer = deferred<BrowserTabAnswer>()
        answers.push(answer)
        return answer.promise
      },
    }),
  }
  return { panels, needs, adopted, tabCalls, holds, answers, sent, emit, current: () => current }
}

const bar = { leading: null, trailing: null }
const mount = (panels: BrowserSource) => render(<BrowserPanel panels={panels} threadId="th1" threadTitle="Thread" computerName="Studio" bar={bar} />)
/** The tab grid's sheet, opened from the tab count on the bar when it isn't open (or is on its way out). */
const tabs = () => {
  const open = () => document.querySelector('.m-sheet:not([data-closing]) .m-browser__grid')?.closest<HTMLElement>('.m-sheet__panel')
  const sheet = open()
  if (sheet) return sheet
  fireEvent.click(screen.getByRole('button', { name: /^\d+ tabs?\b/ }))
  return open()!
}
/** The cards of the tab grid. */
const grid = () => within(tabs()).getByRole('list', { name: 'Tabs' })
/** An item of the ⋮ menu, opened for it. */
const menuItem = (name: string) => {
  if (!screen.queryByRole('menu')) fireEvent.click(screen.getByRole('button', { name: 'More' }))
  return screen.getByRole('menuitem', { name })
}
const answered = (state: BrowserState, extra: Partial<LiveBrowser> = {}): LiveBrowser => ({ live: true, connected: true, state, ...extra })

beforeEach(() => {
  installMatchMedia()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the Browser screen’s tab picker', () => {
  it('shows another tab for this view only, with the view’s id, and applies the answer before anything is aimed', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    const beta = within(tabs()).getByRole('button', { name: 'Show Beta' })
    expect(within(tabs()).getByRole('button', { name: 'Alpha, shown' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(beta)
    expect(fake.tabCalls).toEqual([{ id: 'th1', viewId: 'view-1', request: { op: 'show', tabId: 't2' } }])
    // One at a time: everything waits for the answer, which is said.
    expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeDisabled()
    expect(within(tabs()).getByRole('button', { name: 'Open a new tab' })).toBeDisabled()
    expect(within(tabs()).getByRole('status')).toHaveTextContent('Showing the tab…')
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Close Alpha' }))
    expect(fake.tabCalls).toHaveLength(1)
    await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't2', tab: { url: 'https://b.test/', title: 'Beta', pageKey: 'b' } } }))
    expect(fake.adopted.at(-1)?.tabId).toBe('t2')
    expect(within(tabs()).getByRole('button', { name: 'Beta, shown' })).toBeEnabled()
    // Tapping the tab shown asks nothing.
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Beta, shown' }))
    expect(fake.tabCalls).toHaveLength(1)
  })

  it('never lays a shared page out at the phone’s size while only watching, and does once this phone holds it', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    expect(fake.needs[0]!.page).toBeUndefined()
    fake.emit(answered(PILOT))
    fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
    await screen.findByRole('button', { name: 'Hand back to the agent' })
    await waitFor(() => expect(fake.needs.at(-1)?.page).toBeDefined(), { timeout: 2000 })
  })

  it('lists an older computer’s tabs only, and lays its page out as before', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    const { tabOperations: _ops, ...older } = PILOT
    fake.emit(answered(older))
    expect(within(grid()).queryAllByRole('button')).toHaveLength(0)
    expect(within(tabs()).queryByRole('button', { name: 'Open a new tab' })).toBeNull()
    expect(within(grid()).getAllByRole('listitem').map((item) => item.querySelector('.m-browser__card-title')?.textContent)).toEqual(['Alpha', 'Beta'])
    // Its answer named no operations: the page is laid out at this screen's size again, as an older computer expects.
    await waitFor(() => expect(fake.needs.at(-1)?.page).toBeDefined(), { timeout: 2000 })
  })

  it('offers nothing where the computer has no tab row, even with operations named, and a source without them at all', async () => {
    const noRow = source({ row: false })
    mount(noRow.panels)
    await waitFor(() => expect(noRow.needs).toHaveLength(1))
    // The first watch never waited for the capability: it opened unsized, and is sized once the row is known to be absent.
    expect(noRow.needs[0]!.page).toBeUndefined()
    await waitFor(() => expect(noRow.needs.at(-1)?.page).toBeDefined(), { timeout: 2000 })
    noRow.emit(answered(PILOT))
    expect(within(grid()).queryAllByRole('button')).toHaveLength(0)
    cleanup()
    const none = source({ withTabs: false })
    mount(none.panels)
    await waitFor(() => expect(none.needs).toHaveLength(1))
    none.emit(answered(PILOT))
    expect(within(grid()).queryAllByRole('button')).toHaveLength(0)
  })

  it('advertises only the operations the computer names', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered({ ...PILOT, tabOperations: ['show'] }))
    expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeInTheDocument()
    expect(within(grid()).queryByRole('button', { name: /Close/ })).toBeNull()
    expect(within(tabs()).queryByRole('button', { name: 'Open a new tab' })).toBeNull()
  })

  it('says a refusal calmly, and offers no Close, New or Show on a phone that may only view', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Close Beta' }))
    await act(async () => fake.answers[0]!.reject(new NetError('forbidden', 'forbidden', { reason: 'capability' })))
    expect(within(tabs()).getByRole('status')).toHaveTextContent(TAB_VIEW_ONLY_TEXT)
    expect(within(tabs()).getByRole('button', { name: 'Close Beta' })).toBeEnabled()
    cleanup()
    const viewer = source({ control: false })
    mount(viewer.panels)
    await waitFor(() => expect(viewer.needs).toHaveLength(1))
    viewer.emit(answered(PILOT))
    await waitFor(() => expect(within(grid()).queryByRole('button', { name: 'Close Beta' })).toBeNull())
    expect(within(grid()).queryByRole('button', { name: 'Show Beta' })).toBeNull()
    expect(within(tabs()).queryByRole('button', { name: 'Open a new tab' })).toBeNull()
    expect(within(grid()).getAllByRole('listitem')).toHaveLength(2)
  })

  it('fails at once while the link is down, then waits for the view to be back; nothing is asked again by itself', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
    await act(async () => fake.answers[0]!.reject(new LinkDownError('Not connected to the computer right now. Try again once it is back.')))
    expect(within(tabs()).getByRole('status')).toHaveTextContent('Not connected')
    // The stream drops: the picker waits.
    fake.emit({ ...fake.current(), live: false, connected: undefined, lost: 1 })
    expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeDisabled()
    expect(within(tabs()).getByRole('button', { name: 'Show Beta' }).closest('li')).toBeInTheDocument()
    // Back: usable again, and nothing was sent again.
    fake.emit(answered(PILOT, { lost: 1 }))
    expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeEnabled()
    await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
    expect(fake.tabCalls).toHaveLength(1)
    expect(TAB_NOT_LIVE_TEXT).toMatch(/back/)
  })

  it('drops an answer that comes after the link dropped, and hands back the hold it gave', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Open a new tab' }))
    expect(fake.tabCalls.at(-1)?.request).toEqual({ op: 'new', platform: 'other' })
    fake.emit({ ...fake.current(), live: false, connected: undefined, lost: 1 })
    fake.emit(answered(PILOT, { lost: 1 }))
    await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't3' }, hold: { id: 'h-late', lastSeq: 0 } }))
    expect(fake.adopted).toHaveLength(0)
    expect(fake.holds).toEqual([{ op: 'release', holdId: 'h-late' }])
    expect(screen.getByRole('button', { name: 'Take control' })).toBeInTheDocument()
    expect(within(tabs()).getByRole('button', { name: 'Open a new tab' })).toBeEnabled()
  })

  it('takes the hold a new tab gives; on shared pages its Hand back never claims to resume the agent', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered({ ...PILOT, asks: 'Sign in, please' }))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Open a new tab' }))
    const opened = { ...PILOT, asks: 'Sign in, please', tabId: 't3', tabs: [...TABS, { id: 't3', url: 'about:blank', title: '' }], tab: { url: 'about:blank', title: '', pageKey: 'c' } }
    await act(async () => fake.answers[0]!.resolve({ state: opened, hold: { id: 'h-new', lastSeq: 0 } }))
    const back = await screen.findByRole('button', { name: 'Hand back to the agent' })
    expect(screen.queryByRole('button', { name: /Resume/ })).toBeNull()
    expect(within(tabs()).getByRole('button', { name: 'about:blank, shown' })).toBeInTheDocument()
    fireEvent.click(back)
    await waitFor(() => expect(fake.holds).toContainEqual({ op: 'release', holdId: 'h-new' }))
  })

  it('offers Open tab on a closed browser only where the computer takes New; nothing opens by itself', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit({ live: false, connected: true, state: { ...PILOT, open: false, tabs: [], tab: undefined, tabId: undefined } as BrowserState })
    expect(fake.tabCalls).toHaveLength(0)
    fireEvent.click(await screen.findByRole('button', { name: 'Open tab' }))
    expect(fake.tabCalls).toEqual([{ id: 'th1', viewId: 'view-1', request: { op: 'new', platform: 'other' } }])
    cleanup()
    const older = source()
    mount(older.panels)
    await waitFor(() => expect(older.needs).toHaveLength(1))
    older.emit({ live: false, connected: true, state: { open: false, control: 'bot', tabs: [], loading: false, windowed: false } })
    expect(await screen.findByText(/browser is closed/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open tab' })).toBeNull()
  })

  it('aims nothing at the picture while a tab operation is on its way', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
    const picture = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 400, height: 400, at: 1, pageKey: 'a', id: 1, viewport: { width: 400, height: 400 } }
    const ops = { offered: new Set(['show'] as const), run: () => undefined }
    const view = render(<BrowserView state={PILOT} live picture={picture} tabs={ops} />)
    const frame = () => document.querySelector('.m-browser__frame')!
    await waitFor(() => expect(frame()).toHaveAttribute('data-input-ready'))
    view.rerender(<BrowserView state={PILOT} live picture={picture} tabs={{ ...ops, pending: { op: 'show', tabId: 't2' } }} />)
    expect(frame()).not.toHaveAttribute('data-input-ready')
  })

  it('changes nothing while it is not known yet whether this phone may use the page', async () => {
    const fake = source({ control: 'never' })
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeDisabled()
    expect(within(tabs()).getByRole('button', { name: 'Open a new tab' })).toBeDisabled()
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Close Beta' }))
    expect(fake.tabCalls).toHaveLength(0)
  })

  it('hands a late hold back once through its own source after the screen closed, and adopts nothing', async () => {
    const fake = source()
    const view = mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Open a new tab' }))
    view.unmount()
    await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't3' }, hold: { id: 'h-gone', lastSeq: 0 } }))
    expect(fake.adopted).toHaveLength(0)
    expect(fake.holds).toEqual([{ op: 'release', holdId: 'h-gone' }])
  })

  it('drops an answer once the stream stopped and came back (the app in the background), even with the same ids', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Open a new tab' }))
    fake.emit({ ...fake.current(), live: false, connected: undefined })
    fake.emit(answered(PILOT))
    await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't3' }, hold: { id: 'h-bg', lastSeq: 0 } }))
    expect(fake.adopted).toHaveLength(0)
    expect(fake.holds).toEqual([{ op: 'release', holdId: 'h-bg' }])
    expect(screen.getByRole('button', { name: 'Take control' })).toBeInTheDocument()
  })

  it('never lets an answer from a replaced source land in the new one, for the same thread', async () => {
    const first = source()
    const view = mount(first.panels)
    await waitFor(() => expect(first.needs).toHaveLength(1))
    first.emit(answered(PILOT))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
    const second = source()
    view.rerender(<BrowserPanel panels={second.panels} threadId="th1" threadTitle="Thread" computerName="Studio" bar={bar} />)
    await waitFor(() => expect(second.needs).toHaveLength(1))
    second.emit(answered(PILOT))
    await act(async () => first.answers[0]!.resolve({ state: { ...PILOT, tabId: 't2' }, hold: { id: 'h-old', lastSeq: 0 } }))
    expect(first.adopted).toHaveLength(0)
    expect(second.adopted).toHaveLength(0)
    expect(first.holds).toEqual([{ op: 'release', holdId: 'h-old' }])
    expect(second.holds).toEqual([])
    expect(within(tabs()).getByRole('button', { name: 'Alpha, shown' })).toBeInTheDocument()
  })

  it('never sizes a fresh shared-page watch from a watch before it that was sized', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    const { tabOperations: _ops, ...older } = PILOT
    fake.emit(answered(older))
    await waitFor(() => expect(fake.needs.at(-1)?.page).toBeDefined(), { timeout: 2000 })
    // Refresh opens a new watch; this one's answer names tab operations.
    fireEvent.click(menuItem('Restart view'))
    await waitFor(() => expect(fake.needs.filter((need) => need.page === undefined)).toHaveLength(2))
    const opened = fake.needs.length
    expect(fake.needs.at(-1)!.page).toBeUndefined()
    fake.emit(answered(PILOT))
    await act(async () => { await new Promise((done) => setTimeout(done, 450)) })
    expect(fake.needs.slice(opened).every((need) => need.page === undefined)).toBe(true)
  })

  it('stops pointer input and typing while a tab operation is on its way, and keeps the old focus out after it', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered({ ...PILOT, holder: 'this-view' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
    await screen.findByRole('button', { name: 'Hand back to the agent' })
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
    // The control is told: nothing but letting go of a button goes while it is on its way (BrowserControl's own test).
    await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't2', holder: 'this-view' } }))
    // Held still (no replacement hold), the same hold.
    expect(screen.getByRole('button', { name: 'Hand back to the agent' })).toBeInTheDocument()
    expect(fake.holds.filter((hold) => hold.op === 'take')).toHaveLength(1)
  })

  describe('across a dropped stream', () => {
    const drop = (fake: ReturnType<typeof source>, lost: number) => fake.emit({ ...fake.current(), live: false, connected: undefined, lost })
    const takes = (fake: ReturnType<typeof source>) => fake.holds.filter((hold) => hold.op === 'take').length
    const reload = async () => { fireEvent.click(menuItem('Reload')); await act(async () => { await new Promise((done) => setTimeout(done, 10)) }) }
    async function held(fake: ReturnType<typeof source>, state: BrowserState) {
      mount(fake.panels)
      await waitFor(() => expect(fake.needs).toHaveLength(1))
      fake.emit(answered(state))
      fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
    }

    it('watches only after a reconnect on shared pages, and lets input go again though the operation never answered', async () => {
      const fake = source()
      await held(fake, PILOT)
      await reload()
      expect(fake.sent).toEqual(['reload'])
      fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
      await reload()
      expect(fake.sent).toEqual(['reload'])
      drop(fake, 1)
      fake.emit(answered(PILOT, { lost: 1 }))
      // Not taken again by itself: one take, and the page is watched.
      await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
      expect(takes(fake)).toBe(1)
      expect(screen.getByRole('button', { name: 'Take control' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Take control' }))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      await reload()
      expect(fake.sent).toEqual(['reload', 'reload'])
    })

    it('never lets a late answer end the pause of a later operation', async () => {
      const fake = source()
      await held(fake, PILOT)
      fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
      drop(fake, 1)
      fake.emit(answered(PILOT, { lost: 1 }))
      fireEvent.click(screen.getByRole('button', { name: 'Take control' }))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      fireEvent.click(within(tabs()).getByRole('button', { name: 'Close Beta' }))
      expect(fake.tabCalls).toHaveLength(2)
      await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't2' } }))
      await reload()
      expect(fake.sent).toEqual([])
      expect(fake.adopted).toHaveLength(0)
      await act(async () => fake.answers[1]!.resolve({ state: { ...PILOT, tabs: [TABS[0]!] } }))
      await reload()
      expect(fake.sent).toEqual(['reload'])
    })

    it('takes control again by itself after a reconnect on an older computer, as before', async () => {
      const fake = source()
      const { tabOperations: _ops, ...older } = PILOT
      await held(fake, older)
      drop(fake, 1)
      fake.emit(answered(older, { lost: 1 }))
      await waitFor(() => expect(takes(fake)).toBe(2))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
    })
  })

  it('shows the tabs as a grid of cards with their last picture, closes on Show or New, and stays open on Close', () => {
    const three = [...TABS, { id: 't3', url: 'https://c.test/', title: 'Gamma' }]
    const runs: BrowserTabRequest[] = []
    let closed = 0
    const ops = { offered: new Set(['show', 'new', 'close'] as const), run: (request: BrowserTabRequest) => { runs.push(request) } }
    const picture = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 4, height: 4, at: 1, id: 1 }
    const state: BrowserState = { ...PILOT, tabs: three, hostAsks: [{ tabId: 't3', requestId: 'r1', reason: 'Sign in' }] }
    const view = render(<TabGridSheet open state={state} ops={ops} previews={new Map([['t1', picture]])} onClose={() => { closed += 1 }} />)
    const sheet = screen.getByRole('dialog', { name: '3 tabs' })
    const cards = within(sheet).getAllByRole('listitem')
    expect(cards.map((card) => card.querySelector('.m-browser__card-icon')?.textContent)).toEqual(['A', 'B', 'C'])
    // The tab shown wears the accent outline; the last picture of a tab shows on its card, a plain placeholder otherwise.
    expect(cards[0]).toHaveAttribute('aria-current', 'true')
    expect(cards[0]!.querySelector('img')).toHaveAttribute('src', 'blob:x')
    expect(cards[1]!.querySelector('img')).toBeNull()
    // The tab the agent needs you on has an amber hand.
    expect(within(sheet).getByRole('button', { name: 'Show Gamma, the agent needs you' })).toBeInTheDocument()
    expect(cards[2]!.querySelector('.m-browser__card-badge')).not.toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close Beta' }))
    expect(runs.at(-1)).toEqual({ op: 'close', tabId: 't2' })
    expect(closed).toBe(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Show Beta' }))
    expect(runs.at(-1)).toEqual({ op: 'show', tabId: 't2' })
    expect(closed).toBe(1)
    // The tab shown only closes the grid.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Alpha, shown' }))
    expect(runs).toHaveLength(2)
    expect(closed).toBe(2)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Open a new tab' }))
    expect(runs.at(-1)).toEqual({ op: 'new', platform: 'other' })
    expect(closed).toBe(3)
    // Where this phone only watches: no Close, no New, and the cards don't switch.
    view.rerender(<TabGridSheet open state={state} ops={ops} readOnly onClose={() => undefined} />)
    expect(within(sheet).queryByRole('button', { name: /^Close [A-Z]/ })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: 'Open a new tab' })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: /^Show/ })).toBeNull()
  })

  it('counts the tabs on the bar, with a badge when the agent needs you on a tab not shown', () => {
    const open = vi.fn()
    const view = render(<TabCountButton state={PILOT} onOpen={open} />)
    expect(screen.getByRole('button', { name: '2 tabs' })).toHaveTextContent('2')
    expect(document.querySelector('.m-browser__tabs-badge')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '2 tabs' }))
    expect(open).toHaveBeenCalledOnce()
    view.rerender(<TabCountButton state={{ ...PILOT, hostAsks: [{ tabId: 't1', requestId: 'r1', reason: 'here' }] }} onOpen={open} />)
    expect(document.querySelector('.m-browser__tabs-badge')).toBeNull()
    view.rerender(<TabCountButton state={{ ...PILOT, hostAsks: [{ tabId: 't2', requestId: 'r2', reason: 'there' }] }} onOpen={open} />)
    expect(screen.getByRole('button', { name: '2 tabs, the agent needs you on another tab' })).toBeInTheDocument()
    expect(document.querySelector('.m-browser__tabs-badge')).not.toBeNull()
  })

  describe('a close the page asks about', () => {
    const asks = (extra: Partial<BrowserState> = {}): BrowserState => ({ ...PILOT, closePrompt: { tabId: 't2', reason: 'beforeunload', promptId: 'p1' }, ...extra })
    async function shown(fake: ReturnType<typeof source>, state: BrowserState) {
      mount(fake.panels)
      await waitFor(() => expect(fake.needs).toHaveLength(1))
      fake.emit(answered(state))
    }

    it('names Stay and Leave for a background tab, keeps the selection, and sends the answer with its prompt id', async () => {
      const fake = source()
      await shown(fake, asks())
      // Over the page while the tab grid is closed, and in the grid while it is open: one at a time.
      expect(screen.getByRole('group', { name: 'Beta asks to leave' }).closest('.m-browser__card-float')).not.toBeNull()
      const group = () => within(tabs()).getByRole('group', { name: 'Beta asks to leave' })
      expect(within(tabs()).getByRole('button', { name: 'Alpha, shown' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getAllByRole('group', { name: 'Beta asks to leave' })).toHaveLength(1)
      fireEvent.click(within(group()).getByRole('button', { name: 'Leave Beta' }))
      expect(fake.tabCalls).toEqual([{ id: 'th1', viewId: 'view-1', request: { op: 'close', tabId: 't2', answer: { promptId: 'p1', leave: true } } }])
      // Nothing is removed until the computer says so.
      expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeInTheDocument()
      expect(within(group()).getByRole('button', { name: 'Stay on Beta' })).toBeDisabled()
      await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, closePrompt: undefined } }))
      expect(screen.queryByRole('group', { name: 'Beta asks to leave' })).toBeNull()
    })

    it('answers nothing without the prompt’s id, from a bot’s browser, while reconnecting, or once Close is no longer offered', async () => {
      const other = source()
      await shown(other, asks({ closePrompt: { tabId: 't2', reason: 'beforeunload' } }))
      expect(screen.getByText('“Beta” asks before it closes.')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Leave Beta/ })).toBeNull()
      cleanup()
      const bot = source({ answers: false })
      await shown(bot, asks())
      fireEvent.click(screen.getByRole('button', { name: 'Leave Beta' }))
      expect(screen.getByRole('button', { name: 'Leave Beta' })).toBeDisabled()
      expect(bot.tabCalls).toHaveLength(0)
      cleanup()
      const fake = source()
      await shown(fake, asks())
      fake.emit({ ...fake.current(), live: false, connected: undefined, lost: 1 })
      expect(screen.getByRole('button', { name: 'Stay on Beta' })).toBeDisabled()
      fireEvent.click(screen.getByRole('button', { name: 'Stay on Beta' }))
      fake.emit(answered(asks({ tabOperations: ['show'] }), { lost: 1 }))
      fireEvent.click(screen.getByRole('button', { name: 'Stay on Beta' }))
      expect(screen.getByRole('button', { name: 'Stay on Beta' })).toBeDisabled()
      expect(fake.tabCalls).toHaveLength(0)
    })

    it('never answers a question replaced meanwhile with the old id', async () => {
      const fake = source()
      await shown(fake, asks())
      fake.emit(answered(asks({ closePrompt: { tabId: 't2', reason: 'beforeunload', promptId: 'p2' } })))
      fireEvent.click(screen.getByRole('button', { name: 'Stay on Beta' }))
      expect(fake.tabCalls.at(-1)!.request).toEqual({ op: 'close', tabId: 't2', answer: { promptId: 'p2', leave: false } })
    })

    it('shows one leave question, never the page’s generic sheet as well, for the shown tab', async () => {
      const fake = source()
      await shown(fake, { ...PILOT, holder: 'this-view' })
      fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      fake.emit(answered({ ...PILOT, dialog: { type: 'beforeunload', message: '' }, closePrompt: { tabId: 't1', reason: 'beforeunload', promptId: 'p1' } }))
      expect(screen.queryByText('Leave this page?')).toBeNull()
      expect(screen.getAllByRole('button', { name: /^Leave/ })).toHaveLength(1)
    })

    it('says a stalled or given-up close did not close, and asks again only on Try again', async () => {
      const fake = source()
      await shown(fake, asks({ closePrompt: { tabId: 't2', reason: 'stalled' } }))
      expect(screen.getByText('“Beta” didn’t close: the page didn’t answer.')).toBeInTheDocument()
      await act(async () => { await new Promise((done) => setTimeout(done, 30)) })
      expect(fake.tabCalls).toHaveLength(0)
      fake.emit(answered(asks({ closePrompt: { tabId: 't2', reason: 'cancelled' } })))
      expect(screen.getByText('“Beta” didn’t close.')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Try closing Beta again' }))
      expect(fake.tabCalls).toEqual([{ id: 'th1', viewId: 'view-1', request: { op: 'close', tabId: 't2' } }])
    })
  })

  it('hands back the hold of an answer that comes after the computer stopped offering the operation', async () => {
    const fake = source()
    mount(fake.panels)
    await waitFor(() => expect(fake.needs).toHaveLength(1))
    fake.emit(answered(PILOT))
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Open a new tab' }))
    // Same stream, still connected: the computer now offers no tab operations.
    fake.emit(answered({ ...PILOT, tabOperations: [] }))
    await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabOperations: [] }, hold: { id: 'h-withdrawn', lastSeq: 0 } }))
    expect(fake.holds).toEqual([{ op: 'release', holdId: 'h-withdrawn' }])
    expect(screen.queryByRole('button', { name: 'Hand back to the agent' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Take control' })).toBeInTheDocument()
  })

  describe('an operation whose offer went while it was on its way', () => {
    for (const op of ['new', 'show', 'close'] as const) {
      it(`ignores a late ${op} answer that still names every operation, and sends nothing more`, async () => {
        const fake = source()
        mount(fake.panels)
        await waitFor(() => expect(fake.needs).toHaveLength(1))
        fake.emit(answered(PILOT))
        const name = op === 'new' ? 'Open a new tab' : op === 'show' ? 'Show Beta' : 'Close Alpha'
        fireEvent.click(within(tabs()).getByRole('button', { name }))
        fake.emit(answered({ ...PILOT, tabOperations: [] }))
        await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't2' }, ...(op === 'new' ? { hold: { id: 'h-old', lastSeq: 0 } } : {}) }))
        expect(fake.adopted).toHaveLength(0)
        expect(fake.holds).toEqual(op === 'new' ? [{ op: 'release', holdId: 'h-old' }] : [])
        expect(screen.queryByRole('button', { name: 'Close Alpha' })).toBeNull()
        expect(fake.tabCalls).toHaveLength(1)
      })
    }

    it('never revives it when the offer comes back before its answer, and lets input go at once', async () => {
      const fake = source()
      mount(fake.panels)
      await waitFor(() => expect(fake.needs).toHaveLength(1))
      fake.emit(answered(PILOT))
      fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      fireEvent.click(within(tabs()).getByRole('button', { name: 'Open a new tab' }))
      fake.emit(answered({ ...PILOT, tabOperations: [] }))
      fake.emit(answered(PILOT))
      // Input is not paused for the abandoned operation, and the controls are usable again.
      fireEvent.click(menuItem('Reload'))
      await act(async () => { await new Promise((done) => setTimeout(done, 10)) })
      expect(fake.sent).toEqual(['reload'])
      expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeEnabled()
      await act(async () => fake.answers[0]!.resolve({ state: { ...PILOT, tabId: 't2' }, hold: { id: 'h-old', lastSeq: 0 } }))
      expect(fake.holds.filter((hold) => hold.op === 'release')).toEqual([{ op: 'release', holdId: 'h-old' }])
      expect(fake.adopted).toHaveLength(0)
      expect(within(tabs()).getByRole('button', { name: 'Alpha, shown' })).toBeInTheDocument()
    })

    it('says nothing of a failure that comes after its offer went', async () => {
      const fake = source()
      mount(fake.panels)
      await waitFor(() => expect(fake.needs).toHaveLength(1))
      fake.emit(answered(PILOT))
      fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
      fake.emit(answered({ ...PILOT, tabOperations: ['new', 'close'] }))
      await act(async () => fake.answers[0]!.reject(new NetError('deadline_exceeded')))
      expect(within(tabs()).queryByRole('status')).toBeNull()
    })
  })

  it('never shows the tab before’s dialog note or file picker line on the tab the phone just showed (real watch, mounted)', async () => {
    let handlers: ThreadViewHandlers | undefined
    const view = (id: string) => ({ open: true, control: 'bot', loading: false, tabs: TABS.map((t) => ({ ...t, url: 'http://127.0.0.1/form.html' })), tabOperations: ['show', 'new', 'close'], tabId: id, tab: { url: 'http://127.0.0.1/form.html', title: id === 't1' ? 'Alpha' : 'Beta', pageKey: `doc${id}` } })
    const answers: Array<(answer: BrowserTabAnswer) => void> = []
    const panels: BrowserSource = {
      browser: async () => browserStateOf(view('t1')),
      watchBrowser: (id, need, listener) => new ThreadBrowserWatch(id, need, listener, (_t, _w, h) => {
        handlers = h
        return { watch: async () => { h.answer(view('t1')) }, close: () => undefined } as never
      }),
      browserControl: async () => true,
      browserFocusChecks: async () => true,
      holdBrowser: async () => ({}),
      sendBrowser: async () => ({ acks: [], lastSeq: 0 }),
      answersClosePrompts: true,
      browserTabs: async () => true,
      tabBrowser: () => new Promise<BrowserTabAnswer>((resolve) => answers.push(resolve)),
    }
    mount(panels)
    await waitFor(() => expect(handlers).toBeDefined())
    await waitFor(() => expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeEnabled())
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
    await act(async () => answers[0]!(({ state: browserStateOf(view('t2')) })))
    expect(within(tabs()).getByRole('button', { name: 'Beta, shown' })).toBeInTheDocument()
    // Alpha's dialog and file picker, sent before the computer made the Show, arrive now without a tab.
    act(() => handlers!.update({ dialog: { type: 'alert', message: 'From Alpha' } }))
    act(() => handlers!.update({ chooser: { multiple: false, site: '127.0.0.1' } }))
    expect(screen.queryByText('The page shows a dialog. Take control to answer it.')).toBeNull()
    expect(screen.queryByText(/asks for a file/)).toBeNull()
    // Then the stream names Beta, and Beta's own dialog shows.
    act(() => handlers!.update({ tabId: 't2', tab: view('t2').tab }))
    act(() => handlers!.update({ dialog: { type: 'alert', message: 'From Beta' } }))
    expect(screen.getByText('The page shows a dialog. Take control to answer it.')).toBeInTheDocument()
  })

  it('keeps the shown tab’s alert when the Show answer comes after the stream already showed it (real watch, mounted)', async () => {
    let handlers: ThreadViewHandlers | undefined
    const view = (id: string, key = `doc${id}`) => ({ open: true, control: 'bot', loading: false, tabs: TABS.map((t) => ({ ...t, url: 'http://127.0.0.1/form.html' })), tabOperations: ['show', 'new', 'close'], tabId: id, tab: { url: 'http://127.0.0.1/form.html', title: id === 't1' ? 'Alpha' : 'Beta', pageKey: key } })
    const answers: Array<(answer: BrowserTabAnswer) => void> = []
    const panels: BrowserSource = {
      browser: async () => browserStateOf(view('t1')),
      watchBrowser: (id, need, listener) => new ThreadBrowserWatch(id, need, listener, (_t, _w, h) => {
        handlers = h
        return { watch: async () => { h.answer(view('t1')) }, close: () => undefined } as never
      }),
      browserControl: async () => true,
      browserFocusChecks: async () => true,
      holdBrowser: async () => ({}),
      sendBrowser: async () => ({ acks: [], lastSeq: 0 }),
      answersClosePrompts: true,
      browserTabs: async () => true,
      tabBrowser: () => new Promise<BrowserTabAnswer>((resolve) => answers.push(resolve)),
    }
    mount(panels)
    await waitFor(() => expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeEnabled())
    fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Beta' }))
    // The stream reaches Beta and its page opens an alert before the Show's answer arrives.
    act(() => handlers!.update({ tabId: 't2', tab: view('t2').tab }))
    act(() => handlers!.update({ dialog: { type: 'alert', message: 'from beta' } }))
    expect(screen.getByText('The page shows a dialog. Take control to answer it.')).toBeInTheDocument()
    // The answer, made before, names Beta with a placeholder page and no dialog.
    await act(async () => answers[0]!({ state: browserStateOf(view('t2', 'placeholder')) }))
    expect(within(tabs()).getByRole('button', { name: 'Beta, shown' })).toBeInTheDocument()
    expect(screen.getByText('The page shows a dialog. Take control to answer it.')).toBeInTheDocument()
    // Cancelled on the page: it goes.
    act(() => handlers!.update({ dialog: null }))
    expect(screen.queryByText('The page shows a dialog. Take control to answer it.')).toBeNull()
  })

  describe('this phone’s access to the computer’s threads', () => {
    // As a view-only device is told the browser: the computer withholds its tab operations (`tabOperations: []`).
    const VIEWED: BrowserState = { ...PILOT, tabOperations: [] }
    const panelFor = (panels: BrowserSource) => <BrowserPanel panels={panels} threadId="th1" threadTitle="Thread" computerName="Studio" bar={bar} />

    it('offers no control, tab change or typing while the computer confirms this phone views only', async () => {
      const fake = source({ access: 'view' })
      mount(fake.panels)
      await waitFor(() => expect(fake.needs).toHaveLength(1))
      fake.emit(answered(VIEWED))
      expect(await screen.findByText(CONTROL_VIEW_ONLY_TEXT)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Take control|Take over|Hand back/ })).toBeNull()
      // The address shows an eye instead of the status dot.
      expect(document.querySelector('.m-browser__url-eye')).not.toBeNull()
      expect(within(grid()).queryAllByRole('button')).toHaveLength(0)
      expect(within(tabs()).queryByRole('button', { name: 'Open a new tab' })).toBeNull()
      fireEvent.click(within(tabs()).getByRole('button', { name: 'Close' }))
      expect(screen.queryByRole('button', { name: /Keyboard/ })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      expect(screen.queryByRole('menuitem', { name: /^(Back|Forward|Reload)$/ })).toBeNull()
      fireEvent.click(screen.getByRole('menuitem', { name: 'Restart view' }))
      // A tap on the page asks nothing of the computer and never suggests taking control: it says "View only".
      const frame = document.querySelector('.m-browser__frame')!
      fireEvent.pointerDown(frame, { pointerId: 1, clientX: 20, clientY: 20 })
      fireEvent.pointerUp(frame, { pointerId: 1, clientX: 20, clientY: 20 })
      expect(screen.queryByText('Take control to use the page')).toBeNull()
      // A tap on the address only says so.
      fireEvent.click(screen.getByRole('button', { name: 'Address: https://a.test/' }))
      expect(screen.getByText('View only').closest('.m-browser__toast')).toHaveAttribute('role', 'status')
      expect(screen.queryByRole('textbox', { name: 'Address' })).toBeNull()
      expect([fake.holds, fake.sent, fake.tabCalls]).toEqual([[], [], []])
    })

    it('lets an older computer (access unknown) offer control as before, and says “update” only where the rows are missing', async () => {
      const unknown = source({ access: 'unknown' })
      mount(unknown.panels)
      await waitFor(() => expect(unknown.needs).toHaveLength(1))
      unknown.emit(answered(PILOT))
      expect(await screen.findByRole('button', { name: 'Take control' })).toBeInTheDocument()
      cleanup()
      const old = source({ control: false })
      mount(old.panels)
      await waitFor(() => expect(old.needs).toHaveLength(1))
      old.emit(answered(PILOT))
      expect(await screen.findByText('Update Mousse on Studio to use the page from the phone.')).toBeInTheDocument()
    })

    it('follows full → view only → full through new sessions: viewing comes back by itself, control only when asked', async () => {
      const full = source({ access: 'use' })
      const view = render(panelFor(full.panels))
      await waitFor(() => expect(full.needs).toHaveLength(1))
      full.emit(answered(PILOT))
      fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      // The computer lowers this phone to view only: it ends the old connection, and the old watch is refused.
      full.emit({ ...full.current(), live: false, connected: undefined, lost: 1, unsupported: 'This computer lets this phone view threads only.' })
      // The app's connection layer opens a new session under the new access: its panels watch anew, passively.
      const viewOnly = source({ access: 'view' })
      view.rerender(panelFor(viewOnly.panels))
      await waitFor(() => expect(viewOnly.needs).toHaveLength(1))
      viewOnly.emit(answered(VIEWED))
      expect(await screen.findByText(CONTROL_VIEW_ONLY_TEXT)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Take control|Hand back/ })).toBeNull()
      expect(document.querySelector('.m-browser__frame')).not.toBeNull()
      expect(viewOnly.needs[0]!.page).toBeUndefined()
      expect([viewOnly.holds, viewOnly.sent]).toEqual([[], []])
      // Full again on a newer session: Take control is offered, never taken by itself.
      const again = source({ access: 'use' })
      view.rerender(panelFor(again.panels))
      await waitFor(() => expect(again.needs).toHaveLength(1))
      again.emit(answered(PILOT))
      expect(await screen.findByRole('button', { name: 'Take control' })).toBeInTheDocument()
      await act(async () => { await new Promise((done) => setTimeout(done, 30)) })
      expect(again.holds).toEqual([])
      expect(within(tabs()).getByRole('button', { name: 'Show Beta' })).toBeEnabled()
    })
  })

  describe('a new session (another source) after this phone held or watched the page', () => {
    const VIEWED: BrowserState = { ...PILOT, tabOperations: [] }
    const panelFor = (panels: BrowserSource) => <BrowserPanel panels={panels} threadId="th1" threadTitle="Thread" computerName="Studio" bar={bar} />
    const controls = () => screen.queryAllByRole('button', { name: /Take control|Take over|Reload|Back|Forward|Hand back|Resume agent/ }).map((e) => e.getAttribute('aria-label') || e.textContent)
    /** A source whose watches all name one view, and whose holds are answered when the test says. */
    function sessionOf(access: Promise<'use' | 'view' | 'unknown'>, viewName: string) {
      const made = source()
      made.panels.browserAccess = () => access
      const watch = made.panels.watchBrowser
      const viewIds: string[] = []
      made.panels.watchBrowser = (...args) => ({ ...watch(...args), viewId: viewName })
      const hold = made.panels.holdBrowser
      made.panels.holdBrowser = (id, viewId, request) => { viewIds.push(viewId); return hold(id, viewId, request) }
      return { ...made, viewIds }
    }

    for (const mode of ['held', 'watching', 'held, then lost'] as const) {
      it(`watches passively while the new session’s access is pending, and after it says view only (${mode})`, async () => {
        const a = sessionOf(Promise.resolve('use'), 'old-view')
        const view = render(panelFor(a.panels))
        await waitFor(() => expect(a.needs).toHaveLength(1))
        a.emit(answered(PILOT))
        const take = await screen.findByRole('button', { name: 'Take control' })
        if (mode !== 'watching') { fireEvent.click(take); await screen.findByRole('button', { name: 'Hand back to the agent' }) }
        if (mode === 'held, then lost') a.emit({ ...a.current(), live: false, lost: 1, connected: undefined })
        const access = deferred<'use' | 'view' | 'unknown'>()
        const b = sessionOf(access.promise, 'new-view')
        view.rerender(panelFor(b.panels))
        await waitFor(() => expect(b.needs.length).toBeGreaterThan(0))
        b.emit(answered(VIEWED))
        await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
        expect(controls()).toEqual([])
        expect(b.holds).toEqual([])
        expect(b.needs.every((need) => need.page === undefined)).toBe(true)
        await act(async () => access.resolve('view'))
        await screen.findByText(CONTROL_VIEW_ONLY_TEXT)
        expect(controls()).toEqual([])
        expect([b.holds, b.sent, b.tabCalls]).toEqual([[], [], []])
        // What the old session held goes back through the old session only.
        if (mode === 'held') expect(a.holds.at(-1)).toMatchObject({ op: 'release' })
      })
    }

    it('starts passive on a new session with the same access (full to full, no lost), and gives a late old hold back through the old source', async () => {
      const a = sessionOf(Promise.resolve('use'), 'old-view')
      const takeAnswer = deferred<{ hold?: BrowserHold }>()
      a.panels.holdBrowser = async (_id, _view, request) => { a.holds.push(request); return request.op === 'take' ? takeAnswer.promise : {} }
      const view = render(panelFor(a.panels))
      await waitFor(() => expect(a.needs).toHaveLength(1))
      a.emit(answered(PILOT))
      fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
      const b = sessionOf(Promise.resolve('use'), 'new-view')
      view.rerender(panelFor(b.panels))
      await waitFor(() => expect(b.needs.length).toBeGreaterThan(0))
      b.emit(answered(PILOT))
      expect(await screen.findByRole('button', { name: 'Take control' })).toBeInTheDocument()
      // The old take answers now: given back through the old source, never taken on the new one.
      await act(async () => takeAnswer.resolve({ hold: { id: 'h-old', lastSeq: 0 } }))
      await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
      expect(a.holds.at(-1)).toEqual({ op: 'release', holdId: 'h-old' })
      expect([b.holds, b.viewIds, b.sent]).toEqual([[], [], []])
      expect(screen.queryByRole('button', { name: 'Hand back to the agent' })).toBeNull()
      expect(b.needs.every((need) => need.page === undefined)).toBe(true)
    })

    it('never lets a late access answer of the old session give control on the new one', async () => {
      const oldAccess = deferred<'use' | 'view' | 'unknown'>()
      const a = sessionOf(oldAccess.promise, 'old-view')
      const b = sessionOf(Promise.resolve('view'), 'new-view')
      const view = render(panelFor(a.panels))
      await waitFor(() => expect(a.needs).toHaveLength(1))
      a.emit(answered(PILOT))
      view.rerender(panelFor(b.panels))
      await waitFor(() => expect(b.needs).toHaveLength(1))
      b.emit(answered(VIEWED))
      await screen.findByText(CONTROL_VIEW_ONLY_TEXT)
      await act(async () => oldAccess.resolve('use'))
      expect(controls()).toEqual([])
      expect(b.holds).toEqual([])
    })

    it('keeps taking control anew on a new watch of the same session (Refresh), as before', async () => {
      const a = source({ access: 'use' })
      mount(a.panels)
      await waitFor(() => expect(a.needs).toHaveLength(1))
      a.emit(answered(PILOT))
      fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      fireEvent.click(menuItem('Restart view'))
      await waitFor(() => expect(a.needs).toHaveLength(2))
      await waitFor(() => expect(a.holds.filter((h) => h.op === 'take')).toHaveLength(2))
    })

    it('says a refusal once and asks nothing more when the computer refuses a take it seemed to allow', async () => {
      const a = source({ access: 'use' })
      a.panels.holdBrowser = async (_id, _view, request) => { a.holds.push(request); throw new NetError('forbidden', 'forbidden', { reason: 'capability' }) }
      mount(a.panels)
      await waitFor(() => expect(a.needs).toHaveLength(1))
      a.emit(answered(PILOT))
      fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
      expect(await screen.findByText(CONTROL_VIEW_ONLY_TEXT)).toBeInTheDocument()
      await act(async () => { await new Promise((done) => setTimeout(done, 50)) })
      expect(a.holds).toHaveLength(1)
    })

    it('never tells a view-only phone to take control to answer a page’s dialog', async () => {
      const b = source({ access: 'view' })
      mount(b.panels)
      await waitFor(() => expect(b.needs).toHaveLength(1))
      b.emit(answered({ ...VIEWED, dialog: { type: 'alert', message: 'Check' } }))
      await screen.findByText(CONTROL_VIEW_ONLY_TEXT)
      expect(screen.queryByText(/Take control to answer/)).toBeNull()
      expect(screen.getByText('The page shows a dialog. It’s answered in Mousse on the computer.')).toBeInTheDocument()
    })
  })

  it('shows the browser closed after its last tab closes, through a late picture, ends control, and opens again passively (real watch, mounted)', async () => {
    let handlers: ThreadViewHandlers | undefined
    const ops = ['show', 'new', 'close']
    const A = { id: 'tA', url: 'http://127.0.0.1/a', title: 'Alpha' }
    const B = { id: 'tB', url: 'http://127.0.0.1/b', title: 'Beta' }
    const view = { open: true, control: 'bot', loading: false, tabOperations: ops, tabs: [A], tabId: 'tA', tab: { url: A.url, title: 'Alpha', pageKey: 'kA' } }
    const holds: HoldRequest[] = []
    const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: key, viewport: { width: 400, height: 300 } })
    const panels: BrowserSource = {
      browser: async () => browserStateOf(view),
      watchBrowser: (id, need, listener) => new ThreadBrowserWatch(id, need, listener, (_t, _w, h) => {
        handlers = h
        return { watch: async () => { h.answer(view) }, close: () => undefined } as never
      }),
      browserControl: async () => true,
      browserFocusChecks: async () => true,
      holdBrowser: async (_id, _view, request) => { holds.push(request); return request.op === 'take' ? { hold: { id: 'h1', lastSeq: 0 } } : {} },
      sendBrowser: async () => ({ acks: [], lastSeq: 0 }),
      answersClosePrompts: true,
      browserAccess: async () => 'use',
      browserTabs: async () => true,
      tabBrowser: () => new Promise<BrowserTabAnswer>(() => undefined),
    }
    mount(panels)
    await waitFor(() => expect(handlers).toBeDefined())
    act(() => handlers!.update({}, pic('kA', 1)))
    fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
    await screen.findByRole('button', { name: 'Hand back to the agent' })
    // The last tab closes elsewhere; then a picture of it, sent before, arrives late.
    act(() => handlers!.update({ tabs: [], control: 'bot', holder: 'bot', tabOperations: ops }))
    act(() => handlers!.update({ tabId: 'tA' }, pic('kA', 2)))
    expect(await screen.findByText(/browser is closed/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open tab' })).toBeInTheDocument()
    expect(document.querySelector('.m-browser__frame')).toBeNull()
    await waitFor(() => expect(holds.at(-1)).toEqual({ op: 'release', holdId: 'h1' }))
    // Opened again elsewhere, as the host sends it: the page shows, watched only.
    act(() => handlers!.update({ tabs: [B], tabOperations: ops }))
    act(() => handlers!.update({ tabId: 'tB', tab: { url: B.url, title: 'Beta', pageKey: 'kB' } }))
    act(() => handlers!.update({}, pic('kB', 3)))
    expect(await screen.findByRole('button', { name: 'Take control' })).toBeInTheDocument()
    expect(document.querySelector('.m-browser__frame')).not.toBeNull()
    expect(holds.filter((h) => h.op === 'take')).toHaveLength(1)
  })

  it('keeps control of a New’s tab when a watch asked before it answers empty, and lets a newer closed answer end it (real watch, mounted)', async () => {
    const ops = ['show', 'new', 'close']
    const closedView = { open: false, control: 'bot', tabs: [], tabOperations: ops }
    const T1 = { id: 't1', url: 'http://127.0.0.1/a', title: 'Alpha' }
    const opened = { open: true, control: 'owner', holder: 'this-view', tabOperations: ops, tabs: [T1], tabId: 't1', tab: { url: T1.url, title: 'Alpha', pageKey: 'k1' } }
    const answers: Array<() => void> = []
    let handlers: ThreadViewHandlers | undefined
    let watch: ThreadBrowserWatch | undefined
    const holds: HoldRequest[] = []
    const replies: Array<(answer: BrowserTabAnswer) => void> = []
    const panels: BrowserSource = {
      browser: async () => browserStateOf(closedView),
      watchBrowser: (id, need, listener) => (watch = new ThreadBrowserWatch(id, need, listener, (_t, _w, h) => {
        handlers = h
        return { watch: () => new Promise<void>((done) => answers.push(() => { h.answer(closedView); done() })), close: () => undefined } as never
      })),
      browserControl: async () => true,
      browserFocusChecks: async () => true,
      holdBrowser: async (_id, _view, request) => { holds.push(request); return {} },
      sendBrowser: async () => ({ acks: [], lastSeq: 0 }),
      answersClosePrompts: true,
      browserAccess: async () => 'use',
      browserTabs: async () => true,
      tabBrowser: () => new Promise<BrowserTabAnswer>((resolve) => replies.push(resolve)),
    }
    mount(panels)
    await waitFor(() => expect(answers).toHaveLength(1))
    await act(async () => { answers.shift()!() })
    fireEvent.click(await screen.findByRole('button', { name: 'Open tab' }))
    // A renewal goes before the New answers; its (empty) answer comes after.
    act(() => watch!.resize({ width: 500, fps: 5 }))
    await act(async () => replies[0]!({ state: browserStateOf(opened), hold: { id: 'h-new', lastSeq: 0 } }))
    await screen.findByRole('button', { name: 'Hand back to the agent' })
    await act(async () => { answers.shift()!(); await Promise.resolve() })
    expect(screen.getByRole('button', { name: 'Hand back to the agent' })).toBeInTheDocument()
    expect(holds).toEqual([])
    act(() => handlers!.update({ tabId: 't1' }, { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 400, height: 300, at: 1, id: 1, pageKey: 'k1', viewport: { width: 400, height: 300 } }))
    // A renewal asked now answers closed: that is the computer's word; control ends and the hold goes back.
    act(() => watch!.resize({ width: 520, fps: 5 }))
    await act(async () => { answers.shift()!(); await Promise.resolve() })
    expect(await screen.findByText(/browser is closed/)).toBeInTheDocument()
    await waitFor(() => expect(holds).toEqual([{ op: 'release', holdId: 'h-new' }]))
  })

  describe('Resume of the agent’s ask', () => {
    const ASKS = [{ tabId: 't1', requestId: 'r1', reason: 'Sign in' }, { tabId: 't2', requestId: 'r2', reason: 'Sign in' }]
    const ASKING: BrowserState = { ...PILOT, asks: 'Sign in', hostAsks: ASKS, ask: { tabId: 't1', requestId: 'r1' } }
    /** A pilot source that takes Resume (`route`), recording each Resume and answering it by hand. */
    function resumable(route = true, access: 'use' | 'view' = 'use') {
      const fake = source({ access })
      const resumes: Array<{ viewId: string; holdId: string; requestId: string }> = []
      const results: Array<{ resolve(state: BrowserState): void; reject(error: unknown): void }> = []
      fake.panels.browserResume = async () => route
      fake.panels.resumeBrowser = (_id, viewId, holdId, requestId) => {
        resumes.push({ viewId, holdId, requestId })
        return new Promise((resolve, reject) => results.push({ resolve: (state) => resolve({ state }), reject }))
      }
      return { ...fake, resumes, results }
    }
    async function holding(fake: ReturnType<typeof resumable>, state: BrowserState = ASKING) {
      mount(fake.panels)
      await waitFor(() => expect(fake.needs).toHaveLength(1))
      fake.emit(answered(state))
      fireEvent.click((await screen.findAllByRole('button', { name: 'Take control' }))[0]!)
      await screen.findByRole('button', { name: 'You have control' })
    }
    // Handing back answers the agent's ask: the switch's bot side is Resume while it asks on this page.
    const resumeButton = () => screen.queryByRole('button', { name: 'Resume agent' })

    it('offers Resume for the held page’s live ask, marks the other waiting page, and resumes that ask with this hold before giving it back', async () => {
      const fake = resumable()
      await holding(fake)
      expect(within(tabs()).getByRole('button', { name: 'Show Beta, the agent needs you' })).toBeInTheDocument()
      expect(within(tabs()).getByRole('button', { name: 'Alpha, shown, the agent needs you' })).toBeInTheDocument()
      fireEvent.click(resumeButton()!)
      await waitFor(() => expect(fake.resumes).toEqual([{ viewId: 'view-1', holdId: 'h-take', requestId: 'r1' }]))
      expect(fake.holds.filter((h) => h.op === 'release')).toEqual([])
      expect(resumeButton()).toBeDisabled()
      await act(async () => fake.results[0]!.resolve({ ...ASKING, hostAsks: [ASKS[1]], ask: undefined, asks: undefined }))
      await waitFor(() => expect(fake.holds.at(-1)).toEqual({ op: 'release', holdId: 'h-take' }))
      expect(screen.getAllByRole('button', { name: 'Take control' }).length).toBeGreaterThan(0)
      expect(resumeButton()).toBeNull()
      // Only that ask went: the other page still waits.
      expect(within(tabs()).getByRole('button', { name: 'Show Beta, the agent needs you' })).toBeInTheDocument()
    })

    it('hands back without resuming once the ask went, and offers no Resume without a live ask for this page, the route, control or use', async () => {
      const fake = resumable()
      await holding(fake)
      // The ask went: the bot side hands back, and resumes nothing.
      act(() => { fake.emit({ ...fake.current(), state: { ...fake.current().state!, ask: undefined, asks: undefined, hostAsks: [ASKS[1]] } }) })
      fireEvent.click(screen.getByRole('button', { name: 'Hand back to the agent' }))
      await waitFor(() => expect(fake.holds.at(-1)).toMatchObject({ op: 'release' }))
      expect(fake.resumes).toEqual([])
      expect(resumeButton()).toBeNull()
      cleanup()
      // The ask goes (a delta), or names another page, or is not among the open ones: no Resume.
      for (const state of [{ ...ASKING, ask: undefined }, { ...ASKING, ask: { tabId: 't2', requestId: 'r2' } }, { ...ASKING, hostAsks: [ASKS[1]] }]) {
        const other = resumable()
        await holding(other, state)
        expect(resumeButton()).toBeNull()
        cleanup()
      }
      const noRoute = resumable(false)
      await holding(noRoute)
      expect(resumeButton()).toBeNull()
      cleanup()
      const viewOnly = resumable(true, 'view')
      mount(viewOnly.panels)
      await waitFor(() => expect(viewOnly.needs).toHaveLength(1))
      viewOnly.emit(answered({ ...ASKING, tabOperations: [] }))
      await screen.findByText(CONTROL_VIEW_ONLY_TEXT)
      expect(resumeButton()).toBeNull()
      // Not held yet: none either.
      cleanup()
      const watching = resumable()
      mount(watching.panels)
      await waitFor(() => expect(watching.needs).toHaveLength(1))
      watching.emit(answered(ASKING))
      await screen.findAllByRole('button', { name: 'Take control' })
      expect(resumeButton()).toBeNull()
    })

    it('hides Resume as soon as the stream says the ask went, and keeps control on a refusal without sending again', async () => {
      const fake = resumable()
      await holding(fake)
      act(() => { fake.emit({ ...fake.current(), state: { ...fake.current().state!, ask: undefined, asks: undefined, hostAsks: [ASKS[1]] } }) })
      expect(resumeButton()).toBeNull()
      act(() => { fake.emit({ ...fake.current(), state: ASKING }) })
      fireEvent.click(resumeButton()!)
      await waitFor(() => expect(fake.results).toHaveLength(1))
      await act(async () => fake.results[0]!.reject(new NetError('stale_ask')))
      expect(await screen.findByText('The agent no longer asks on this page.')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'You have control' })).toHaveAttribute('aria-pressed', 'true')
      expect(fake.resumes).toHaveLength(1)
      expect(fake.holds.filter((h) => h.op === 'release')).toEqual([])
    })

    it('keeps an older computer’s Resume agent on Hand back, which resumes there as before', async () => {
      const fake = source({ access: 'use' })
      mount(fake.panels)
      await waitFor(() => expect(fake.needs).toHaveLength(1))
      const { tabOperations: _ops, ...older } = PILOT
      fake.emit(answered({ ...older, asks: 'Sign in' }))
      fireEvent.click((await screen.findAllByRole('button', { name: 'Take control' }))[0]!)
      fireEvent.click(await screen.findByRole('button', { name: 'Resume agent' }))
      await waitFor(() => expect(fake.holds.at(-1)).toMatchObject({ op: 'release' }))
    })
  })

  describe('an ask told before the stream names its tab (real watch, mounted)', () => {
    const ops = ['show', 'new', 'close']
    const T1 = { id: 'tab_1', url: 'https://example.test/tab_1', title: 'Page one' }
    const T2 = { id: 'tab_2', url: 'https://example.test/tab_2', title: 'Page two' }
    const ASK2 = { requestId: 'ask_2', tabId: 'tab_2', reason: 'Check the form' }
    const base = { open: true, control: 'owner', holder: 'this-view', tabOperations: ops, tabs: [T1, T2], tabId: 'tab_1', tab: { url: T1.url, title: T1.title, pageKey: 'k1' }, hostAsks: [ASK2] }
    const told = { hostAsks: [ASK2], ask: { tabId: 'tab_2', requestId: 'ask_2' }, asks: 'Check the form' }
    const named = { tabId: 'tab_2', tab: { url: T2.url, title: T2.title, pageKey: 'k2' } }
    const pic = (key: string, n: number) => ({ bytes: new Uint8Array([n]), type: 'image/jpeg', width: 400, height: 300, at: n, id: n, pageKey: key, viewport: { width: 400, height: 300 } })
    function mounted() {
      let handlers: ThreadViewHandlers | undefined
      const replies: Array<(answer: BrowserTabAnswer) => void> = []
      const panels: BrowserSource = {
        browser: async () => browserStateOf(base),
        watchBrowser: (id, need, listener) => new ThreadBrowserWatch(id, need, listener, (_t, _w, h) => {
          handlers = h
          return { watch: async () => { h.answer(base) }, close: () => undefined } as never
        }),
        browserControl: async () => true,
        browserFocusChecks: async () => true,
        holdBrowser: async (_id, _view, request) => (request.op === 'take' ? { hold: { id: 'h1', lastSeq: 0 } } : {}),
        sendBrowser: async () => ({ acks: [], lastSeq: 0 }),
        answersClosePrompts: true,
        browserAccess: async () => 'use',
        browserTabs: async () => true,
        tabBrowser: () => new Promise<BrowserTabAnswer>((resolve) => replies.push(resolve)),
        browserResume: async () => true,
        resumeBrowser: async () => ({ state: browserStateOf(base) }),
      }
      mount(panels)
      return { update: (e: Record<string, unknown>, p?: ReturnType<typeof pic>) => act(() => handlers!.update(e, p)), ready: () => waitFor(() => expect(handlers).toBeDefined()), replies }
    }
    const resumeButton = () => screen.queryByRole('button', { name: 'Resume agent' })
    const askLine = () => screen.queryByText(/The agent needs a person/)

    it('says an ask of another page only on that page’s tab, not as the shown page’s, and counts it there', async () => {
      const s = mounted()
      await s.ready()
      s.update({}, pic('k1', 1))
      fireEvent.click((await screen.findAllByRole('button', { name: 'Take control' }))[0]!)
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      s.update(told)
      expect(askLine()).toBeNull()
      expect(resumeButton()).toBeNull()
      expect(within(tabs()).getByRole('button', { name: 'Show Page two, the agent needs you' })).toBeInTheDocument()
    })

    it('shows the ask and Resume on the page this phone showed when the ask comes before the stream names it', async () => {
      const s = mounted()
      await s.ready()
      s.update({}, pic('k1', 1))
      fireEvent.click((await screen.findAllByRole('button', { name: 'Take control' }))[0]!)
      await screen.findByRole('button', { name: 'Hand back to the agent' })
      fireEvent.click(within(tabs()).getByRole('button', { name: 'Show Page two, the agent needs you' }))
      await act(async () => s.replies[0]!({ state: browserStateOf({ ...base, ...named }) }))
      s.update(told)
      s.update(named, pic('k2', 2))
      expect(await screen.findByText('The agent needs a person: Check the form')).toBeInTheDocument()
      expect(resumeButton()).not.toBeNull()
      // The last close clears it.
      s.update({ tabs: [], tabOperations: ops })
      expect(askLine()).toBeNull()
      expect(resumeButton()).toBeNull()
    })
  })
})
