import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../../src/net/errors'
import { MemoryOutboxStorage, SendOutbox } from '../../../src/net/engine/outbox'

describe('SendOutbox', () => {
  it('saves before sending and clears on confirmation', async () => {
    const storage = new MemoryOutboxStorage()
    const rpc = vi.fn(async () => {
      expect(storage.entries.size).toBe(1)
      return { accepted: true }
    })
    const outbox = new SendOutbox({ storage, rpc })
    expect(await outbox.send('t1', { content: 'hi' })).toEqual({ accepted: true })
    const [method, params, options] = rpc.mock.calls[0] as unknown as [string, unknown, { id: string; idem: string }]
    expect(method).toBe('orchestrator.send')
    expect(params).toEqual({ content: 'hi', threadId: 't1' })
    expect(options.id).toBeTruthy()
    expect(options.idem).toBeTruthy()
    expect(storage.entries.size).toBe(0)
  })

  it('keeps a send lost with the link and clears it on reconnect when the computer took it', async () => {
    const storage = new MemoryOutboxStorage()
    const rpc = vi.fn(async (method: string) => {
      if (method === 'orchestrator.send') throw new NetError('peer_offline')
      return { accepted: true }
    })
    const outbox = new SendOutbox({ storage, rpc })
    await expect(outbox.send('t1', { content: 'hi' })).rejects.toMatchObject({ code: 'peer_offline' })
    const [saved] = await outbox.pending()
    expect(saved).toBeTruthy()
    expect(await outbox.recover()).toEqual([{ id: saved!.id, outcome: 'accepted' }])
    expect(rpc).toHaveBeenLastCalledWith('orchestrator.sendAccepted', { threadId: 't1', clientRequestId: saved!.id })
    expect(rpc.mock.calls.filter(([m]) => m === 'orchestrator.send')).toHaveLength(1)
    expect(storage.entries.size).toBe(0)
  })

  it('resends with the same id and idem when the computer never took it, in order', async () => {
    const storage = new MemoryOutboxStorage()
    let online = false
    const sends: Array<{ params: unknown; id: string; idem: string }> = []
    const rpc = vi.fn(async (method: string, params: unknown, options?: { id?: string; idem?: string }) => {
      if (!online) throw new NetError('peer_offline')
      if (method === 'orchestrator.sendAccepted') return { accepted: false }
      sends.push({ params, id: options!.id!, idem: options!.idem! })
      return { ok: true }
    })
    let clock = 0
    const outbox = new SendOutbox({ storage, rpc, now: () => ++clock })
    await expect(outbox.send('t1', { content: 'one' })).rejects.toThrow()
    await expect(outbox.send('t1', { content: 'two' })).rejects.toThrow()
    const saved = await outbox.pending()
    online = true
    const report = await outbox.recover()
    expect(report.map((r) => r.outcome)).toEqual(['sent', 'sent'])
    expect(sends.map((s) => (s.params as { content: string }).content)).toEqual(['one', 'two'])
    expect(sends.map((s) => [s.id, s.idem])).toEqual(saved.map((e) => [e.id, e.idem]))
    expect(storage.entries.size).toBe(0)
  })

  it('falls back to the call result when sendAccepted is refused', async () => {
    const storage = new MemoryOutboxStorage()
    let first = true
    const rpc = vi.fn(async (method: string) => {
      if (method === 'orchestrator.send' && first) {
        first = false
        throw new NetError('deadline_exceeded')
      }
      if (method === 'orchestrator.sendAccepted') throw new NetError('outdated')
      return {}
    })
    const rpcResult = vi.fn(async () => ({ ok: true }))
    const outbox = new SendOutbox({ storage, rpc, rpcResult })
    await expect(outbox.send('t', { content: 'x' })).rejects.toThrow()
    expect((await outbox.recover())[0]!.outcome).toBe('accepted')
    expect(rpcResult).toHaveBeenCalled()
    expect(rpc.mock.calls.filter(([m]) => m === 'orchestrator.send')).toHaveLength(1)
  })

  it('stops recovery while still offline and keeps the entries', async () => {
    const storage = new MemoryOutboxStorage()
    const rpc = vi.fn(async () => {
      throw new NetError('peer_offline')
    })
    const outbox = new SendOutbox({ storage, rpc })
    await expect(outbox.send('t', { content: 'a' })).rejects.toThrow()
    await expect(outbox.send('t', { content: 'b' })).rejects.toThrow()
    const report = await outbox.recover()
    expect(report).toHaveLength(1)
    expect(report[0]!.outcome).toBe('kept')
    expect(storage.entries.size).toBe(2)
  })

  it('drops a send the computer refused', async () => {
    const storage = new MemoryOutboxStorage()
    const outbox = new SendOutbox({ storage, rpc: async () => { throw new NetError('forbidden') } })
    await expect(outbox.send('t', { content: 'a' })).rejects.toMatchObject({ code: 'forbidden' })
    expect(storage.entries.size).toBe(0)
  })
})
