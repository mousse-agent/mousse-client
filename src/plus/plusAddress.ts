// Which Mousse Plus this phone signs in to. Empty means the hosted service; Settings › About › Advanced (and the sign-in
// screen's Advanced) set another one for testing. A change counts from the next sign-in.

/** The hosted Mousse Plus API. */
export const DEFAULT_PLUS_URL = 'https://api.mousse.work'
/** The hosted Mousse Plus dashboard (account, plan, devices). */
export const PLUS_DASHBOARD_URL = 'https://dash.mousse.work'

const ADDRESS_KEY = 'mousse.plus.address'

const listeners = new Set<() => void>()
let cached: string | undefined

/** The address set in Advanced, or '' for the hosted service. */
export function plusAddress(): string {
  if (cached === undefined) {
    try {
      cached = globalThis.localStorage?.getItem(ADDRESS_KEY) ?? ''
    } catch {
      cached = ''
    }
  }
  return cached
}

/** The Plus URL sign-in uses: the address set in Advanced, else the hosted service. */
export function plusUrl(): string {
  return plusAddress() || DEFAULT_PLUS_URL
}

/** Whether `url` (the Plus a phone is linked to, from its status) is the hosted service, whose dashboard is the hosted one. */
export function isHostedPlus(url: string | undefined): boolean {
  return (url ?? DEFAULT_PLUS_URL).replace(/\/+$/, '') === DEFAULT_PLUS_URL
}

export type PlusAddressCheck = { ok: true; address: string } | { ok: false; error: string }

/**
 * An address typed in Advanced, as it is kept: '' (the hosted service), or an `https://` origin with no path. The
 * engine checks it again when it opens Plus.
 */
export function checkPlusAddress(input: string): PlusAddressCheck {
  const text = input.trim()
  if (!text) return { ok: true, address: '' }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, error: 'Enter an address like https://api.mousse.work' }
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'The address must start with https://' }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash || url.username || url.password) {
    return { ok: false, error: 'Enter only the address, with no path.' }
  }
  const address = url.origin
  return { ok: true, address: address === DEFAULT_PLUS_URL ? '' : address }
}

/** Keep `address` ('' for the hosted service). */
export function setPlusAddress(address: string): void {
  cached = address
  try {
    if (address) globalThis.localStorage?.setItem(ADDRESS_KEY, address)
    else globalThis.localStorage?.removeItem(ADDRESS_KEY)
  } catch {
    // Storage can be unavailable (tests); the address still holds until the app closes.
  }
  for (const listener of listeners) listener()
}

export function subscribePlusAddress(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Tests: forget the cached address. */
export function resetPlusAddressCache(): void {
  cached = undefined
}
