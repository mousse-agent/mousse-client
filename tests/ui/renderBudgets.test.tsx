import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BotImageFiles, BOT_IMAGE_LIMITS, resetBotFileImages, scaledThumbnail, UNOBSERVED_NEAR } from '../../src/ui/bots/BotImages'
import { BoundedCache } from '../../src/ui/lib/boundedCache'
import { encodeBoundedLists } from '../../src/connection/computerStore'
import type { ComputerLists, ListThread } from '../../src/connection/types'
import { LONG_TEXT, Markdown, markdownTokens, parseMarkdown, shortenedText } from '../../src/ui/timeline/Markdown'

const thread = (id: number, extra: Partial<ListThread> = {}): ListThread => ({
  id: `t${id}`, title: `Thread ${id}`, createdAt: id, updatedAt: id, order: id, pinned: false, settled: true, started: true, ...extra,
})
const lists = (threads: ListThread[]): ComputerLists => ({
  projects: Array.from({ length: 350 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }) as never),
  threads,
  chats: [],
  bots: [],
  status: Object.fromEntries(threads.map((t) => [t.id, 'running' as never])),
  receivedAt: 1,
})

describe('BoundedCache', () => {
  it('drops the least recently used past its entry and size limits', () => {
    const cache = new BoundedCache<string, string>(3, 10, (_key, value) => value.length)
    cache.set('a', 'xx'); cache.set('b', 'xx'); cache.set('c', 'xx')
    cache.get('a')
    cache.set('d', 'xx')
    expect(cache.get('b')).toBeUndefined()
    expect(cache.get('a')).toBe('xx')
    cache.set('e', 'xxxxxxxx')
    expect(cache.totalSize).toBeLessThanOrEqual(10)
    cache.set('huge', 'x'.repeat(11))
    expect(cache.get('huge')).toBeUndefined()
  })
})

describe('saved lists', () => {
  it('keep pinned and recent threads within the count and byte limits', () => {
    const threads = Array.from({ length: 1000 }, (_, i) => thread(i, { pinned: i === 3 }))
    const saved = JSON.parse(encodeBoundedLists(lists(threads))) as ComputerLists
    expect(saved.threads).toHaveLength(400)
    expect(saved.threads[0].id).toBe('t3')
    expect(saved.threads[1].id).toBe('t999')
    expect(saved.projects).toHaveLength(300)
    expect(Object.keys(saved.status)).toHaveLength(400)
  })

  it('halves threads until the text fits the byte limit', () => {
    const threads = Array.from({ length: 400 }, (_, i) => thread(i, { title: 'x'.repeat(2000) }))
    const text = encodeBoundedLists(lists(threads))
    expect(text.length).toBeLessThanOrEqual(512 * 1024)
    expect((JSON.parse(text) as ComputerLists).threads.length).toBe(200)
  })
})

describe('saved lists under byte pressure', () => {
  it('keep the pinned threads and fit the budget across every collection', () => {
    const threads = [thread(1, { pinned: true }), thread(2, { pinned: true }), ...Array.from({ length: 50 }, (_, i) => thread(100 + i))]
    const big = { ...lists(threads), projects: Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, name: 'x'.repeat(2000) }) as never) }
    const limits = { threads: 400, chats: 100, projects: 300, bots: 64, bytes: 20_000 }
    const text = encodeBoundedLists(big, limits)
    expect(text.length).toBeLessThanOrEqual(limits.bytes)
    const saved = JSON.parse(text) as ComputerLists
    expect(saved.threads.slice(0, 2).map((t) => t.id)).toEqual(['t2', 't1'])
  })

  it('trim the projects taking the room before any pinned thread', () => {
    const threads = [thread(1, { pinned: true }), thread(2, { pinned: true }), thread(3)]
    const big = { ...lists(threads), projects: Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, name: 'x'.repeat(1000) }) as never) }
    const limits = { threads: 400, chats: 100, projects: 300, bots: 64, bytes: 4_000 }
    const text = encodeBoundedLists(big, limits)
    expect(text.length).toBeLessThanOrEqual(limits.bytes)
    const saved = JSON.parse(text) as ComputerLists
    expect(saved.threads.map((t) => t.id).sort()).toEqual(['t1', 't2', 't3'])
    expect(saved.projects.length).toBeLessThan(40)
  })
})

/** Every thumbnail reports itself near the screen. */
const allNear = () => vi.stubGlobal('IntersectionObserver', class {
  constructor(private readonly report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
  observe() { this.report([{ isIntersecting: true }]) }
  disconnect() {}
})

describe('bot images', () => {
  afterEach(() => { resetBotFileImages(); vi.unstubAllGlobals() })

  it('keep every shown thumbnail when the byte budget is passed', async () => {
    allNear()
    let urls = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }))
    const size = 1.5 * 1024 * 1024
    const count = Math.ceil(BOT_IMAGE_LIMITS.bytes / size) + 1
    const bots = { attachment: async () => ({ bytes: new Uint8Array(size), mimeType: 'image/png' }) } as never
    const files = Array.from({ length: count }, (_, i) => ({ name: `p${i}.png`, image: true }))
    render(<BotImageFiles files={files as never} bots={bots} botId="b" messageId="m" />)
    await waitFor(() => expect(document.querySelectorAll('.bot-images img')).toHaveLength(count))
  })

  it('let over-budget pictures go when their thumbnails leave the screen', async () => {
    allNear()
    const revoked: string[] = []
    let urls = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: (url: string) => { revoked.push(url) } }))
    const size = 1.5 * 1024 * 1024
    const count = Math.ceil(BOT_IMAGE_LIMITS.bytes / size) + 4
    const bots = { attachment: async () => ({ bytes: new Uint8Array(size), mimeType: 'image/png' }) } as never
    const files = Array.from({ length: count }, (_, i) => ({ name: `p${i}.png`, image: true }))
    const view = render(<BotImageFiles files={files as never} bots={bots} botId="b" messageId="m2" />)
    await waitFor(() => expect(document.querySelectorAll('.bot-images img')).toHaveLength(count))
    expect(revoked).toHaveLength(0)
    view.unmount()
    expect(revoked.length).toBeGreaterThanOrEqual(count - Math.floor(BOT_IMAGE_LIMITS.bytes / size))
  })

  it('keep the whole picture read for a scaled thumbnail for the viewer, so opening it reads nothing again', async () => {
    let urls = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }))
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close() {} }))
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return { drawImage() {} } } async convertToBlob() { return new Blob(['t']) } })
    const attachment = vi.fn(async () => ({ bytes: new Uint8Array(1000), mimeType: 'image/png' }))
    render(<BotImageFiles files={[{ name: 'big.png', image: true }] as never} bots={{ attachment } as never} botId="b" messageId="m3" />)
    await waitFor(() => expect(document.querySelector('.bot-images img')).toBeTruthy())
    expect(attachment).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Open image: big.png/ }))
    const dialog = screen.getByRole('dialog', { name: 'big.png' })
    expect(dialog.querySelector('.m-tl-lightbox > img')?.getAttribute('src')).toMatch(/^blob:/)
    expect(attachment).toHaveBeenCalledTimes(1)
  })

  it('open the lightbox at once with a spinner while the full picture is read, and say so when it cannot be', async () => {
    let urls = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }))
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close() {} }))
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return { drawImage() {} } } async convertToBlob() { return new Blob(['t']) } })
    let refuse!: (error: Error) => void
    const attachment = vi.fn()
      // Drawn smaller by the computer: the viewer reads the whole picture.
      .mockImplementationOnce(async () => ({ bytes: new Uint8Array(1000), mimeType: 'image/png', drawn: true }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { refuse = reject }))
    render(<BotImageFiles files={[{ name: 'big.png', image: true }] as never} bots={{ attachment } as never} botId="b" messageId="m5" />)
    await waitFor(() => expect(document.querySelector('.bot-images img')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Open image: big.png/ }))
    const dialog = screen.getByRole('dialog', { name: 'big.png' })
    expect(within(dialog).getByRole('status')).toHaveTextContent('Loading image')
    await waitFor(() => expect(attachment).toHaveBeenCalledTimes(2))
    refuse(new Error('gone'))
    await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent("This image can't be shown"))
    expect(screen.getByRole('dialog', { name: 'big.png' })).toBeInTheDocument()
  })

  it('make no picture address when the viewer closes before the full picture is read, and let go of one read in time', async () => {
    let urls = 0
    const revoked: string[] = []
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: (url: string) => { revoked.push(url) } }))
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close() {} }))
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return { drawImage() {} } } async convertToBlob() { return new Blob(['t']) } })
    const reads: Array<(value: { bytes: Uint8Array; mimeType: string }) => void> = []
    const attachment = vi.fn()
      .mockImplementationOnce(async () => ({ bytes: new Uint8Array(1000), mimeType: 'image/png', drawn: true }))
      .mockImplementation(() => new Promise((resolve) => { reads.push(resolve) }))
    render(<BotImageFiles files={[{ name: 'big.png', image: true }] as never} bots={{ attachment } as never} botId="b" messageId="m6" />)
    await waitFor(() => expect(document.querySelector('.bot-images img')).toBeTruthy())
    const open = () => fireEvent.click(screen.getByRole('button', { name: /Open image: big.png/ }))
    const full = { bytes: new Uint8Array(1000), mimeType: 'image/png' }

    // Closed before the read ends: no address is made for it.
    open()
    await waitFor(() => expect(reads).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Close image' }))
    const before = urls
    reads[0](full)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(urls).toBe(before)

    // Nobody saw it drawn, so it was not kept: opened again, it is read again, and its address is let go once.
    open()
    await waitFor(() => expect(reads).toHaveLength(2))
    reads[1](full)
    const shown = await waitFor(() => {
      const src = screen.getByRole('dialog', { name: 'big.png' }).querySelector('.m-tl-lightbox > img')?.getAttribute('src')
      expect(src).toMatch(/^blob:/)
      return src!
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close image' }))
    expect(revoked.filter((url) => url === shown)).toHaveLength(1)
  })

  it('read only the pictures near the screen, a few at a time, within the budget', async () => {
    let urls = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }))
    // The first 10 thumbnails are near the screen; the rest are far below.
    let observed = 0
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private readonly report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { const near = observed++ < 10; this.report([{ isIntersecting: near }]) }
      disconnect() {}
    })
    const size = 1.5 * 1024 * 1024
    let active = 0
    let most = 0
    const attachment = vi.fn(async () => {
      most = Math.max(most, ++active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active--
      return { bytes: new Uint8Array(size), mimeType: 'image/png' }
    })
    const files = Array.from({ length: 70 }, (_, i) => ({ name: `p${i}.png`, image: true }))
    render(<BotImageFiles files={files as never} bots={{ attachment } as never} botId="b" messageId="m4" />)
    await waitFor(() => expect(document.querySelectorAll('.bot-images img')).toHaveLength(10))
    expect(attachment).toHaveBeenCalledTimes(10)
    expect(most).toBeLessThanOrEqual(3)
  })

  it('never start queued reads after their chat is closed', async () => {
    allNear()
    let urls = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }))
    const attachment = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { bytes: new Uint8Array(10), mimeType: 'image/png' }
    })
    const files = Array.from({ length: 70 }, (_, i) => ({ name: `p${i}.png`, image: true }))
    const view = render(<BotImageFiles files={files as never} bots={{ attachment } as never} botId="b" messageId="m5" />)
    view.unmount()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(attachment.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('read a bounded number where the webview cannot tell what is on screen, the rest on a tap', async () => {
    let urls = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${urls++}`, revokeObjectURL: () => undefined }))
    const attachment = vi.fn(async () => ({ bytes: new Uint8Array(1.5 * 1024 * 1024), mimeType: 'image/png' }))
    const files = Array.from({ length: 30 }, (_, i) => ({ name: `p${i}.png`, image: true }))
    render(<BotImageFiles files={files as never} bots={{ attachment } as never} botId="b" messageId="m6" />)
    await waitFor(() => expect(document.querySelectorAll('.bot-images img')).toHaveLength(UNOBSERVED_NEAR))
    expect(attachment).toHaveBeenCalledTimes(UNOBSERVED_NEAR)
    expect(UNOBSERVED_NEAR * 1.5 * 1024 * 1024).toBeLessThanOrEqual(BOT_IMAGE_LIMITS.bytes)
    fireEvent.click(screen.getByRole('button', { name: 'Load image: p29.png' }))
    await waitFor(() => expect(document.querySelectorAll('.bot-images img')).toHaveLength(UNOBSERVED_NEAR + 1))
  })

  it('close the decoded bitmap when drawing the thumbnail fails', async () => {
    const close = vi.fn()
    vi.stubGlobal('createImageBitmap', async () => ({ width: 4000, height: 3000, close }))
    vi.stubGlobal('OffscreenCanvas', class { getContext() { return { drawImage() { throw new Error('draw') } } } })
    expect(await scaledThumbnail(new Blob(['x']))).toBeUndefined()
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('long Markdown', () => {
  it('draws a long settled text in part with a button for the rest', () => {
    const text = Array.from({ length: 800 }, (_, i) => `Paragraph ${i} ${'word '.repeat(10)}`).join('\n\n')
    expect(text.length).toBeGreaterThan(LONG_TEXT)
    const plain = render(<Markdown text={text} />)
    // Not asked to shorten (a bot chat, where Find in chat searches the text): drawn in full.
    expect(screen.getByText(/Paragraph 799/)).toBeTruthy()
    plain.unmount()
    render(<Markdown text={text} shorten />)
    expect(screen.queryByText(/Paragraph 799/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Show full message/ }))
    expect(screen.getByText(/Paragraph 799/)).toBeTruthy()
  })

  it('never cuts inside a code block, so Copy copies all of it', () => {
    const prose = 'Some words here.\n\n'.repeat(200)
    const text = prose + '~~~~\n' + 'line\n'.repeat(3000) + '~~~~\nafter'
    expect(shortenedText(text, 8_000)).toBe(prose.trimEnd())
    // A tilde block closed by backticks is still open: the cut still moves before it.
    const mixed = prose + '~~~\n' + 'a\n```\n'.repeat(2000) + '~~~\nafter'
    expect(shortenedText(mixed, 8_000)).toBe(prose.trimEnd())
  })

  it('never cuts a code block inside a quote', () => {
    const prose = 'Some words here.\n\n'.repeat(200)
    const quoted = '> Quoted code:\n>\n> ```\n' + '> line\n'.repeat(3000) + '> ```\n'
    expect(shortenedText(prose + quoted + '\nafter', 8_000)).toBe(prose.trimEnd())
  })

  it('draws a reply that is mostly one long code block in full', () => {
    expect(shortenedText('```\n' + 'line\n'.repeat(3000) + '```\nafter', 8_000)).toBeUndefined()
  })

  it('reuses parsed tokens across mounts', () => {
    markdownTokens.clear()
    const first = parseMarkdown('# Hello')
    expect(parseMarkdown('# Hello')).toBe(first)
    parseMarkdown('streaming', false)
    expect(markdownTokens.size).toBe(1)
  })
})
