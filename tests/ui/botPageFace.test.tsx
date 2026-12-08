import { act, createElement } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotFace } from '../../src/ui/bots/face/BotFace'
import { BotPageFace, releasePageFace } from '../../src/ui/bots/face/BotPageFace'
import { currentFaceRendererStatus, resetSharedFaceRenderer, sharedFaceRendererStatus } from '../../src/ui/bots/face/faceRenderer'

const look = { colour: 'coral', accessory: 'none' } as const

/** A renderer whose GPU is ready at once and draws nothing, as faceGuard.test.ts makes one. */
function readyRenderer() {
  const dispose = vi.fn()
  const gpu = { status: () => 'ready' as const, canvas: document.createElement('canvas'), ensureSize() {}, draw() {}, finish() {}, onRestored() {}, dispose }
  resetSharedFaceRenderer(() => ({ createGpu: () => gpu, createCanvas: () => document.createElement('canvas'), requestFrame: () => 0, cancelFrame() {}, now: () => 0, pixelRatio: () => 1 }) as never)
  return { dispose }
}

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

afterEach(() => {
  cleanup()
  resetSharedFaceRenderer()
  setHidden(false)
  vi.restoreAllMocks()
})

describe('the bot page’s live face', () => {
  it('shows its picture where there is no WebGL', async () => {
    resetSharedFaceRenderer(() => null)
    const view = render(createElement(BotPageFace, { look, state: 'idle', size: 84, view: 'full', label: 'Pip' }))
    // The picture shows at once, while the live face's code loads, and stays.
    expect(view.container.querySelector('.bot-face-layers')).not.toBeNull()
    await act(async () => { await import('../../src/ui/bots/face/LiveBotFace') })
    expect(view.container.querySelector('canvas')).toBeNull()
    expect(view.container.querySelector('.bot-face-layers')).not.toBeNull()
    expect(sharedFaceRendererStatus()).toBe('unavailable')
  })

  it('draws live, holds its picture while the app is away, and lets the WebGL context go when the page closes', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ clearRect() {}, drawImage() {} } as never)
    const { dispose } = readyRenderer()
    const view = render(createElement(BotPageFace, { look, state: 'working', size: 84, view: 'full', label: 'Pip' }))
    await waitFor(() => expect(view.container.querySelector('canvas.bot-face-canvas')).not.toBeNull())
    // Away (backgrounded, or the page hidden): no canvas, the picture instead.
    setHidden(true)
    expect(view.container.querySelector('canvas.bot-face-canvas')).toBeNull()
    expect(view.container.querySelector('.bot-face-layers, .bot-face-shot')).not.toBeNull()
    setHidden(false)
    expect(view.container.querySelector('canvas.bot-face-canvas')).not.toBeNull()
    // Closing the page frees the renderer now, not after the idle wait.
    view.unmount()
    releasePageFace()
    await waitFor(() => expect(currentFaceRendererStatus()).toBe('none'))
    expect(dispose).toHaveBeenCalled()
  })

  it('leaves every other face as its picture', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ clearRect() {}, drawImage() {} } as never)
    readyRenderer()
    const view = render(createElement(BotFace, { look, state: 'working', size: 60, view: 'head' }))
    expect(view.container.querySelector('canvas')).toBeNull()
    expect(view.container.querySelector('.bot-face-layers')).not.toBeNull()
    // No live face asked for one: no renderer was made.
    expect(currentFaceRendererStatus()).toBe('none')
  })
})
