import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import { Capacitor } from '@capacitor/core'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { enterPip, followForeground, inPictureInPicture, onPipChange, pictureInPictureForTests, pipSupported, setAutoPip, setImmersive, useInPictureInPicture } from '../../src/ui/lib/pictureInPicture'
import { applyAppearance, canvasColor } from '../../src/ui/theme/appearance'
import { browserMenuHas, browserMenuItem, installMatchMedia, renderApp } from './helpers'

const browserPage = [
  { name: 'home' as const },
  { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' },
  { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign', panel: 'browser' as 'choose' },
]

/** A stand-in for the Android plugin that records what it was asked. */
function fakePlugin() {
  const calls: Array<{ method: string; options?: unknown }> = []
  return {
    calls,
    isPictureInPictureSupported: vi.fn(async () => ({ supported: true })),
    enterPictureInPicture: vi.fn(async (options: unknown) => { calls.push({ method: 'enter', options }); return { supported: true } }),
    setAutoEnterPictureInPicture: vi.fn(async (options: { enabled: boolean }) => { calls.push({ method: 'auto', options }); return { supported: true } }),
    setImmersive: vi.fn(async () => undefined),
    setBackground: vi.fn(async (_options: { color: string }) => undefined),
    addListener: vi.fn(async () => ({ remove: async () => undefined })),
  }
}

beforeEach(() => {
  installMatchMedia()
  let urls = 0
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:page-${urls++}`, revokeObjectURL: () => undefined }))
})
afterEach(() => {
  act(() => pictureInPictureForTests.change(false))
  pictureInPictureForTests.usePlugin()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

describe('the window behind the page', () => {
  it('has the page’s colour in each theme, so a keyboard that opens or closes shows no block of another colour', () => {
    const plugin = fakePlugin()
    pictureInPictureForTests.usePlugin(plugin)
    applyAppearance({ theme: 'mousse-dark', accentColor: '#5b8def' }, document.createElement('html'))
    expect(plugin.setBackground).toHaveBeenLastCalledWith({ color: '#000000' })
    const root = document.createElement('html')
    root.style.background = '#000'
    applyAppearance({ theme: 'light', accentColor: '#5b8def' }, root)
    const seen = document.createElement('html')
    seen.style.background = canvasColor('light', '#5b8def')
    expect(root.style.background).toBe(seen.style.background)
    expect(plugin.setBackground).toHaveBeenLastCalledWith({ color: canvasColor('light', '#5b8def') })
    expect(canvasColor('light', '#5b8def')).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe('picture-in-picture bridge', () => {
  it('does nothing off Android', async () => {
    pictureInPictureForTests.usePlugin()
    expect(await pipSupported()).toBe(false)
    expect(await enterPip({ width: 16, height: 9 })).toBe(false)
    await expect(setAutoPip(true)).resolves.toBeUndefined()
    await expect(setImmersive(true)).resolves.toBeUndefined()
    expect(inPictureInPicture()).toBe(false)
  })

  it('updates the flag when the plugin says PiP started or ended', () => {
    const seen: boolean[] = []
    const stop = onPipChange((active) => seen.push(active))
    const { result } = renderHook(() => useInPictureInPicture())
    act(() => pictureInPictureForTests.change(true))
    expect(result.current).toBe(true)
    act(() => pictureInPictureForTests.change(false))
    expect(result.current).toBe(false)
    stop()
    expect(seen).toEqual([true, false])
  })
})

describe('the connection’s foreground with picture-in-picture', () => {
  it('stays in the foreground while a PiP window shows, and goes to the background when it is off screen', () => {
    const sent: boolean[] = []
    const setActive = followForeground((foreground) => sent.push(foreground))
    // Entering PiP pauses the app, but the window is on screen.
    act(() => pictureInPictureForTests.change(true, true))
    setActive(false)
    expect(sent).toEqual([])
    // The screen turned off: stopped while PiP mode stays.
    act(() => pictureInPictureForTests.change(true, false))
    expect(sent).toEqual([false])
    act(() => pictureInPictureForTests.change(true, true))
    expect(sent).toEqual([false, true])
    // The window closed.
    act(() => pictureInPictureForTests.change(false, false))
    expect(sent).toEqual([false, true, false])
    setActive(true)
    expect(sent).toEqual([false, true, false, true])
  })
})

describe('the Browser screen in picture-in-picture', () => {
  it('offers PiP, turns auto-PiP on while the page is live and off on leaving', async () => {
    const plugin = fakePlugin()
    pictureInPictureForTests.usePlugin(plugin)
    renderApp({ signedIn: true, routes: browserPage })
    await screen.findByRole('img', { name: /The page/ })
    await waitFor(() => expect(plugin.calls.filter((call) => call.method === 'auto').at(-1)?.options).toMatchObject({ enabled: true }))
    // In the ⋮ menu's row of icons, beside Full screen.
    const button = await waitFor(() => browserMenuItem('Picture in picture'))
    expect(button.closest('.m-browser__menu-row')).not.toBeNull()
    fireEvent.click(button)
    await waitFor(() => expect(plugin.calls.some((call) => call.method === 'enter')).toBe(true))
    const asked = plugin.calls.find((call) => call.method === 'enter')!.options as { aspectWidth: number; aspectHeight: number }
    expect(asked.aspectWidth).toBeGreaterThan(0)
    expect(asked.aspectHeight).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Back to panels' }))
    await waitFor(() => expect(plugin.calls.filter((call) => call.method === 'auto').at(-1)?.options).toMatchObject({ enabled: false }))
  })

  it('has no PiP button where PiP is not supported', async () => {
    pictureInPictureForTests.usePlugin()
    renderApp({ signedIn: true, routes: browserPage })
    await screen.findByRole('img', { name: /The page/ })
    expect(browserMenuHas('Picture in picture')).toBe(false)
  })

  it('shows only the page in PiP, and keeps watching while the page counts as shown', async () => {
    pictureInPictureForTests.usePlugin(fakePlugin())
    const { connection } = renderApp({ signedIn: true, routes: browserPage })
    await screen.findByRole('img', { name: /The page/ })
    const panels = (connection as FakeMousseConnection).sessions.get('node-studio')!.panels
    const sizes = () => [...panels.watches].map((watch) => watch.need.page?.width)
    const before = sizes()
    act(() => pictureInPictureForTests.change(true))
    expect(document.querySelector('.m-panel[data-pip]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /^Address/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument()
    expect(document.querySelector('.m-browser__dock')).toBeNull()
    expect(screen.getByRole('img', { name: /The page/ })).toBeInTheDocument()
    // Nothing is aimed at the page in PiP: no input, no touch marks or hints, no sheets.
    expect(document.querySelector('.m-browser__frame[data-input-ready]')).toBeNull()
    expect(document.querySelector('.m-browser__mark, .m-browser__hint')).toBeNull()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // Android pauses the app in PiP; even if the page reports hidden, it still shows, so the watch goes on.
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    fireEvent(document, new Event('visibilitychange'))
    window.dispatchEvent(new Event('resize'))
    expect(panels.watches.size).toBe(1)
    expect(sizes()).toEqual(before)
    act(() => pictureInPictureForTests.change(false))
    expect(panels.watches.size).toBe(0)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    fireEvent(document, new Event('visibilitychange'))
    await waitFor(() => expect(panels.watches.size).toBe(1))
    expect(await screen.findByRole('button', { name: /^Address/ })).toBeInTheDocument()
  })

  it('hides both system bars on Android while the page is full screen', async () => {
    const plugin = fakePlugin()
    pictureInPictureForTests.usePlugin(plugin)
    renderApp({ signedIn: true, routes: browserPage })
    await screen.findByRole('img', { name: /The page/ })
    // Android from here on only: the app's start-up asks other plugins that tests don't have.
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android')
    fireEvent.click(await waitFor(() => browserMenuItem('Full screen')))
    await waitFor(() => expect(plugin.setImmersive).toHaveBeenLastCalledWith({ on: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Leave full screen' }))
    await waitFor(() => expect(plugin.setImmersive).toHaveBeenLastCalledWith({ on: false }))
    vi.restoreAllMocks()
  })

  it('stops watching while the PiP window is off screen (screen off), and starts again when it is back', async () => {
    pictureInPictureForTests.usePlugin(fakePlugin())
    const { connection } = renderApp({ signedIn: true, routes: browserPage })
    await screen.findByRole('img', { name: /The page/ })
    const panels = (connection as FakeMousseConnection).sessions.get('node-studio')!.panels
    const page = () => [...panels.watches][0]?.need.page
    const before = page()
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    act(() => pictureInPictureForTests.change(true))
    fireEvent(document, new Event('visibilitychange'))
    expect(panels.watches.size).toBe(1)
    // Screen off: Android keeps PiP mode but stops the app. The layout stays the page only.
    act(() => pictureInPictureForTests.change(true, false))
    expect(panels.watches.size).toBe(0)
    expect(document.querySelector('.m-browser-panel[data-pip]')).not.toBeNull()
    act(() => pictureInPictureForTests.change(true, true))
    await waitFor(() => expect(panels.watches.size).toBe(1))
    // The watch opened again in PiP asks the page size from before PiP, not the small window's.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(180)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    act(() => pictureInPictureForTests.change(true, false))
    act(() => pictureInPictureForTests.change(true, true))
    await waitFor(() => expect(panels.watches.size).toBe(1))
    expect(page()).toEqual(before)
    vi.restoreAllMocks()
    // The PiP window closed: out of PiP and stopped.
    act(() => pictureInPictureForTests.change(false, false))
    expect(panels.watches.size).toBe(0)
  })
})
