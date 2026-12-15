import { describe, expect, it } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { PhoneComputerIdentity, type ComputerKeyStore } from '../../src/connection/computerIdentity'
import { computerIdOf } from '../../src/net/computerProof'

function memory(initial: { key?: string | null; record?: string | null } = {}) {
  const state = { key: initial.key ?? null, record: initial.record ?? null, keyWrites: 0 }
  const store: ComputerKeyStore = {
    readKey: async () => state.key,
    writeKey: async (text) => { state.key = text; state.keyWrites++ },
    readRecord: async () => state.record,
    writeRecord: async (computer) => { state.record = computer },
  }
  return { state, store }
}

const open = (store: ComputerKeyStore, pairings = false) => new PhoneComputerIdentity(store, { hasPairings: async () => pairings })

describe('PhoneComputerIdentity', () => {
  it('makes a key once, records its id, and loads the same id after', async () => {
    const { state, store } = memory()
    const first = await open(store).load()
    expect(first).toMatchObject({ state: 'ready' })
    if (first.state !== 'ready') throw new Error('not ready')
    expect(state.record).toBe(first.computer)
    const again = open(store)
    expect(await again.load()).toEqual(first)
    expect(state.keyWrites).toBe(1)
    // The id is the hash of the key it proves with, and its signatures verify under that key.
    const self = again.self()!
    expect(computerIdOf(self.computerKey)).toBe(first.computer)
    expect(ed25519.verify(self.sign(new Uint8Array([1, 2])), new Uint8Array([1, 2]), self.computerKey)).toBe(true)
  })

  it('never makes a key over a recorded id while computers are paired', async () => {
    const { state, store } = memory({ record: 'cmp_0123456789abcdefghjkmnpqrs' })
    const identity = open(store, true)
    expect(await identity.load()).toEqual({ state: 'missing', recorded: 'cmp_0123456789abcdefghjkmnpqrs', reason: 'absent' })
    expect(identity.self()).toBeUndefined()
    expect(state.keyWrites).toBe(0)
  })

  it('makes a new key when the record came back without the key and nothing is paired (a restored backup)', async () => {
    const { state, store } = memory({ record: 'cmp_0123456789abcdefghjkmnpqrs' })
    const loaded = await open(store, false).load()
    expect(loaded.state).toBe('ready')
    expect(state.record).not.toBe('cmp_0123456789abcdefghjkmnpqrs')
  })

  it('leaves an unreadable key as it is, and refuses a key whose id is not the recorded one', async () => {
    const unreadable = memory({ key: '{"v":1,"publicKey":"x"}' })
    expect(await open(unreadable.store).load()).toMatchObject({ state: 'missing', reason: 'unreadable' })
    expect(unreadable.state.key).toBe('{"v":1,"publicKey":"x"}')

    const made = memory()
    await open(made.store).load()
    const swapped = memory({ key: made.state.key, record: 'cmp_0123456789abcdefghjkmnpqrs' })
    expect(await open(swapped.store).load()).toMatchObject({ state: 'missing', reason: 'mismatch' })
  })

  it('refuses a stored public key that is not the secret key’s own', async () => {
    const made = memory()
    await open(made.store).load()
    const stored = JSON.parse(made.state.key!)
    const other = memory()
    await open(other.store).load()
    stored.publicKey = JSON.parse(other.state.key!).publicKey
    expect(await open(memory({ key: JSON.stringify(stored) }).store).load()).toMatchObject({ state: 'missing', reason: 'unreadable' })
  })

  it('makes no key when secure storage cannot be read, and reads it again once it can', async () => {
    const made = memory()
    const first = await open(made.store).load()
    const { store, state } = memory({ key: made.state.key, record: made.state.record })
    const readKey = store.readKey
    store.readKey = async () => { throw new Error('keystore') }
    const identity = open(store)
    expect(await identity.load()).toMatchObject({ state: 'missing', reason: 'unreadable' })
    expect(state.keyWrites).toBe(0)
    store.readKey = readKey
    expect(await identity.load()).toEqual(first)
    expect(identity.self()).toBeDefined()
  })
})
