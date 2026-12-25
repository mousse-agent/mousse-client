import { describe, expect, it, vi } from 'vitest'
import { EngineClient } from '../../../src/net/engine/client'
import { RoutedSessionLink } from '../../../src/net/engine/routedSession'
import { PIPE_PRIORITY } from '../../../src/net/engine/contract'
import { FakeConnection, type Handler } from './harness'
import { FULL } from '../../access'

const make = (handler: Handler) => {
  const connection = new FakeConnection(handler)
  return { connection, client: new EngineClient(connection) }
}

describe('EngineClient.getBotFile', () => {
  it('asks for the file by bot and place on the bulk lane, and puts its bytes together in order with progress', async () => {
    const { connection, client } = make((stream) => {
      stream.send({ t: 'blob', bytes: 5, mime: 'image/png', name: 'shot.png' })
      stream.send({ t: 'bytes' }, [new Uint8Array([1, 2])])
      stream.send({ t: 'bytes' }, [new Uint8Array([3, 4, 5])])
      stream.send({ t: 'done' })
    })
    const progress: Array<[number, number]> = []
    const file = await client.getBotFile('bot-1', 'out/shot.png', 100, { onProgress: (received, size) => progress.push([received, size]) })
    expect([...file.bytes]).toEqual([1, 2, 3, 4, 5])
    expect(file).toMatchObject({ mime: 'image/png', name: 'shot.png' })
    expect(progress).toEqual([[2, 5], [5, 5]])
    const opened = connection.opened[0]!
    expect(opened.label).toBe('mousse.blob')
    expect(opened.priority).toBe(PIPE_PRIORITY.BULK)
    expect(opened.server.received[0]!.header).toEqual({ t: 'botFile', botId: 'bot-1', path: 'out/shot.png' })
  })

  it('keeps nothing for empty pieces and nothing per piece: the file comes whole into one buffer of its size', async () => {
    const { client } = make((stream) => {
      stream.send({ t: 'blob', bytes: 3, mime: 'image/png', name: 'a.png' })
      for (let i = 0; i < 1000; i++) stream.send({ t: 'bytes' }, [new Uint8Array(0)])
      stream.send({ t: 'bytes' }, [new Uint8Array([7])])
      stream.send({ t: 'bytes' }, [new Uint8Array(0)])
      stream.send({ t: 'bytes' }, [new Uint8Array([8, 9])])
      stream.send({ t: 'done' })
    })
    const progress: number[] = []
    const file = await client.getBotFile('bot-1', 'a.png', 100, { onProgress: (received) => progress.push(received) })
    expect([...file.bytes]).toEqual([7, 8, 9])
    expect(file.bytes.buffer.byteLength).toBe(3)
    expect(progress).toEqual([1, 3])
  })

  it('refuses bytes past the size the computer named', async () => {
    const { client } = make((stream) => {
      stream.send({ t: 'blob', bytes: 2, mime: 'image/png', name: 'a.png' })
      stream.send({ t: 'bytes' }, [new Uint8Array([1, 2, 3])])
      stream.send({ t: 'done' })
    })
    await expect(client.getBotFile('bot-1', 'a.png', 100)).rejects.toMatchObject({ code: 'bad_request' })
  })

  it('refuses a file larger than asked for as too large, at the header, without reading on', async () => {
    const { connection, client } = make((stream) => {
      stream.send({ t: 'blob', bytes: 101, mime: 'image/png', name: 'a.png' })
    })
    await expect(client.getBotFile('bot-1', 'a.png', 100)).rejects.toMatchObject({ code: 'too_large' })
    expect(connection.opened[0]!.server.resetReason).toBeDefined()
  })

  it('refuses a type it can’t show at the header, without reading on', async () => {
    const { connection, client } = make((stream) => {
      stream.send({ t: 'blob', bytes: 3, mime: 'application/zip', name: 'a.zip' })
    })
    await expect(client.getBotFile('bot-1', 'a.zip', 100, { accept: (mime) => mime === 'image/png' })).rejects.toThrow('This file can’t be shown here.')
    expect(connection.opened[0]!.server.resetReason).toBeDefined()
  })
})

describe('bot files read in one stream over a routed link', () => {
  it('reads two at once, refuses a third busy at once, and takes another once one ends', async () => {
    const ends: Array<() => void> = []
    const client = {
      state: () => 'open',
      onClosed: () => () => undefined,
      getBotFile: vi.fn(() => new Promise((resolve) => { ends.push(() => resolve({ bytes: new Uint8Array(), mime: 'image/png', name: 'a.png' })) })),
    }
    const link = new RoutedSessionLink(client as unknown as EngineClient, FULL)
    const first = link.readBotFile('bot', 'a.png', 10)
    void link.readBotFile('bot', 'b.png', 10)
    await expect(link.readBotFile('bot', 'c.png', 10)).rejects.toMatchObject({ code: 'rate_limited' })
    expect(client.getBotFile).toHaveBeenCalledTimes(2)
    ends[0]!()
    await first
    void link.readBotFile('bot', 'd.png', 10)
    expect(client.getBotFile).toHaveBeenCalledTimes(3)
  })
})
