import { LocalNotifications } from '@capacitor/local-notifications'
import { Capacitor } from '@capacitor/core'
import { useSyncExternalStore } from 'react'
import { showToast } from '../toast/toastStore'

/**
 * Tells the person that one of their bots waits for a yes: in the app with a toast, and outside it with a notification
 * of this phone, if they turned that on. Neither says what it is about: a locked screen can be read by anybody. Nothing
 * comes from a server here. A phone whose app is closed hears of it when it is opened.
 */
const WANTED = 'mousse.groups.notifyOk'
const NOTICE_ID = 71_001
export const OPEN_GROUPS_EVENT = 'mousse:open-groups'

const available = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LocalNotifications')
const stored = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const store = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value) } catch { /* This session only. */ } }

export const canNotify = available
export const wantsNotice = () => stored(WANTED) === '1'
/** Turned on by hand only. Answers whether it is on now: the phone may refuse it. */
export async function setNotice(on: boolean): Promise<boolean> {
  if (!on) {
    store(WANTED, null)
    void LocalNotifications.cancel({ notifications: [{ id: NOTICE_ID }] }).catch(() => {})
    return false
  }
  const { display } = await LocalNotifications.requestPermissions().catch(() => ({ display: 'denied' }))
  store(WANTED, display === 'granted' ? '1' : null)
  return display === 'granted'
}

/** What was told of already, by person, so a list read again tells nothing twice. In memory: a start tells once more. */
const told = new Map<string, Set<string>>()
export const forgetTold = () => told.clear()

/** `waiting`: the IDs of all that waits now. `looking`: the list of it is on screen, which says it by itself. */
export function tellWaiting(person: string, waiting: readonly string[], looking: boolean) {
  const before = told.get(person) ?? new Set<string>()
  const fresh = waiting.filter(id => !before.has(id))
  told.set(person, new Set(waiting))
  if (!waiting.length && available()) void LocalNotifications.cancel({ notifications: [{ id: NOTICE_ID }] }).catch(() => {})
  if (!fresh.length) return
  if (document.visibilityState === 'visible') {
    if (!looking) showToast({ key: 'groups-ok', message: 'A bot needs your OK', action: { label: 'Open', run: () => window.dispatchEvent(new Event(OPEN_GROUPS_EVENT)) } })
  } else if (wantsNotice() && available()) {
    void LocalNotifications.schedule({ notifications: [{ id: NOTICE_ID, title: 'Mousse', body: 'A bot needs your OK' }] }).catch(() => {})
  }
}

/** A tap on the notification opens Groups, where what waits is on top. */
export function listenToNotice(): () => void {
  if (!available()) return () => {}
  const handle = LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
    if (notification.id === NOTICE_ID) window.dispatchEvent(new Event(OPEN_GROUPS_EVENT))
  })
  return () => { void handle.then(listener => listener.remove(), () => {}) }
}

const ASKED = 'mousse.groups.asksMe'
/**
 * Whether the bots of the person signed in may ask for a yes, as last seen: then Groups is read on every tab, not only
 * on its own. Of one person at a time: whoever is read next replaces it.
 */
export const mayBeAsked = () => stored(ASKED) !== null
export function setMayBeAsked(person: string, asked: boolean) {
  if (asked) store(ASKED, person)
  else if (mayBeAsked()) store(ASKED, null)
}

let count = 0
const watchers = new Set<() => void>()
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }
export function setWaitingCount(next: number) {
  if (count === next) return
  count = next
  for (const watcher of [...watchers]) watcher()
}
/** How much waits for this person, for the mark on Groups. */
export const useWaitingCount = () => useSyncExternalStore(watch, () => count)
