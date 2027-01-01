// A card of a bot's own HTML that can't be drawn: its words show instead. Drawing it is botHtmlCardLayout.test.ts's.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotFile, ComputerBots } from '../../src/connection/bots'
import { BotHtmlCard } from '../../src/ui/bots/BotHtmlCard'
import { BotLinkOpen } from '../../src/ui/bots/BotImages'
import { resetAppletFreezeGuard } from '../../src/ui/timeline/AppletCard'

const card = (messageId: string) => <BotHtmlCard card={{ type: 'html', title: 'Trip', html: '<table><tr><td>Rome</td><td>3 days</td></tr></table>' }} bots={{} as ComputerBots} botId="bot-1" messageId={messageId} place={0} />

beforeEach(() => {
  cleanup()
  localStorage.clear()
  resetAppletFreezeGuard()
})

describe('a card of a bot’s own HTML', () => {
  it('shows its words when its page never says how large it is', async () => {
    vi.useFakeTimers()
    try {
      const { container } = render(card('m1'))
      const frame = container.querySelector('iframe')!
      // Closed off: no origin of the app's, and only the page's own script.
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
      expect(frame.srcdoc).toContain("default-src 'none'")
      expect(screen.queryByText('Rome 3 days')).not.toBeInTheDocument()
      await act(() => vi.advanceTimersByTimeAsync(10_000))
      expect(screen.getByText('Rome 3 days')).toBeInTheDocument()
      expect(container.querySelector('iframe')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes only its own page’s word for its size', () => {
    const { container } = render(card('m2'))
    const frame = container.querySelector('iframe')!
    const say = (source: Window | null, data: unknown) => act(() => { window.dispatchEvent(new MessageEvent('message', { source, data })) })
    say(window, { height: 300, width: 300, inner: 300, fresh: true })
    say(frame.contentWindow, { height: 'tall', width: 300, inner: 300 })
    expect(frame.style.height).toBe('0px')
    say(frame.contentWindow, { height: 120, width: 300, inner: 300, fresh: true })
    expect(frame.style.height).toBe('120px')
    // Opened again later, it has that height from the start.
    expect(JSON.parse(localStorage.getItem('mousse.cards.heights')!)).toContainEqual(['card/bot-1/m2/0', 120])
  })

  it('waits for a tap once the app closed while it was being drawn', () => {
    localStorage.setItem('mousse.applets.starting', JSON.stringify(['card/bot-1/m3/0']))
    const { container } = render(card('m3'))
    expect(screen.getByText('Rome 3 days')).toBeInTheDocument()
    expect(container.querySelector('iframe')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show as a card' }))
    expect(container.querySelector('iframe')).toBeInTheDocument()
    expect(screen.queryByText('Rome 3 days')).not.toBeInTheDocument()
  })
})

describe('the pictures of a card', () => {
  const PICTURE = { mime: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) }
  const shown = (bots: unknown, messageId: string, open = true) => (
    <BotLinkOpen.Provider value={open}>
      <BotHtmlCard card={{ type: 'html', html: '<img src="https://pictures.example/a.png"><img src="https://pictures.example/b.png">' }} bots={bots as ComputerBots} botId="bot-1" messageId={messageId} place={0} />
    </BotLinkOpen.Provider>
  )

  it('are asked for only while the link is open, and one on its way is not asked for again when the link drops', async () => {
    const answers: Array<(file: BotFile) => void> = []
    const webPicture = vi.fn(() => new Promise<BotFile>((resolve) => { answers.push(resolve) }))
    const bots = { webPicture }
    const { rerender } = render(shown(bots, 'p1', false))
    await act(async () => {})
    expect(webPicture).not.toHaveBeenCalled()
    rerender(shown(bots, 'p1'))
    await act(async () => {})
    expect(webPicture).toHaveBeenCalledTimes(2)
    rerender(shown(bots, 'p1', false))
    rerender(shown(bots, 'p1'))
    await act(async () => {})
    expect(webPicture).toHaveBeenCalledTimes(2)
    await act(async () => { for (const answer of answers) answer(PICTURE) })
    rerender(shown(bots, 'p1', false))
    rerender(shown(bots, 'p1'))
    await act(async () => {})
    expect(webPicture).toHaveBeenCalledTimes(2)
  })

  it('are asked for once more when what was on its way before the link dropped ended in nothing', async () => {
    const fail: Array<() => void> = []
    const webPicture = vi.fn(() => new Promise<BotFile>((_resolve, reject) => { fail.push(() => reject(new Error('gone'))) }))
    const bots = { webPicture }
    const { rerender } = render(shown(bots, 'p2'))
    await act(async () => {})
    rerender(shown(bots, 'p2', false))
    rerender(shown(bots, 'p2'))
    await act(async () => { for (const one of fail.splice(0)) one() })
    expect(webPicture).toHaveBeenCalledTimes(4)
    await act(async () => { for (const one of fail.splice(0)) one() })
    expect(webPicture).toHaveBeenCalledTimes(4)
  })

  it('are let go of once the card is far from the screen', async () => {
    const observers: Array<(near: boolean) => void> = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { observers.push((near) => callback([{ isIntersecting: near }])) }
      observe() {}
      disconnect() {}
    })
    const say = (near: boolean) => act(async () => { for (const one of observers) one(near) })
    const states: unknown[] = []
    try {
      const webPicture = vi.fn(async () => PICTURE)
      const bots = { webPicture }
      const { container } = render(shown(bots, 'p3'))
      await say(true)
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)) })
      const node = container.querySelector('.bot-html')!
      // The hook's map of pictures, as React keeps it for the card.
      const maps = () => {
        const fiber = Object.entries(node).find(([name]) => name.startsWith('__reactFiber'))![1] as { return: { memoizedState: unknown } }
        states.length = 0
        for (let hook = fiber.return.memoizedState as { memoizedState: unknown; next: unknown } | null; hook; hook = hook.next as typeof hook) if (hook.memoizedState instanceof Map) states.push(hook.memoizedState.size)
        return states
      }
      expect(maps()).toEqual([2])
      await say(false)
      expect(maps()).toEqual([0])
      // Back again, those still kept show without a read.
      await say(true)
      expect(maps()).toEqual([2])
      expect(webPicture).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
