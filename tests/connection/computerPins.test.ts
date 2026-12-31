import { describe, expect, it } from 'vitest'
import { ComputerPins } from '../../src/connection/computerPins'
import type { ComputerId } from '../../src/net/ref'

const A = 'cmp_0123456789abcdefghjkmnpqrs' as ComputerId
const B = 'cmp_zzzzzzzzzzzzzzzzzzzzzzzzzz' as ComputerId

describe('ComputerPins', () => {
  it('keeps pins across loads, per enrollment, and maps both ways', async () => {
    let saved: string | null = null
    const store = { read: async () => saved, write: async (text: string) => { saved = text } }
    const pins = new ComputerPins(store)
    await pins.load()
    await pins.pin('desk', 'e1', A)
    const again = new ComputerPins(store)
    await again.load()
    expect(again.pinned('desk', 'e1')).toBe(A)
    // A new enrollment (a new pairing ceremony) starts unpinned.
    expect(again.pinned('desk', 'e2')).toBeUndefined()
    expect(again.computerOf('desk')).toBe(A)
    expect(again.pairingOf(A)).toBe('desk')
    await again.pin('laptop', 'e3', B)
    expect(again.pairingOf(B)).toBe('laptop')
    await again.forget('desk')
    expect(again.pairingOf(A)).toBeUndefined()
  })

  it('names no pairing for a computer id two pairings proved', async () => {
    const pins = new ComputerPins({ read: async () => null, write: async () => undefined })
    await pins.pin('one', 'e1', A)
    await pins.pin('two', 'e2', A)
    expect(pins.pairingOf(A)).toBeUndefined()
  })

  it('knows a computer by the id it said, kept across loads, until it or another one proves', async () => {
    let saved: string | null = null
    const store = { read: async () => saved, write: async (text: string) => { saved = text } }
    await new ComputerPins(store).say('desk', A)
    const pins = new ComputerPins(store)
    await pins.load()
    expect(pins.knownAs('desk')).toBe(A)
    // Said is not proven: nothing that asks for a proof sees it.
    expect([pins.computerOf('desk'), pins.pairingOf(A), pins.wasProven('desk')]).toEqual([undefined, undefined, false])
    // Another computer proves that id: what this one said names it no more.
    await pins.pin('laptop', 'e1', A)
    expect(pins.knownAs('desk')).toBeUndefined()
    await pins.pin('desk', 'e2', B)
    expect(pins.knownAs('desk')).toBe(B)
    await pins.forget('laptop')
    await pins.forget('desk')
    expect(pins.knownAs('desk')).toBeUndefined()
  })

  it('starts empty from an unreadable store, and never writes over it', async () => {
    const writes: string[] = []
    const pins = new ComputerPins({ read: async () => '{nope', write: async (text) => void writes.push(text) })
    await pins.load()
    expect(pins.wasProven('desk')).toBe(false)
    await pins.pin('desk', 'e1', A)
    expect(writes).toEqual([])
  })
})

describe('ComputerPins storage failures', () => {
  it('never saves over pins it could not read, and merges them once the read works', async () => {
    let saved: string | null = JSON.stringify({ v: 1, pins: { desk: { computer: A, enrollment: 'e1' } } })
    let readable = false
    const writes: string[] = []
    const pins = new ComputerPins({
      read: async () => { if (!readable) throw new Error('busy'); return saved },
      write: async (text) => { writes.push(text); saved = text },
    })
    await pins.load()
    expect(pins.ready).toBe(false)
    await pins.pin('laptop', 'e2', B)
    expect(writes).toEqual([])
    readable = true
    await pins.load()
    expect(pins.ready).toBe(true)
    const stored = JSON.parse(saved!).pins
    expect(stored.desk.computer).toBe(A)
    expect(stored.laptop.computer).toBe(B)
  })

  it('a forget waits for the saved pins, so a pending read cannot bring the pin back', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let saved: string | null = JSON.stringify({ v: 1, pins: { desk: { computer: A, enrollment: 'e1' } } })
    const pins = new ComputerPins({ read: async () => { await gate; return saved }, write: async (text) => { saved = text } })
    void pins.load()
    const forgetting = pins.forget('desk')
    release()
    await forgetting
    expect(pins.computerOf('desk')).toBeUndefined()
    expect(JSON.parse(saved!).pins.desk).toBeUndefined()
  })

  it('writes a pin again after a failed write', async () => {
    let fail = true
    let saved: string | null = null
    const pins = new ComputerPins({ read: async () => saved, write: async (text) => { if (fail) throw new Error('disk'); saved = text } })
    await pins.pin('desk', 'e1', A)
    expect(saved).toBeNull()
    expect(pins.pinned('desk', 'e1')).toBe(A)
    fail = false
    await pins.pin('desk', 'e1', A)
    expect(JSON.parse(saved!).pins.desk.computer).toBe(A)
  })

  it('tells listeners when pins change', async () => {
    const pins = new ComputerPins({ read: async () => null, write: async () => undefined })
    let calls = 0
    pins.subscribe(() => calls++)
    await pins.load()
    await pins.pin('desk', 'e1', A)
    expect(calls).toBe(2)
    expect(pins.snapshot()).toBe(2)
  })
})
