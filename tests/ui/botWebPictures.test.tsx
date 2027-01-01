// Pictures from the web in a bot's chat: read by the bot's computer for the message that shows them, never loaded by the
// phone, and a link wherever they can't be.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BotsUnsupportedError, parseBotMessage, SessionBots, WebPictureError, type BotRemoteGalleryCard, type ComputerBots } from '../../src/connection/bots'
import { isBotRead } from '../../src/connection/computerStore'
import { NetError } from '../../src/net/errors'
import { BotCards } from '../../src/ui/bots/BotCards'
import { BotImageMessage, BotLinkOpen, BotMarkdownImage, BotWebPictures, resetBotFileImages } from '../../src/ui/bots/BotImages'
import { openLink } from '../../src/ui/timeline/actions'

vi.mock('../../src/ui/timeline/actions', async (original) => ({ ...(await original<typeof import('../../src/ui/timeline/actions')>()), openLink: vi.fn(async () => true) }))

const LAKE = 'https://pictures.example/lake.jpg'
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const picture = async () => ({ mime: 'image/png', bytes: PNG })

beforeEach(() => {
  cleanup()
  resetBotFileImages()
  vi.mocked(openLink).mockClear()
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shot'), revokeObjectURL: vi.fn() })
})

/** A reply's picture, drawn in the words of `message`: a posted one of the bot, '' while it is written, or someone else's. */
const inWords = (bots: Partial<ComputerBots>, message: string | undefined, src = LAKE, alt = 'Lake') => (
  <BotImageMessage.Provider value={{ id: 'm1', pictures: { [LAKE]: { width: 1600, height: 1000 } } }}>
    <BotWebPictures.Provider value={message}><BotMarkdownImage src={src} alt={alt} bots={bots as ComputerBots} botId="bot-1" /></BotWebPictures.Provider>
  </BotImageMessage.Provider>
)

describe('a picture from the web in a bot’s words', () => {
  it('is read by the bot’s computer for the message that shows it, in the shape the message says', async () => {
    const webPicture = vi.fn(picture)
    const { container } = render(inWords({ webPicture }, 'm1', `${LAKE}#top`))
    const open = await within(container).findByRole('button', { name: 'Open image: Lake' })
    expect(webPicture).toHaveBeenCalledWith('bot-1', 'm1', LAKE, { width: 960 })
    expect(open).toHaveClass('is-sized')
    expect(open.style.getPropertyValue('--w')).toBe('1600')
    // The website never hears from the phone.
    expect(container.innerHTML).not.toContain('pictures.example')
  })

  it('waits in its box while the reply is written: a computer hands over only what a posted message shows', async () => {
    const webPicture = vi.fn(picture)
    const { container, rerender } = render(inWords({ webPicture }, ''))
    await act(async () => {})
    expect(webPicture).not.toHaveBeenCalled()
    expect(container.querySelector('.bot-image.is-empty')).toBeInTheDocument()
    rerender(inWords({ webPicture }, 'm1'))
    expect(await within(container).findByRole('button', { name: 'Open image: Lake' })).toBeInTheDocument()
  })

  it('is a link in anyone else’s words, over http, and on a phone that can’t ask for it', () => {
    const webPicture = vi.fn(picture)
    render(<>{inWords({ webPicture }, undefined, LAKE, 'Mine')}{inWords({ webPicture }, 'm1', 'http://pictures.example/a.png', 'Plain')}{inWords({}, 'm1', LAKE, 'Old phone')}</>)
    for (const name of ['Mine', 'Plain', 'Old phone']) expect(screen.getByRole('link', { name })).toHaveClass('bot-image-link')
    fireEvent.click(screen.getByRole('link', { name: 'Mine' }))
    expect(openLink).toHaveBeenCalledWith(LAKE)
    expect(webPicture).not.toHaveBeenCalled()
  })

  it('stays a link from an older computer, which is asked once', async () => {
    const webPicture = vi.fn(async () => { throw new BotsUnsupportedError() })
    const bots = { webPicture }
    render(inWords(bots, 'm1'))
    expect(await screen.findByRole('link', { name: 'Lake' })).toHaveClass('bot-image-link')
    vi.useFakeTimers()
    try {
      await act(() => vi.advanceTimersByTimeAsync(60_000))
    } finally {
      vi.useRealTimers()
    }
    expect(webPicture).toHaveBeenCalledTimes(1)
  })

  it('shows once that computer was updated, when the link to it is back', async () => {
    const webPicture = vi.fn(async (): Promise<{ mime: string; bytes: Uint8Array }> => { throw new BotsUnsupportedError() })
    const bots = { webPicture }
    const chat = (open: boolean) => <BotLinkOpen.Provider value={open}>{inWords(bots, 'm1')}</BotLinkOpen.Provider>
    const { rerender } = render(chat(true))
    await screen.findByRole('link', { name: 'Lake' })
    rerender(chat(false))
    webPicture.mockImplementation(picture)
    await act(async () => {})
    expect(webPicture).toHaveBeenCalledTimes(1)
    rerender(chat(true))
    expect(await screen.findByRole('button', { name: 'Open image: Lake' })).toBeInTheDocument()
  })

  it('a badge its website didn’t give is a link, asked for again when it next comes near', async () => {
    const seen: Array<{ target: Element; say(near: boolean): void }> = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe(target: Element) { seen.push({ target, say: (near) => act(() => this.callback([{ isIntersecting: near }])) }) }
      disconnect() {}
    })
    try {
      const webPicture = vi.fn(async (): Promise<{ mime: string; bytes: Uint8Array }> => { throw new WebPictureError('web_unreachable') })
      const message = { id: 'm1', pictures: { [LAKE]: { width: 90, height: 20 } } }
      const { container } = render(<BotImageMessage.Provider value={message}><BotWebPictures.Provider value="m1">Status <BotMarkdownImage src={LAKE} alt="Lake" bots={{ webPicture } as unknown as ComputerBots} botId="bot-1" /> today</BotWebPictures.Provider></BotImageMessage.Provider>)
      expect(container.querySelector('.is-in-line')).toBeInTheDocument()
      seen.at(-1)!.say(true)
      const link = await screen.findByRole('link', { name: 'Lake' })
      expect(seen.at(-1)!.target).toBe(link)
      seen.at(-1)!.say(false)
      webPicture.mockImplementation(picture)
      seen.at(-1)!.say(true)
      await vi.waitFor(() => expect(webPicture).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(screen.queryByRole('link', { name: 'Lake' })).not.toBeInTheDocument())
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps its box when its website doesn’t give it, opens it in the browser, and is not asked for again at once', async () => {
    const webPicture = vi.fn(async () => { throw new WebPictureError('web_refused') })
    vi.useFakeTimers()
    try {
      render(inWords({ webPicture }, 'm1'))
      await act(() => vi.advanceTimersByTimeAsync(60_000))
    } finally {
      vi.useRealTimers()
    }
    expect(webPicture).toHaveBeenCalledTimes(1)
    const box = screen.getByRole('link', { name: "Lake (can't be shown here). Open in browser" })
    expect(box).toHaveClass('is-sized', 'is-failed')
    fireEvent.click(box)
    expect(openLink).toHaveBeenCalledWith(LAKE)
  })

  it('holds up no picture of the computer’s own while websites are slow', async () => {
    const webPicture = vi.fn(() => new Promise<never>(() => undefined))
    const bots = { webPicture, file: vi.fn(picture) }
    render(<>
      {['1', '2', '3', '4'].map((n) => <div key={n}>{inWords(bots, 'm1', `https://pictures.example/${n}.jpg`, n)}</div>)}
      {inWords(bots, 'm1', '/home/me/.mousse/profiles/p1/bots/files/bot-1/a.png', 'Chart')}
    </>)
    expect(await screen.findByRole('button', { name: 'Open image: Chart' })).toBeInTheDocument()
    expect(webPicture).toHaveBeenCalledTimes(3)
  })
})

describe('a card’s pictures', () => {
  const card: BotRemoteGalleryCard = { type: 'gallery', files: [{ name: 'a.jpg', caption: 'First', web: 'https://pictures.example/a.jpg' }, { name: 'b.png', caption: 'Second', index: 0 }, { name: 'c.jpg', web: 'https://pictures.example/c.jpg' }, { name: 'notes.txt' }] }

  it('show from the web and the message’s files together, in the bot’s order', async () => {
    const webPicture = vi.fn(picture)
    const attachment = vi.fn(async () => ({ mimeType: 'image/png', bytes: PNG }))
    render(<BotCards cards={[card]} bots={{ webPicture, attachment } as unknown as ComputerBots} botId="bot-1" messageId="m1" />)
    await screen.findByRole('button', { name: 'Open image: c.jpg' })
    await screen.findByRole('button', { name: 'Open image: Second' })
    expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Open image: First', 'Open image: Second', 'Open image: c.jpg'])
    expect(webPicture).toHaveBeenCalledWith('bot-1', 'm1', 'https://pictures.example/a.jpg', { width: 480 })
    expect(attachment).toHaveBeenCalledTimes(1)
    // Any other file is its name, as before.
    expect(screen.getByText('notes.txt')).toHaveClass('bot-file-pill')
  })

  it('are read from the message as the computer sends them: an https address, or the bot’s own HTML', () => {
    const message = parseBotMessage({
      id: 'm1', seq: 1, at: '2027-01-01T10:00:00Z', author: 'bot', kind: 'text', text: 'Here.', chips: [],
      cards: [
        { type: 'gallery', files: [{ name: 'a.jpg', web: 'https://pictures.example/a.jpg' }, { name: 'b.jpg', web: 'http://pictures.example/b.jpg' }, { name: 'c.jpg', web: 7 }] },
        { type: 'html', title: 'Trip', html: '<p>Rome</p>' },
        { type: 'html', html: 'x'.repeat(24 * 1024 + 1) },
        { type: 'html', title: 'Empty' },
      ],
    })
    expect(message?.cards).toEqual([
      { type: 'gallery', files: [{ name: 'a.jpg', web: 'https://pictures.example/a.jpg' }, { name: 'b.jpg' }, { name: 'c.jpg' }] },
      { type: 'html', title: 'Trip', html: '<p>Rome</p>' },
    ])
  })
})

describe('reading a picture from the web from its bot’s computer', () => {
  const page = 40 * 1024
  /** A computer that answers `version` for the method, and `answer` for each read. */
  function computer(version: number | undefined, answer: (params: Record<string, unknown>) => unknown) {
    const calls: Array<Record<string, unknown>> = []
    const bots = new SessionBots(async (method, params) => {
      if (method === 'net.info') return { bots: version ? { 'bots.chat.webPicture': version } : {} }
      expect(method).toBe('bots.chat.webPicture')
      calls.push(params)
      return answer(params)
    })
    return { bots, calls }
  }
  const bytes = Uint8Array.from({ length: page + 10 }, (_, index) => index % 251)
  const pageAt = (offset: number) => ({ mime: 'image/jpeg', size: bytes.length, offset, dataB64: btoa(String.fromCharCode(...bytes.subarray(offset, offset + page))) })

  it('asks for the message’s picture page by page, and for its width only where the computer draws one', async () => {
    const older = computer(1, ({ offset = 0 }) => pageAt(offset as number))
    expect(await older.bots.webPicture('bot-1', 'm1', `${LAKE}#top`, { width: 480 })).toEqual({ mime: 'image/jpeg', bytes })
    expect(older.calls).toEqual([{ botId: 'bot-1', messageId: 'm1', src: LAKE }, { botId: 'bot-1', messageId: 'm1', src: LAKE, offset: page }])
    const newer = computer(2, () => ({ mime: 'image/webp', size: 3, offset: 0, dataB64: 'AQID', thumb: { of: 'a' } }))
    expect(await newer.bots.webPicture('bot-1', 'm1', LAKE, { width: 480 })).toEqual({ mime: 'image/webp', bytes: new Uint8Array([1, 2, 3]), drawn: true })
    expect(newer.calls).toEqual([{ botId: 'bot-1', messageId: 'm1', src: LAKE, width: 480 }])
    // It waits for the link while it comes back, as other reads do.
    expect(isBotRead('webPicture', [])).toBe(true)
  })

  it('never asks for an address that is not https, nor shows what is no picture or too large', async () => {
    const svg = computer(2, () => ({ mime: 'image/svg+xml', size: 3, offset: 0, dataB64: 'AQID' }))
    await expect(svg.bots.webPicture('bot-1', 'm1', 'http://pictures.example/a.png')).rejects.toThrow('can’t be shown')
    expect(svg.calls).toEqual([])
    await expect(svg.bots.webPicture('bot-1', 'm1', LAKE)).rejects.toThrow('can’t be shown')
    const large = computer(2, () => ({ mime: 'image/png', size: 8 * 1024 * 1024 + 1, offset: 0, dataB64: 'AQID' }))
    await expect(large.bots.webPicture('bot-1', 'm1', LAKE)).rejects.toThrow('larger than 8 MB')
  })

  it('asks a computer that had no such method what it can do again after a while', async () => {
    let version: number | undefined
    const asked: string[] = []
    const bots = new SessionBots(async (method) => {
      asked.push(method)
      return method === 'net.info' ? { bots: version ? { 'bots.chat.webPicture': version } : {} } : { mime: 'image/png', size: 3, offset: 0, dataB64: 'AQID' }
    })
    vi.useFakeTimers()
    try {
      await expect(bots.webPicture('bot-1', 'm1', LAKE)).rejects.toBeInstanceOf(BotsUnsupportedError)
      version = 2
      await expect(bots.webPicture('bot-1', 'm1', LAKE)).rejects.toBeInstanceOf(BotsUnsupportedError)
      expect(asked).toEqual(['net.info'])
      vi.advanceTimersByTime(61_000)
      // All that ask at once take the newer answer.
      const shown = { mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) }
      expect(await Promise.all([bots.webPicture('bot-1', 'm1', LAKE), bots.webPicture('bot-1', 'm1', `${LAKE}?2`), bots.webPicture('bot-1', 'm2', LAKE)])).toEqual([shown, shown, shown])
      expect(asked.filter((method) => method === 'net.info')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells a website that gave nothing from a computer that can’t ask', async () => {
    const refused = computer(2, () => { throw new NetError('conflict', undefined, { reason: 'web_not_picture' }) })
    await expect(refused.bots.webPicture('bot-1', 'm1', LAKE)).rejects.toBeInstanceOf(WebPictureError)
    const older = computer(undefined, () => { throw new NetError('forbidden') })
    await expect(older.bots.webPicture('bot-1', 'm1', LAKE)).rejects.toBeInstanceOf(BotsUnsupportedError)
    // One from before `net.info` refuses even that; a link that failed says nothing of the computer.
    const refuse = vi.fn(async () => { throw new NetError('forbidden') })
    await expect(new SessionBots(refuse).webPicture('bot-1', 'm1', LAKE)).rejects.toBeInstanceOf(BotsUnsupportedError)
    expect(refuse).toHaveBeenCalledTimes(1)
    const away = new SessionBots(async () => { throw new NetError('unavailable') })
    await expect(away.webPicture('bot-1', 'm1', LAKE)).rejects.not.toBeInstanceOf(BotsUnsupportedError)
  })
})
