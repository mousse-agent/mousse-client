import { act } from 'react'
import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerBots, ListBot } from '../../src/connection/bots'
import { BotHeader } from '../../src/ui/bots/BotHeader'
import { BotPage } from '../../src/ui/bots/BotPage'
import { BotFace } from '../../src/ui/bots/face/BotFace'
import { direct, eyeLineOf } from '../../src/ui/bots/face/MovingBotFace'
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
  it('moves the eyes of the chat header’s face over its pictures, with no WebGL', () => {
    const { container } = render(<BotHeader bot={bot()} name="Pip" />)
    const face = container.querySelector('.bot-face-moving')!
    expect(face).not.toBeNull()
    expect(face).toHaveAttribute('data-moving', 'true')
    // The eyes are their own baked layer, moved over the still body.
    const eyes = face.querySelector('.bot-face-eyes img')!
    expect(eyes.getAttribute('src')).toMatch(/-eyes-/)
    expect(face.querySelector('canvas')).toBeNull()
    expect(face.querySelectorAll('.bot-face-layer').length).toBeGreaterThan(1)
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

  it('glances and blinks when idle, by transforms only, and does nothing once stopped', () => {
    vi.useFakeTimers()
    const eyes = document.createElement('span')
    const lids = document.createElement('span')
    const stage = document.createElement('span')
    const animate = vi.fn()
    lids.animate = animate as never
    stage.animate = animate as never
    let roll = 0
    const random = () => [0.9, 0.5, 0.1, 0.8][roll++ % 4]!
    const stop = direct('idle', 60, 'head', { current: stage }, { current: eyes }, { current: lids }, random)
    vi.advanceTimersByTime(6000)
    expect(eyes.style.transform).toMatch(/^translate\(/)
    expect(animate).toHaveBeenCalledWith(expect.arrayContaining([{ transform: 'scaleY(0.06)', offset: 0.45 }]), expect.objectContaining({ duration: 170 }))
    stop()
    const before = eyes.style.transform
    const calls = animate.mock.calls.length
    vi.advanceTimersByTime(20_000)
    expect(eyes.style.transform).toBe(before)
    expect(animate.mock.calls.length).toBe(calls)
  })

  it('hops when it needs you and sleeps still when paused', () => {
    vi.useFakeTimers()
    const element = () => Object.assign(document.createElement('span'), { animate: vi.fn() })
    const stage = element()
    const stop = direct('needs_you', 60, 'head', { current: stage }, { current: element() }, { current: element() })
    vi.advanceTimersByTime(900)
    expect(stage.animate).toHaveBeenCalledTimes(2)
    stop()
    const sleeper = element()
    const stopSleep = direct('paused', 60, 'head', { current: sleeper }, { current: element() }, { current: element() })
    vi.advanceTimersByTime(20_000)
    expect(sleeper.animate).not.toHaveBeenCalled()
    stopSleep()
  })

  it('finds where the eyes are in their picture, so a blink closes them in place', () => {
    const side = 10
    const data = new Uint8ClampedArray(side * side * 4)
    for (const [x, y] of [[2, 4], [7, 4], [2, 5], [7, 5]]) data[(y! * side + x!) * 4 + 3] = 255
    expect(eyeLineOf(data, side)).toEqual({ x: 0.5, y: 0.5 })
    expect(eyeLineOf(new Uint8ClampedArray(side * side * 4), side)).toBeUndefined()
  })
})
