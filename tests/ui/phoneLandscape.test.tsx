import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import { isPhoneScreen, isWideNow } from '../../src/ui/hooks/useMediaQuery'
import { installMatchMedia, renderApp } from './helpers'

/** The device's screen, in CSS pixels, as the WebView reports it (it turns with the phone). */
function screenOf(width: number, height: number) {
  vi.spyOn(window.screen, 'width', 'get').mockReturnValue(width)
  vi.spyOn(window.screen, 'height', 'get').mockReturnValue(height)
}

const threadRoutes = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }]

afterEach(() => {
  vi.restoreAllMocks()
  installMatchMedia()
})

describe('a phone turned sideways', () => {
  it('counts a screen whose shortest side is under 500 px as a phone’s, either way up', () => {
    screenOf(360, 780)
    expect(isPhoneScreen()).toBe(true)
    screenOf(780, 360)
    expect(isPhoneScreen()).toBe(true)
    screenOf(1280, 800)
    expect(isPhoneScreen()).toBe(false)
    screenOf(673, 841)
    expect(isPhoneScreen()).toBe(false)
    // Unknown: as before, the window's width alone decides.
    screenOf(0, 0)
    expect(isPhoneScreen()).toBe(false)
  })

  it('keeps one pane on a phone in landscape, though the window is past 768 px', async () => {
    screenOf(780, 360)
    installMatchMedia((query) => query.includes('min-width: 768px'))
    expect(isWideNow()).toBe(false)
    renderApp({ signedIn: true, routes: threadRoutes })
    // The thread fills the screen on its own, as in portrait.
    await screen.findByLabelText('Message')
    expect(document.querySelector('.m-split__list')).toBeNull()
    expect(document.documentElement).not.toHaveAttribute('data-wide')
  })

  it('still shows the list beside the thread on a tablet', async () => {
    screenOf(1280, 800)
    installMatchMedia((query) => query.includes('min-width: 768px'))
    expect(isWideNow()).toBe(true)
    renderApp({ signedIn: true, routes: threadRoutes })
    await screen.findByLabelText('Message')
    await waitFor(() => expect(document.querySelector('.m-split__list')).not.toBeNull())
    expect(document.documentElement).toHaveAttribute('data-wide')
  })

  it('follows a fold that crosses the phone line while the window stays past 768 px', async () => {
    // Folded, on its side: a phone's screen.
    screenOf(780, 360)
    installMatchMedia((query) => query.includes('min-width: 768px'))
    renderApp({ signedIn: true, routes: threadRoutes })
    await screen.findByLabelText('Message')
    expect(document.querySelector('.m-split__list')).toBeNull()
    // Unfolded: a bigger screen, the window still wide, so the query's match does not change; the resize says it.
    screenOf(841, 673)
    act(() => { window.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(document.querySelector('.m-split__list')).not.toBeNull())
    expect(document.documentElement).toHaveAttribute('data-wide')
  })
})
