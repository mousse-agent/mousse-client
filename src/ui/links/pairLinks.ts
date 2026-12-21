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

/**
 * How soon after the app starts listening Capacitor's copy of the launch link arrives. On Android it answers
 * getLaunchUrl with the intent that started the app and also replays that intent as a retained appUrlOpen, which
 * reaches the listener as soon as it is added. A tap the person makes again takes far longer than this.
 */
const REPLAY_MS = 2_000

let launchTaken = false

/** For tests: forget that the launch link was read, as a new app run would. */
export function resetPairLinkLaunch(): void {
  launchTaken = false
}

/**
 * Hears pairing links: the one that started the app (once per app run: Capacitor keeps answering getLaunchUrl with
 * it) and each one opened while the app runs. Other links are left to MousseLinks.
 *
 * The launch link counts once. Its copy from the other source (the replayed appUrlOpen, or the getLaunchUrl answer
 * when the replay came first) is dropped, once, and only at startup; any other open of the same link is a new tap.
 */
export function listenForPairLinks(app: AppLinks = CapacitorApp, now: () => number = Date.now): () => void {
  const startup = !launchTaken
  launchTaken = true
  const replayUntil = now() + REPLAY_MS
  // The launch link as the first source brought it, while its copy from the other source may still come.
  let launch: { url: string; from: 'launch' | 'opened' } | undefined
  let launchAnswered = !startup
  const open = (url: string | undefined) => { if (isPairLink(url)) pairLinks.open(url.trim()) }

  if (startup) {
    void app.getLaunchUrl().then((answer) => {
      launchAnswered = true
      const url = answer?.url?.trim()
      if (launch?.from === 'opened') {
        const replayed = launch.url === url
        launch = undefined
        if (replayed) return
      }
      if (isPairLink(url) && now() <= replayUntil) launch = { url, from: 'launch' }
      open(url)
    }, () => { launchAnswered = true })
  }
  const handle = app.addListener('appUrlOpen', ({ url }) => {
    const link = url?.trim()
    if (startup && now() <= replayUntil) {
      if (launch?.from === 'launch' && launch.url === link) {
        launch = undefined
        return
      }
      if (!launchAnswered && !launch && isPairLink(link)) launch = { url: link, from: 'opened' }
    }
    open(link)
  })
  return () => { void handle.then((listener) => listener.remove()) }
}
