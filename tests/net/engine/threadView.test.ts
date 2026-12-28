// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EngineClient } from '../../../src/net/engine/client'
import { PIPE_PRIORITY } from '../../../src/net/engine/contract'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { ThreadViewStream, type ThreadViewPicture } from '../../../src/net/engine/threadView'
import { FakeConnection, flush, type Handler, type ServerStream } from './harness'
import { FULL } from '../../access'

const BROWSER = { open: true, control: 'bot', tabs: [], loading: false }

/** A computer that answers each watch with the browser's state. */
const answering: Handler = (stream, message) => {
  if (message.header.t === 'browser.watch') stream.send({ t: 'view', browser: BROWSER, acks: true })
}

function make(handler: Handler = answering) {
  const connection = new FakeConnection(handler)
  const client = new EngineClient(connection)
  const updates: Array<{ event: Record<string, unknown>; picture?: ThreadViewPicture }> = []
  /** What the view heard, in order: each answer and each update. */
  const heard: string[] = []
  const ended = vi.fn()
  const view = new ThreadViewStream(client, 't1', 'w1', {
    answer: () => heard.push('answer'),
    update: (event, picture) => {
      heard.push('update')
      updates.push({ event, ...(picture ? { picture } : {}) })
    },
    ended,
  }, { answerMs: 50, lingerMs: 20 })
  const server = (): ServerStream => connection.opened[0]!.server
  return { connection, client, view, updates, heard, ended, server }
}

const bytes = (...values: number[]) => new Uint8Array(values)

afterEach(() => vi.useRealTimers())

describe('ThreadViewStream', () => {
  it('opens one bulk mousse.rpc stream whose first message is the watch, and renews it on the same stream', async () => {
    const { connection, view, server } = make()
    expect(await view.watch({ width: 640.4, fps: 5 })).toEqual(BROWSER)
    expect(connection.opened).toHaveLength(1)
    expect(connection.opened[0]).toMatchObject({ label: 'mousse.rpc', priority: PIPE_PRIORITY.BULK })
    expect(server().received[0]!.header).toEqual({ t: 'browser.watch', threadId: 't1', watchId: 'w1', width: 640, fps: 5, acks: 1 })
    await view.watch({ width: 900, fps: 5 })
    expect(connection.opened).toHaveLength(1)
    expect(server().received.map((message) => message.header.width)).toEqual([640, 900])
  })

  it('hears an answer and the update read with it in the stream’s order, before the watch’s promise settles', async () => {
    const { view, heard, server } = make(() => undefined)
    const watching = view.watch({ width: 640, fps: 5 })
    let settledAt = -1
    void watching.then(() => { settledAt = heard.length })
    server().sendTogether([{ header: { t: 'view', browser: BROWSER } }, { header: { t: 'update', event: { watchId: 'w1', loading: true } } }])
    expect(await watching).toEqual(BROWSER)
    expect(heard).toEqual(['answer', 'update'])
    expect(settledAt).toBe(2)
  })

  it('puts a picture back together from its parts, acks it, and hears updates without one', async () => {
    const { view, updates, server } = make()
    await view.watch({ width: 640, fps: 5 })
    const frame = { mimeType: 'image/jpeg', width: 640, height: 400, at: 7, id: 3, pageKey: 'k' }
    server().send({ t: 'update', event: { watchId: 'w1', tab: { url: 'https://example.com/', title: 'Example Domain' }, frame }, pieces: 2, n: 1 }, [bytes(1, 2)])
    server().send({ t: 'part' }, [bytes(3)])
    server().send({ t: 'update', event: { watchId: 'w1', loading: false } })
    await flush()
    expect(updates).toHaveLength(2)
    expect(updates[0]!.event).toEqual({ watchId: 'w1', tab: { url: 'https://example.com/', title: 'Example Domain' } })
    expect(updates[0]!.picture).toEqual({ bytes: bytes(1, 2, 3), type: 'image/jpeg', width: 640, height: 400, at: 7, pageKey: 'k', id: 3 })
    expect(updates[1]).toEqual({ event: { watchId: 'w1', loading: false } })
    expect(server().received.at(-1)!.header).toEqual({ t: 'ack', n: 1 })
  })

  it('drops a picture another message cut into, and one whose head says too many parts', async () => {
    const { view, updates, server } = make()
    await view.watch({ width: 640, fps: 5 })
    const frame = { mimeType: 'image/jpeg', width: 1, height: 1, at: 1 }
    server().send({ t: 'update', event: { watchId: 'w1', frame }, pieces: 2, n: 1 }, [bytes(1)])
    server().send({ t: 'update', event: { watchId: 'w1', loading: true } })
    server().send({ t: 'part' }, [bytes(2)])
    server().send({ t: 'update', event: { watchId: 'w1', frame }, pieces: 10_000, n: 2 }, [bytes(1)])
    await flush()
    expect(updates).toEqual([{ event: { watchId: 'w1', loading: true } }])
    expect(server().received.filter((message) => message.header.t === 'ack')).toEqual([])
  })

  it('rejects a refused watch with the computer’s reason and ends the view', async () => {
    const { view, ended, server } = make((stream, message) => {
      if (message.header.t !== 'browser.watch') return
      stream.send({ t: 'error', error: { code: 'forbidden', reason: 'work_off', message: 'This computer lets this phone view threads only' } })
      stream.reset('forbidden')
    })
    await expect(view.watch({ width: 640, fps: 5 })).rejects.toMatchObject({ code: 'forbidden', reason: 'work_off' })
    await flush()
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ code: 'forbidden' }))
    expect(view.open).toBe(false)
    expect(server().received).toHaveLength(1)
  })

  it('says why the computer ended the view, and that a lost one is offline', async () => {
    const first = make()
    await first.view.watch({ width: 640, fps: 5 })
    first.server().send({ t: 'end', reason: 'stream_unknown' })
    first.server().fin()
    await flush()
    expect(first.ended).toHaveBeenCalledWith(expect.objectContaining({ code: 'stream_unknown' }))
    expect(first.server().ended).toBe(true)

    const second = make()
    await second.view.watch({ width: 640, fps: 5 })
    second.connection.drop('unresponsive')
    await flush()
    expect(second.ended).toHaveBeenCalledWith(expect.objectContaining({ code: 'peer_offline' }))
  })

  it('gives the stream up when a watch has no answer in time', async () => {
    const { view, ended, server } = make(() => undefined)
    await expect(view.watch({ width: 640, fps: 5 })).rejects.toMatchObject({ code: 'deadline_exceeded' })
    expect(server().resetReason).toBe('cancelled')
    expect(ended).toHaveBeenCalledWith(expect.objectContaining({ code: 'deadline_exceeded' }))
  })

  it('closes its half on close, tells no one, and resets a stream the computer never ends', async () => {
    vi.useFakeTimers()
    const { view, ended, server } = make()
    const watching = view.watch({ width: 640, fps: 5 })
    await vi.advanceTimersByTimeAsync(0)
    await watching
    view.close()
    expect(server().ended).toBe(true)
    expect(server().resetReason).toBeUndefined()
    await vi.advanceTimersByTimeAsync(20)
    expect(server().resetReason).toBe('cancelled')
    expect(ended).not.toHaveBeenCalled()
    await expect(view.watch({ width: 640, fps: 5 })).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('is opened by an engine link, and not once the link closed', async () => {
    const connection = new FakeConnection(answering)
    const link = new RoutedSessionLink(new EngineClient(connection), FULL)
    const view = link.openThreadView('t1', 'w1', { answer: () => undefined, update: () => undefined, ended: () => undefined })
    expect(await view.watch({ width: 320, fps: 5 })).toEqual(BROWSER)
    connection.drop('closed')
    expect(() => link.openThreadView('t1', 'w2', { answer: () => undefined, update: () => undefined, ended: () => undefined })).toThrow()
  })

  it('sends the view’s id and the page’s size on the watch and its renewals, only when given', async () => {
    const { view, server } = make()
    await view.watch({ width: 720, fps: 5, viewId: 'v1', page: { width: 360.4, height: 640, scale: 2 } })
    await view.watch({ width: 720, fps: 5, viewId: 'v1', page: { width: 360, height: 640, scale: 2 } })
    expect(server().received.map((message) => [message.header.viewId, message.header.page])).toEqual([
      ['v1', { width: 360, height: 640, scale: 2 }],
      ['v1', { width: 360, height: 640, scale: 2 }],
    ])
    await view.watch({ width: 720, fps: 5 })
    expect(server().received.at(-1)!.header).not.toHaveProperty('viewId')
    expect(server().received.at(-1)!.header).not.toHaveProperty('page')
  })

  it('sends a bot’s watch the same way as a thread’s, the page’s size included', async () => {
    const connection = new FakeConnection((stream, message) => {
      if (message.header.t === 'watch') stream.send({ t: 'view', browser: BROWSER, acks: true })
    })
    const link = new RoutedSessionLink(new EngineClient(connection), FULL)
    const view = link.openBotView('b1', 'w1', { answer: () => undefined, update: () => undefined, ended: () => undefined })
    await view.watch({ width: 720, fps: 5, viewId: 'v1', page: { width: 360.4, height: 640, scale: 2 } })
    await view.watch({ width: 720, fps: 5, viewId: 'v1' })
    const sized = { t: 'watch', botId: 'b1', watchId: 'w1', width: 720, fps: 5, acks: 1, viewId: 'v1' }
    expect(connection.opened[0]!.server.received.map((message) => message.header)).toEqual([{ ...sized, page: { width: 360, height: 640, scale: 2 } }, sized])
  })

  it('keeps each picture’s number, page and stillness, with the page’s size said last on the stream', async () => {
    const { view, updates, server } = make((stream, message) => {
      if (message.header.t === 'browser.watch') stream.send({ t: 'view', browser: { ...BROWSER, viewport: { width: 360, height: 640 } }, acks: true })
    })
    await view.watch({ width: 720, fps: 5 })
    expect(view.viewport).toEqual({ width: 360, height: 640 })
    const frame = { mimeType: 'image/jpeg', width: 720, height: 1280, at: 1, id: 4, pageKey: 'p', sharp: true }
    server().send({ t: 'update', event: { watchId: 'w1', frame }, pieces: 1, n: 1 }, [bytes(1)])
    // The size changes, said beside the picture, then a picture without it keeps the new one.
    server().send({ t: 'update', event: { watchId: 'w1', viewport: { width: 720, height: 1280 }, frame: { ...frame, id: 5, sharp: false } }, pieces: 1, n: 2 }, [bytes(2)])
    server().send({ t: 'update', event: { watchId: 'w1', frame: { ...frame, id: 6 } }, pieces: 1, n: 3 }, [bytes(3)])
    await flush()
    expect(updates.map((update) => update.picture && { id: update.picture.id, pageKey: update.picture.pageKey, sharp: update.picture.sharp, viewport: update.picture.viewport })).toEqual([
      { id: 4, pageKey: 'p', sharp: true, viewport: { width: 360, height: 640 } },
      { id: 5, pageKey: 'p', sharp: undefined, viewport: { width: 720, height: 1280 } },
      { id: 6, pageKey: 'p', sharp: true, viewport: { width: 720, height: 1280 } },
    ])
  })

  it('knows no page size until the computer says one, and forgets it when the stream ends', async () => {
    const { view, updates, server } = make()
    await view.watch({ width: 720, fps: 5 })
    server().send({ t: 'update', event: { watchId: 'w1', frame: { width: 1, height: 1, at: 1, id: 1 } }, pieces: 1, n: 1 }, [bytes(1)])
    await flush()
    expect(updates[0]!.picture!.viewport).toBeUndefined()
    server().send({ t: 'update', event: { watchId: 'w1', viewport: { width: 400, height: 300 } } })
    await flush()
    expect(view.viewport).toEqual({ width: 400, height: 300 })
    view.close()
    expect(view.viewport).toBeUndefined()
  })
})
