// The Browser screen's short notes: one toast at a time near the top of the page, an icon and a few words, gone after
// about 2.5 seconds. A new note replaces the one showing. They say what the screen's icons can't (view only, in use on
// another device, a dialog, another tab); a real loss of the link is still said by `ConnectionNotice` alone.
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, BrowserTab, Eye, Hand, Info, Keyboard, Lock, Monitor } from '../components/icons'

/** How long a short note stays; a longer one stays a little longer, to be read. */
export const TOAST_MS = 2500
const TOAST_MAX_MS = 6000

export type ToastIcon = 'info' | 'eye' | 'monitor' | 'tab' | 'hand' | 'alert' | 'keyboard' | 'lock'

export interface ToastLine {
  id: number
  text: string
  icon: ToastIcon
}

/** How long `text` stays on screen. */
export function toastMs(text: string): number {
  return Math.min(TOAST_MAX_MS, Math.max(TOAST_MS, text.length * 55))
}

export interface PageToastApi {
  line?: ToastLine
  /** Says `text` now, in place of the note showing; answers the note's id. */
  say(text: string, icon?: ToastIcon): number
  /** Takes the note `id` away early, if it still shows. */
  dismiss(id: number): void
}

/** The one toast of a screen, and how to say a note in it. */
export function usePageToast(): PageToastApi {
  const [line, setLine] = useState<ToastLine>()
  const serial = useRef(0)
  const timer = useRef<number | undefined>(undefined)
  const say = useCallback((text: string, icon: ToastIcon = 'info') => {
    const id = ++serial.current
    setLine({ id, text, icon })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setLine((now) => (now?.id === id ? undefined : now)), toastMs(text))
    return id
  }, [])
  const dismiss = useCallback((id: number) => setLine((now) => (now?.id === id ? undefined : now)), [])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return { ...(line ? { line } : {}), say, dismiss }
}

/**
 * Says `text` in the toast each time it starts to hold (undefined, then a line, or another line), and takes it away
 * early once it no longer holds. The same line held on is said once.
 */
export function useSayWhile(toast: Pick<PageToastApi, 'say' | 'dismiss'>, text: string | undefined, icon?: ToastIcon): void {
  const { say, dismiss } = toast
  useEffect(() => {
    if (!text) return undefined
    const id = say(text, icon)
    return () => dismiss(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])
}

const ICONS = { info: Info, eye: Eye, monitor: Monitor, tab: BrowserTab, hand: Hand, alert: AlertTriangle, keyboard: Keyboard, lock: Lock }

/** The toast over the top of the page; nothing while there is none. */
export function PageToast({ line }: { line?: ToastLine }) {
  if (!line) return null
  const Icon = ICONS[line.icon]
  return (
    <p key={line.id} className="m-browser__toast" role="status">
      <Icon size={16} aria-hidden="true" />
      <span>{line.text}</span>
    </p>
  )
}
