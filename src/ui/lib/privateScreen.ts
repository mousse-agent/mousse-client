// While a form holds secrets (`/secform`), the app keeps them off the phone's own pictures of it: Android marks the
// window secure (no screenshots, a blank card in Recents), and iOS covers the app before it takes its app-switcher
// snapshot (MoussePrivacyPlugin). Leaving the app also clears the form (`onAppHidden`).
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

interface MoussePrivacyPlugin {
  setSecure(options: { secure: boolean }): Promise<void>
}

let plugin: MoussePrivacyPlugin | undefined
let holds = 0
/** Where the secure state goes: the app's plugin, or a test's. */
let send = (secure: boolean): void => {
  if (!Capacitor.isNativePlatform()) return
  plugin ??= registerPlugin<MoussePrivacyPlugin>('MoussePrivacy')
  void plugin.setSecure({ secure }).catch(() => undefined)
}

/**
 * Demo builds only (the fake connection's `&secretShots`): the window is never marked secure, so a secret card can be
 * screenshotted with dummy values. Real builds never call it.
 */
export function allowScreenshotsForDemo(): void {
  send = () => undefined
}

/**
 * Hides the app from screenshots and the app switcher until every hold is released; returns the release. Release it once
 * what it hides is out of the page: Android then waits until the page without it is on the screen (MoussePrivacyPlugin).
 */
export function holdPrivateScreen(): () => void {
  holds += 1
  if (holds === 1) send(true)
  let released = false
  return () => {
    if (released) return
    released = true
    holds -= 1
    if (holds === 0) send(false)
  }
}

/**
 * Whether a masked value may be shown (Show). Android keeps a secure window out of screenshots and recordings; iOS
 * can't keep a screenshot out (it only says one was taken), so there a masked value is never drawn.
 */
export function revealAllowed(): boolean {
  return Capacitor.getPlatform() !== 'ios'
}

/** For tests: where the secure state goes, and how many holds there are now. */
export function privateScreenForTests(next?: (secure: boolean) => void): { holds(): number } {
  if (next) send = next
  return { holds: () => holds }
}

/**
 * Calls `listener` whenever the app leaves the screen: the page is hidden, or (in the app) it stops being active, as
 * when the app switcher opens. Returns the stop.
 */
export function onAppHidden(listener: () => void): () => void {
  const onVisibility = () => { if (document.visibilityState === 'hidden') listener() }
  document.addEventListener('visibilitychange', onVisibility)
  let handle: PluginListenerHandle | undefined
  let stopped = false
  if (Capacitor.isNativePlatform()) {
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => { if (!isActive) listener() }).then(
      (added) => { if (stopped) void added.remove(); else handle = added },
      () => undefined,
    )
  }
  return () => {
    stopped = true
    document.removeEventListener('visibilitychange', onVisibility)
    void handle?.remove()
  }
}
