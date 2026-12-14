// Mousse Plus sign-in through a device link: the engine asks Plus for a code, the app opens the
// dashboard's link page in the system browser, the user approves there, and the engine polls Plus
// until it answers. The code rides in the URL fragment, never in the query, so it stays out of
// server logs and referrers.
import type { MousseNetPluginInterface, PlusLinkStart, PlusLinkStatus } from '../net/engine/contract'

export type PlusLinkResult = 'approved' | 'denied' | 'expired'

/** The engine's Plus link calls, when this build has them. */
export interface PlusLinkClient {
  start(): Promise<PlusLinkStart>
  status(): Promise<PlusLinkStatus>
  cancel(): Promise<void>
}

/** How the user chose to sign in on the dashboard. */
export type PlusLinkVia = { email: string } | { provider: 'google' }

/**
 * The Plus link calls of the engine plugin, or undefined where the build has none (the web too).
 * A Capacitor plugin is a proxy on which every method name looks present, so the build is asked:
 * a status read that the native side does not implement rejects, and Plus counts as missing.
 */
export async function detectPlusLink(plugin: MousseNetPluginInterface | undefined): Promise<PlusLinkClient | undefined> {
  if (!plugin) return undefined
  const { plusLinkStart, plusLinkStatus, plusLinkCancel } = plugin
  if (typeof plusLinkStart !== 'function' || typeof plusLinkStatus !== 'function' || typeof plusLinkCancel !== 'function') return undefined
  try {
    const status = await plusLinkStatus.call(plugin)
    if (!status || typeof status.linked !== 'boolean') return undefined
  } catch {
    return undefined
  }
  return {
    start: () => plusLinkStart.call(plugin),
    status: () => plusLinkStatus.call(plugin),
    cancel: () => plusLinkCancel.call(plugin),
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function isPlausibleEmail(value: string): boolean {
  return EMAIL.test(value.trim())
}

/**
 * The page to open: the verify URL Plus returned, with the code and the sign-in choice in the
 * fragment. Only https pages are opened.
 */
export function plusLinkPageUrl(verifyUrl: string, userCode: string, via: PlusLinkVia): string {
  const url = new URL(verifyUrl)
  if (url.protocol !== 'https:') throw new Error('Mousse Plus returned a sign-in page that is not https.')
  const fragment = new URLSearchParams({ code: userCode })
  if ('email' in via) fragment.set('email', via.email.trim())
  else fragment.set('provider', via.provider)
  url.hash = fragment.toString()
  return url.toString()
}

/** The finished result of a link status, or undefined while Plus has not answered. */
export function plusLinkResult(status: PlusLinkStatus): PlusLinkResult | undefined {
  if (status.linkResult === 'approved' || (status.linked && !status.pending)) return 'approved'
  if (status.linkResult === 'denied') return 'denied'
  if (status.linkResult === 'expired' || status.linkResult === 'gone') return 'expired'
  return undefined
}
