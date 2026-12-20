import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { phoneProofPort } from '../../src/connection/computerProofPort'
import { ComputerPins } from '../../src/connection/computerPins'
import { PhoneComputerIdentity } from '../../src/connection/computerIdentity'
import { computerIdOf } from '../../src/net/computerProof'

describe('phoneProofPort', () => {
  it('waits for readable pins and key before preparing a hello', async () => {
    let locked = true
    const read = async () => {
      if (locked) throw new Error('storage locked')
      return null
    }
    const pins = new ComputerPins({ read, write: async () => undefined })
    const identity = new PhoneComputerIdentity(
      { readKey: read, writeKey: async () => undefined, readRecord: read, writeRecord: async () => undefined },
      { hasPairings: async () => true },
    )
    const port = phoneProofPort({
      plugin: { proofContext: async () => ({ endpoint: 'ab', enrollment: 'current' }), listComputers: async () => ({ revision: 0, computers: [] }) },
      identity,
      pins,
    })
    await expect(port.prepare('desk')).rejects.toMatchObject({ code: 'route_unreachable' })
    locked = false
    await pins.load()
    locked = true
    await expect(port.prepare('desk')).rejects.toMatchObject({ code: 'route_unreachable' })
  })

  it('never lets a hello prepared under a replaced enrollment move the pin back', async () => {
    let enrollment = 'old'
    let key: string | null = null
    let record: string | null = null
    const identity = new PhoneComputerIdentity(
      { readKey: async () => key, writeKey: async (text) => { key = text }, readRecord: async () => record, writeRecord: async (id) => { record = id } },
      { hasPairings: async () => false },
    )
    const pins = new ComputerPins({ read: async () => null, write: async () => undefined })
    const port = phoneProofPort({
      plugin: { proofContext: async () => ({ endpoint: 'ab', enrollment }), listComputers: async () => ({ revision: 0, computers: [] }) },
      identity,
      pins,
    })
    const desk = computerIdOf(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))
    const stale = await port.prepare('desk')
    enrollment = 'new'
    const current = await port.prepare('desk')
    await port.proven('desk', current!.enrollment, desk)
    await expect(port.proven('desk', stale!.enrollment, desk)).rejects.toMatchObject({ code: 'cancelled' })
    expect(pins.pinned('desk', 'new')).toBe(desk)
    expect(port.requiresProof('desk', 'new')).toBe(true)
  })
})
