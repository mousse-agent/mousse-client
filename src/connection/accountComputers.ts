// Computers of the Mousse Plus account this phone reaches with no pairing (docs/mousse-net-bridge-contract.md,
// "Account computers"). The engine keeps none across starts, so the ones connected here are saved and added again
// after each start. What a connect looks like on screen comes from the engine's status for the computer.
import type { AccountDevice, EngineComputerStatus } from '../net/engine/contract'

/** Where the connected account computers are kept (identity and name, public). */
export const ACCOUNT_COMPUTERS_KEY = 'mousse.accountComputers'

export interface AccountComputer {
  identity: string
  /** The name it was connected under: made from its platform (`accountComputerName`), as Plus names no device. */
  name: string
  /** The name the computer itself said when it last answered this phone's hello, once it has. */
  said?: string
}

/** What a saved account computer is called: the name it said itself, else the one made from its platform. */
export function savedComputerName(computer: AccountComputer): string {
  return computer.said ?? computer.name
}

/** A name a computer said, as it can be shown: printable text only, trimmed and bounded. Empty when it said none. */
export function cleanComputerName(said: string): string {
  return said.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)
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
    return list
      .filter((item): item is AccountComputer =>
        !!item && typeof item.identity === 'string' && /^[0-9a-f]+$/i.test(item.identity) && typeof item.name === 'string')
      .map(({ identity, name, said }) => {
        const kept = typeof said === 'string' ? cleanComputerName(said) : ''
        return { identity, name, ...(kept ? { said: kept } : {}) }
      })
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

/**
 * A name for an account computer before it has said its own. Plus's device list names no device, only its platform
 * (`macOS arm64`), so the name comes from that: `Mac`, `Windows PC`, `Linux computer`, or `Computer`.
 */
export function accountComputerName(device: Pick<AccountDevice, 'platform'>): string {
  const platform = device.platform.trim().toLowerCase()
  if (platform.startsWith('mac') || platform.startsWith('darwin')) return 'Mac'
  if (platform.startsWith('win')) return 'Windows PC'
  if (platform.startsWith('linux')) return 'Linux computer'
  return 'Computer'
}

/** What a list shows for an account computer: the name it said when it connected here, else one from its platform. */
export function accountDeviceName(accounts: Pick<AccountComputersApi, 'name'> | undefined, device: Pick<AccountDevice, 'identity' | 'platform'>): string {
  return accounts?.name(device.identity) ?? accountComputerName(device)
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
  /** The name `identity` said itself when it last connected here, while it is kept; until then, none. */
  name(identity: string): string | undefined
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
