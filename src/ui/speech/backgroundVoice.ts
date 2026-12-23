// Read aloud and voice chat go on while the app is off screen or the phone is locked. On Android a foreground service
// keeps the app running, with a notification that controls them (MousseVoiceService) and, for voice chat, a floating
// pill over other apps (MousseVoicePill). Elsewhere (the web build, iOS) nothing keeps them going, so leaving the app
// pauses the one and ends the other.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { setVoicePill, subscribeVoicePrefs, voicePill, voicePillChosen } from '../lib/voicePrefs'

/** What the notification and the pill show. */
export interface BackgroundSpeech {
  kind: 'readAloud' | 'voiceChat'
  /** Read aloud's `loading`, `playing` or `paused`, or voice chat's phase. */
  status: string
  /** The words for `status`. */
  label: string
  /** A passing note ("The message could not be sent."): the notification shows it instead of `label`. */
  note?: string
  muted?: boolean
  /** The person has started speaking. */
  heard?: boolean
}

/** A button of the notification, the lock screen, a headset or the pill. */
export type BackgroundAction = 'pause' | 'resume' | 'stop' | 'mute' | 'unmute' | 'end'

/** Something that speaks: read aloud, or one conversation's voice chat. */
export interface SpeechSource {
  subscribe(listener: () => void): () => void
  /** What it does now, or null while there is nothing to keep going. */
  get(): BackgroundSpeech | null
  act(action: BackgroundAction): void
  /** The app left the screen and nothing keeps it going. */
  leave(): void
}

/** Whether this phone can show the pill, and whether the person allows it ("Display over other apps"). */
export interface PillAccess {
  supported: boolean
  allowed: boolean
  /** Android keeps that switch locked for an app not installed from a store (Android 15+). */
  restricted: boolean
}

export interface BackgroundSink {
  /** Asks once for leave to show voice chat's notification (Android 13+). */
  prepare(): Promise<void>
  /** False when the phone did not let it go on in the background. */
  show(speech: BackgroundSpeech & { pill: boolean }): Promise<boolean>
  hide(): void
  pillAccess(): Promise<PillAccess>
  /** Opens the phone's page to allow the pill; answers once the person comes back. */
  allowPill(): Promise<PillAccess>
  /** Opens Mousse's App info page, where a locked switch is unlocked; answers once the person comes back. */
  openAppInfo(): Promise<PillAccess>
  onAction(listener: (action: BackgroundAction | 'refused') => void): void
}

interface VoicePlugin {
  prepare(): Promise<void>
  show(speech: BackgroundSpeech & { pill: boolean }): Promise<{ shown: boolean }>
  hide(): Promise<void>
  pillAccess(): Promise<PillAccess>
  allowPill(): Promise<PillAccess>
  openAppInfo(): Promise<PillAccess>
  addListener(event: 'action', listener: (event: { action: BackgroundAction | 'refused' }) => void): Promise<PluginListenerHandle>
}

const NO_PILL: PillAccess = { supported: false, allowed: false, restricted: false }

function nativeSink(): BackgroundSink | undefined {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('MousseVoice')) return undefined
  const plugin = registerPlugin<VoicePlugin>('MousseVoice')
  return {
    prepare: () => plugin.prepare().catch(() => undefined),
    show: (speech) => plugin.show(speech).then((answer) => answer.shown, () => false),
    hide: () => void plugin.hide().catch(() => undefined),
    pillAccess: () => plugin.pillAccess().catch(() => NO_PILL),
    allowPill: () => plugin.allowPill().catch(() => NO_PILL),
    openAppInfo: () => plugin.openAppInfo().catch(() => NO_PILL),
    onAction: (listener) => void plugin.addListener('action', (event) => listener(event.action)).catch(() => undefined),
  }
}

let sink: BackgroundSink | undefined
let sinkReady = false
const sources = new Set<SpeechSource>()
/** What the service shows now, and for whom. */
let shown: { source: SpeechSource; key: string } | null = null

const hidden = () => document.visibilityState === 'hidden'

function theSink(): BackgroundSink | undefined {
  if (!sinkReady) takeSink(nativeSink())
  return sink
}

function takeSink(next: BackgroundSink | undefined): void {
  sink = next
  sinkReady = true
  next?.onAction((action) => {
    if (action === 'refused') refused()
    else shown?.source.act(action)
  })
}

/** The phone did not let it go on, or stopped it: off screen it stops now, as it would have on leaving. */
function refused(): void {
  shown = null
  if (hidden()) leave()
}

/** The app is off screen: everything the service does not keep going stops. */
function leave(): void {
  for (const source of [...sources]) if (source !== shown?.source) source.leave()
}

function update(): void {
  const service = theSink()
  if (!service) return
  // Voice chat goes before read aloud, which it stops anyway.
  let now: { source: SpeechSource; speech: BackgroundSpeech } | undefined
  for (const source of sources) {
    const speech = source.get()
    if (speech && (!now || (speech.kind === 'voiceChat' && now.speech.kind !== 'voiceChat'))) now = { source, speech }
  }
  if (!now) {
    if (shown) service.hide()
    shown = null
    return
  }
  // Android starts such a service only while the app is on screen.
  if (!shown && hidden()) return
  const speech = { ...now.speech, pill: voicePill() }
  const key = JSON.stringify(speech)
  if (shown?.source === now.source && shown.key === key) return
  const mine = (shown = { source: now.source, key })
  void service.show(speech).then((ok) => { if (!ok && shown?.source === mine.source) refused() })
}

function onVisibility(): void {
  if (hidden()) leave()
  // What began in the moment before the app was back on screen can be kept going now.
  else update()
}

/** Settles once the app is on screen: a page of Android's can answer a moment before that. */
function onScreen(): Promise<void> {
  if (!hidden()) return Promise.resolve()
  return new Promise((resolve) => {
    const check = () => {
      if (hidden()) return
      document.removeEventListener('visibilitychange', check)
      resolve()
    }
    document.addEventListener('visibilitychange', check)
  })
}

let unfollow: (() => void) | undefined

/** Keeps `source` going off screen for as long as it is offered. Returns the release. */
export function offerSpeech(source: SpeechSource): () => void {
  if (!sources.size) {
    document.addEventListener('visibilitychange', onVisibility)
    unfollow = subscribeVoicePrefs(update)
  }
  sources.add(source)
  const unsubscribe = source.subscribe(update)
  update()
  return () => {
    unsubscribe()
    sources.delete(source)
    update()
    if (sources.size) return
    document.removeEventListener('visibilitychange', onVisibility)
    unfollow?.()
  }
}

/**
 * What VoicePillSheet asks now: `offer`, before the first voice chat, whether to show the pill; `blocked`, back from
 * Android's page with the pill still not allowed, whether to open App info.
 */
export interface PillQuestion {
  step: 'offer' | 'blocked'
  /** Android keeps the switch locked, so the way there has a step more. */
  restricted: boolean
  answer(yes: boolean): void
}

let question: PillQuestion | null = null
const askers = new Set<() => void>()

function setQuestion(next: PillQuestion | null): void {
  question = next
  for (const listener of [...askers]) listener()
}

function ask(step: PillQuestion['step'], restricted: boolean): Promise<boolean> {
  return new Promise((resolve) => setQuestion({ step, restricted, answer: resolve }))
}

/** Asks Android for the pill. While it is still not allowed, says what to do and opens App info, until "Not now". */
async function allowPill(service: BackgroundSink): Promise<PillAccess> {
  let access = await service.allowPill()
  while (access.supported && !access.allowed && await ask('blocked', access.restricted)) access = await service.openAppInfo()
  setQuestion(null)
  return access
}

export function usePillQuestion(): PillQuestion | null {
  return useSyncExternalStore((listener) => { askers.add(listener); return () => askers.delete(listener) }, () => question)
}

const PREPARED_KEY = 'mousse.voice.notificationsAsked'

function takeFirst(key: string): boolean {
  try {
    if (localStorage.getItem(key)) return false
    localStorage.setItem(key, '1')
    return true
  } catch {
    return false
  }
}

/** What is being settled now, for a second tap meanwhile. */
let settling: Promise<void> | undefined

/**
 * What to settle before voice chat starts, the first time: whether to show the pill, and leave for the notification.
 * Undefined when there is nothing to ask, so voice chat starts at once.
 */
export function beforeVoiceChat(): Promise<void> | undefined {
  if (settling) return settling
  const service = theSink()
  if (!service) return undefined
  const askPill = !voicePillChosen()
  const prepare = takeFirst(PREPARED_KEY)
  if (!askPill && !prepare) return undefined
  const mine = (async () => {
    if (askPill) {
      const access = await service.pillAccess()
      if (access.supported && !access.allowed) {
        const pill = await ask('offer', access.restricted)
        setQuestion(null)
        setVoicePill(pill)
        if (pill) await allowPill(service)
      }
    }
    if (prepare) await service.prepare()
    await onScreen()
  })().finally(() => { if (settling === mine) settling = undefined })
  settling = mine
  return mine
}

/**
 * The pill's setting: whether this phone can show it, whether it shows (turned on here and allowed by Android), and the
 * change, which asks Android for leave when it has not been given.
 */
export function useVoicePill(): { supported: boolean; on: boolean; set(on: boolean): void } {
  const wanted = useSyncExternalStore(subscribeVoicePrefs, voicePill, voicePill)
  const [access, setAccess] = useState(NO_PILL)
  useEffect(() => {
    const service = theSink()
    if (!service) return undefined
    let live = true
    // The person can also change it in Android's settings, away from the app.
    const read = () => { if (!hidden()) void service.pillAccess().then((next) => { if (live) setAccess(next) }) }
    read()
    document.addEventListener('visibilitychange', read)
    return () => {
      live = false
      document.removeEventListener('visibilitychange', read)
    }
  }, [])
  return {
    supported: access.supported,
    on: wanted && access.allowed,
    set: (on) => {
      setVoicePill(on)
      const service = theSink()
      if (on && !access.allowed && service) void allowPill(service).then(setAccess)
    },
  }
}

/** Starts over with another sink (none: nothing keeps speech going); for tests. */
export function resetBackgroundVoice(next?: BackgroundSink): void {
  shown = null
  question = null
  settling = undefined
  takeSink(next)
}
