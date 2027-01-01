// An in-response applet, like the desktop's AppletCard: only its content under a quiet name, with no
// card. The name opens the applet large, over the whole screen, where Restart and Stop live (the
// desktop's side panel). The applet runs in a sandboxed frame. The frame gets `sandbox="allow-scripts"` only, so it has an opaque origin:
// no access to this app's pages, storage, keys or connections, and the document's CSP blocks every
// network request. What is done in it is saved on its computer (`appletStates.ts`); a reader's stays
// on this phone for as long as the app runs.
//
// An applet starts by itself a screen before it scrolls into view, so it is ready when it arrives, and stops again once
// it is well out of view; what it saved comes back when it starts again. On a phone the frame runs on the app's own
// thread, so an applet stuck in a loop freezes the whole app, and nothing here can stop it. So an applet that was
// still starting when the app last closed (the person closed a frozen app) waits for a tap from then on.
import { memo, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useBackLayer } from '../state/backLayers'
import { createPortal, flushSync } from 'react-dom'
import { APPLET_STATE_LIMIT } from '../../connection/applets'
import type { ChatApplet } from '../../connection/types'
import { APPLET_APPEARANCE, APPLET_EVENT, appletDocument } from '../applets/appletDocument'
import { appletState, appletStateKnown, changeAppletState, followAppletState, syncAppletState, type AppletPlace } from '../applets/appletStates'
import { readAppletAppearance } from '../applets/appearance'
import { OpeningContext, staysAt, wordsBelow } from '../lib/readingPlace'
import { scrollerOf } from '../lib/scrollerOf'
import { PULLED_EVENT } from '../lib/touches'
import { FOLD_OPEN_EVENT } from '../components/FoldedText'
import { useTimelineActions } from './context'
import { X } from './icons'

/** The card's frame height: 320 at first, then what the applet asks within 32 (the desktop's least) and 540. */
export const APPLET_HEIGHT = { initial: 320, min: 32, max: 540 } as const
/** Events a frame may post per second, and the longest event, as the desktop's bootstrap allows. */
const EVENTS_PER_SECOND = 30
const EVENT_MAX_CHARS = 65_536

/** An applet starts this far (a share of the screen) before it scrolls into view, so it is drawn when it arrives. */
const START_MARGIN = '100% 0px'
/** And stops once this far out of view, so a long thread does not keep every applet it passed running. */
const STOP_MARGIN = '300% 0px'

/** Applets the person stopped in this app run. One starts again only on a tap. */
const stopped = new Set<string>()
/** What each applet last added to the message being written. */
const lastAdded = new Map<string, string>()
const REMEMBERED_MAX = 32
/** The height each applet last asked for, kept across app starts: a chat opened on it again shows with it at once. */
const HEIGHTS_KEY = 'mousse.applets.heights'
const heights = new Map<string, number>(readHeights())
/** Heights from an earlier app start: the applet can ask for another one now, as more may have been done in it since. */
const earlier = new Set(heights.keys())

function readHeights(): Array<[string, number]> {
  try {
    const kept: unknown = JSON.parse(globalThis.localStorage?.getItem(HEIGHTS_KEY) ?? '[]')
    if (!Array.isArray(kept)) return []
    return kept.flatMap((entry): Array<[string, number]> => (Array.isArray(entry) && typeof entry[0] === 'string' && Number.isFinite(entry[1]) ? [[entry[0], clampHeight(entry[1])]] : []))
  } catch {
    return []
  }
}

function saveHeights(): void {
  try {
    globalThis.localStorage?.setItem(HEIGHTS_KEY, JSON.stringify([...heights]))
  } catch {
    // Storage full or unavailable: the height is asked for again at the next start.
  }
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > REMEMBERED_MAX) map.delete(map.keys().next().value!)
}

/** How long an applet must leave the app running after it starts before it counts as safe. */
export const APPLET_SETTLE_MS = 3_000
/** Applets starting now, kept across app starts: one still here at the next start may have frozen the app. */
const STARTING_KEY = 'mousse.applets.starting'
/** Applets that may have frozen the app: they wait for a tap. */
const HELD_KEY = 'mousse.applets.held'
const HELD_MAX = 64

function readList(name: string): string[] {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(name) ?? '[]')
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function writeList(name: string, list: Iterable<string>): void {
  const items = [...list].slice(-HELD_MAX)
  try {
    if (items.length) globalThis.localStorage?.setItem(name, JSON.stringify(items))
    else globalThis.localStorage?.removeItem(name)
  } catch {
    // Storage full or unavailable: the guard is best effort.
  }
}

let guard: { starting: Set<string>; held: Set<string> } | undefined
/** The freeze guard, read once per app start: applets left starting last time are held from now on. */
function freezeGuard() {
  if (guard) return guard
  const held = new Set(readList(HELD_KEY))
  for (const key of readList(STARTING_KEY)) held.add(key)
  guard = { starting: new Set(), held }
  writeList(HELD_KEY, held)
  writeList(STARTING_KEY, [])
  return guard
}

/** Forgets the guard read at this app start (tests start the app again). */
export function resetAppletFreezeGuard(): void {
  guard = undefined
}

/** Notes that `key` is starting. Returns what notes it started safely, which also lets it start by itself again. */
function markStarting(key: string): (safe: boolean) => void {
  const { starting, held } = freezeGuard()
  starting.add(key)
  writeList(STARTING_KEY, starting)
  let done = false
  return (safe) => {
    if (done) return
    done = true
    starting.delete(key)
    writeList(STARTING_KEY, starting)
    if (safe && held.delete(key)) writeList(HELD_KEY, held)
  }
}

/** Sources read from a computer when the applet first starts; a revision never changes. */
const loadedSources = new Map<string, NonNullable<ChatApplet['source']>>()
/** Lets go of the sources `which` names: the threads they were read from aren't shared any more. */
export function dropAppletSources(which: (key: string) => boolean): void {
  for (const key of [...loadedSources.keys()]) if (which(key)) loadedSources.delete(key)
}
const UNREADABLE = 'This applet could not be read on the phone. Open the thread on the computer to use it.'

const keyOf = (applet: ChatApplet) => `${applet.appletId}/${applet.revisionId}`

export type AppletEvent =
  | { type: 'ready' | 'pulled' }
  | { type: 'resize'; height: number }
  | { type: 'state'; state: unknown }
  | { type: 'error'; message: string }
  | { type: 'conversation-input'; text: string; press: number }

/** Reads one event a frame posted; anything malformed or unknown is ignored. */
export function readAppletEvent(data: unknown): AppletEvent | undefined {
  if (!data || typeof data !== 'object' || !(APPLET_EVENT in data)) return undefined
  const raw = (data as Record<string, unknown>)[APPLET_EVENT]
  if (typeof raw !== 'string' || raw.length > EVENT_MAX_CHARS) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const { type, payload } = parsed as { type?: unknown; payload?: unknown }
  switch (type) {
    case 'ready':
    case 'pulled':
      return { type }
    case 'resize':
      return typeof payload === 'number' && Number.isFinite(payload) ? { type, height: payload } : undefined
    case 'state': {
      const json = JSON.stringify(payload ?? null)
      return json.length <= APPLET_STATE_LIMIT ? { type, state: payload ?? null } : undefined
    }
    case 'error':
      return { type, message: String(payload ?? 'The applet failed.').slice(0, 2000) }
    case 'conversation-input': {
      const { text, press } = (payload ?? {}) as { text?: unknown; press?: unknown }
      return typeof text === 'string' && text.trim() && typeof press === 'number' ? { type, text: text.slice(0, 4000), press } : undefined
    }
    default:
      return undefined
  }
}

/** How long a press lets a page act for the person: the browser's own limit (transient activation). */
const PRESS_LASTS_MS = 5_000

/**
 * Whether text a frame hands back comes right after a press in it, one text for each press. Chromium tells with the
 * event whether the frame that posted it was pressed, which its page can't fake; a screen reader's press is not in the
 * page's own count, so once the last press that added text has run out, that answer is enough. iOS tells only whether
 * the app was pressed (its first versions not even that), which a press in the frame also does: the count decides there.
 */
function comesFromPress(event: MessageEvent, press: number, last: { press: number; at: number }): boolean {
  const another = press !== last.press
  if (!tellsPress()) return another && pressedLately(event)
  return pressedLately(event) && (another || Date.now() - last.at >= PRESS_LASTS_MS)
}

/** Whether the browser tells with a frame's event if that frame was pressed. */
const tellsPress = () => 'userActivation' in MessageEvent.prototype

/** Whether the person pressed in the frame that posted `event` just now; where the browser can't tell, in the app. */
function pressedLately(event: MessageEvent): boolean {
  if (!tellsPress()) return navigator.userActivation?.isActive ?? true
  return (event as MessageEvent & { userActivation?: UserActivation | null }).userActivation?.isActive === true
}

function clampHeight(height: number): number {
  return Math.min(APPLET_HEIGHT.max, Math.max(APPLET_HEIGHT.min, Math.round(height)))
}

interface FrameProps {
  applet: ChatApplet
  place?: AppletPlace
  source: NonNullable<ChatApplet['source']>
  /** Inline the frame takes the height the applet asks for; full screen it fills the view. */
  sized: boolean
  /** The first height it asked for is drawn. */
  onSized?(): void
  onError(message: string): void
  onText(text: string): void
}

/** One start of one applet revision (its key): its sandboxed frame and the events it posts. */
function AppletFrame({ applet, place, source, sized, onSized, onError, onText }: FrameProps) {
  const key = keyOf(applet)
  const stateKey = place?.key ?? key
  const frame = useRef<HTMLIFrameElement>(null)
  const loads = useRef(0)
  // The height it last asked for, so starting again moves nothing.
  const [height, setHeight] = useState<number>(() => heights.get(key) ?? APPLET_HEIGHT.initial)
  // Built once per start: a new document would restart the applet. `source` is a new object with the same text whenever
  // the thread reads its message again, which happens as the reply ends.
  const [html] = useState(() => appletDocument(source, appletState(stateKey), readAppletAppearance()))
  const handlers = useRef({ onSized, onError, onText, place })
  handlers.current = { onSized, onError, onText, place }

  // Noted before the frame's document runs: if it freezes the app, the note is still there at the next start. The
  // app's own timer firing later shows it did not.
  useLayoutEffect(() => {
    const done = markStarting(key)
    const timer = setTimeout(() => done(true), APPLET_SETTLE_MS)
    return () => {
      clearTimeout(timer)
      done(false)
    }
  }, [key])

  useEffect(() => {
    // The first height it asks for applies at once; later ones settle first, so a burst moves the frame once.
    let first = !heights.has(key) || earlier.has(key)
    let count = 0
    let handed = { press: 0, at: 0 }
    const reset = setInterval(() => (count = 0), 1_000)
    let resize: ReturnType<typeof setTimeout> | undefined
    const receive = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return
      if (++count > EVENTS_PER_SECOND) return
      const message = readAppletEvent(event.data)
      if (!message) return
      switch (message.type) {
        case 'resize': {
          // Full screen the frame fills the view, and the page is as wide as the screen: the height it asks for there
          // is not the card's.
          if (!sized) return
          const next = clampHeight(message.height)
          remember(heights, key, next)
          clearTimeout(resize)
          if (first) {
            first = false
            earlier.delete(key)
            // It just loaded: what the reader has on screen stays. Later it grows down from where it is, as the person
            // using it expects: what they tapped in it must not move.
            const putBack = frame.current ? wordsBelow(frame.current) : undefined
            flushSync(() => setHeight(next))
            putBack?.()
            saveHeights()
            handlers.current.onSized?.()
          } else {
            const pressed = pressedLately(event)
            resize = setTimeout(() => {
              saveHeights()
              if (!pressed) return setHeight(next)
              // Changed by the person using it: what they tapped stays under their finger. A view that follows the end
              // lets go when it grows, as for Show more; the browser may move the view to hold what is below it.
              const box = frame.current!
              if (next > parseFloat(box.style.height)) box.dispatchEvent(new CustomEvent(FOLD_OPEN_EVENT, { bubbles: true }))
              const putBack = staysAt(box)
              flushSync(() => setHeight(next))
              putBack()
            }, 80)
          }
          return
        }
        case 'pulled':
          if (sized) frame.current.dispatchEvent(new CustomEvent(PULLED_EVENT, { bubbles: true }))
          return
        case 'state':
          changeAppletState(stateKey, message.state, handlers.current.place)
          return
        case 'error':
          handlers.current.onError(message.message)
          return
        case 'conversation-input':
          if (!comesFromPress(event, message.press, handed)) return
          handed = { press: message.press, at: Date.now() }
          handlers.current.onText(message.text)
          return
        default:
          return
      }
    }
    window.addEventListener('message', receive)
    // Follow theme changes, as the desktop pushes them to a running applet.
    const observer = new MutationObserver(() => {
      frame.current?.contentWindow?.postMessage({ [APPLET_APPEARANCE]: readAppletAppearance() }, '*')
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] })
    return () => {
      window.removeEventListener('message', receive)
      observer.disconnect()
      clearInterval(reset)
      clearTimeout(resize)
    }
  }, [key, stateKey, sized])

  return (
    <iframe
      ref={frame}
      className="m-applet__frame"
      title={applet.title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={html}
      style={sized ? { height } : undefined}
      onLoad={() => {
        // A second load means the document navigated away from itself.
        if (++loads.current > 1) handlers.current.onError('The applet tried to open another page and was stopped.')
      }}
    />
  )
}

/** The applet shown large over the whole screen, with Restart and Stop; the phone's side panel. */
function AppletView({ applet, kept, children, onRestart, onStop, onClose }: {
  applet: ChatApplet
  /** What is done in it is saved on its computer. */
  kept: boolean
  children: ReactNode
  onRestart?: () => void
  onStop?: () => void
  onClose(): void
}) {
  const close = useRef<HTMLButtonElement>(null)
  const closing = useRef(onClose)
  closing.current = onClose
  useBackLayer(true, onClose)
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    close.current?.focus()
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && closing.current()
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      opener?.focus()
    }
  }, [])
  return createPortal(
    <div className="m-applet-view" role="dialog" aria-modal="true" aria-label={applet.title} data-testid="applet-view">
      <header className="m-applet-view__header">
        <div className="m-applet-view__titles">
          <strong className="m-applet-view__title">{applet.title}</strong>
          {applet.description && <span className="m-applet-view__description">{applet.description}</span>}
        </div>
        {onRestart && <button type="button" className="m-applet__button" onClick={onRestart}>Restart</button>}
        {onStop && <button type="button" className="m-applet__button" onClick={onStop}>Stop</button>}
        <button ref={close} type="button" className="m-applet-view__close" aria-label="Close applet" onClick={onClose}>
          <X size={20} />
        </button>
      </header>
      <div className="m-applet-view__body">{children}</div>
      <footer className="m-applet-view__footer">Offline applet{kept ? '' : ' · interactions stay on this phone'}</footer>
    </div>,
    document.body,
  )
}

/**
 * An applet in the transcript: its content at its own height under a quiet name, with no card. The
 * name opens it over the whole screen. It starts by itself as it nears the screen, unless the person stopped it or it
 * may have frozen the app before; then it waits for a tap.
 */
export const AppletCard = memo(function AppletCard({ applet, place, loadSource, sourceKey, unreadable = UNREADABLE }: {
  applet: ChatApplet
  /** Where what is done in it is kept. Without one (a reader's) it stays on this phone. */
  place?: AppletPlace
  /** Reads the source when the applet first starts and `applet` has none (a bot's applet is read from its computer). */
  loadSource?: () => Promise<NonNullable<ChatApplet['source']>>
  /**
   * Names the source `loadSource` reads, for the copy kept after the first read: it must change whenever the source
   * could (a bot's applet: its computer, bot, applet, revision and source hash). Remount the card when it changes.
   */
  sourceKey?: string
  /** What the card says when the source can't be read here. */
  unreadable?: string
}) {
  const key = keyOf(applet)
  const { addToDraft } = useTimelineActions()
  const section = useRef<HTMLElement>(null)
  // Runs whenever it is near the screen or open large; off after a Stop, an error, or when it may have frozen the app.
  const [on, setOn] = useState(() => !stopped.has(key) && !freezeGuard().held.has(key))
  const held = freezeGuard().held.has(key)
  // Without IntersectionObserver (an old webview, tests) every applet is near.
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined')
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string>()
  const [generation, setGeneration] = useState(0)
  const [loaded, setLoaded] = useState(() => (sourceKey ? loadedSources.get(sourceKey) : undefined))
  const [loading, setLoading] = useState(false)
  const source = applet.source ?? loaded
  const runnable = !!source || !!loadSource
  const wanted = on && !error && (near || open)

  // In the first view of a conversation being opened: it starts at once, and the conversation shows with its height.
  const waitFor = useContext(OpeningContext)
  const heightKnown = useRef<() => void>()
  useLayoutEffect(() => {
    if (!on || !runnable || heights.has(key)) return
    heightKnown.current = waitFor(section.current!)
    if (heightKnown.current) setNear(true)
    // Only as it is first drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Near the screen: a screen ahead of it to start, three screens away to stop, so a reader scrolling back and forth
  // a little does not restart it.
  useEffect(() => {
    const node = section.current
    if (!node || typeof IntersectionObserver === 'undefined') return undefined
    const root = scrollerOf(node)
    const start = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true)
    }, { root, rootMargin: START_MARGIN })
    const stop = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) setNear(false)
    }, { root, rootMargin: STOP_MARGIN })
    start.observe(node)
    stop.observe(node)
    return () => {
      start.disconnect()
      stop.disconnect()
    }
  }, [])

  // A source read from a computer is read when the applet first starts.
  const reading = useRef(false)
  useEffect(() => {
    if (!wanted || source || !loadSource || reading.current) return
    reading.current = true
    setLoading(true)
    loadSource().then(
      (read) => {
        reading.current = false
        if (sourceKey) remember(loadedSources, sourceKey, read)
        setLoaded(read)
        setLoading(false)
      },
      (failure: unknown) => {
        reading.current = false
        setLoading(false)
        setError(failure instanceof Error && failure.message ? failure.message : unreadable)
      },
    )
  }, [wanted, source, loadSource, sourceKey, unreadable])

  // What was done in it, perhaps on another device, is read before it first starts, and looked at again each time it
  // starts, the person comes back to the app or the link comes back. A page that never saves anything starts at once.
  const saves = !!place && !!source?.js.includes('saveState')
  const placeNow = useRef(place)
  placeNow.current = place
  const placeKey = place?.key
  const link = place?.link
  const [looked, setLooked] = useState<string>()
  useEffect(() => {
    if (!wanted || !saves) return undefined
    let current = true
    const look = () => void syncAppletState(placeNow.current!).catch(() => undefined).then(() => { if (current) setLooked(placeKey) })
    const back = () => { if (document.visibilityState !== 'hidden') look() }
    const unfollow = followAppletState(placeKey!, () => setGeneration((value) => value + 1))
    look()
    document.addEventListener('visibilitychange', back)
    return () => {
      current = false
      unfollow()
      document.removeEventListener('visibilitychange', back)
    }
  }, [wanted, saves, placeKey, link])
  const ready = !saves || looked === placeKey || appletStateKnown(placeKey!)

  function start() {
    stopped.delete(key)
    setError(undefined)
    setGeneration((value) => value + 1)
    setOn(true)
  }

  function stop() {
    stopped.add(key)
    setOn(false)
  }

  function openLarge() {
    // Opening the applet is a tap on it, so it runs.
    if (runnable && !on) start()
    setOpen(true)
  }

  const fail = (message: string) => {
    setError(message)
    setOn(false)
  }
  /** Text it hands back goes into the message being written, which is in view once a full screen applet closes. */
  const takeText = (handed: string) => {
    if (!addToDraft) return
    const text = `From applet "${applet.title}":\n${handed}`
    addToDraft(text, { last: lastAdded.get(applet.appletId), focus: false })
    lastAdded.set(applet.appletId, text)
    setOpen(false)
  }
  const height = heights.get(key) ?? APPLET_HEIGHT.initial
  // One frame at a time: while the applet is open large, the inline copy waits.
  const frame = (sized: boolean) =>
    source && wanted && ready ? (
      // A new frame on every start and for another revision: its first page load is not the applet leaving its page.
      <AppletFrame key={`${key}/${generation}`} applet={applet} place={place} source={source} sized={sized} onSized={() => heightKnown.current?.()} onError={fail} onText={takeText} />
    ) : undefined
  const describe = applet.description ? `${applet.description}\nOpen full screen` : 'Open full screen'

  return (
    <section ref={section} className="m-applet" aria-label={`Applet: ${applet.title}`} data-testid="applet">
      <button type="button" className="m-applet__name" title={describe} onClick={openLarge}>
        {applet.title}
      </button>
      {error && (
        <p className="m-applet__error" role="alert">
          {error}
          <span className="m-applet__error-actions">
            {runnable && !open && <button type="button" className="m-applet__link" onClick={start}>Restart</button>}
            {addToDraft && (
              <button
                type="button"
                className="m-applet__link"
                onClick={() => addToDraft(`Please fix applet "${applet.title}" (appletId: ${applet.appletId}, expectedRevision: ${applet.revisionId}). Runtime diagnostic: ${error.slice(0, 2000)}`)}
              >
                Ask the assistant to fix this
              </button>
            )}
          </span>
        </p>
      )}
      {open ? (
        // The space its page takes here, so the thread stays where its reader left it.
        <div className="m-applet__idle" style={runnable && !error ? { height } : undefined}>Open full screen</div>
      ) : (
        frame(true) ?? (
          // A failed applet keeps no empty space; its error says what happened.
          !error && (
            !runnable ? (
              <div className="m-applet__idle">{unreadable}</div>
            ) : on ? (
              // Starting, or out of view: the space it will take, so nothing moves when it starts.
              <div className="m-applet__idle m-applet__idle--waiting" style={{ height }} aria-busy="true" />
            ) : (
              <div className="m-applet__idle">
                <span>{held ? 'This applet may have frozen the app last time, so it waits for a tap.' : applet.description}</span>
                <button type="button" className="m-applet__button m-applet__button--primary" onClick={start}>Run</button>
              </div>
            )
          )
        )
      )}
      {open && (
        <AppletView
          applet={applet}
          kept={!!place}
          onRestart={runnable ? start : undefined}
          onStop={wanted ? stop : undefined}
          onClose={() => setOpen(false)}
        >
          {frame(false) ?? (
            <div className="m-applet__idle">
              {error ?? (loading || (wanted && !ready) ? 'Opening…' : runnable ? 'The applet is stopped. Tap Restart to run it again.' : unreadable)}
            </div>
          )}
        </AppletView>
      )}
    </section>
  )
})

/** A reply's applet that is still being written, like the desktop's "Generating interactive applet…". */
export function AppletPending() {
  return (
    <section className="m-applet m-applet--pending" aria-label="Generating interactive applet" data-testid="applet-pending">
      <span className="m-applet__name">Applet</span>
      <div className="m-applet__idle" style={{ height: APPLET_HEIGHT.initial }}>Generating interactive applet…</div>
    </section>
  )
}
