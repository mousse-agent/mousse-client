import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerSession, QueuedMessage } from '../../src/connection/types'
import { QueuedMessages } from '../../src/ui/components/QueuedMessages'
import { SentAttachments } from '../../src/ui/timeline/SentFiles'
import { useThreadQueue, type QueueHold } from '../../src/ui/hooks/useThreadQueue'
import { ThreadPicturesProvider } from '../../src/ui/timeline/ReplyImages'
import { resetPictures } from '../../src/ui/timeline/pictureStore'
import { NetError } from '../../src/net/errors'

URL.revokeObjectURL ??= () => undefined
beforeEach(() => { cleanup(); resetPictures() })

const DATA = 'iVBORwECAw=='
const listed = (id: string, content: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, content, enqueuedAt: 1, intent: 'normal', state: 'pending', ...extra })

/** The queue of a thread whose computer answers a send when the test says, and lists what the test says. */
function open() {
  let queue: QueuedMessage[] = []
  const session = { nodeId: 'node', state: () => 'open', listQueue: vi.fn(async () => queue) } as unknown as ComputerSession
  const thread = (items: QueuedMessage[]) => ({ items: [], takesSteer: false, queue: items })
  const hook = renderHook(({ viewed }) => useThreadQueue(session, 't1', true, null as QueueHold | null, viewed), { initialProps: { viewed: thread([]) } })
  return {
    shown: () => hook.result.current.items.map((item) => [item.id, item.content, item.images?.[0]?.data]),
    has: (key: string) => hook.result.current.has(key),
    /** The computer's list now, as the thread's live view brings it. */
    async list(...items: QueuedMessage[]) {
      queue = items
      await act(async () => hook.rerender({ viewed: thread(items) }))
    },
    /** Sends a message; `answer` ends the call. */
    async send(text: string, key: string, images?: QueuedMessage['images']) {
      let end: { resolve: () => void; reject: (cause: unknown) => void } = { resolve: () => undefined, reject: () => undefined }
      const work = new Promise<void>((resolve, reject) => { end = { resolve, reject } })
      await act(async () => { void hook.result.current.enqueue(text, () => work, { key, images }) })
      return { answer: () => act(async () => end.resolve()), refuse: () => act(async () => end.reject(new Error('No room.'))) }
    },
  }
}

describe('a message on its way to the queue', () => {
  const picture = [{ name: 'shot.png', mimeType: 'image/png', data: DATA }]
  const names = [{ name: 'shot.png', mimeType: 'image/png' }]

  it('shows once when the computer lists it before the send is answered, with its picture throughout', async () => {
    const thread = open()
    const send = await thread.send('Unable to enable', 'k1', picture)
    expect(thread.shown()).toEqual([['optimistic:k1', 'Unable to enable', DATA]])
    await thread.list(listed('q1', 'Unable to enable', { clientRequestId: 'k1', images: names }))
    expect(thread.shown()).toEqual([['q1', 'Unable to enable', DATA]])
    await send.answer()
    expect(thread.shown()).toEqual([['q1', 'Unable to enable', DATA]])
    await thread.list()
    expect(thread.shown()).toEqual([])
  })

  it('stays two for two messages with the same words, whichever the computer lists', async () => {
    const thread = open()
    const first = await thread.send('Again', 'k1')
    await thread.send('Again', 'k2')
    await thread.list(listed('q1', 'Again', { clientRequestId: 'k1' }))
    expect(thread.shown().map(([id]) => id)).toEqual(['q1', 'optimistic:k2'])
    await first.answer()
    expect(thread.shown().map(([id]) => id)).toEqual(['q1', 'optimistic:k2'])
    // The same words from another device are another message.
    await thread.list(listed('q1', 'Again', { clientRequestId: 'k1' }), listed('q9', 'Again', { clientRequestId: 'other' }))
    expect(thread.shown().map(([id]) => id)).toEqual(['q1', 'q9', 'optimistic:k2'])
  })

  it('does not come back when it leaves the queue before the send is answered', async () => {
    const thread = open()
    const send = await thread.send('Go on', 'k1')
    await thread.list(listed('q1', 'Go on', { clientRequestId: 'k1' }))
    await thread.list()
    expect(thread.shown()).toEqual([])
    // Nor as a row of its own in the thread, while its send still waits.
    expect(thread.has('k1')).toBe(true)
    await send.answer()
    expect(thread.has('k1')).toBe(false)
  })

  it('goes when the computer refuses it', async () => {
    const thread = open()
    const send = await thread.send('Too much', 'k1', picture)
    await send.refuse()
    expect(thread.shown()).toEqual([])
  })
})

describe("a queued message's picture", () => {
  it('is read from the computer by its place in the queue, shown, and opens on a tap', async () => {
    URL.createObjectURL ??= () => ''
    const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picture')
    const queuedImage = vi.fn(async () => ({ mimeType: 'image/png', bytes: Uint8Array.from([137, 80, 78, 71]) }))
    const session = { nodeId: 'node', queuedImage } as unknown as ComputerSession
    const noop = () => undefined
    const queue = {
      items: [listed('q1', 'Unable to enable', { images: [{ name: 'shot.png', mimeType: 'image/png' }] })], busyIds: new Set<string>(), hold: null, clearError: noop, refresh: noop,
      enqueue: async () => true, has: () => false, steer: noop, steersOnTheWay: [], beginSteer: () => false, endSteer: noop, sendSteersNow: async () => false, remove: noop, move: noop, startEdit: noop, updateEdit: noop, closeEdit: noop, saveEdit: noop,
    }
    render(<ThreadPicturesProvider session={session} threadId="t1"><QueuedMessages queue={queue} /></ThreadPicturesProvider>)
    const picture = await screen.findByRole('button', { name: 'Open shot.png' })
    expect(queuedImage).toHaveBeenCalledWith('t1', 'q1', 0)
    expect(within(picture).getByRole('img', { name: 'shot.png' })).toHaveAttribute('src', 'blob:picture')
    fireEvent.click(picture)
    expect(within(screen.getByRole('dialog')).getByRole('img')).toHaveAttribute('src', 'blob:picture')
    made.mockRestore()
  })

  it('is read from the thread, by the same id, when a reply read the message meanwhile', async () => {
    URL.createObjectURL ??= () => ''
    const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picture')
    const queuedImage = vi.fn(async () => { throw new NetError('image_not_found', 'There is no such image.') })
    const messageImage = vi.fn(async () => ({ mimeType: 'image/png', bytes: Uint8Array.from([137, 80, 78, 71]) }))
    const session = { nodeId: 'node', queuedImage, messageImage } as unknown as ComputerSession
    render(<ThreadPicturesProvider session={session} threadId="t1"><SentAttachments messageId="q1" queued images={[{ name: 'shot.png', mimeType: 'image/png' }]} files={[]} /></ThreadPicturesProvider>)
    expect(within(await screen.findByRole('button', { name: 'Open shot.png' })).getByRole('img')).toHaveAttribute('src', 'blob:picture')
    expect(messageImage).toHaveBeenCalledWith('t1', 'q1', 0)
    made.mockRestore()
  })
})
