// A message sent from the phone pops in at the end of its chat while the chat glides up, in a thread and in a bot's chat.
// What plays is read from what was asked of the browser; how it looks is in replyMotionLayout.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { Route } from '../../src/ui/state/router'

interface Played { on: Element; props: string; duration: number }

/** jsdom plays nothing: this notes what is asked for, and each animation stays as far on as `at` says. */
function record(at = 0) {
  const played: Played[] = []
  Element.prototype.animate = function (this: Element, frames, options) {
    played.push({ on: this, props: Object.keys((frames as Keyframe[])[0]!).join(' '), duration: (options as KeyframeAnimationOptions).duration as number })
    return { currentTime: at, playState: at < 240 ? 'running' : 'finished', cancel: () => undefined, addEventListener: () => undefined, finished: new Promise(() => undefined), effect: { getComputedTiming: () => ({ progress: 1 }) } } as unknown as Animation
  }
  return { played, on: (name: string) => played.filter(({ on }) => on.classList.contains(name)) }
}
/** A view 500 tall over a conversation as tall as `view.height`. */
function layout(scroller: HTMLElement) {
  const view = { height: 3000, top: 2500 }
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => view.height })
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, view.height - 500)) } })
  return view
}
let resized: () => void
function observeSizes() {
  const callbacks = new Set<(changes: unknown[]) => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (changes: unknown[]) => void) { callbacks.add(callback) }
    observe() {}
    unobserve() {}
    disconnect() { callbacks.delete(this.callback) }
  })
  resized = () => act(() => { for (const callback of callbacks) callback([]) })
}

const CHATS = [
  { name: 'a thread', route: { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }, box: 'Message', bubble: 'm-tl-user__message', rows: 'm-tl' },
  { name: 'a bot’s chat', route: { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }, box: 'Message Juno', bubble: 'bot-you-content', rows: 'bot-transcript' },
] as const

describe.each(CHATS)('a message sent in $name', ({ route, box, bubble, rows }) => {
  beforeEach(() => { installMatchMedia(); observeSizes() })
  afterEach(() => { vi.unstubAllGlobals(); delete (Element.prototype as { animate?: unknown }).animate })

  async function open() {
    renderApp({ signedIn: true, sendMs: 200, botSendMs: 200, routes: [{ name: 'home' }, route as Route] })
    const input = await screen.findByPlaceholderText(box === 'Message' ? /^Message/ : box)
    await waitFor(() => expect(document.querySelectorAll(`.${bubble}`).length).toBeGreaterThan(0))
    const content = document.querySelector<HTMLElement>('.m-transcript, .bot-transcript')!
    return { input, view: layout(content.parentElement!) }
  }
  const send = (input: HTMLElement, text: string) => {
    fireEvent.change(input, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  }
  const sent = (text: string) => [...document.querySelectorAll(`.${bubble}`)].filter((element) => element.textContent?.includes(text))

  it('pops in once, and its saved copy plays nothing again', async () => {
    const { on } = record(240)
    const { input } = await open()
    expect(on(bubble)).toEqual([])
    send(input, 'Water the beans')
    await waitFor(() => expect(sent('Water the beans')).toHaveLength(1))
    const first = sent('Water the beans')[0]
    expect(on(bubble)).toEqual([{ on: first, props: 'transform transformOrigin', duration: 240 }, { on: first, props: 'opacity', duration: 110 }])
    await waitFor(() => expect(sent('Water the beans')[0]).not.toBe(first), { timeout: 4000 })
    expect(on(bubble)).toHaveLength(2)
  })

  it('goes on in its saved copy when that comes while it pops', async () => {
    const { on } = record(120)
    const { input } = await open()
    send(input, 'Water the beans')
    await waitFor(() => expect(sent('Water the beans')).toHaveLength(1))
    const first = sent('Water the beans')[0]
    await waitFor(() => expect(sent('Water the beans')[0]).not.toBe(first), { timeout: 4000 })
    expect(on(bubble).slice(2).map((played) => played.on)).toEqual([sent('Water the beans')[0], sent('Water the beans')[0]])
  })

  it('takes the chat up by the room it needs', async () => {
    const { on } = record(240)
    const { input, view } = await open()
    resized()
    send(input, 'Water the beans')
    await waitFor(() => expect(sent('Water the beans')).toHaveLength(1))
    expect(on(rows)).toEqual([])
    view.height += 80
    resized()
    expect(on(rows)).toMatchObject([{ props: 'translate', duration: 180 }])
    expect(view.top).toBe(view.height - 500)
  })

  it('just shows where motion is reduced', async () => {
    installMatchMedia((query) => query.includes('reduced-motion'))
    const { on } = record(240)
    const { input, view } = await open()
    send(input, 'Water the beans')
    await waitFor(() => expect(sent('Water the beans')).toHaveLength(1))
    view.height += 80
    resized()
    expect([...on(bubble), ...on(rows)]).toEqual([])
  })
})
