import { act } from 'react'
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerBots, ListBot } from '../../src/connection/bots'
import { BotHeader } from '../../src/ui/bots/BotHeader'
import { BotPage } from '../../src/ui/bots/BotPage'
import { BotFace } from '../../src/ui/bots/face/BotFace'
import { movingFaceGeometry } from '../../src/ui/bots/face/faceGeometry'
import { direct } from '../../src/ui/bots/face/MovingBotFace'
import { installMatchMedia } from './helpers'

const bot = (overrides: Partial<ListBot> = {}): ListBot => ({
  id: 'b1', name: 'Pip', description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z', ...overrides,
})

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

beforeEach(() => installMatchMedia())
afterEach(() => {
  setHidden(false)
  vi.useRealTimers()
})

describe('moving bot faces (the desktop’s performance mode)', () => {
  it('moves the eyes, nose and whiskers of the chat header’s face over its pictures, with no WebGL', () => {
    const { container } = render(<BotHeader bot={bot()} name="Pip" />)
    const face = container.querySelector('.bot-face-moving')!
    expect(face).not.toBeNull()
    expect(face).toHaveAttribute('data-moving', 'true')
    // Eyes split into two halves; nose and whiskers split into two halves at the nose seam.
    const eyeHalves = face.querySelectorAll('.bot-face-eye img')
    expect(eyeHalves).toHaveLength(2)
    expect(eyeHalves[0]!.getAttribute('src')).toMatch(/-eyes-/)
    const featureHalves = face.querySelectorAll('.bot-face-half')
    expect(featureHalves).toHaveLength(2)
    const featureSrcs = [...featureHalves[0]!.querySelectorAll('img')].map((img) => img.getAttribute('src'))
    expect(featureSrcs.some((src) => src?.includes('-nose.webp'))).toBe(true)
    expect(featureSrcs.some((src) => src?.includes('-whiskers.webp'))).toBe(true)
    expect(face.querySelector('canvas')).toBeNull()
  })

  it('draws the whole mouse in the chat header’s glass, in the same place moving and still', () => {
    // Where the pictures lie in the 60 px face: larger than it, and further right when the head is tilted.
    const laid = (state: ListBot['state'], kind: 'mouse' | 'mousse' = 'mouse') => {
      const { container, unmount } = render(<BotHeader bot={bot({ state, look: { colour: 'teal', accessory: 'none', kind } })} name="Pip" />)
      const layers = container.querySelector<HTMLElement>('.bot-face > .bot-face-window > .bot-face-layers')!
      const pictures = [...layers.querySelectorAll('img')].map((img) => img.getAttribute('src'))
      expect(pictures.every((src) => src?.includes('/full/'))).toBe(true)
      const moving = !!container.querySelector('.bot-face-moving')
      const { left, top, width, height } = layers.style
      unmount()
      return { moving, left: parseFloat(left), top: parseFloat(top), width: parseFloat(width), height: parseFloat(height) }
    }
    const moving = [laid('idle'), laid('paused'), laid('stuck'), laid('paused', 'mousse')]
    installMatchMedia((query) => query.includes('reduced-motion'))
    const still = [laid('idle'), laid('paused'), laid('stuck'), laid('paused', 'mousse')]
    expect(moving.every((face) => face.moving)).toBe(true)
    expect(still).toEqual(moving.map((face) => ({ ...face, moving: false })))
    const [idle, paused, stuck, mousse] = moving
    expect(idle!.width).toBeCloseTo((60 * 2.1) / 1.45, 3)
    expect(idle!.height).toBe(idle!.width)
    // As far past the face on the left as on the right.
    expect(idle!.left).toBeCloseTo((60 - idle!.width) / 2, 3)
    expect(paused!.left - idle!.left).toBeGreaterThan(4)
    expect(stuck!.left).toBe(paused!.left)
    expect(mousse!.left).toBeCloseTo((60 - mousse!.width) / 2, 3)
  })

  it('leaves the faces outside the header’s glass as their own pictures', () => {
    const { container } = render(<BotFace look={{ colour: 'teal', accessory: 'none' }} state="paused" size={40} view="head" moving />)
    const stage = container.querySelector<HTMLElement>('.bot-face-stage')!
    expect([stage.style.left, stage.style.width, stage.style.transformOrigin]).toEqual(['', '', ''])
    expect([...stage.querySelectorAll('img')].every((img) => img.getAttribute('src')?.includes('/head/'))).toBe(true)
  })

  it('keeps the Settings tab’s big face a still picture, and moves the page bar’s', () => {
    const bots = { get: vi.fn(async () => ({ summary: bot(), permissions: [], runs: [], reminders: [] })), memory: vi.fn(async () => []) } as unknown as ComputerBots
    const { container } = render(<BotPage bot={bot()} bots={bots} tab="settings" live onTab={vi.fn()} onClose={vi.fn()} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} />)
    const hero = container.querySelector('.bot-about__head .bot-face')!
    expect(hero).not.toBeNull()
    expect(hero).not.toHaveClass('bot-face-moving')
    expect(container.querySelector('canvas')).toBeNull()
    expect(container.querySelector('.bot-page__face .bot-face-moving')).not.toBeNull()
  })

  it('stops moving while the page is hidden or the app is away, and again when it is back', () => {
    const { container } = render(<BotFace look={{ colour: 'teal', accessory: 'none' }} state="idle" size={60} view="head" moving />)
    const face = container.querySelector('.bot-face-moving')!
    expect(face).toHaveAttribute('data-moving', 'true')
    setHidden(true)
    expect(face).not.toHaveAttribute('data-moving')
    setHidden(false)
    expect(face).toHaveAttribute('data-moving', 'true')
  })

  it('is a still picture with reduced motion, or when asked to be still', () => {
    installMatchMedia((query) => query.includes('reduced-motion'))
    const reduced = render(<BotFace look={{ colour: 'teal', accessory: 'none' }} state="idle" size={60} view="head" moving />)
    expect(reduced.container.querySelector('.bot-face-moving')).toBeNull()
    expect(reduced.container.querySelector('.bot-face-layers')).not.toBeNull()
    reduced.unmount()
    installMatchMedia()
    const still = render(<BotFace look={{ colour: 'teal', accessory: 'none' }} state="idle" size={60} view="head" moving still />)
    expect(still.container.querySelector('.bot-face-moving')).toBeNull()
  })

  it('glances eyes, nose and whiskers together and blinks when idle, and stops once disposed', () => {
    vi.useFakeTimers()
    const eyeL = document.createElement('span')
    const eyeR = document.createElement('span')
    const lidL = document.createElement('span')
    const lidR = document.createElement('span')
    const halfL = document.createElement('span')
    const halfR = document.createElement('span')
    const stage = document.createElement('span')
    const animate = vi.fn()
    lidL.animate = animate as never
    lidR.animate = animate as never
    stage.animate = animate as never
    const geometry = movingFaceGeometry({ colour: 'teal', accessory: 'none' }, 'idle', 'head', 60)
    let roll = 0
    const random = () => [0.9, 0.5, 0.1, 0.8][roll++ % 4]!
    const stop = direct('idle', () => geometry, { current: stage }, { current: [eyeL, eyeR] }, { current: [lidL, lidR] }, { current: [halfL, halfR] }, random)
    vi.advanceTimersByTime(6000)
    expect(eyeL.style.transform).toMatch(/^translate\(/)
    expect(eyeR.style.transform).toMatch(/^translate\(/)
    expect(halfL.style.transform).toMatch(/^matrix\(/)
    expect(halfR.style.transform).toMatch(/^matrix\(/)
    expect(animate).toHaveBeenCalledWith(expect.arrayContaining([{ transform: 'scaleY(0.06)', offset: 0.45 }]), expect.objectContaining({ duration: 170 }))
    stop()
    const beforeEye = eyeL.style.transform
    const beforeHalf = halfL.style.transform
    const calls = animate.mock.calls.length
    vi.advanceTimersByTime(20_000)
    expect(eyeL.style.transform).toBe(beforeEye)
    expect(halfL.style.transform).toBe(beforeHalf)
    expect(animate.mock.calls.length).toBe(calls)
  })

  it('hops once when it needs you without looping, and breathes gently when paused', () => {
    vi.useFakeTimers()
    const element = () => Object.assign(document.createElement('span'), { animate: vi.fn() })
    const stage = element()
    const needsGeometry = movingFaceGeometry({ colour: 'teal', accessory: 'none' }, 'needs_you', 'head', 60)
    // A steady draw picks no sniff, perk or wink between glances: those move the face too, and would be counted here.
    const steady = () => 0.9
    const stop = direct('needs_you', () => needsGeometry, { current: stage }, { current: [element(), element()] }, { current: [element(), element()] }, { current: [element(), element()] }, steady)
    vi.advanceTimersByTime(10_000)
    expect(stage.animate).toHaveBeenCalledTimes(1)
    stop()
    const sleeper = element()
    const pauseGeometry = movingFaceGeometry({ colour: 'teal', accessory: 'none' }, 'paused', 'head', 60)
    const stopSleep = direct('paused', () => pauseGeometry, { current: sleeper }, { current: [element(), element()] }, { current: [element(), element()] }, { current: [element(), element()] }, steady)
    vi.advanceTimersByTime(4000)
    expect(sleeper.animate).toHaveBeenCalledTimes(1)
    stopSleep()
  })

  it('turns mouse nose and whiskers round the head, but keeps them put with glasses or on a Mousse', () => {
    const mouse = movingFaceGeometry({ colour: 'teal', accessory: 'none' }, 'idle', 'head', 60)
    expect(mouse.seam).toBeGreaterThan(28)
    expect(mouse.seam).toBeLessThan(32)
    expect(mouse.features(0, 0)).toEqual(['none', 'none'])
    const [left, right] = mouse.features(0.6, 0)
    expect(left).toMatch(/^matrix\(/)
    expect(right).toMatch(/^matrix\(/)
    expect(left).not.toBe(right)

    const glasses = movingFaceGeometry({ colour: 'teal', accessory: 'glasses' }, 'idle', 'head', 60)
    expect(glasses.features(0.6, 0)).toEqual(['none', 'none'])

    const mousse = movingFaceGeometry({ colour: 'teal', accessory: 'none', kind: 'mousse' }, 'idle', 'head', 60)
    expect(mousse.features(0.6, 0)).toEqual(['none', 'none'])
    expect(mousse.eye(0, 0.6, 0)).toMatch(/^translate\(/)
  })
})
