import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Capacitor } from '@capacitor/core'
import { NetError } from '../../src/net/errors'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { LiveBrowser } from '../../src/connection/threadPanels'
import { FakeThreadPanels } from '../../src/ui/dev/fakePanels'
import { FakeTerminals } from '../../src/ui/dev/fakeTerminals'
import { BROWSER_POLL_MS, PICTURE_WAIT_MS } from '../../src/ui/screens/ThreadPanelViews'
import { PAGE_RESIZE_MS } from '../../src/ui/browser/BrowserView'
import { closeTopLayer, openLayerCount } from '../../src/ui/state/backLayers'
import { Markdown } from '../../src/ui/timeline/Markdown'
import { browserMenuItem, installMatchMedia, renderApp } from './helpers'
import { sendModeWhileReplying, setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'

beforeEach(() => {
  installMatchMedia()
})
afterEach(() => {
  vi.restoreAllMocks()
  setSendModeWhileReplying('queue')
})

const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }]
const pageAt = (panel: string) => [...THREAD, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign', panel: panel as 'choose' }]
const heading = () => document.querySelector('.thread-page-layer h1')?.textContent

/** A canvas that draws (jsdom has none): `fails` makes every draw throw. */
function drawsOnCanvas(draw: { fails: boolean } = { fails: false }) {
  const context = { setTransform: () => undefined, clearRect: () => undefined, drawImage: () => { if (draw.fails) throw new Error('No draw') }, imageSmoothingQuality: 'low' }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never)
  return draw
}

let clock = 0
function touch(type: string, target: Element, x: number, y: number, lifted = false, after = 16) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  clock += after
  Object.defineProperty(event, 'timeStamp', { value: clock })
  const point = { clientX: x, clientY: y, identifier: 0, target }
  Object.defineProperty(event, 'touches', { value: lifted ? [] : [point] })
  Object.defineProperty(event, 'changedTouches', { value: [point] })
  target.dispatchEvent(event)
}
function swipeRight(target: Element) {
  touch('touchstart', target, 80, 300)
  for (let step = 1; step <= 6; step += 1) touch('touchmove', target, 80 + (620 * step) / 6, 300 + step)
  touch('touchend', target, 700, 306, true)
}
const message = () => screen.findByText(/Now add the split view for tablets/)
/** Closes the page with its Back (from a panel, through the list of panels), and lets its slide out end. */
function closePage() {
  const toPanels = screen.queryByRole('button', { name: 'Back to panels' })
  if (toPanels) fireEvent.click(toPanels)
  fireEvent.click(screen.getByRole('button', { name: 'Back to thread' }))
  const layer = document.querySelector('.thread-page-layer')
  if (layer) fireEvent.animationEnd(layer)
}

describe('a thread’s page', () => {
  it('shows the app’s Queue or Steer choice under the panels, and a change there reaches the composer and Settings', async () => {
    setSendModeWhileReplying('steer')
    // A thread whose reply is running, so its composer says where a message goes.
    const live = { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-showcase-live' }
    renderApp({ signedIn: true, routes: [{ name: 'home' }, live, { ...live, panel: 'choose' }] })
    const list = await screen.findByRole('list', { name: 'Panels' })
    const choice = screen.getByRole('tablist', { name: 'While the agent replies' })
    // Under the list of panels, not one of its rows.
    expect(list).not.toContainElement(choice)
    expect(within(choice).getByRole('tab', { name: 'Steer' })).toHaveAttribute('aria-selected', 'true')
    const box = screen.getByLabelText('Message')
    await waitFor(() => expect(box).toHaveAttribute('placeholder', 'Steer the reply'))

    // The composer under the page follows a change at once.
    fireEvent.click(within(choice).getByRole('tab', { name: 'Queue' }))
    expect(within(choice).getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true')
    expect(box).toHaveAttribute('placeholder', 'Queue a message')
    expect(sendModeWhileReplying()).toBe('queue')
    fireEvent.click(within(choice).getByRole('tab', { name: 'Steer' }))
    expect(box).toHaveAttribute('placeholder', 'Steer the reply')

    // Settings › Messages shows the choice made here.
    cleanup()
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    const settings = within(screen.getByRole('region', { name: 'Messages' })).getByRole('tablist', { name: 'While the agent replies, send messages to' })
    expect(within(settings).getByRole('tab', { name: 'Steer' })).toHaveAttribute('aria-selected', 'true')
  })

  it('opens on a swipe right on the list of panels, and Back returns to the thread', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    swipeRight(await message())
    const list = await screen.findByRole('list', { name: 'Panels' })
    expect(heading()).toBe('Panels')
    await waitFor(() => expect(within(list).getAllByRole('button').map((row) => row.textContent)).toEqual(['Browser', 'Terminal', 'Files', 'Changes', 'Pull request', 'Side chats', 'Actions']))
    // Arrow keys move between the rows.
    within(list).getByRole('button', { name: 'Browser' }).focus()
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(within(list).getByRole('button', { name: 'Terminal' })).toHaveFocus()
    fireEvent.keyDown(list, { key: 'ArrowUp' })
    fireEvent.keyDown(list, { key: 'ArrowUp' })
    expect(within(list).getByRole('button', { name: 'Actions' })).toHaveFocus()
    // The thread under the page is out of reach meanwhile.
    expect(screen.getByLabelText('Message').closest('[inert]')).not.toBeNull()
    closePage()
    expect(document.querySelector('.thread-page-layer')).toBeNull()
    expect(screen.getByLabelText('Message').closest('[inert]')).toBeNull()
  })

  it('slides away again when what is under the finger is redrawn during a short swipe', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    const words = await message()
    touch('touchstart', words, 80, 300)
    for (let x = 90; x <= 140; x += 10) act(() => touch('touchmove', words, x, 300))
    expect(document.querySelector('.thread-page-layer')).not.toBeNull()
    words.replaceWith(words.cloneNode(true))
    act(() => touch('touchmove', words, 120, 300))
    act(() => touch('touchend', words, 120, 300, true))
    await waitFor(() => expect(document.querySelector('.thread-page-layer')).toBeNull())
  })

  it('shows one panel at a time, switches through the list, and opens on the list again after a panel was used', async () => {
    const stops: Array<ReturnType<typeof vi.fn>> = []
    const attach = FakeTerminals.prototype.attach
    vi.spyOn(FakeTerminals.prototype, 'attach').mockImplementation(function (this: FakeTerminals, ...args) {
      const attachment = attach.apply(this, args)
      const stop = vi.fn(attachment.stop)
      stops.push(stop)
      return { ...attachment, stop }
    })
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal' }))
    expect(await screen.findByRole('button', { name: 'Open terminals: Terminal 1' })).toBeInTheDocument()

    await waitFor(() => expect(stops.length).toBeGreaterThan(0))
    // Switching unmounts the terminal, which lets go of it.
    fireEvent.click(screen.getByRole('button', { name: 'Switch panel' }))
    fireEvent.click(within(await screen.findByRole('list', { name: 'Panels' })).getByRole('button', { name: 'Changes' }))
    expect(await screen.findByRole('list', { name: 'Changed files' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open terminals: Terminal 1' })).not.toBeInTheDocument()
    for (const stop of stops) expect(stop).toHaveBeenCalled()

    // Swiping again opens the list of panels, not Changes, the panel last used.
    closePage()
    swipeRight(await message())
    expect(await screen.findByRole('list', { name: 'Panels' })).toBeInTheDocument()
    expect(heading()).toBe('Panels')
    expect(screen.queryByRole('list', { name: 'Changed files' })).not.toBeInTheDocument()
  })

  it('goes back from a panel to the list of panels, and from the list to the thread', async () => {
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal' }))
    expect(await screen.findByRole('button', { name: 'Open terminals: Terminal 1' })).toBeInTheDocument()
    // A panel's Back goes to the list, not to the thread.
    expect(screen.queryByRole('button', { name: 'Back to thread' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to panels' }))
    expect(await screen.findByRole('list', { name: 'Panels' })).toBeInTheDocument()
    expect(heading()).toBe('Panels')
    fireEvent.click(screen.getByRole('button', { name: 'Back to thread' }))
    const layer = document.querySelector('.thread-page-layer')
    if (layer) fireEvent.animationEnd(layer)
    expect(document.querySelector('.thread-page-layer')).toBeNull()

    // A swipe opens the list of panels, not Terminal, the panel last used.
    swipeRight(await message())
    expect(await screen.findByRole('list', { name: 'Panels' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open terminals: Terminal 1' })).not.toBeInTheDocument()
  })

  it('lists the thread’s changes and shows a file’s diff, a step back at a time', async () => {
    renderApp({ signedIn: true, routes: pageAt('changes') })
    const files = await screen.findByRole('list', { name: 'Changed files' })
    expect(screen.getByText(/2 files/)).toBeInTheDocument()
    fireEvent.click(within(files).getByRole('button', { name: /app\.css/ }))
    const diff = await screen.findByRole('region', { name: 'Changes in app.css' })
    expect(heading()).toBe('app.css')
    expect(diff.querySelector('[data-kind="del"] .m-diff__text')?.textContent).toBe('  z-index: 10;')
    expect(diff.querySelector('[data-kind="add"] .m-diff__text')?.textContent).toBe('  z-index: 20;')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('list', { name: 'Changed files' })).toBeInTheDocument()
    // Uncommitted changes are a tab away.
    fireEvent.click(screen.getByRole('tab', { name: 'Uncommitted' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Changed files' })).getAllByRole('button')).toHaveLength(1))
  })

  it('shows the thread’s pull request with its checks and comments', async () => {
    renderApp({ signedIn: true, routes: pageAt('pullRequest') })
    expect(await screen.findByRole('heading', { level: 2, name: /Thread panels on the phone/ })).toBeInTheDocument()
    expect(screen.getByText('Open')).toBeInTheDocument()
    expect(screen.getByText('mousse/thread-panels → main')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Checks' })).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('Could this list be 48px rows?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open in browser' })).toBeInTheDocument()
  })

  it('opens a pull request a link in the thread names in the Pull request panel, and Back returns to the thread', async () => {
    const browser = vi.spyOn(window, 'open').mockReturnValue(null)
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' }))
    expect(await screen.findByRole('heading', { level: 2, name: /Open pull request links in the Pull request panel/ })).toBeInTheDocument()
    expect(heading()).toBe('Pull request')
    expect(screen.getByText('mousse-agent/mousse')).toBeInTheDocument()
    expect(screen.getByText('Merged')).toBeInTheDocument()
    expect(screen.getByText('Works on a thread of another computer too.')).toBeInTheDocument()
    // Read by the thread's computer, not looked up as the thread's own branch's.
    expect((connection as FakeMousseConnection).sessions.get('node-studio')!.panels.calls).toEqual([{ method: 'viewPullRequest', threadId: 't-redesign' }])
    expect(browser).not.toHaveBeenCalled()
    closePage()
    expect(document.querySelector('.thread-page-layer')).toBeNull()
    expect(await message()).toBeInTheDocument()
    // The list's Pull request shows the thread's own again.
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Switch panel' }))
    fireEvent.click(within(await screen.findByRole('list', { name: 'Panels' })).getByRole('button', { name: 'Pull request' }))
    expect(await screen.findByRole('heading', { level: 2, name: /Thread panels on the phone/ })).toBeInTheDocument()
  })

  it('on the phone, opens a linked pull request the computer can’t show in its browser, and leaves the thread on screen', async () => {
    const browser = vi.spyOn(window, 'open').mockReturnValue(null)
    vi.spyOn(FakeThreadPanels.prototype, 'viewPullRequest').mockRejectedValueOnce(Object.assign(new Error('No message of that thread links this pull request.'), { code: 'pull_request_not_linked' }))
    renderApp({ signedIn: true, routes: THREAD })
    const link = await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' })
    // The app's own browser opens a link without a tap just before it.
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
    fireEvent.click(link)
    await waitFor(() => expect(browser).toHaveBeenCalledWith('https://github.com/mousse-agent/mousse/pull/2931', '_blank'))
    expect(browser).toHaveBeenCalledTimes(1)
    const layer = document.querySelector('.thread-page-layer')
    if (layer) fireEvent.animationEnd(layer)
    await waitFor(() => expect(document.querySelector('.thread-page-layer')).toBeNull())
    expect(screen.getByLabelText('Message').closest('[inert]')).toBeNull()
  })

  it('on the phone, keeps a linked pull request’s panel with why when its browser does not open', async () => {
    vi.spyOn(window, 'open').mockImplementation(() => { throw new Error('No browser') })
    vi.spyOn(FakeThreadPanels.prototype, 'viewPullRequest').mockRejectedValueOnce(new NetError('pull_request_not_linked', 'No message of that thread links this pull request.'))
    renderApp({ signedIn: true, routes: THREAD })
    const link = await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' })
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
    fireEvent.click(link)
    await waitFor(() => expect(window.open).toHaveBeenCalledTimes(1))
    // The handover failed: the panel stays, with why and a way to try the browser again.
    expect(await screen.findByRole('alert')).toHaveTextContent('No message of that thread links this pull request.')
    expect(heading()).toBe('Pull request')
    // Open in browser tries again, and the panel closes once the browser took it.
    vi.mocked(window.open).mockReturnValue(null)
    fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }))
    await waitFor(() => expect(window.open).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByLabelText('Message').closest('[inert]')).toBeNull())
  })

  it('on the phone, a browser that takes a linked pull request late closes no panel the person moved on to', async () => {
    vi.spyOn(FakeThreadPanels.prototype, 'viewPullRequest').mockRejectedValueOnce(new NetError('pull_request_not_linked', 'No message of that thread links this pull request.'))
    // While the browser opens, the person goes to the list of panels.
    vi.spyOn(window, 'open').mockImplementation(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch panel' }))
      return null
    })
    renderApp({ signedIn: true, routes: THREAD })
    const link = await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' })
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
    fireEvent.click(link)
    await waitFor(() => expect(window.open).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('list', { name: 'Panels' })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('list', { name: 'Panels' })).toBeInTheDocument()
    expect(heading()).toBe('Panels')
  })

  it('asks about the other panels only once their list shows, not when a link opens a pull request', async () => {
    const offer = vi.spyOn(FakeThreadPanels.prototype, 'offer')
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' }))
    expect(await screen.findByRole('heading', { level: 2, name: /Open pull request links in the Pull request panel/ })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(offer).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Switch panel' }))
    await screen.findByRole('list', { name: 'Panels' })
    await waitFor(() => expect(offer).toHaveBeenCalledTimes(3))
  })

  it('on the web, says why a linked pull request can’t show and opens it in the browser on a tap', async () => {
    const browser = vi.spyOn(window, 'open').mockReturnValue(null)
    vi.spyOn(FakeThreadPanels.prototype, 'viewPullRequest').mockRejectedValueOnce(new NetError('pull_request_not_linked', 'No message of that thread links this pull request.'))
    renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' }))
    // A tab opened long after the tap would meet the popup blocker: the panel stays, with why and a button.
    expect(await screen.findByRole('alert')).toHaveTextContent('No message of that thread links this pull request.')
    expect(heading()).toBe('Pull request')
    expect(browser).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }))
    // Opened at the tap itself, so no popup blocker stops it. A web page can't tell whether the tab opened, so the panel
    // stays with why.
    expect(browser).toHaveBeenCalledWith('https://github.com/mousse-agent/mousse/pull/2931', '_blank', 'noopener,noreferrer')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(heading()).toBe('Pull request')
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('on the phone, hands a linked pull request to the browser on its own once per opening, even after the connection comes back', async () => {
    vi.spyOn(window, 'open').mockImplementation(() => { throw new Error('No browser') })
    vi.spyOn(FakeThreadPanels.prototype, 'viewPullRequest').mockRejectedValue(new NetError('pull_request_not_linked', 'No message of that thread links this pull request.'))
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const link = await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' })
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
    fireEvent.click(link)
    await waitFor(() => expect(window.open).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('alert')).toHaveTextContent('No message of that thread links this pull request.')
    // Wait for a fresh panel read after automatic reconnect so the old alert cannot satisfy the test.
    vi.mocked(FakeThreadPanels.prototype.viewPullRequest).mockClear()
    act(() => ((connection as FakeMousseConnection).sessions.get('node-studio')! as unknown as { close(message?: string): void }).close('The relay closed the connection (code 1008).'))
    await waitFor(() => expect(FakeThreadPanels.prototype.viewPullRequest).toHaveBeenCalled(), { timeout: 3000 })
    expect(await screen.findByRole('alert')).toHaveTextContent('No message of that thread links this pull request.')
    expect(heading()).toBe('Pull request')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(window.open).toHaveBeenCalledTimes(1)
  })

  it('reads a linked pull request afresh when its link is tapped again while the last page slides out', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    const view = vi.spyOn(FakeThreadPanels.prototype, 'viewPullRequest')
    renderApp({ signedIn: true, routes: THREAD })
    const link = await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' })
    fireEvent.click(link)
    expect(await screen.findByRole('heading', { level: 2, name: /Open pull request links in the Pull request panel/ })).toBeInTheDocument()
    // Back to the list, Back to the thread, and the link again before the page's slide out ends: this opening's read
    // fails.
    fireEvent.click(screen.getByRole('button', { name: 'Back to panels' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to thread' }))
    view.mockRejectedValueOnce(new NetError('pull_request_not_linked', 'No message of that thread links this pull request.'))
    fireEvent.click(link)
    expect(await screen.findByRole('alert')).toHaveTextContent('No message of that thread links this pull request.')
    expect(screen.queryByRole('heading', { level: 2, name: /Open pull request links in the Pull request panel/ })).toBeNull()
    expect(view).toHaveBeenCalledTimes(2)
  })

  it('leaves the thread in reach when the connection drops while a linked pull request loads', async () => {
    vi.spyOn(FakeThreadPanels.prototype, 'viewPullRequest').mockReturnValue(new Promise(() => undefined))
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    fireEvent.click(await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' }))
    await screen.findByLabelText('Loading the pull request')
    act(() => ((connection as FakeMousseConnection).sessions.get('node-studio')! as unknown as { close(message?: string): void }).close('The relay closed the connection (code 1008).'))
    // The page gives way to the thread's connection notice.
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(document.querySelector('.thread-page-layer')).toBeNull()
    expect(retry.closest('[inert]')).toBeNull()
  })

  it('opens a pull request link in the browser while the computer is out of reach', async () => {
    const browser = vi.spyOn(window, 'open').mockReturnValue(null)
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    const link = await screen.findByRole('link', { name: 'https://github.com/mousse-agent/mousse/pull/2931' })
    vi.spyOn((connection as FakeMousseConnection).sessions.get('node-studio')!, 'state').mockReturnValue('connecting')
    fireEvent.click(link)
    expect(browser).toHaveBeenCalledWith('https://github.com/mousse-agent/mousse/pull/2931', '_blank', 'noopener,noreferrer')
    expect(document.querySelector('.thread-page-layer')).toBeNull()
  })

  it('leaves a pull request link outside a thread, as in a bot’s chat, to the browser', async () => {
    const browser = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<Markdown text="See https://github.com/o/r/pull/7." />)
    fireEvent.click(await screen.findByRole('link', { name: 'https://github.com/o/r/pull/7' }))
    expect(browser).toHaveBeenCalledWith('https://github.com/o/r/pull/7', '_blank', 'noopener,noreferrer')
  })

  it('says when the thread’s branch has no pull request', async () => {
    vi.spyOn(FakeThreadPanels.prototype, 'pullRequest').mockResolvedValueOnce({ state: 'none' })
    renderApp({ signedIn: true, routes: pageAt('pullRequest') })
    expect(await screen.findByText('This thread’s branch has no pull request.')).toBeInTheDocument()
  })

  describe('the Browser panel', () => {
    let urls = 0
    const revoked: string[] = []
    beforeEach(() => {
      revoked.length = 0
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:page-${urls++}`, revokeObjectURL: (url: string) => { revoked.push(url) } }))
    })
    const panelsOf = (connection: unknown) => (connection as FakeMousseConnection).sessions.get('node-studio')!.panels
    const setShown = (shown: boolean) => {
      Object.defineProperty(document, 'visibilityState', { value: shown ? 'visible' : 'hidden', configurable: true })
      fireEvent(document, new Event('visibilitychange'))
    }
    afterEach(() => setShown(true))

    it('shows the live picture of the page with its title, address and tabs', async () => {
      const { connection } = renderApp({ signedIn: true, routes: pageAt('browser') })
      expect(await screen.findByRole('button', { name: 'Address: http://localhost:5173/' })).toBeInTheDocument()
      // One bar: Back, the address as its host only, the tab count and ⋮. No title bar, page title or thread name.
      const pill = screen.getByRole('button', { name: 'Address: http://localhost:5173/' })
      expect(pill).toHaveTextContent('localhost:5173')
      expect(pill.closest('.m-browser__bar')).not.toBeNull()
      expect(document.querySelector('.m-browser-panel .m-topbar')).toBeNull()
      expect(screen.queryByRole('heading', { level: 1, name: 'Browser' })).toBeNull()
      expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
      expect(screen.getByRole('button', { name: 'Back to panels' }).closest('.m-browser__bar')).not.toBeNull()
      expect(screen.getByRole('img', { name: 'The page “Mousse” in the thread’s browser' })).toHaveAttribute('src', expect.stringMatching(/^blob:page-/))
      expect(screen.getByText('Live')).toBeInTheDocument()
      // This demo computer offers no control rows: no switch, and the address says why with an eye... once it is known.
      expect(screen.queryByRole('button', { name: 'Take control' })).toBeNull()
      expect(screen.queryByText('The agent uses it')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '2 tabs' }))
      expect(within(screen.getByRole('list', { name: 'Tabs' })).getAllByRole('listitem')).toHaveLength(2)
      expect(screen.queryByText(/shows in Mousse on the computer/)).not.toBeInTheDocument()
      const panels = panelsOf(connection)
      expect([...panels.watches].map((watch) => watch.need.fps)).toEqual([5])
      // Watched live, the state is not read on its own.
      expect(panels.calls.filter((call) => call.method === 'browser')).toEqual([])
    })

    it('asks the page at the phone’s width, and twice it with Desktop site', async () => {
      const { connection } = renderApp({ signedIn: true, routes: pageAt('browser') })
      await screen.findByRole('img', { name: /The page/ })
      const panels = panelsOf(connection)
      const page = () => [...panels.watches][0]!.need.page!
      const narrow = page().width
      expect(narrow).toBe(Math.max(320, window.innerWidth))
      fireEvent.click(browserMenuItem('Desktop site', 'menuitemcheckbox'))
      await waitFor(() => expect(page().width).toBe(Math.min(3840, narrow * 2)))
      expect(browserMenuItem('Desktop site', 'menuitemcheckbox')).toHaveAttribute('aria-checked', 'true')
      // The page is laid out wider, but the picture sent keeps to the relay's cap.
      expect([...panels.watches][0]!.need.width).toBeLessThanOrEqual(1080)
    })

    it('fills the box with the page, and full screen hides the top bar until Back or the button', async () => {
      renderApp({ signedIn: true, routes: pageAt('browser') })
      const picture = await screen.findByRole('img', { name: /The page/ })
      expect(picture.closest('.m-browser__frame')).toBeInTheDocument()
      const topBar = () => document.querySelector('.m-browser-panel .m-browser__bar')
      expect(topBar()).toBeInTheDocument()
      fireEvent.click(browserMenuItem('Full screen'))
      expect(topBar()).not.toBeInTheDocument()
      // The dock holds Leave full screen.
      expect(screen.getByRole('button', { name: 'Leave full screen' }).closest('.m-browser__dock')).not.toBeNull()
      expect(document.documentElement).toHaveAttribute('data-browser-fullscreen')
      expect(screen.getByRole('img', { name: /The page/ })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Leave full screen' }))
      expect(topBar()).toBeInTheDocument()
      expect(document.documentElement).not.toHaveAttribute('data-browser-fullscreen')
      // Back leaves full screen, not the panel.
      fireEvent.click(browserMenuItem('Full screen'))
      act(() => { expect(closeTopLayer()).toBe(true) })
      await waitFor(() => expect(topBar()).toBeInTheDocument())
      expect(screen.getByRole('button', { name: 'Address: http://localhost:5173/' })).toBeInTheDocument()
    })

    it('leaves full screen, and everything it holds, once the page can’t show: closed, in a window, or the panel gone', async () => {
      const listeners: Array<(live: LiveBrowser) => void> = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        listeners.push(listener)
        return { resize: () => undefined, stop: () => undefined }
      })
      const state = { open: true, control: 'bot' as const, tab: { url: 'https://example.com/', title: 'Example Domain' }, tabs: [], loading: false, windowed: false }
      const picture = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 640, height: 400, at: 1 }
      const marked = () => document.documentElement.hasAttribute('data-browser-fullscreen')
      const topBar = () => document.querySelector('.m-browser-panel .m-topbar, .m-browser-panel .m-browser__bar')
      const enter = () => {
        fireEvent.click(browserMenuItem('Full screen'))
        expect(marked()).toBe(true)
        expect(screen.getByRole('button', { name: 'Leave full screen' })).toBeVisible()
        expect(openLayerCount()).toBe(1)
      }
      renderApp({ signedIn: true, routes: pageAt('browser') })
      await waitFor(() => expect(listeners).toHaveLength(1))
      act(() => listeners[0]!({ state, picture, live: true }))
      // Moved into a window on the computer.
      enter()
      act(() => listeners[0]!({ state: { ...state, windowed: true }, picture, live: true }))
      expect(marked()).toBe(false)
      expect(openLayerCount()).toBe(0)
      expect(topBar()).toBeInTheDocument()
      // Back as a page: full screen stays off until asked again.
      act(() => listeners[0]!({ state, picture, live: true }))
      expect(screen.queryByRole('button', { name: 'Leave full screen' })).not.toBeInTheDocument()
      // The browser closed.
      enter()
      act(() => listeners[0]!({ state: { ...state, open: false }, live: true }))
      expect(marked()).toBe(false)
      expect(openLayerCount()).toBe(0)
      expect(topBar()).toBeInTheDocument()
      // The panel closes while full screen.
      act(() => listeners[0]!({ state, picture, live: true }))
      enter()
      vi.useFakeTimers()
      try {
        cleanup()
        expect(marked()).toBe(false)
        expect(openLayerCount()).toBe(0)
        // Kept only for a moment, in case the app lays the screen out anew (a rotation).
        vi.advanceTimersByTime(2000)
      } finally {
        vi.useRealTimers()
      }
    })

    it('says calmly when the computer only lets the phone watch the page', async () => {
      renderApp({ signedIn: true, routes: pageAt('browser') })
      expect(await screen.findByText(/^Update Mousse on .+ to use the page from the phone\.$/)).toBeInTheDocument()
    })

    it('asks the page at a new size only once the box keeps it for a moment', async () => {
      const resizes: unknown[] = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        queueMicrotask(() => listener({ state: { open: true, control: 'bot', tab: { url: 'https://example.com/', title: 'Example Domain' }, tabs: [], loading: false, windowed: false }, live: true }))
        return { resize: (need) => { resizes.push(need) }, stop: () => undefined }
      })
      const viewport = Object.assign(new EventTarget(), { height: window.innerHeight })
      vi.stubGlobal('visualViewport', viewport)
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        renderApp({ signedIn: true, routes: pageAt('browser') })
        await screen.findByRole('button', { name: 'Address: https://example.com/' })
        // A rotation settling: the box changes size twice in quick succession.
        act(() => { viewport.dispatchEvent(new Event('resize')) })
        act(() => { vi.advanceTimersByTime(PAGE_RESIZE_MS - 100) })
        act(() => { viewport.dispatchEvent(new Event('resize')) })
        act(() => { vi.advanceTimersByTime(PAGE_RESIZE_MS - 100) })
        expect(resizes).toHaveLength(0)
        act(() => { vi.advanceTimersByTime(100) })
        expect(resizes).toHaveLength(1)
      } finally {
        vi.useRealTimers()
        vi.unstubAllGlobals()
      }
    })

    it('keeps the picture it shows, in StrictMode as the app runs', async () => {
      renderApp({ signedIn: true, routes: pageAt('browser'), strict: true })
      const picture = await screen.findByRole('img', { name: 'The page “Mousse” in the thread’s browser' })
      expect(revoked).not.toContain(picture.getAttribute('src'))
    })

    it('stops watching when the app goes to the background or the panel closes', async () => {
      const { connection } = renderApp({ signedIn: true, routes: pageAt('browser') })
      await screen.findByRole('img', { name: /The page/ })
      const panels = panelsOf(connection)
      expect(panels.watches.size).toBe(1)
      setShown(false)
      expect(panels.watches.size).toBe(0)
      setShown(true)
      await waitFor(() => expect(panels.watches.size).toBe(1))
      expect(panels.calls.filter((call) => call.method === 'watchBrowser')).toHaveLength(2)
      closePage()
      expect(panels.watches.size).toBe(0)
      expect(revoked.length).toBeGreaterThan(0)
    })

    /** The fake computer's browser, live, as `change` makes it. */
    const liveAs = (change: (live: LiveBrowser) => LiveBrowser) => vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
      queueMicrotask(() => listener(change({
        state: { open: true, control: 'bot', tab: { url: 'https://example.com/', title: 'Example Domain' }, tabs: [], loading: false, windowed: false },
        picture: { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 640, height: 400, at: 1 },
        live: true,
      })))
      return { resize: () => undefined, stop: () => undefined }
    })

    it('says the agent uses another tab, as the desktop’s view does, while the followed one is behind', async () => {
      liveAs((live) => ({ ...live, state: { ...live.state!, behind: true } }))
      renderApp({ signedIn: true, routes: pageAt('browser') })
      expect(await screen.findByText('On another tab')).toBeInTheDocument()
      expect(screen.queryByText('Live')).not.toBeInTheDocument()
      expect(screen.getByText('The agent is using another of its tabs. This picture updates when it’s back on this one.')).toBeInTheDocument()
      expect(screen.getByRole('img', { name: /Example Domain/ }).closest('.m-browser__frame')).not.toHaveAttribute('data-live')
    })

    it('never says Live over an empty frame, and says calmly why there is no picture yet', async () => {
      liveAs(({ picture: _picture, ...live }) => live)
      vi.useFakeTimers({ shouldAdvanceTime: true })
      try {
        renderApp({ signedIn: true, routes: pageAt('browser') })
        expect(await screen.findByRole('button', { name: 'Address: https://example.com/' })).toBeInTheDocument()
        expect(screen.queryByText('Live')).not.toBeInTheDocument()
        expect(screen.getByRole('status', { name: 'Getting the page…' })).toBeInTheDocument()
        act(() => { vi.advanceTimersByTime(PICTURE_WAIT_MS) })
        expect(screen.getByText('No picture yet. It shows when the page next changes.')).toBeInTheDocument()
        expect(screen.queryByText('Live')).not.toBeInTheDocument()
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not say Live over a picture from before the view opened again, and dims it', async () => {
      liveAs((live) => ({ ...live, stale: true }))
      renderApp({ signedIn: true, routes: pageAt('browser') })
      const picture = await screen.findByRole('img', { name: /Example Domain/ })
      expect(screen.queryByText('Live')).not.toBeInTheDocument()
      expect(picture.closest('.m-browser__frame')).not.toHaveAttribute('data-live')
    })

    it('keeps the picture but not its Live while the app comes back and a new watch opens, until that one reports', async () => {
      const listeners: Array<(live: LiveBrowser) => void> = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        listeners.push(listener)
        return { resize: () => undefined, stop: () => undefined }
      })
      const state = { open: true, control: 'bot' as const, tab: { url: 'https://example.com/', title: 'Example Domain' }, tabs: [], loading: false, windowed: false }
      const picture = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 640, height: 400, at: 1 }
      renderApp({ signedIn: true, routes: pageAt('browser') })
      await waitFor(() => expect(listeners).toHaveLength(1))
      act(() => listeners[0]!({ state, picture, live: true }))
      expect(await screen.findByText('Live')).toBeInTheDocument()
      setShown(false)
      setShown(true)
      await waitFor(() => expect(listeners).toHaveLength(2))
      // The new watch has said nothing yet: the old picture shows, not live.
      expect(screen.queryByText('Live')).not.toBeInTheDocument()
      expect(screen.getByText('Not updating')).toBeInTheDocument()
      const frame = () => screen.getByRole('img', { name: /Example Domain/ }).closest('.m-browser__frame')
      expect(frame()).not.toHaveAttribute('data-live')
      // Its answer says pictures can come: the old picture is still not current until the new watch sends one.
      act(() => listeners[1]!({ state, live: true }))
      expect(screen.queryByText('Live')).not.toBeInTheDocument()
      expect(frame()).not.toHaveAttribute('data-live')
      act(() => listeners[1]!({ state, picture: { ...picture, bytes: new Uint8Array([2]) }, live: true }))
      expect(screen.getByText('Live')).toBeInTheDocument()
      expect(frame()).toHaveAttribute('data-live')
    })

    it('keeps the last page shown, dimmed, when a new watch fails before its first answer, until it gives a state', async () => {
      const listeners: Array<(live: LiveBrowser) => void> = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        listeners.push(listener)
        return { resize: () => undefined, stop: () => undefined }
      })
      const state = { open: true, control: 'bot' as const, tab: { url: 'https://example.com/', title: 'Example Domain' }, tabs: [], loading: false, windowed: false }
      renderApp({ signedIn: true, routes: pageAt('browser') })
      await waitFor(() => expect(listeners).toHaveLength(1))
      act(() => listeners[0]!({ state, picture: { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 640, height: 400, at: 1 }, live: true }))
      expect(await screen.findByText('Live')).toBeInTheDocument()
      fireEvent.click(browserMenuItem('Restart view'))
      await waitFor(() => expect(listeners).toHaveLength(2))
      act(() => listeners[1]!({ live: false, error: 'The computer didn’t answer.' }))
      expect(screen.getByRole('button', { name: 'Address: https://example.com/' })).toBeInTheDocument()
      expect(screen.getByRole('img', { name: /Example Domain/ }).closest('.m-browser__frame')).not.toHaveAttribute('data-live')
      expect(screen.getByText('Not updating')).toBeInTheDocument()
      expect(screen.queryByText('The computer didn’t answer.')).not.toBeInTheDocument()
      // A state the new watch gives wins, a closed browser too.
      act(() => listeners[1]!({ state: { ...state, open: false }, live: false }))
      expect(screen.getByText('The thread’s browser is closed. It opens when the agent browses.')).toBeInTheDocument()
    })

    it('never says "Live" for a new page over the last page’s pixels, even for a moment', async () => {
      const listeners: Array<(live: LiveBrowser) => void> = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        listeners.push(listener)
        return { resize: () => undefined, stop: () => undefined }
      })
      const page = (key: string, title: string) => ({ open: true, control: 'bot' as const, tab: { url: `https://${key}.test/`, title, pageKey: key }, tabs: [], loading: false, windowed: false })
      const picture = (key: string, byte: number) => ({ bytes: new Uint8Array([byte]), type: 'image/jpeg', width: 640, height: 400, at: byte, pageKey: key })
      // What was on screen after each of React's commits, the ones an effect makes in between too.
      const seen: Array<{ title: string; live: boolean; src: string | null }> = []
      const look = () => seen.push({
        title: document.querySelector('.m-browser__url')?.getAttribute('title') ?? '',
        // The address's status says Live (under its dot, or its eye where the page can only be watched).
        live: screen.queryByText('Live') !== null,
        src: document.querySelector('.m-browser__frame img')?.getAttribute('src') ?? null,
      })
      renderApp({ signedIn: true, routes: pageAt('browser'), onCommit: look })
      await waitFor(() => expect(listeners).toHaveLength(1))
      act(() => listeners[0]!({ state: page('a', 'Page A'), picture: picture('a', 1), live: true }))
      const pictureOfA = screen.getByRole('img', { name: /Page A/ }).getAttribute('src')
      // One update brings page B's state and its picture together.
      act(() => listeners[0]!({ state: page('b', 'Page B'), picture: picture('b', 2), live: true }))
      expect(screen.getByRole('img', { name: /Page B/ }).getAttribute('src')).not.toBe(pictureOfA)
      expect(seen.some((view) => view.title === 'https://b.test/')).toBe(true)
      expect(seen.filter((view) => view.title === 'https://b.test/' && view.src === pictureOfA && view.live)).toEqual([])
    })

    it('counts a picture as shown, Live and ready for input only once the canvas drew it', async () => {
      const draw = drawsOnCanvas({ fails: true })
      vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.resolve({ width: 640, height: 400, close: () => undefined })))
      const listeners: Array<(live: LiveBrowser) => void> = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        listeners.push(listener)
        return { resize: () => undefined, stop: () => undefined }
      })
      try {
        const state = { open: true, control: 'bot' as const, tab: { url: 'https://a.test/', title: 'Page A', pageKey: 'a' }, tabs: [], loading: false, windowed: false }
        const a = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 640, height: 400, at: 1, pageKey: 'a', id: 1, viewport: { width: 360, height: 640 } }
        renderApp({ signedIn: true, routes: pageAt('browser') })
        await waitFor(() => expect(listeners).toHaveLength(1))
        await act(async () => { listeners[0]!({ state, picture: a, live: true }) })
        await act(async () => { await new Promise((done) => setTimeout(done, 50)) })
        // Decoded, but the draw failed: not shown, not Live, not ready.
        expect(screen.queryByText('Live')).not.toBeInTheDocument()
        expect(document.querySelector('.m-browser__frame[data-input-ready]')).toBeNull()
        expect(document.querySelector('.m-browser__frame[data-live]')).toBeNull()
        // A later picture draws: now it counts.
        draw.fails = false
        await act(async () => { listeners[0]!({ state, picture: { ...a, bytes: new Uint8Array([2]), at: 2, id: 2 }, live: true }) })
        expect(await screen.findByText('Live')).toBeInTheDocument()
        expect(document.querySelector('.m-browser__frame[data-input-ready]')).not.toBeNull()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('never calls a picture from before the stream was lost "Live", even one the decoder still shows', async () => {
      const listeners: Array<(live: LiveBrowser) => void> = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        listeners.push(listener)
        return { resize: () => undefined, stop: () => undefined }
      })
      // A decodes at once; B's decode is still under way when the stream is lost.
      let decodes = 0
      drawsOnCanvas()
      vi.stubGlobal('createImageBitmap', vi.fn(() => (decodes++ === 0 ? Promise.resolve({ width: 640, height: 400, close: () => undefined }) : new Promise(() => undefined))))
      try {
        const state = { open: true, control: 'bot' as const, tab: { url: 'https://a.test/', title: 'Page A', pageKey: 'a' }, tabs: [], loading: false, windowed: false }
        const a = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 640, height: 400, at: 1, pageKey: 'a', id: 1, viewport: { width: 360, height: 640 } }
        const b = { ...a, bytes: new Uint8Array([2]), at: 2, id: 2 }
        renderApp({ signedIn: true, routes: pageAt('browser') })
        await waitFor(() => expect(listeners).toHaveLength(1))
        await act(async () => { listeners[0]!({ state, picture: a, live: true }) })
        expect(await screen.findByText('Live')).toBeInTheDocument()
        await act(async () => { listeners[0]!({ state, picture: b, live: true }) })
        // Lost, then a new stream answers live before sending a picture of its own: the one before stays, stale.
        await act(async () => { listeners[0]!({ state, picture: b, live: false, stale: true }) })
        await act(async () => { listeners[0]!({ state, picture: b, live: true, stale: true }) })
        expect(screen.queryByText('Live')).not.toBeInTheDocument()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('keeps a stale picture dimmed and not "Live" until the fresh one of the same page shows, even for a moment', async () => {
      const listeners: Array<(live: LiveBrowser) => void> = []
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        listeners.push(listener)
        return { resize: () => undefined, stop: () => undefined }
      })
      const state = { open: true, control: 'bot' as const, tab: { url: 'https://a.test/', title: 'Page A', pageKey: 'a' }, tabs: [], loading: false, windowed: false }
      const before = { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 640, height: 400, at: 1, pageKey: 'a' }
      const seen: Array<{ live: boolean; dimmed: boolean; src: string | null }> = []
      const look = () => seen.push({
        // The address's status says Live (under its dot, or its eye where the page can only be watched).
        live: screen.queryByText('Live') !== null,
        dimmed: !document.querySelector('.m-browser__frame[data-live]'),
        src: document.querySelector('.m-browser__frame img')?.getAttribute('src') ?? null,
      })
      renderApp({ signedIn: true, routes: pageAt('browser'), onCommit: look })
      await waitFor(() => expect(listeners).toHaveLength(1))
      act(() => listeners[0]!({ state, picture: before, live: true }))
      const stalePicture = screen.getByRole('img', { name: /Page A/ }).getAttribute('src')
      // The stream is lost: the picture stays, stale. The next stream sends a fresh picture of the same page.
      act(() => listeners[0]!({ state, picture: before, live: false, stale: true }))
      seen.length = 0
      act(() => listeners[0]!({ state, picture: { ...before, bytes: new Uint8Array([2]), at: 2 }, live: true }))
      expect(screen.getByRole('img', { name: /Page A/ }).getAttribute('src')).not.toBe(stalePicture)
      expect(screen.getByText('Live')).toBeInTheDocument()
      expect(seen.filter((view) => view.src === stalePicture && (view.live || !view.dimmed))).toEqual([])
    })

    it('waits for the new page’s picture, as the desktop’s view does, when the agent went on to another page', async () => {
      liveAs((live) => ({ ...live, state: { ...live.state!, tab: { url: 'https://b.test/', title: 'B', pageKey: 'kB' } }, picture: { ...live.picture!, pageKey: 'kA' } }))
      renderApp({ signedIn: true, routes: pageAt('browser') })
      expect(await screen.findByRole('button', { name: 'Address: https://b.test/' })).toBeInTheDocument()
      expect(screen.getByRole('status', { name: 'Getting the page…' })).toBeInTheDocument()
      expect(screen.queryByRole('img', { name: /The page/ })).not.toBeInTheDocument()
      expect(screen.queryByText('Live')).not.toBeInTheDocument()
    })

    it('reads the state instead only while the app is in front, and again as it comes back', async () => {
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        queueMicrotask(() => listener({ live: false, unsupported: 'Update Mousse on this computer to watch the page live from the phone.' }))
        return { resize: () => undefined, stop: () => undefined }
      })
      // The panel's reads every few seconds, as intervals that are running now.
      const polls = new Set<number>()
      const every = window.setInterval.bind(window)
      const stop = window.clearInterval.bind(window)
      vi.spyOn(window, 'setInterval').mockImplementation(((handler: TimerHandler, ms?: number) => {
        const id = every(handler, ms)
        if (ms === BROWSER_POLL_MS) polls.add(id)
        return id
      }) as typeof window.setInterval)
      vi.spyOn(window, 'clearInterval').mockImplementation(((id?: number) => {
        if (id !== undefined) polls.delete(id)
        stop(id)
      }) as typeof window.clearInterval)
      const { connection } = renderApp({ signedIn: true, routes: pageAt('browser') })
      expect(await screen.findByRole('button', { name: 'Address: http://localhost:5173/' })).toBeInTheDocument()
      const reads = () => panelsOf(connection).calls.filter((call) => call.method === 'browser').length
      expect(polls.size).toBe(1)
      setShown(false)
      expect(polls.size).toBe(0)
      const before = reads()
      setShown(true)
      await waitFor(() => expect(reads()).toBe(before + 1))
      expect(polls.size).toBe(1)
    })

    it('reads the state instead, and says to update, when the computer has no live views', async () => {
      vi.spyOn(FakeThreadPanels.prototype, 'watchBrowser').mockImplementation((_threadId, _need, listener) => {
        queueMicrotask(() => listener({ live: false, unsupported: 'Update Mousse on this computer to watch the page live from the phone.' }))
        return { resize: () => undefined, stop: () => undefined }
      })
      renderApp({ signedIn: true, routes: pageAt('browser') })
      expect(await screen.findByRole('button', { name: 'Address: http://localhost:5173/' })).toBeInTheDocument()
      expect(screen.getByText('Update Mousse on this computer to watch the page live from the phone.')).toBeInTheDocument()
      expect(screen.queryByRole('img', { name: /The page/ })).not.toBeInTheDocument()
    })
  })

  it('lists the thread’s side chats and opens one', async () => {
    renderApp({ signedIn: true, routes: pageAt('sideChats') })
    const list = await screen.findByRole('list', { name: 'Side chats' })
    fireEvent.click(within(list).getByRole('button', { name: /Try a bottom tab bar/ }))
    await waitFor(() => expect(document.querySelector('.thread-page-layer')).toBeNull())
    expect(await screen.findByRole('heading', { level: 1, name: 'Try a bottom tab bar' })).toBeInTheDocument()
  })

  it('leaves out panels the computer does not offer, and shows a refused one disabled with why', async () => {
    vi.spyOn(FakeThreadPanels.prototype, 'offer').mockImplementation(async (kind: string) => (kind === 'browser' ? undefined : kind === 'changes' ? 'This computer lets this phone view threads only' : true))
    renderApp({ signedIn: true, routes: pageAt('choose') })
    const list = await screen.findByRole('list', { name: 'Panels' })
    await waitFor(() => expect(within(list).getByRole('button', { name: /Changes/ })).toBeDisabled())
    expect(within(list).getByText('This computer lets this phone view threads only')).toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: /Browser/ })).not.toBeInTheDocument()
    expect(within(list).getByRole('button', { name: 'Pull request' })).toBeEnabled()
  })

  it('asks the computer about its panels only once the page shows', async () => {
    const { connection } = renderApp({ signedIn: true, routes: THREAD })
    await message()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const offer = vi.spyOn(FakeThreadPanels.prototype, 'offer')
    expect(offer).not.toHaveBeenCalled()
    swipeRight(await message())
    await screen.findByRole('list', { name: 'Panels' })
    await waitFor(() => expect(offer).toHaveBeenCalledTimes(3))
    expect((connection as FakeMousseConnection).sessions.get('node-studio')!.panels.calls).toEqual([])
  })
})
