// A card of a bot's own HTML that can't be drawn: its words show instead. Drawing it is botHtmlCardLayout.test.ts's.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerBots } from '../../src/connection/bots'
import { BotHtmlCard } from '../../src/ui/bots/BotHtmlCard'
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
