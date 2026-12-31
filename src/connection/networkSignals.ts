// Moments when the phone's network may have changed: the OS reports a new connection (Wi-Fi on or
// off, another network), the browser goes online or offline, or the app comes back to the
// foreground. Sessions use them to check their path at once instead of waiting for a missed ping.

export interface NetworkSignals {
  /** Calls `listener` after each change, with whether the app came back; returns a function that stops it. */
  onChange(listener: (returned: boolean) => void): () => void
}

const listeners = new Set<(returned: boolean) => void>()
let started = false

function notify(returned: boolean): void {
  for (const listener of [...listeners]) {
    try {
      listener(returned)
    } catch {
      // One listener's failure never stops the others.
    }
  }
}

function start(): void {
  if (started) return
  started = true
  const changed = () => notify(false)
  if (typeof window !== 'undefined') {
    window.addEventListener('online', changed)
    window.addEventListener('offline', changed)
  }
  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') notify(true)
    })
  // The Capacitor plugin reports Wi-Fi and cellular changes the browser events miss.
  void import('@capacitor/network')
    .then(({ Network }) => Network.addListener('networkStatusChange', changed))
    .catch(() => undefined)
  // The webview may not report its return as a visibility change; the app plugin does.
  void import('@capacitor/app')
    .then(({ App }) => App.addListener('resume', () => notify(true)))
    .catch(() => undefined)
}

/** The device's network signals, shared by every session. */
export const deviceNetworkSignals: NetworkSignals = {
  onChange(listener) {
    start()
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

/**
 * Calls `back` when the app (`returned`) or the network comes back. Android tells of every change in how strong the
 * network is, too: every few seconds, with nothing back.
 */
export function onBack(signals: NetworkSignals, back: (returned: boolean) => void): () => void {
  let online = navigator.onLine
  return signals.onChange(returned => {
    const before = online
    online = navigator.onLine
    if (returned || (!before && online)) back(returned)
  })
}

/** Signals a test fires by hand. */
export function manualNetworkSignals(): NetworkSignals & { fire(returned?: boolean): void } {
  const own = new Set<(returned: boolean) => void>()
  return {
    onChange(listener) {
      own.add(listener)
      return () => {
        own.delete(listener)
      }
    },
    fire(returned = false) {
      for (const listener of [...own]) listener(returned)
    },
  }
}
