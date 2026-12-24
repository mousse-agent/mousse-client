// Android picture-in-picture and immersive mode (MousseWindowPlugin): the Browser screen can shrink the app into a small
// floating window showing only the live page, so the person keeps it in sight while using other apps. Off Android (the
// web build, iOS) every call does nothing and PiP is never supported.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useSyncExternalStore } from 'react'

/** The page's shape, as its picture's width and height. */
export interface PipAspect {
  width: number
  height: number
}

interface MousseWindowPlugin {
  isPictureInPictureSupported(): Promise<{ supported: boolean }>
  enterPictureInPicture(options: { aspectWidth: number; aspectHeight: number }): Promise<{ supported: boolean }>
  setAutoEnterPictureInPicture(options: { enabled: boolean; aspectWidth: number; aspectHeight: number }): Promise<{ supported: boolean }>
  setImmersive(options: { on: boolean }): Promise<void>
  setBackground(options: { color: string }): Promise<void>
  addListener(event: 'pictureInPictureChanged', listener: (event: { active: boolean; started?: boolean }) => void): Promise<PluginListenerHandle>
}

let plugin: MousseWindowPlugin | undefined
/** The plugin on Android, else nothing. */
let native = (): MousseWindowPlugin | undefined => {
  if (Capacitor.getPlatform() !== 'android') return undefined
  plugin ??= registerPlugin<MousseWindowPlugin>('MousseWindow')
  return plugin
}

const DEFAULT_ASPECT: PipAspect = { width: 16, height: 10 }
const sizeOf = (aspect?: PipAspect) => {
  const { width, height } = aspect && aspect.width > 0 && aspect.height > 0 ? aspect : DEFAULT_ASPECT
  return { aspectWidth: Math.round(width), aspectHeight: Math.round(height) }
}

let active = false
/** Whether the app's activity is started: off with the screen off, even while Android keeps it in PiP mode. */
let started = true
const listeners = new Set<() => void>()
let handle: Promise<PluginListenerHandle | undefined> | undefined

function setState(next: boolean, nextStarted = started): void {
  if (next === active && nextStarted === started) return
  active = next
  started = nextStarted
  for (const listener of listeners) listener()
}

/** Starts following the plugin's PiP changes once something listens. */
function follow(): void {
  if (handle) return
  const window = native()
  handle = window ? window.addListener('pictureInPictureChanged', (event) => setState(event.active === true, event.started !== false)).catch(() => undefined) : Promise.resolve(undefined)
}

/** Whether this phone can show the app in picture-in-picture (Android with PiP only). */
export async function pipSupported(): Promise<boolean> {
  const window = native()
  if (!window) return false
  try {
    return (await window.isPictureInPictureSupported()).supported === true
  } catch {
    return false
  }
}

/** Shrinks the app into a picture-in-picture window at the page's shape; false when it can't. */
export async function enterPip(aspect?: PipAspect): Promise<boolean> {
  const window = native()
  if (!window) return false
  follow()
  try {
    return (await window.enterPictureInPicture(sizeOf(aspect))).supported === true
  } catch {
    return false
  }
}

/** Whether leaving the app (Home, another app) shrinks it into picture-in-picture by itself, at the page's shape. */
export async function setAutoPip(on: boolean, aspect?: PipAspect): Promise<void> {
  const window = native()
  if (!window) return
  follow()
  await window.setAutoEnterPictureInPicture({ enabled: on, ...sizeOf(aspect) }).catch(() => undefined)
}

/** Hides (on) or shows the phone's status and navigation bars; a swipe from the edge shows them for a moment. */
export async function setImmersive(on: boolean): Promise<void> {
  await native()?.setImmersive({ on }).catch(() => undefined)
}

/** Gives the window behind the page this colour (`#rrggbb`): it shows wherever Android has not drawn the page. */
export async function setWindowBackground(color: string): Promise<void> {
  await native()?.setBackground({ color }).catch(() => undefined)
}

/** Calls `listener` with whether the app is in picture-in-picture each time that changes. Returns the stop. */
export function onPipChange(listener: (active: boolean) => void): () => void {
  follow()
  const call = () => listener(active)
  listeners.add(call)
  return () => { listeners.delete(call) }
}

/** Whether the app is laid out for picture-in-picture now (the page only), even while the screen is off. */
export function inPictureInPicture(): boolean {
  return active
}

/** Whether a picture-in-picture window is on screen now: in PiP and started. */
export function shownInPictureInPicture(): boolean {
  return active && started
}

const subscribe = (change: () => void) => onPipChange(change)

/** Whether the app shows in picture-in-picture now, kept current; for screens that lay out differently in it. */
export function useInPictureInPicture(): boolean {
  return useSyncExternalStore(subscribe, inPictureInPicture, inPictureInPicture)
}

/** Whether a picture-in-picture window is on screen now, kept current: the page counts as shown then. */
export function useShownInPictureInPicture(): boolean {
  return useSyncExternalStore(subscribe, shownInPictureInPicture, shownInPictureInPicture)
}

/**
 * Whether the app counts as in the foreground for its connections: active, or showing a picture-in-picture window (the
 * app is paused there, but its page still streams). Calls `send` on each change; returns the setter for "active".
 */
export function followForeground(send: (foreground: boolean) => void): (active: boolean) => void {
  let active = true
  let sent = true
  const update = () => {
    const foreground = active || shownInPictureInPicture()
    if (foreground === sent) return
    sent = foreground
    send(foreground)
  }
  onPipChange(update)
  return (next) => {
    active = next
    update()
  }
}

/** For tests: a stand-in plugin (as on Android), or the real lookup again; and a PiP change as the plugin sends it. */
export const pictureInPictureForTests = {
  usePlugin(fake?: MousseWindowPlugin): void {
    handle = undefined
    active = false
    started = true
    native = fake ? () => fake : () => {
      if (Capacitor.getPlatform() !== 'android') return undefined
      plugin ??= registerPlugin<MousseWindowPlugin>('MousseWindow')
      return plugin
    }
  },
  change(next: boolean, nextStarted = true): void {
    setState(next, nextStarted)
  },
}
