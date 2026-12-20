// Typing into the agent's page from the phone: a Keyboard icon that opens the soft keyboard (a real tap, so Android
// opens it), over two hidden fields: a text area for text, and a password field (no suggestions, no learning) while the
// page's focused field is a password. Text goes with the focus generation it was typed for, so the computer refuses it
// once focus or the page moved on.
//
// Only while this phone holds the browser and the page is usable, and only into a field the computer reported. On a
// computer without focus checks, or with no report for a while, the icon becomes the Secure keyboard: the phone can't
// see which field has focus, so it always types through the password field.
//
// The icon sits in the Browser screen's dock and its notes go in the screen's toast (`useBrowserKeyboard`), so the page
// never moves or changes size as typing starts, stops or says something.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { BrowserControl } from '../../connection/browserControl'
import type { BrowserFocus, BrowserInput } from '../../connection/browserInput'
import { Keyboard, Lock } from '../components/icons'
import { IconButton } from '../components/primitives'
import { PageKeyboard } from './pageKeyboard'

/** How long focus may be unknown before the icon offers the Secure keyboard. */
export const WAITING_MS = 2000

export const SECURE_NOTE = 'Secure keyboard: the phone can’t see the field, so typing goes where the page’s cursor is.'
/** The keyboard's own refusals: the page hasn't said where the cursor went yet, or no text field has it. */
export const FOCUS_PENDING = 'focus-pending'
export const NO_FIELD = 'no-field'

/** How long a "Not typed" line stays. */
export const NOTE_MS = 4000

const TEXT_KINDS = new Set<BrowserFocus['kind']>(['text', 'password', 'textarea', 'contenteditable'])

/** The focus report to type with: the newest of what the view says and what the last answers said. */
export function currentFocus(...reports: Array<BrowserFocus | undefined>): BrowserFocus | undefined {
  let best: BrowserFocus | undefined
  for (const report of reports) if (report && (!best || report.generation >= best.generation)) best = report
  return best
}

/**
 * What typing may do now: `none` (nothing typed), `field` (into the reported field, with its focus generation) or
 * `secure` (the Secure keyboard: no report, through the password field, without a generation).
 */
export function typingMode(options: { usable: boolean; focusChecks: boolean | undefined; focus: BrowserFocus | undefined; secure: boolean; unknown?: boolean }): 'none' | 'field' | 'secure' {
  if (!options.usable) return 'none'
  // Focus unknown for a while on a computer that checks it, and the person chose the Secure keyboard.
  if (options.secure && options.unknown) return 'secure'
  if (options.focusChecks && options.focus && TEXT_KINDS.has(options.focus.kind)) return 'field'
  // Without checks, or without a report, the person's explicit Secure keyboard only.
  if (options.secure && !(options.focusChecks && options.focus)) return 'secure'
  return 'none'
}

/** The generation a text-bearing input carries: only with a current report on a computer that checks it. */
export function focusToSend(input: BrowserInput, mode: 'none' | 'field' | 'secure', focus: BrowserFocus | undefined): number | undefined {
  if (mode !== 'field' || !focus) return undefined
  return input.kind === 'type' || input.kind === 'compose' || input.kind === 'paste' ? focus.generation : undefined
}

export interface BrowserKeyboardProps {
  control: BrowserControl | undefined
  usable: boolean
  focus: BrowserFocus | undefined
  focusChecks: boolean | undefined
  focusPending?: boolean
  tabEpoch?: number
}

export interface BrowserKeyboardParts {
  /** The two hidden fields the soft keyboard types into: mounted while the page shows, wherever they go. */
  fields: ReactNode
  /** The Keyboard (or Secure keyboard) icon, for the screen's dock; null while this phone can't type into the page. */
  button: ReactNode
  /** The short lines about typing as elements (a screen without a toast of its own); null with none to say. */
  notes: ReactNode
  /** The passing note about typing ("Not typed…"), for the screen's toast. */
  noteText?: string
  /** The Secure keyboard is open: its note (`SECURE_NOTE`) is said. */
  secureShown: boolean
}

export function useBrowserKeyboard({ control, usable, focus, focusChecks, focusPending = false, tabEpoch }: BrowserKeyboardProps): BrowserKeyboardParts {
  const [secure, setSecure] = useState(false)
  /** Focus has been unknown long enough to offer the Secure keyboard. */
  const [waited, setWaited] = useState(false)
  const [note, setNote] = useState<string>()
  /** One of the hidden fields has focus: the soft keyboard types into it. */
  const [open, setOpen] = useState(false)
  const text = useRef<HTMLTextAreaElement>(null)
  const password = useRef<HTMLInputElement>(null)
  // Where focus is isn't known (a tap's answer hasn't come, a press timed out, another tab): on a computer that checks
  // focus, the keyboard stays open on the password field and no text goes, until a report says where it is. A computer
  // without checks has no reports to wait for, so this never applies there.
  const unknown = focusPending && Boolean(focusChecks)
  const mode = typingMode({ usable, focusChecks, focus, secure, unknown: unknown && waited })
  const pending = unknown && usable && mode !== 'secure'
  const live = useRef({ control, mode, focus, pending, tabEpoch })
  live.current = { control, mode, focus, pending, tabEpoch }
  // Never silent: unknown for `WAITING_MS`, the icon offers the Secure keyboard. A report takes it back.
  useEffect(() => {
    if (!unknown) {
      setWaited(false)
      if (focusChecks) setSecure(false)
      return undefined
    }
    const timer = window.setTimeout(() => setWaited(true), WAITING_MS)
    return () => window.clearTimeout(timer)
  }, [unknown, focusChecks])
  const noteTimer = useRef<number | undefined>(undefined)

  const keyboard = useMemo(() => new PageKeyboard({
    send: (input, focus) => {
      const now = live.current
      // Nothing goes while focus is pending: it may be a password field that the keyboard must not learn from.
      // Refused here, each with its own reason: no control, the page's answer about where the cursor went still coming, or
      // no text field with the cursor. Only the first is about control.
      if (!now.control) return { done: Promise.resolve({ seq: 0, status: 'refused' as const, reason: 'not-held' }) }
      if (now.pending) return { done: Promise.resolve({ seq: 0, status: 'refused' as const, reason: FOCUS_PENDING }) }
      if (now.mode === 'none') return { done: Promise.resolve({ seq: 0, status: 'refused' as const, reason: NO_FIELD }) }
      // A composition's text goes with the generation it began on; anything else with the one reported now.
      const generation = focusToSend(input, now.mode, now.focus)
      return now.control.send(input, undefined, generation !== undefined && focus !== undefined ? focus : generation)
    },
    generation: () => {
      const now = live.current
      return now.mode === 'field' ? now.focus?.generation : undefined
    },
    epoch: () => live.current.tabEpoch,
    note: (line) => {
      setNote(line)
      window.clearTimeout(noteTimer.current)
      noteTimer.current = window.setTimeout(() => setNote(undefined), NOTE_MS)
    },
  }), [])
  useEffect(() => () => {
    keyboard.detach()
    window.clearTimeout(noteTimer.current)
  }, [keyboard])

  // Focus moved to another field: what was typed belonged to the field before, and a composition under way there is
  // dropped, never committed into the new one.
  const generation = focus?.generation
  useEffect(() => keyboard.focusMoved(), [generation, tabEpoch, keyboard])

  // The password field while the page's field is a password, or always for the Secure keyboard.
  const usePassword = mode === 'secure' || pending || (mode === 'field' && focus?.kind === 'password')
  useEffect(() => {
    const next = usePassword ? password.current : text.current
    const other = usePassword ? text.current : password.current
    if (!next) return
    // Switching a focused field's type doesn't update Gboard: the other field is blurred and this one focused.
    const wasOpen = other !== null && document.activeElement === other
    keyboard.attach(next)
    if (wasOpen) {
      other.blur()
      next.focus()
    }
  }, [usePassword, keyboard])

  // Nothing to type into any more (control ended, the link dropped, a stale picture, focus left the field): what was
  // being composed is dropped, and the keyboard closes.
  const typing = mode !== 'none' || pending
  useEffect(() => {
    if (typing) return
    keyboard.reset()
    for (const field of [text.current, password.current]) if (field && document.activeElement === field) field.blur()
    setOpen(false)
  }, [typing, keyboard])
  useEffect(() => { if (!usable) setSecure(false) }, [usable])

  // The Secure keyboard is offered: focus unknown for a while, or a computer that can't say where it is.
  const offerSecure = usable && mode !== 'secure' && ((pending && waited) || (!typing && !(focusChecks && focus)))
  const secureLook = mode === 'secure' || offerSecure
  const openKeyboard = () => {
    if (offerSecure) setSecure(true)
    const field = usePassword || offerSecure ? password.current : text.current
    if (!field) return
    // Focused inside the tap, so Android opens the keyboard. A field that has focus already (the keyboard was put away)
    // is focused again, which is what brings the keyboard back.
    if (document.activeElement === field) field.blur()
    field.focus()
  }
  const fieldProps = { autoComplete: 'off', autoCorrect: 'off', autoCapitalize: 'off', spellCheck: false, tabIndex: -1, 'aria-hidden': true } as const
  const fields = (
    <>
      <textarea ref={text} className="m-browser__keys" {...fieldProps} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} />
      <input ref={password} type="password" className="m-browser__keys" {...fieldProps} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} />
    </>
  )
  const label = secureLook ? 'Secure keyboard' : focus?.kind === 'password' && mode === 'field' ? 'Type password' : 'Keyboard'
  // Always in the same place while this phone holds the page: dimmed while there is no field to type into.
  const button = usable
    ? (
      <IconButton label={label} className="m-browser__key" disabled={!typing && !offerSecure} data-secure={secureLook || undefined} onClick={openKeyboard}>
        <Keyboard size={18} />
        {secureLook && <Lock size={10} className="m-browser__key-lock" aria-hidden="true" />}
      </IconButton>
    )
    : null
  const lines = [
    ...(mode === 'secure' && open ? [<p key="secure" className="m-browser__float-line">{SECURE_NOTE}</p>] : []),
    ...(note ? [<p key="note" className="m-browser__float-line" role="status">{note}</p>] : []),
  ]
  return { fields, button, notes: lines.length ? lines : null, ...(note ? { noteText: note } : {}), secureShown: mode === 'secure' && open }
}

/** The fields, the icon and the lines together (tests, and any screen without a bar of its own). */
export function BrowserKeyboard(props: BrowserKeyboardProps) {
  const { fields, button, notes } = useBrowserKeyboard(props)
  return <div className="m-browser__keyboard">{fields}{button}{notes}</div>
}
