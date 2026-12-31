import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { screenKey } from '../../src/ui/App'
import { NAV_MS, NAV_SHIFT_PX, TAB_MS, TAB_SHIFT_PX } from '../../src/ui/lib/transitions'

/** Each entry played: on what, from where, for how long. jsdom has no Web Animations, so this stands in for it. */
let played: { element: Element; from: Keyframe; ms: number }[] = []

beforeEach(() => {
  played = []
  installMatchMedia()
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: function animate(this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      played.push({ element: this, from: frames[0]!, ms: Number(options.duration) })
      return { id: '', cancel: () => undefined, finished: Promise.resolve(), onfinish: null } as unknown as Animation
    },
  })
})
afterEach(() => {
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate
})

const entries = (selector: string) => played.filter((entry) => entry.element.matches(selector))
const tabs = () => within(screen.getByRole('navigation', { name: 'Home' })).getByRole('tablist')

describe('page transitions', () => {
  it('play nothing on launch', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    expect(entries('.m-route, .m-content')).toEqual([])
  })

  it('slide a Home tab in from its side of the bar, and crossfade the list and project views', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(within(tabs()).getByRole('tab', { name: 'Bots' }))
    expect(entries('.m-content')).toEqual([expect.objectContaining({ from: { opacity: 0, transform: `translate3d(${TAB_SHIFT_PX}px, 0, 0)` }, ms: TAB_MS })])
    fireEvent.click(within(tabs()).getByRole('tab', { name: 'Threads' }))
    expect(entries('.m-content')[1]!.from.transform).toBe(`translate3d(${-TAB_SHIFT_PX}px, 0, 0)`)
    fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
    expect(entries('.m-content')[2]!.from).toEqual({ opacity: 0, transform: 'none' })
    // The tab change does not move the whole screen.
    expect(entries('.m-route')).toEqual([])
    // Back to the list, which this run remembers for the next test.
    fireEvent.click(screen.getByRole('button', { name: 'Show as a list' }))
  })

  it('slide a pushed screen in from the right and a popped one from the left', async () => {
    renderApp({ signedIn: true })
    fireEvent.click(await screen.findByText('Landing page copy'))
    await screen.findByLabelText('Message')
    expect(entries('.m-route')).toEqual([expect.objectContaining({ from: { opacity: 0, transform: `translate3d(${NAV_SHIFT_PX}px, 0, 0)` }, ms: NAV_MS })])
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await screen.findByText('Relay reconnect backoff')
    expect(entries('.m-route')[1]!.from.transform).toBe(`translate3d(${-NAV_SHIFT_PX}px, 0, 0)`)
  })

  it('let a thread page that comes back open slide in alone, and leave opening a panel to its page', async () => {
    const thread = { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-redesign' }
    renderApp({ signedIn: true, routes: [{ name: 'home' }, thread, { ...thread, panel: 'choose' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
    await waitFor(() => expect(document.querySelector('.thread-page-layer')).not.toBeNull())
    expect(entries('.m-route')).toEqual([])
  })

  it('switch at once with reduced motion', async () => {
    installMatchMedia((query) => query === '(prefers-reduced-motion: reduce)')
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(within(tabs()).getByRole('tab', { name: 'Bots' }))
    fireEvent.click(within(tabs()).getByRole('tab', { name: 'Threads' }))
    fireEvent.click(screen.getByText('Landing page copy'))
    await waitFor(() => expect(screen.getByLabelText('Message')).toBeInTheDocument())
    expect(entries('.m-route, .m-content')).toEqual([])
  })
})

describe('which screen a route shows', () => {
  it('counts a thread’s or bot’s page as part of its screen, and a thread beside the list on a wide screen as home', () => {
    expect(screenKey({ name: 'thread', nodeId: 'n', threadId: 't' }, false)).toBe(screenKey({ name: 'thread', nodeId: 'n', threadId: 't', panel: 'files' }, false))
    expect(screenKey({ name: 'bot', nodeId: 'n', botId: 'b' }, false)).toBe(screenKey({ name: 'bot', nodeId: 'n', botId: 'b', panel: 'now' }, false))
    expect(screenKey({ name: 'thread', nodeId: 'n', threadId: 't' }, false)).not.toBe(screenKey({ name: 'thread', nodeId: 'n', threadId: 'u' }, false))
    expect(screenKey({ name: 'thread', nodeId: 'n', threadId: 't' }, true)).toBe('home')
    expect(screenKey({ name: 'settings' }, false)).toBe('settings')
    expect(screenKey({ name: 'settings', page: 'models', nodeId: 'mac', kind: 'dictation' }, false)).toBe('settings:models:mac:dictation')
  })
})
