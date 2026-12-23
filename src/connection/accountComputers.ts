// Computers of the Mousse ID this phone reaches with no pairing (docs/mousse-net-bridge-contract.md, "Account
// computers"). The engine keeps them, and dials them by itself; the app only shows where each one stands.
import type { AccountDevice, EngineComputerReason, EngineComputerStatus } from '../net/engine/contract'

/** Where the app kept a copy of them before the engine did. Nothing reads it; it is removed at start. */
const OLD_KEYS = ['mousse.accountComputers', 'mousse.accountComputers.stopped', 'mousse.accountComputers.url']

export function removeOldAccountCopies(storage?: Pick<Storage, 'removeItem'>): void {
  for (const key of OLD_KEYS) {
    try {
      (storage ?? localStorage).removeItem(key)
    } catch {
      /* No storage here, or blocked: nothing reads it anyway. */
    }
  }
}

/** Why a computer can't be used now, in words, or undefined when it is only offline. */
export function computerProblem(reason: EngineComputerReason | string | null | undefined): string | undefined {
  switch (reason) {
    case 'access_denied': return 'It doesn’t let this phone in.'
    case 'awaiting_approval': return 'It is waiting for you to choose Allow there.'
    case 'update_needed': return 'Update Mousse on this computer to connect.'
    case 'route_not_allowed': return 'That way is turned off for this device.'
    case 'pin_mismatch': return 'Another device answered at that address.'
    case 'no_routes': return 'There is no way to reach the other device now.'
    case 'ways_off': return 'Every way to connect is off.'
    default: return undefined
  }
}

/**
 * A name for an account computer. Plus's device list names no device, only its platform (`macOS arm64`), so the name
 * comes from that: `Mac`, `Windows PC`, `Linux computer`, or `Computer`.
 */
export function accountComputerName(device: Pick<AccountDevice, 'platform'>): string {
  const platform = device.platform.trim().toLowerCase()
  if (platform.startsWith('mac') || platform.startsWith('darwin')) return 'Mac'
  if (platform.startsWith('win')) return 'Windows PC'
  if (platform.startsWith('linux')) return 'Linux computer'
  return 'Computer'
}

/** A short device ID in groups of four (`1a2b 3c4d 5e6f 7a8b`), as easy to compare by eye. */
export function groupedShortId(shortId: string): string {
  return shortId.replace(/(.{4})(?=.)/g, '$1 ')
}

/** Where connecting to an account computer stands, from the engine's status for it. */
export type AccountConnectState = 'connecting' | 'waiting' | 'declined' | 'offline' | 'update' | 'connected'

export function accountConnectState(status: Pick<EngineComputerStatus, 'kind' | 'reason'> | undefined): AccountConnectState {
  if (!status) return 'connecting'
  if (status.kind === 'connected') return 'connected'
  if (status.kind === 'connecting') return 'connecting'
  if (status.kind === 'removed') return 'declined'
  switch (status.reason) {
    case 'awaiting_approval': return 'waiting'
    case 'access_denied': return 'declined'
    case 'update_needed': return 'update'
    default: return 'offline'
  }
}

/** The account computers' calls the screens use; the engine connection's own, or a fake in the demo and tests. */
export interface AccountComputersApi {
  /** The account's computers, as the last verified device list named them, without those removed on this phone. */
  devices(): Promise<AccountDevice[]>
  /** Fetch the account's device list again now. */
  refresh(): Promise<void>
  /** This phone's short device ID, as the computer's Allow prompt shows it. */
  shortId(): Promise<string>
  /** Try `identity` again now; the engine goes on trying by itself too. */
  retry(identity: string): void
  /** The engine's status for `identity` now, if it lists it. */
  status(identity: string): EngineComputerStatus | undefined
  /** Whether `identity` is reached through the account alone (not paired). */
  has(identity: string): boolean
  /** Calls `listener` when a status or the account's device list may have changed. */
  onChange(listener: () => void): () => void
}
