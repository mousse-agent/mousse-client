// A terminal on the phone: the terminal itself, the row of keys under it, and what opens in the keyboard's place. One
// screen shows whichever of a thread's terminals is picked, so the keyboard stays open from one to the next.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { TerminalAttachment, TerminalRow, ThreadTerminals, UnsentInput } from '../../connection/terminals'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Copy, MessageSquarePlus, MoreHorizontal } from '../components/icons'
import { Notice, Spinner } from '../components/primitives'
import { useMotionScale } from '../bots/motion'
import { useKeyboardOpen } from '../hooks/useVisualViewport'
import { readClipboard } from '../lib/clipboard'
import { COMPOSER_QUOTE_EVENT, quoteTextOf, type ComposerQuoteDetail } from '../lib/composerQuotes'
import { useBackLayer } from '../state/backLayers'
import { copyText, openLink } from '../timeline/actions'
import { showToast } from '../toast/toastStore'
import { rememberCommand } from './commandHistory'
import type { Modifier } from './keys'
import type { PhoneTerminal, SelectionSpot } from './phoneTerminal'
import { keepFocus, TerminalKeyPanel } from './TerminalKeyPanel'
import '../theme/terminal.css'

type AttachState =
  | { kind: 'connecting'; again: boolean }
  | { kind: 'ready'; generation: number }
  | { kind: 'paused'; message: string; final: boolean }
  | { kind: 'exited' }

/** What is typed while a terminal is being reached waits this long for it. Later it may no longer fit what shows. */
const EARLY_MS = 10_000
/** Characters typed last that their echo is looked up in. */
const LAST_TYPED = 1_000

/** What a modifier does with the keys used most, offered while it is held. */
const COMBOS: Record<Modifier, Array<{ key: string; does: string }>> = {
  ctrl: [{ key: 'C', does: 'Stop' }, { key: 'D', does: 'End' }, { key: 'R', does: 'Search' }, { key: 'L', does: 'Clear' }, { key: 'Z', does: 'Pause' }, { key: 'A', does: 'Start' }],
  alt: [{ key: 'B', does: 'Word back' }, { key: 'F', does: 'Word on' }, { key: 'D', does: 'Delete word' }, { key: '.', does: 'Last word' }],
}
/** How tall the strip of those is, over the terminal's last lines. */
const STRIP_PX = 41
/** The bar beside a selection, and the space around it. */
const BAR_PX = 38
const BAR_GAP = 6

const FONT_SIZE_KEY = 'mousse.terminalFontSize'
const DEFAULT_FONT_SIZE = 12
function savedFontSize(): number {
  try {
    const size = Number(globalThis.localStorage?.getItem(FONT_SIZE_KEY))
    return size >= 8 && size <= 22 ? size : DEFAULT_FONT_SIZE
  } catch {
    return DEFAULT_FONT_SIZE
  }
}
function saveFontSize(size: number): void {
  try { globalThis.localStorage?.setItem(FONT_SIZE_KEY, String(size)) } catch { /* kept for this run */ }
}

/** xterm measures its font once, when it opens: the font is there first, or a moment is over. */
async function fontReady(): Promise<void> {
  const fonts = document.fonts as FontFaceSet | undefined
  if (!fonts?.load) return
  await Promise.race([
    Promise.all([fonts.load('12px "Geist Mono"'), fonts.load('italic 12px "Geist Mono"')]).catch(() => undefined),
    new Promise((resolve) => { setTimeout(resolve, 1_000) }),
  ])
}

const REPEAT_AFTER_MS = 380
const REPEAT_MS = 55

/** A key of the row under the terminal. One that `repeats` goes on while it is held. It never takes the focus, so the keyboard stays. */
function Key({ label, children, disabled, pressed, repeats = false, onPress }: { label: string; children: ReactNode; disabled?: boolean; pressed?: boolean; repeats?: boolean; onPress(): void }) {
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const repeated = useRef(false)
  const press = useRef(onPress)
  press.current = onPress
  const stop = () => clearTimeout(timer.current)
  useEffect(() => stop, [])
  const again = () => {
    repeated.current = true
    press.current()
    timer.current = setTimeout(again, REPEAT_MS)
  }
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        event.preventDefault()
        repeated.current = false
        stop()
        if (repeats) timer.current = setTimeout(again, REPEAT_AFTER_MS)
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onContextMenu={(event) => event.preventDefault()}
      onClick={() => {
        stop()
        if (!repeated.current) onPress()
        repeated.current = false
      }}
    >
      {children}
    </button>
  )
}

/** A keyboard with an arrow: down to put it away, up to bring it back. */
function KeyboardMark({ open }: { open: boolean }) {
  return (
    <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4" width="19" height="11.5" rx="2.2" />
      <path d="M6.2 8h.01M9.9 8h.01M13.6 8h.01M17.3 8h.01M8.5 11.8h7" />
      <path d={open ? 'M9.3 19l2.7 2.3 2.7-2.3' : 'M9.3 21.3L12 19l2.7 2.3'} />
    </svg>
  )
}

export interface TerminalScreenProps {
  nodeId: string
  threadId: string
  terminals: ThreadTerminals
  row: TerminalRow
  /** Its name for a screen reader. */
  name: string
  closing: boolean
  /** The terminal just made, until it is open: the keyboard opens on it. */
  made?: string
  onOpened(id: string): void
  /** The title a program gave the terminal shown. */
  onTitle(id: string, title: string): void
  /** Another program may run in it now, or it ended. */
  onChanged(): void
  /** Swiped to the next terminal (1) or the one before (-1); undefined with only one. */
  onStep?(step: -1 | 1): void
  /** Shows the thread, where a selection was added to the message. */
  onShowThread(): void
}

export function TerminalScreen({ nodeId, threadId, terminals, row, name, closing, made, onOpened, onTitle, onChanged, onStep, onShowThread }: TerminalScreenProps) {
  const area = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<PhoneTerminal>()
  const [state, setState] = useState<AttachState>({ kind: 'connecting', again: false })
  const [text, setText] = useState('')
  const [modifier, setModifier] = useState<Modifier>()
  const [lift, setLift] = useState(0)
  const [spot, setSpot] = useState<SelectionSpot>()
  /** Lines to paste that would each run at once, until the person says so. */
  const [asked, setAsked] = useState<{ text: string; paste(): void }>()
  const [panel, setPanel] = useState(false)
  const keyboardOpen = useKeyboardOpen()
  const still = useMotionScale() === 0
  const attachment = useRef<TerminalAttachment>()
  const ready = !closing && state.kind === 'ready'
  // The state as it is now, which shows a moment later.
  const now = useRef(state)
  const change = (next: AttachState) => {
    now.current = next
    setState(next)
    // Asked of what ran then.
    setAsked(undefined)
  }
  const generation = () => (now.current.kind === 'ready' ? now.current.generation : 0)
  const write = (data: string, typed = true) => {
    const sent = attachment.current?.write(generation(), data, typed)
    if (sent === false && data.length > 1_000) showToast({ message: 'Couldn’t paste all of that into the terminal', tone: 'error', key: 'terminal-paste' })
  }
  /** What was typed while the terminal is being reached, after what got no answer just before. */
  const early = useRef<UnsentInput>()
  const lastTyped = useRef('')

  // What the terminal calls back with is as it is then, not as when the terminal was made.
  const latest = useRef({ terminals, row, closing, made, onOpened, onTitle, onChanged, onStep, still })
  latest.current = { terminals, row, closing, made, onOpened, onTitle, onChanged, onStep, still }

  useEffect(() => {
    let gone = false
    let shown: PhoneTerminal | undefined
    void Promise.all([import('./phoneTerminal'), fontReady()]).then(([module]) => {
      if (gone || !host.current) return
      shown = new module.PhoneTerminal(host.current, {
        fontSize: savedFontSize(),
        send: (data, typed) => {
          if (latest.current.closing) return
          // The lines asked about were for what the line held then.
          if (typed) {
            setAsked(undefined)
            lastTyped.current = (lastTyped.current + data).slice(-LAST_TYPED)
          }
          const at = now.current
          if (at.kind === 'connecting' ? typed || !at.again : at.kind === 'paused' && !at.final && typed) {
            early.current ??= { text: '', since: performance.now(), shown: '' }
            early.current.text += data
            return
          }
          write(data, typed)
        },
        resized: (cols, rows) => attachment.current?.resize(generation(), cols, rows),
        title: (title) => latest.current.onTitle(latest.current.row.id, title),
        selected: setSpot,
        modifierUsed: () => setModifier(undefined),
        // Nor is what a program with a prompt of its own is told.
        ran: (command) => { if (!latest.current.row.busy) rememberCommand(nodeId, command) },
        asksToPaste: (text, paste) => setAsked({ text, paste }),
        settled: () => latest.current.onChanged(),
        shows: setText,
        openLink: (url) => void openLink(url),
        slide: (dx) => { if (latest.current.onStep && host.current) host.current.style.transform = `translateX(${dx}px)` },
        slid: (step) => slid(step),
        fontSizeChosen: saveFontSize,
      })
      setView(shown)
    }, () => { if (!gone) change({ kind: 'paused', message: 'The terminal couldn’t be shown. Open it again.', final: true }) })
    const slid = (step: -1 | 0 | 1) => {
      const element = host.current
      const go = latest.current.onStep
      if (!element) return
      const from = element.style.transform
      element.style.transform = ''
      if (step && go) go(step)
      if (!from || latest.current.still || typeof element.animate !== 'function') return
      element.animate([{ transform: step && go ? `translateX(${step * 60}%)` : from, ...(step && go ? { opacity: 0 } : {}) }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'cubic-bezier(.2, .8, .2, 1)' })
    }
    return () => {
      gone = true
      shown?.dispose()
      setView(undefined)
    }
  }, [nodeId])

  // An attach goes on over the next link by itself: a new session changes nothing here.
  useEffect(() => {
    if (!view) return undefined
    view.clear()
    setText('')
    setSpot(undefined)
    early.current = undefined
    lastTyped.current = ''
    change({ kind: 'connecting', again: false })
    const attached = latest.current.terminals.attach(threadId, row.id, (event) => {
      if (event.type === 'output') {
        // A shell that just started still waits for the answer to what it asked, and what is typed is for its prompt.
        const made = latest.current.made === row.id
        if (early.current && !made) early.current.shown += event.text
        view.output(event.text, event.reset, event.past && !made, event.size)
      } else if (event.type === 'used') {
        view.used(event.here, event.size)
      } else if (event.type === 'ready') {
        change({ kind: 'ready', generation: event.generation })
        latest.current.onOpened(row.id)
        const typed = early.current
        early.current = undefined
        const rest = typed?.text.slice(event.had)
        // It still fits when nothing came out since but the echo of what was typed.
        if (typed && rest && !latest.current.closing && performance.now() - typed.since < EARLY_MS && lastTyped.current.includes(typed.shown)) return write(rest)
        // What was typed while there was no connection went nowhere.
        view.forgetTyped()
        if (rest) showToast({ message: 'Not typed: the terminal wasn’t ready. Type it again.', key: 'terminal-typed' })
      } else if (event.type === 'exited') {
        early.current = undefined
        change({ kind: 'exited' })
      } else {
        if (event.unsent) early.current = event.unsent
        if (event.type === 'connecting') change({ kind: 'connecting', again: now.current.kind !== 'connecting' || now.current.again })
        else change({ kind: 'paused', message: event.message, final: event.final })
      }
    })
    attachment.current = attached
    return () => {
      attached.stop()
      attachment.current = undefined
    }
  }, [view, threadId, row.id])

  // The shell takes the size of the screen it shows on, each time it is reached: also one with the same generation as
  // the terminal shown before it.
  useEffect(() => {
    if (view && state.kind === 'ready') attachment.current?.resize(state.generation, view.size.cols, view.size.rows)
  }, [view, state])
  useEffect(() => { if (view && made === row.id) view.focus() }, [view, made, row.id])
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') attachment.current?.use(true) }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])

  // The strip lies over the last lines, and the terminal moves up only as far as its cursor needs: a new size would
  // make the shell draw its line again each time Ctrl is tapped.
  useEffect(() => { view?.holdModifier(modifier) }, [view, modifier])
  useLayoutEffect(() => { setLift(modifier && view ? view.hiddenBy(STRIP_PX) : 0) }, [view, modifier])
  const toggle = useCallback((next: Modifier) => setModifier((now) => (now === next ? undefined : next)), [])

  const closePanel = useCallback(() => setPanel(false), [])
  useBackLayer(panel, closePanel)
  const dontPaste = () => setAsked(undefined)
  useBackLayer(asked !== undefined, dontPaste)
  // The keyboard and the panel share one place.
  useEffect(() => { if (keyboardOpen) setPanel(false) }, [keyboardOpen])
  const togglePanel = () => {
    if (panel) return setPanel(false)
    view?.blur()
    setPanel(true)
  }
  const toggleKeyboard = () => {
    if (keyboardOpen && view?.focused) view.blur()
    else view?.focus()
  }

  const copy = async (selected: string) => {
    if (await copyText(selected)) {
      showToast({ message: 'Copied', key: 'copied' })
      view?.clearSelection()
    } else showToast({ message: 'Couldn’t copy', tone: 'error', key: 'copied' })
  }
  const paste = async () => {
    view?.clearSelection()
    const into = attachment.current
    const from = generation()
    const pasted = await readClipboard()
    // Reading may take a while, as when Android asks first.
    if (attachment.current !== into || generation() !== from) showToast({ message: 'Not pasted: the terminal changed', key: 'terminal-paste' })
    else if (pasted) view?.paste(pasted)
    else showToast({ message: 'Nothing to paste', key: 'terminal-paste' })
  }
  // The message box of the thread this lies over; it is out of reach until the thread shows again.
  const composer = spot?.text ? area.current?.closest('.thread-screen')?.querySelector<HTMLTextAreaElement>('.thread-screen__chat textarea.m-composer__input') : null
  const addToMessage = (selected: string) => {
    if (!composer) return
    view?.clearSelection()
    view?.blur()
    onShowThread()
    const detail: ComposerQuoteDetail = { target: composer, quote: { text: quoteTextOf(selected) } }
    // Once the thread is back in reach, so its text box can take the focus.
    requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail })))
  }

  let note: ReactNode
  if (closing) note = <div className="m-terminal__status"><Spinner size={14} label={`Closing ${name}`} /><span>Closing…</span></div>
  else if (state.kind === 'connecting') note = <div className="m-terminal__status" data-late=""><Spinner size={14} label={`Opening ${name}`} /><span>{state.again ? 'Reconnecting…' : 'Opening…'}</span></div>
  else if (state.kind === 'paused') note = <Notice>{state.message}{state.final ? '' : ' Trying again…'}</Notice>
  else if (state.kind === 'exited') note = <Notice tone="info">Shell exited</Notice>

  const height = area.current?.clientHeight ?? 0
  const barTop = spot && (spot.top - lift >= BAR_PX + BAR_GAP ? spot.top - lift - BAR_PX - BAR_GAP : Math.min(Math.max(BAR_GAP, spot.bottom - lift + BAR_GAP), Math.max(BAR_GAP, height - BAR_PX - BAR_GAP)))

  return (
    <div className="m-terminal__body" onPointerDownCapture={() => attachment.current?.use()}>
      <div ref={area} className="m-terminal__area">
        <div className="m-terminal__lift" style={{ transform: lift ? `translateY(${-lift}px)` : undefined }}>
          <div ref={host} className="m-terminal__host" data-no-page-swipe="" />
        </div>
        <pre className="m-terminal__read" role="log" aria-label={`${name} output`} aria-live="polite">{text}</pre>
        {note && <div className="m-terminal__note">{note}</div>}
        {asked !== undefined && (
          <div className="m-terminal__ask" role="alertdialog" aria-label="Paste these lines?">
            <p>Paste {asked.text.trimEnd().split('\n').length} lines? Each one runs as soon as it is pasted.</p>
            <button type="button" {...keepFocus} onClick={dontPaste}>Cancel</button>
            <button type="button" disabled={!ready} {...keepFocus} onClick={asked.paste}>Paste</button>
          </div>
        )}
        {spot && barTop !== undefined && (
          <div className="m-terminal__pick" role="toolbar" aria-label="Selected text" style={{ top: barTop }}>
            {spot.text && <button type="button" {...keepFocus} onClick={() => void copy(spot.text)}><Copy size={15} />Copy</button>}
            <button type="button" disabled={!ready} {...keepFocus} onClick={() => void paste()}>Paste</button>
            {spot.text && composer && <button type="button" {...keepFocus} onClick={() => addToMessage(spot.text)}><MessageSquarePlus size={15} />Add to message</button>}
          </div>
        )}
        {modifier && (
          <div className="m-terminal__combos" role="toolbar" aria-label={modifier === 'ctrl' ? 'Control keys' : 'Alt keys'}>
            {COMBOS[modifier].map(({ key, does }) => (
              <button key={key} type="button" aria-label={`${modifier === 'ctrl' ? 'Control' : 'Alt'} ${key}, ${does}`} disabled={!ready} {...keepFocus} onClick={() => view?.type(key.toLowerCase())}>
                <b>{modifier === 'ctrl' ? '^' : '⌥'}{key}</b>{does}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="m-terminal__keys" role="toolbar" aria-label="Terminal keys">
        <Key label="Escape" disabled={!ready} onPress={() => view?.key('escape')}>esc</Key>
        <Key label="Tab" disabled={!ready} onPress={() => view?.key('tab')}>tab</Key>
        <Key label={modifier === 'alt' ? 'Alt' : 'Control'} pressed={Boolean(modifier)} disabled={!ready} onPress={() => (modifier ? setModifier(undefined) : toggle('ctrl'))}>{modifier === 'alt' ? 'alt' : 'ctrl'}</Key>
        <Key label="Up arrow" repeats disabled={!ready} onPress={() => view?.key('up')}><ArrowUp size={16} /></Key>
        <Key label="Down arrow" repeats disabled={!ready} onPress={() => view?.key('down')}><ArrowDown size={16} /></Key>
        <Key label="Left arrow" repeats disabled={!ready} onPress={() => view?.key('left')}><ArrowLeft size={16} /></Key>
        <Key label="Right arrow" repeats disabled={!ready} onPress={() => view?.key('right')}><ArrowRight size={16} /></Key>
        <Key label="More keys" pressed={panel} onPress={togglePanel}><MoreHorizontal size={17} /></Key>
        <Key label={keyboardOpen ? 'Hide keyboard' : 'Show keyboard'} disabled={!view} onPress={toggleKeyboard}><KeyboardMark open={keyboardOpen} /></Key>
      </div>
      {panel && (
        <TerminalKeyPanel
          nodeId={nodeId}
          threadId={threadId}
          disabled={!ready}
          onKey={(key) => view?.key(key)}
          onType={(typed) => view?.type(typed)}
          // Its next key comes from the keyboard.
          onModifier={(next) => { setModifier(next); view?.focus() }}
          onCommand={(command, run) => { view?.paste(command, run); if (run) view?.key('enter') }}
        />
      )}
    </div>
  )
}
