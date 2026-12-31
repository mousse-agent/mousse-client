// Computers of the Mousse Plus account this phone reaches with no pairing (docs/mousse-net-bridge-contract.md,
// "Account computers"). The engine keeps none across starts, so the ones connected here are saved and added again
// after each start. What a connect looks like on screen comes from the engine's status for the computer.
import type { AccountDevice, EngineComputerStatus } from '../net/engine/contract'

/** Where the connected account computers are kept (identity and name, public). */
export const ACCOUNT_COMPUTERS_KEY = 'mousse.accountComputers'

export interface AccountComputer {
  identity: string
  name: string
}

export interface AccountComputerStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function defaultStorage(): AccountComputerStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

/** The saved account computers; anything unreadable counts as none. */
export function loadAccountComputers(storage = defaultStorage()): AccountComputer[] {
  try {
    const raw = storage?.getItem(ACCOUNT_COMPUTERS_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    return list.filter((item): item is AccountComputer =>
      !!item && typeof item.identity === 'string' && /^[0-9a-f]+$/i.test(item.identity) && typeof item.name === 'string')
  } catch {
    return []
  }
}

export function saveAccountComputers(list: readonly AccountComputer[], storage = defaultStorage()): void {
  try {
    if (list.length) storage?.setItem(ACCOUNT_COMPUTERS_KEY, JSON.stringify(list))
    else storage?.removeItem(ACCOUNT_COMPUTERS_KEY)
  } catch {
    /* Storage full or blocked: the computer is reached until the app stops, and connected again by hand after. */
  }
}

/**
 * The account computers this phone stopped reaching (Cancel, Stop trying, Forget): they are not connected again on
 * their own, only by Connect. Signing out clears it.
 */
export const ACCOUNT_COMPUTERS_STOPPED_KEY = 'mousse.accountComputers.stopped'

export function loadStoppedAccountComputers(storage = defaultStorage()): Set<string> {
  try {
    const raw = storage?.getItem(ACCOUNT_COMPUTERS_STOPPED_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && /^[0-9a-f]+$/i.test(item)) : [])
  } catch {
    return new Set()
  }
}

export function saveStoppedAccountComputers(stopped: ReadonlySet<string>, storage = defaultStorage()): void {
  try {
    if (stopped.size) storage?.setItem(ACCOUNT_COMPUTERS_STOPPED_KEY, JSON.stringify([...stopped]))
    else storage?.removeItem(ACCOUNT_COMPUTERS_STOPPED_KEY)
  } catch {
    /* As for the list: kept until the app stops. */
  }
}

/** The Plus URL the saved account computers were connected through. */
export const ACCOUNT_COMPUTERS_URL_KEY = 'mousse.accountComputers.url'

export function loadAccountUrl(storage = defaultStorage()): string | undefined {
  try {
    return storage?.getItem(ACCOUNT_COMPUTERS_URL_KEY) ?? undefined
  } catch {
    return undefined
  }
}

export function saveAccountUrl(url: string, storage = defaultStorage()): void {
  try {
    storage?.setItem(ACCOUNT_COMPUTERS_URL_KEY, url)
  } catch {
    /* As for the list: kept until the app stops. */
  }
}

export type ComputerSystem = 'mac' | 'windows' | 'linux'

/** The operating system a platform text names (`macOS arm64`), or undefined for none or one not known here. */
export function computerSystem(platform: string | undefined): ComputerSystem | undefined {
  const text = platform?.trim().toLowerCase() ?? ''
  if (text.startsWith('mac') || text.startsWith('darwin')) return 'mac'
  if (text.startsWith('win')) return 'windows'
  if (text.startsWith('linux')) return 'linux'
  return undefined
}

const SYSTEM_NAMES: Record<ComputerSystem, string> = { mac: 'Mac', windows: 'Windows PC', linux: 'Linux computer' }

/**
 * A name for an account computer that has given the account none, made from its platform (`macOS arm64`): `Mac`,
 * `Windows PC`, `Linux computer`, or `Computer`.
 */
export function accountComputerName(device: Pick<AccountDevice, 'platform'>): string {
  const system = computerSystem(device.platform)
  return system ? SYSTEM_NAMES[system] : 'Computer'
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
  /** The account's computers, as the last verified device list named them. */
  devices(): Promise<AccountDevice[]>
  /** Fetch the account's device list again now. */
  refresh(): Promise<void>
  /** This phone's short device ID, as the computer's Allow prompt shows it. */
  shortId(): Promise<string>
  /** Reach `identity` (kept across starts); connecting again to one kept starts it over. */
  connect(identity: string, name: string): Promise<void>
  /** Stop reaching `identity` and forget it here. */
  disconnect(identity: string): Promise<void>
  /** The engine's status for `identity` now, if it lists it. */
  status(identity: string): EngineComputerStatus | undefined
  /** Whether `identity` is reached through the account (not paired). */
  has(identity: string): boolean
  /** Calls `listener` when a status or the account's device list may have changed. */
  onChange(listener: () => void): () => void
}
