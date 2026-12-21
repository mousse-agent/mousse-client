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

let launchTaken = false

/**
 * Hears pairing links: the one that started the app (once per app run: Capacitor keeps answering getLaunchUrl with
 * it) and each one opened while the app runs. Other links are left to MousseLinks.
 */
export function listenForPairLinks(app: AppLinks = CapacitorApp): () => void {
  const take = (url: string | undefined) => { if (isPairLink(url)) pairLinks.open(url) }
  if (!launchTaken) {
    launchTaken = true
    void app.getLaunchUrl().then((launch) => take(launch?.url), () => undefined)
  }
  const handle = app.addListener('appUrlOpen', ({ url }) => take(url))
  return () => { void handle.then((listener) => listener.remove()) }
}
