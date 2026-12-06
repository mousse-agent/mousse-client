// Copy and share for selected messages (the mobile app's `copiedText` and `shareText`): the words of several messages,
// oldest first, one paragraph each; shared through the phone's share sheet, else the browser's, else copied.
import { Capacitor, registerPlugin } from '@capacitor/core'
import { copyText } from '../timeline/actions'

/** The words of `texts` in order, each trimmed, empty ones left out, a blank line between them. */
export function joinMessages(texts: readonly string[]): string {
  return texts.map((text) => text.trim()).filter(Boolean).join('\n\n')
}

/** The native share sheet, when the app was built with a Share plugin. */
interface SharePlugin {
  share(options: { text: string; dialogTitle?: string }): Promise<unknown>
}
const NativeShare = /* @__PURE__ */ registerPlugin<SharePlugin>('Share')

/** True when sharing was cancelled by the person rather than failing. */
const cancelled = (error: unknown): boolean => {
  const name = (error as { name?: string } | null)?.name
  const message = String((error as { message?: string } | null)?.message ?? error ?? '')
  return name === 'AbortError' || /cancel/i.test(message)
}

export type ShareOutcome = 'shared' | 'cancelled' | 'copied' | 'failed'

/** Shares `text` with another app: the phone's share sheet, else the browser's, else the clipboard. */
export async function shareText(text: string): Promise<ShareOutcome> {
  if (!text) return 'failed'
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Share')) {
    try {
      await NativeShare.share({ text })
      return 'shared'
    } catch (error) {
      if (cancelled(error)) return 'cancelled'
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ text })
      return 'shared'
    } catch (error) {
      if (cancelled(error)) return 'cancelled'
    }
  }
  return (await copyText(text)) ? 'copied' : 'failed'
}

/** Says `text` to a screen reader through one shared polite live region. */
export function announce(text: string): void {
  if (typeof document === 'undefined') return
  let region = document.getElementById('m-announcer')
  if (!region) {
    region = document.createElement('div')
    region.id = 'm-announcer'
    region.className = 'm-sr-only'
    region.setAttribute('role', 'status')
    region.setAttribute('aria-live', 'polite')
    document.body.appendChild(region)
  }
  region.textContent = ''
  const target = region
  setTimeout(() => { target.textContent = text }, 30)
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined

/** Shows `text` briefly at the bottom of the screen and says it to a screen reader. */
export function showNotice(text: string): void {
  announce(text)
  if (typeof document === 'undefined') return
  let toast = document.getElementById('m-notice-toast')
  if (!toast) {
    toast = document.createElement('div')
    toast.id = 'm-notice-toast'
    toast.className = 'm-notice-toast'
    toast.setAttribute('aria-hidden', 'true')
    document.body.appendChild(toast)
  }
  toast.textContent = text
  toast.dataset.shown = 'true'
  if (noticeTimer) clearTimeout(noticeTimer)
  const shown = toast
  noticeTimer = setTimeout(() => { delete shown.dataset.shown }, 2600)
}
