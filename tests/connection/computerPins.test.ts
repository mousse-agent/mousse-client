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

  it('starts empty from an unreadable store', async () => {
    const pins = new ComputerPins({ read: async () => '{nope', write: async () => undefined })
    await pins.load()
    expect(pins.wasProven('desk')).toBe(false)
  })
})
