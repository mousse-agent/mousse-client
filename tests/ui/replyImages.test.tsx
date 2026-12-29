import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NetError } from '../../src/net/errors'
import { readMessageImage, readReplyImage, REPLY_IMAGE_PIECE_BYTES } from '../../src/connection/threadPictures'
import { Markdown } from '../../src/ui/timeline/Markdown'
import { MessageAttachmentImage } from '../../src/ui/timeline/ReplyImages'
import { ReplyImageMessage, ReplyPictures, ThreadPicturesContext, localImagePath, type ThreadPictureSource } from '../../src/ui/timeline/replyImageSources'
import { nextPicture, pictureFailure, resetPictures } from '../../src/ui/timeline/pictureStore'
import { ImageGalleryContext } from '../../src/ui/timeline/ImageLightbox'
import { threadImages } from '../../src/ui/timeline/format'
import { toChatItem } from '../../src/connection/timelineItems'
import { safeHref } from '../../src/ui/timeline/actions'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

let urls = 0
beforeEach(() => {
  urls = 0
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:picture-${urls++}`, revokeObjectURL: () => undefined }))
})
afterEach(() => {
  cleanup()
  resetPictures()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('localImagePath', () => {
  it('reads full paths and file: URLs of picture files, and nothing else', () => {
    expect(localImagePath('/tmp/usage-tab.png')).toBe('/tmp/usage-tab.png')
    expect(localImagePath('/tmp/my%20shot.JPG')).toBe('/tmp/my shot.JPG')
    expect(localImagePath('C:%5Cshots%5Cpage.png')).toBe('C:\\shots\\page.png')
    expect(localImagePath('file:///C:/photo.webp')).toBe('C:/photo.webp')
    expect(localImagePath('file:///home/me/a.gif')).toBe('/home/me/a.gif')
    expect(localImagePath('file://server/share/a.png')).toBeNull()
    expect(localImagePath('//server/share/a.png')).toBeNull()
    expect(localImagePath('shots/a.png')).toBeNull()
    expect(localImagePath('/tmp/drawing.svg')).toBeNull()
    expect(localImagePath('https://example.com/a.png')).toBeNull()
  })
})

describe('readReplyImage', () => {
  it('reads the file in pieces from the start and joins them', async () => {
    const calls: Array<Record<string, unknown>> = []
    const picture = await readReplyImage(async (method, params) => {
      calls.push({ method, ...params })
      const offset = params.offset as number
      const piece = PNG.slice(offset, offset + 8)
      return { mimeType: 'image/png', size: PNG.length, offset, mtimeMs: 5, data: b64(piece) }
    }, 't1', 'm1', '/tmp/usage-tab.png')
    expect(picture.mimeType).toBe('image/png')
    expect([...picture.bytes]).toEqual([...PNG])
    expect(calls).toEqual([
      { method: 'thread.replyImage', threadId: 't1', messageId: 'm1', src: '/tmp/usage-tab.png', offset: 0, length: REPLY_IMAGE_PIECE_BYTES },
      { method: 'thread.replyImage', threadId: 't1', messageId: 'm1', src: '/tmp/usage-tab.png', offset: 8, length: REPLY_IMAGE_PIECE_BYTES },
    ])
  })

  it('refuses a file that changed between pieces, an SVG, and one over the limit', async () => {
    let mtime = 1
    await expect(readReplyImage(async (_m, params) => ({ mimeType: 'image/png', size: PNG.length, offset: params.offset, mtimeMs: mtime++, data: b64(PNG.slice(params.offset as number, (params.offset as number) + 4)) }), 't', 'm', '/a.png')).rejects.toMatchObject({ code: 'conflict' })
    await expect(readReplyImage(async () => ({ mimeType: 'image/svg+xml', size: 3, offset: 0, data: b64(Uint8Array.from([1, 2, 3])) }), 't', 'm', '/a.png')).rejects.toMatchObject({ code: 'not_an_image' })
    await expect(readReplyImage(async () => ({ mimeType: 'image/png', size: 26 * 1024 * 1024, offset: 0, data: '' }), 't', 'm', '/a.png')).rejects.toMatchObject({ code: 'image_too_large' })
  })

  it('reads a message image by its index', async () => {
    const picture = await readMessageImage(async (method, params) => {
      expect(method).toBe('thread.messageImage')
      expect(params).toEqual({ threadId: 't', messageId: 'u1', index: 1 })
      return { name: 'shot.png', mimeType: 'image/png', data: b64(PNG) }
    }, 't', { messageId: 'u1' }, 1)
    expect([...picture.bytes]).toEqual([...PNG])
    // A queued message's is named by its place in the queue.
    const call = vi.fn(async () => ({ name: 'shot.png', mimeType: 'image/png', data: b64(PNG) }))
    await readMessageImage(call, 't', { queueItemId: 'q1' }, 0)
    expect(call).toHaveBeenCalledWith('thread.messageImage', { threadId: 't', queueItemId: 'q1', index: 0 })
  })
})

describe('images sent from a phone', () => {
  it('reads an image kept as its data URL', async () => {
    const picture = await readMessageImage(async () => ({ name: 'a.jpg', mimeType: 'image/jpeg', data: `data:image/jpeg;base64,${b64(PNG)}` }), 't', { messageId: 'u1' }, 0)
    expect([...picture.bytes]).toEqual([...PNG])
  })

  it('shows an image a message keeps as its data URL', () => {
    const item = toChatItem({ id: 'u1', role: 'user', content: 'Look', timestamp: 1, images: [{ name: 'a.jpg', mimeType: 'image/jpeg', data: `data:image/jpeg;base64,${b64(PNG)}` }] } as never)
    expect(item?.images).toEqual([{ name: 'a.jpg', mimeType: 'image/jpeg', data: b64(PNG) }])
  })
})

describe('picture state', () => {
  it('reads again after a passing failure, and gives up on a lasting one', () => {
    const loading = nextPicture({ step: 'idle' }, { type: 'start' })
    expect(nextPicture(loading, { type: 'failed', reason: 'offline' })).toEqual({ step: 'waiting', reason: 'offline', attempt: 0 })
    expect(nextPicture(loading, { type: 'failed', reason: 'missing' })).toEqual({ step: 'failed', reason: 'missing' })
    expect(nextPicture({ step: 'loading', attempt: 2 }, { type: 'failed', reason: 'busy' })).toEqual({ step: 'failed', reason: 'busy' })
  })

  it('names why from the computer’s code', () => {
    expect(pictureFailure(new NetError('image_not_found'))).toBe('missing')
    expect(pictureFailure(new NetError('peer_offline'))).toBe('offline')
    expect(pictureFailure(new NetError('unknown_method'))).toBe('update')
    expect(pictureFailure(new NetError('conflict'))).toBe('not_picture')
    expect(pictureFailure(new Error('boom'))).toBe('unreadable')
  })
})

const source = (overrides: Partial<ThreadPictureSource> = {}): ThreadPictureSource => ({ prefix: 'node\nthread\n', computer: 'Desk', ...overrides })

function renderReply(text: string, value: ThreadPictureSource, messageId = 'm1') {
  return render(
    <ThreadPicturesContext.Provider value={value}>
      <ReplyImageMessage.Provider value={messageId}>
        <Markdown text={text} />
      </ReplyImageMessage.Provider>
    </ThreadPicturesContext.Provider>,
  )
}

describe('a reply’s picture file', () => {
  it('shows a box while it is read, then the picture, which opens large', async () => {
    let done!: (value: { mimeType: string; bytes: Uint8Array }) => void
    const replyImage = vi.fn(() => new Promise<{ mimeType: string; bytes: Uint8Array }>((resolve) => { done = resolve }))
    renderReply('Here: ![Usage tab](/tmp/usage-tab.png)', source({ replyImage }))
    expect(screen.getByRole('img', { name: 'Usage tab (loading)' })).toHaveAttribute('aria-busy', 'true')
    await waitFor(() => expect(replyImage).toHaveBeenCalledWith('m1', '/tmp/usage-tab.png'))
    await act(async () => done({ mimeType: 'image/png', bytes: PNG }))
    const image = screen.getByRole('img', { name: 'Usage tab' })
    expect(image).toHaveAttribute('src', 'blob:picture-0')
    fireEvent.click(screen.getByRole('button', { name: 'Open image: Usage tab' }))
    expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute('src', 'blob:picture-0')
  })

  it('reads each picture once for every view that shows it', async () => {
    const replyImage = vi.fn(async () => ({ mimeType: 'image/png', bytes: PNG }))
    renderReply('![A](/tmp/a.png) ![A again](/tmp/a.png)', source({ replyImage }))
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Open image/ })).toHaveLength(2))
    expect(replyImage).toHaveBeenCalledTimes(1)
  })

  it('says why when the picture can’t be shown', async () => {
    const replyImage = vi.fn(async () => { throw new NetError('image_not_found') })
    renderReply('![Usage tab](/tmp/usage-tab.png)', source({ replyImage }))
    expect(await screen.findByRole('img', { name: "Usage tab (can't be shown: File not found)" })).toBeInTheDocument()
  })

  it('offers Retry when reading again may help, and reads again on it', async () => {
    let calls = 0
    const replyImage = vi.fn(async () => {
      if (calls++ === 0) throw new Error('garbled')
      return { mimeType: 'image/png', bytes: PNG }
    })
    renderReply('![Usage tab](/tmp/usage-tab.png)', source({ replyImage }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry Usage tab' }))
    expect(await screen.findByRole('img', { name: 'Usage tab' })).toHaveAttribute('src', 'blob:picture-0')
    expect(replyImage).toHaveBeenCalledTimes(2)
  })

  it('offers no Retry for a file that is gone', async () => {
    renderReply('![Usage tab](/tmp/usage-tab.png)', source({ replyImage: async () => { throw new NetError('image_not_found') } }))
    await screen.findByRole('img', { name: "Usage tab (can't be shown: File not found)" })
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull()
  })

  it('says where a slow picture comes from after two seconds, with no spinner', async () => {
    vi.useFakeTimers()
    renderReply('![Usage tab](/tmp/usage-tab.png)', source({ replyImage: () => new Promise(() => {}) }))
    const box = screen.getByRole('img', { name: 'Usage tab (loading)' })
    expect(box.querySelector('.m-spinner')).toBeNull()
    expect(box).not.toHaveTextContent('Loading from Desk')
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(box).toHaveTextContent('Loading from Desk')
  })

  it('reads again after the computer was offline for a moment', async () => {
    vi.useFakeTimers()
    let calls = 0
    const replyImage = vi.fn(async () => {
      if (calls++ === 0) throw new NetError('peer_offline')
      return { mimeType: 'image/png', bytes: PNG }
    })
    renderReply('![Usage tab](/tmp/usage-tab.png)', source({ replyImage }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByRole('img', { name: 'Usage tab (loading)' })).toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(replyImage).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('img', { name: 'Usage tab' })).toHaveAttribute('src', 'blob:picture-0')
  })

  it('shows its name when there is no reply to read it for', () => {
    render(<Markdown text="![Usage tab](/tmp/usage-tab.png)" />)
    expect(screen.getByRole('img', { name: "Usage tab (can't be shown)" })).toBeInTheDocument()
  })

  it('shows a data: picture as it is, and keeps web pictures as before', () => {
    renderReply(`![Dot](data:image/png;base64,${b64(PNG)}) ![Web](https://example.com/a.png)`, source())
    expect(screen.getByRole('img', { name: 'Dot' })).toHaveAttribute('src', `data:image/png;base64,${b64(PNG)}`)
    expect(screen.getByRole('img', { name: 'Web' })).toHaveAttribute('src', 'https://example.com/a.png')
  })

  it('gives a web picture a box from the start, and a tiny one its place in the line once it is known', () => {
    const box = (name: string) => screen.getByRole('img', { name }).closest('.m-md-picture')!
    const arrives = (name: string, width: number, height: number) => {
      const image = screen.getByRole('img', { name })
      Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } })
      fireEvent.load(image)
    }
    const text = '![Photo](https://example.com/photo.png) ![Tick](https://example.com/tick.png) ![Build](https://example.com/badge.svg)'
    renderReply(text, source())
    expect(box('Photo')).not.toHaveClass('is-in-line')
    expect(box('Build')).toHaveClass('is-in-line')
    arrives('Photo', 1600, 900)
    arrives('Tick', 24, 24)
    // The photo is fitted into the box it had, so the words under it stay.
    expect(box('Photo')).not.toHaveClass('is-sized')
    expect(box('Tick')).toHaveClass('is-in-line')
    cleanup()
    // Seen again, it has its own shape before a byte arrives.
    renderReply(text, source())
    expect(box('Photo')).toHaveClass('is-sized')
    expect(box('Tick')).toHaveClass('is-in-line')
    // One that can't be shown says so in its box.
    fireEvent.error(screen.getByRole('img', { name: 'Photo' }))
    expect(box("Photo (can't be shown)")).toHaveClass('is-sized')
  })

  it('has the shape its reply says from the start, and keeps the box it was drawn in', async () => {
    const reply = (known: string[]) => toChatItem({ id: 'm1', role: 'assistant', content: 'A ![old](/tmp/old.png) and ![new](/tmp/new.png)', timestamp: '2026-01-01T00:00:00Z',
      shownPictures: [...known.map((name) => ({ name, path: `/tmp/${name}.png`, width: 1200, height: 800 })), { path: '/tmp/odd.png', width: 0, height: 5 }, null] })!
    const boxes = () => [...document.querySelectorAll<HTMLElement>('.m-md-picture')].map((box) => (box.classList.contains('is-sized') ? box.style.getPropertyValue('--w') : box.classList.contains('is-drawn') ? 'drawn' : 'waits'))
    const page = (from: ThreadPictureSource, known: string[], writing = false) => (
      <ThreadPicturesContext.Provider value={from}><ReplyImageMessage.Provider value="m1"><ReplyPictures.Provider value={{ sizes: reply(known).pictures, writing }}>
        <Markdown text={reply(known).text} />
      </ReplyPictures.Provider></ReplyImageMessage.Provider></ThreadPicturesContext.Provider>
    )
    const arrive = async () => {
      for (const image of await screen.findAllByRole('img', { name: /^(old|new)$/ })) {
        Object.defineProperties(image, { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } })
        fireEvent.load(image)
      }
    }
    expect(reply(['new']).pictures).toEqual({ '/tmp/new.png': { width: 1200, height: 800 } })
    expect(reply([]).pictures).toBeUndefined()
    let send = () => {}
    const sent = new Promise<void>((resolve) => { send = resolve })
    const from = (prefix: string) => ({ ...source(), prefix, replyImage: vi.fn(async () => { await sent; return { mimeType: 'image/png', bytes: PNG } }) })
    const [first, second] = [from('first\n'), from('second\n')]
    const view = render(page(first, ['new']))
    expect(boxes()).toEqual(['waits', '1200'])
    await act(async () => send())
    await arrive()
    expect(boxes()).toEqual(['drawn', '1200'])
    // A size said once it is drawn moves nothing.
    view.rerender(page(first, ['old', 'new']))
    expect(boxes()).toEqual(['drawn', '1200'])
    view.unmount()
    // In a reply still being written, whose sizes are not said yet, it takes its shape as it is drawn.
    render(page(second, [], true))
    await arrive()
    expect(boxes()).toEqual(['1200', '1200'])
  })

  it('steps to a read picture file in the viewer', async () => {
    const replyImage = vi.fn(async () => ({ mimeType: 'image/png', bytes: PNG }))
    const text = '![Web](https://example.com/a.png) ![Usage tab](/tmp/usage-tab.png)'
    const gallery = threadImages([{ id: 'm1', role: 'assistant', kind: 'message', text, createdAt: 1 }], safeHref)
    expect(gallery.map((image) => image.src)).toEqual(['https://example.com/a.png', '/tmp/usage-tab.png'])
    render(
      <ThreadPicturesContext.Provider value={source({ replyImage })}>
        <ImageGalleryContext.Provider value={gallery}>
          <ReplyImageMessage.Provider value="m1">
            <Markdown text={text} />
          </ReplyImageMessage.Provider>
        </ImageGalleryContext.Provider>
      </ThreadPicturesContext.Provider>,
    )
    await screen.findByRole('img', { name: 'Usage tab' })
    fireEvent.click(screen.getByRole('button', { name: 'Open image: Web' }))
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute('src', 'blob:picture-0')
  })
})

describe('a message image sent without its bytes', () => {
  it('is read from the computer and opens on a tap', async () => {
    const messageImage = vi.fn(async () => ({ mimeType: 'image/jpeg', bytes: PNG }))
    const onOpen = vi.fn()
    render(
      <ThreadPicturesContext.Provider value={source({ messageImage })}>
        <MessageAttachmentImage messageId="u1" index={0} name="shot.jpg" onOpen={onOpen} />
      </ThreadPicturesContext.Provider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Open shot.jpg' }))
    expect(messageImage).toHaveBeenCalledWith('u1', 0, false)
    expect(onOpen).toHaveBeenCalledWith('blob:picture-0')
  })

  it('shows its name and why when it can’t be read', async () => {
    const messageImage = vi.fn(async () => { throw new NetError('image_not_found') })
    render(
      <ThreadPicturesContext.Provider value={source({ messageImage })}>
        <MessageAttachmentImage messageId="u1" index={0} name="shot.jpg" onOpen={() => {}} />
      </ThreadPicturesContext.Provider>,
    )
    expect(await screen.findByRole('img', { name: "shot.jpg (can't be shown: File not found)" })).toBeInTheDocument()
  })
})
