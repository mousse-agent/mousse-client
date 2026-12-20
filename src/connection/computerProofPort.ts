// The hello proof's port for the phone (`HelloProofPort`): this phone's computer key (`computerIdentity.ts`), its
// enrollment with each pairing (native `enrollments.rs`, through `proofContext`) and the computer each pairing proved
// (`computerPins.ts`).
import { NetError } from '../net/errors'
import type { HelloProofPort, MousseNetPluginInterface } from '../net/engine'
import type { ComputerId } from '../net/ref'
import { computerKeyStorage, computerPinStorage } from '../storage'
import { PhoneComputerIdentity } from './computerIdentity'
import { ComputerPins } from './computerPins'

/** Only a native proofContext lookup with no pairing permits an account-only hello. */
export function withoutPairing(proof: HelloProofPort): HelloProofPort {
  return {
    ...proof,
    async prepare(peer) {
      try {
        return await proof.prepare(peer)
      } catch (error) {
        // Android reports the UniFFI exception name and iOS maps it to snake case.
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
        if (code === 'NotFound' || code === 'not_found') return undefined
        throw error
      }
    },
  }
}

export function phoneProofPort(options: {
  plugin: Pick<MousseNetPluginInterface, 'proofContext' | 'listComputers'>
  identity: PhoneComputerIdentity
  pins: ComputerPins
  log?: (line: string) => void
}): HelloProofPort {
  const { plugin, identity, pins } = options
  // Each pairing's enrollment as last read, for the downgrade check of a hello that could not prove.
  const enrollments = new Map<string, string>()
  return {
    async prepare(peer) {
      await pins.load()
      if (!pins.ready) throw new NetError('route_unreachable', 'This phone could not read its saved computer ids.')
      if (!plugin.proofContext) return undefined
      const context = await plugin.proofContext({ identity: peer })
      enrollments.set(peer, context.enrollment)
      const state = await identity.load()
      if (state.state === 'missing' && state.reason === 'unreadable') {
        throw new NetError('route_unreachable', 'This phone could not read its computer key.')
      }
      const self = identity.self()
      if (state.state !== 'ready' || !self) {
        options.log?.(`computer key ${state.state === 'missing' ? state.reason : 'missing'}: plain hello`)
        return undefined
      }
      const pinned = pins.pinned(peer, context.enrollment)
      return { self, endpoint: context.endpoint, enrollment: context.enrollment, ...(pinned ? { pinned } : {}) }
    },
    requiresProof(peer, enrollment) {
      const known = enrollment ?? enrollments.get(peer)
      return known === undefined ? pins.wasProven(peer) : pins.pinned(peer, known) !== undefined
    },
    proven: async (peer, enrollment, computer: ComputerId) => {
      // A hello prepared under an enrollment a newer pairing has replaced since: its proof must not move the pin back.
      if (enrollments.get(peer) !== enrollment) throw new NetError('cancelled', 'This pairing was replaced while its hello ran.')
      if (pins.pinned(peer, enrollment) !== computer) options.log?.(`computer ${computer} proven for ${peer.slice(0, 12)}…`)
      await pins.pin(peer, enrollment, computer)
    },
    refused: (peer, reason) => options.log?.(`computer proof refused (${reason}) for ${peer.slice(0, 12)}…`),
  }
}

let pins: ComputerPins | undefined
let identity: PhoneComputerIdentity | undefined

/** The app's pins: which computer id each pairing proved, read by links that name a computer by its id. */
export function appComputerPins(): ComputerPins {
  pins ??= new ComputerPins(computerPinStorage)
  return pins
}

/** The app's one computer identity and pin set, over its own storage. */
export function appComputerIdentity(plugin: Pick<MousseNetPluginInterface, 'listComputers'>): { identity: PhoneComputerIdentity; pins: ComputerPins } {
  identity ??= new PhoneComputerIdentity(computerKeyStorage, {
    hasPairings: async () => (await plugin.listComputers()).computers.length > 0,
    made: (computer, replaced) => console.info(`[mousse] computer key made: ${computer}${replaced ? ` (recorded ${replaced} had no key)` : ''}`),
  })
  return { identity, pins: appComputerPins() }
}
