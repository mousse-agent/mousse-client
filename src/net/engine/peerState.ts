import type { PeerConnectionState } from './contract'
import type { ComputerSession } from '../../connection/types'

type Listener = (peer: PeerConnectionState | undefined, supervised: boolean) => void

// The native process has one supervisor. The stores that already exist when its
// first snapshot arrives also switch to following it.
let peers: ReadonlyMap<string, PeerConnectionState> | undefined
let controller: {
  retry(identity: string): void
  open(identity: string): Promise<ComputerSession>
} | undefined
const listeners = new Map<string, Set<Listener>>()

export function publishPeerStates(next: ReadonlyMap<string, PeerConnectionState> | undefined, actions?: typeof controller): void {
  const previous = peers
  peers = next
  controller = actions
  for (const [identity, entries] of listeners) {
    const state = next?.get(identity)
    if (previous?.get(identity) === state && !!previous === !!next) continue
    for (const listener of entries) listener(state, !!next)
  }
}

export function followPeerState(identity: string, listener: Listener): () => void {
  let entries = listeners.get(identity)
  if (!entries) listeners.set(identity, (entries = new Set()))
  entries.add(listener)
  listener(peers?.get(identity), !!peers)
  return () => {
    entries.delete(listener)
    if (!entries.size) listeners.delete(identity)
  }
}

export function retrySupervisedPeer(identity: string): void {
  controller?.retry(identity)
}

export function openSupervisedPeer(identity: string): Promise<ComputerSession> | undefined {
  return controller?.open(identity)
}
