// Pairing links opened from outside the app (`mousse://pair?n=…#…` from a browser, a chat or the system camera). The
// scheme is registered in AndroidManifest.xml and Info.plist; Capacitor's App plugin brings the link. The pairing
// screen takes it and starts the same pairing a pasted link does.
import { useSyncExternalStore } from 'react'
import { App as CapacitorApp } from '@capacitor/app'

/** Whether `url` is a pairing link. */
export function isPairLink(url: string | undefined): url is string {
  return !!url && /^mousse:\/\/pair(?:[?#]|$)/i.test(url.trim())
}

let pending: string | undefined
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }

/** The pairing link opened last, until the pairing screen takes it. */
export const pairLinks = {
  open(url: string): void {
    pending = url.trim()
    changed()
  },
  peek: (): string | undefined => pending,
  take(): string | undefined {
    const url = pending
    pending = undefined
    if (url) changed()
    return url
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

/** The pairing link waiting for the pairing screen, if any. */
export function usePendingPairLink(): string | undefined {
  return useSyncExternalStore(pairLinks.subscribe, pairLinks.peek, () => undefined)
}

type AppLinks = Pick<typeof CapacitorApp, 'getLaunchUrl' | 'addListener'>
type Source = 'launch' | 'opened'

/**
 * How long after one source brings a link the other may bring the same tap again. On Android, Capacitor answers
 * getLaunchUrl with the intent that started the app and also replays it as a retained appUrlOpen.
 */
const ECHO_MS = 10_000

let launchTaken = false
let lastArrival: { url: string; source: Source; at: number } | undefined

/**
 * One tap on a pairing link, from either source. The same link from the other source soon after is the same tap
 * (Android's replay of the launch intent) and is dropped once; any other repeat is a new tap and opens again.
 */
export function pairLinkArrived(url: string | undefined, source: Source, now = Date.now()): void {
  if (!isPairLink(url)) return
  const link = url.trim()
  const last = lastArrival
  if (last && last.url === link && last.source !== source && now - last.at < ECHO_MS) {
    lastArrival = undefined
    return
  }
  lastArrival = { url: link, source, at: now }
  pairLinks.open(link)
}

/** For tests: forget the launch link and the last arrival, as a new app run would. */
export function resetPairLinkArrivals(): void {
  launchTaken = false
  lastArrival = undefined
}

/**
 * Hears pairing links: the one that started the app (once per app run: Capacitor keeps answering getLaunchUrl with
 * it) and each one opened while the app runs. Other links are left to MousseLinks.
 */
export function listenForPairLinks(app: AppLinks = CapacitorApp): () => void {
  if (!launchTaken) {
    launchTaken = true
    void app.getLaunchUrl().then((launch) => pairLinkArrived(launch?.url, 'launch'), () => undefined)
  }
  const handle = app.addListener('appUrlOpen', ({ url }) => pairLinkArrived(url, 'opened'))
  return () => { void handle.then((listener) => listener.remove()) }
}
