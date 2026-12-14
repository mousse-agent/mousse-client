// Typing into the agent's page from the phone: a Keyboard button that opens the soft keyboard (a real tap, so Android
// opens it), over two hidden fields: a text area for text, and a password field (no suggestions, no learning) while the
// page's focused field is a password. Text goes with the focus generation it was typed for, so the computer refuses it
// once focus or the page moved on.
//
// Only while this phone holds the browser and the page is usable, and only into a field the computer reported. On a
// computer without focus checks, or with no report, nothing is typed unless the person turns on the Secure keyboard,
// which says the phone can't see which field has focus and always types through the password field.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BrowserControl } from '../../connection/browserControl'
import type { BrowserFocus, BrowserInput } from '../../connection/browserInput'
import { PageKeyboard } from './pageKeyboard'

export const SECURE_NOTE = 'The phone can’t see which field has focus. Typing goes wherever the page’s cursor is, with no suggestions.'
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
export function typingMode(options: { usable: boolean; focusChecks: boolean | undefined; focus: BrowserFocus | undefined; secure: boolean }): 'none' | 'field' | 'secure' {
  if (!options.usable) return 'none'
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

export function BrowserKeyboard({ control, usable, focus, focusChecks, focusPending = false }: { control: BrowserControl | undefined; usable: boolean; focus: BrowserFocus | undefined; focusChecks: boolean | undefined; focusPending?: boolean }) {
  const [secure, setSecure] = useState(false)
  const [note, setNote] = useState<string>()
  const [open, setOpen] = useState(false)
  const text = useRef<HTMLTextAreaElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const mode = typingMode({ usable, focusChecks, focus, secure })
  // After a tap on the page, until its answer says where focus went: the field may be a password now.
  // Where focus is isn't known (a tap's answer hasn't come, a press timed out, another tab): on a computer that checks
  // focus, the keyboard stays open on the password field and no text goes, until a report says where it is.
  const pending = focusPending && usable && Boolean(focusChecks) && mode !== 'secure'
  const live = useRef({ control, mode, focus, pending })
  live.current = { control, mode, focus, pending }
  const noteTimer = useRef<number | undefined>(undefined)

  const keyboard = useMemo(() => new PageKeyboard({
    send: (input, focus) => {
      const now = live.current
      // Nothing goes while focus is pending: it may be a password field that the keyboard must not learn from.
      if (now.mode === 'none' || now.pending || !now.control) return { done: Promise.resolve({ seq: 0, status: 'refused' as const, reason: 'not-held' }) }
      // A composition's text goes with the generation it began on; anything else with the one reported now.
      const generation = focusToSend(input, now.mode, now.focus)
      return now.control.send(input, undefined, generation !== undefined && focus !== undefined ? focus : generation)
    },
    generation: () => {
      const now = live.current
      return now.mode === 'field' ? now.focus?.generation : undefined
    },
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

  // The password field while the page's field is a password, or always for the Secure keyboard.
  // Focus moved to another field: a composition under way there is cancelled, never committed into the new one.
  const generation = focus?.generation
  useEffect(() => keyboard.focusMoved(), [generation, keyboard])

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

  const openKeyboard = () => {
    // Focused inside the tap, so Android opens the keyboard.
    const field = usePassword ? password.current : text.current
    field?.focus()
    setOpen(true)
  }
  const fieldProps = { autoComplete: 'off', autoCorrect: 'off', autoCapitalize: 'off', spellCheck: false, tabIndex: -1, 'aria-hidden': true } as const
  return (
    <div className="m-browser__keyboard">
      <textarea ref={text} className="m-browser__keys" {...fieldProps} onBlur={() => setOpen(false)} />
      <input ref={password} type="password" className="m-browser__keys" {...fieldProps} onBlur={() => setOpen(false)} />
      {/* The fields stay mounted while the page blips (a resize, a new picture): the keyboard listens on these two. */}
      {typing && !open && (
        <button type="button" className="m-browser__control" onClick={openKeyboard}>
          {mode === 'secure' ? 'Secure keyboard' : focus?.kind === 'password' ? 'Type password' : 'Keyboard'}
        </button>
      )}
      {usable && !typing && !focusPending && !(focusChecks && focus) && (
        <button type="button" className="m-browser__secure" aria-pressed={secure} onClick={() => setSecure(true)}>Secure keyboard</button>
      )}
      {usable && (mode === 'secure' || (!typing && !focusPending && !(focusChecks && focus))) && <p className="m-browser__note m-pr__meta">{SECURE_NOTE}</p>}
      {note && <p className="m-browser__note m-pr__meta" role="status">{note}</p>}
    </div>
  )
}
