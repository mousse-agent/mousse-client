// The phone's soft keyboard, typing into the agent's page (plan decision 10 and section 1.4). Text is read from a hidden
// field the keyboard types into, never from `keydown` (Gboard sends `key: "Unidentified"`, keyCode 229, for most
// letters).
//
// The field is the record of what was typed: the keyboard edits it as it likes (composing a word, autocorrecting it,
// taking a word it already typed back into a composition, as Gboard does after Backspace or a tap on a suggestion), and
// after each edit the page gets the difference from what it had: Backspace once per character gone, then the new text.
// So a word the keyboard composes again goes nowhere, and nothing reaches the page twice. Edits are never cancelled
// (Android's WebView applies some anyway), the field is never touched while the keyboard is composing, and it is only
// cleared back to the sentinel (one zero-width space, caret after it) when the field on the page changes or the hold ends.
//
// - Backspace past what was typed deletes the sentinel: one Backspace for the page's own text, and the sentinel comes
//   back. Delete goes as a key (the caret is always at the end). Enter, from `keydown` or as a line break, goes once, as
//   a key. Paste goes as `paste`.
// - Keys go as the desktop's own view sends them: `keys` down then up, with the key, its code and keyCode.
//
// Typed text is never logged, kept or shown: it goes straight to the hold's input channel, and what is said of a
// refusal never holds it.
import type { BrowserAck, BrowserInput } from '../../connection/browserInput'
import { NOT_CONFIRMED_TEXT } from '../../connection/browserInput'

/** What the field holds between edits: a caret after one zero-width space, so Backspace always has something to delete. */
export const SENTINEL = '​'

const KEYS: Record<string, { code: string; keyCode: number }> = {
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  Enter: { code: 'Enter', keyCode: 13 },
  Tab: { code: 'Tab', keyCode: 9 },
  Escape: { code: 'Escape', keyCode: 27 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
}

export interface KeyboardSink {
  /**
   * Sends one input; text-bearing ones (`type`, `compose`, `paste`) carry the focus they were typed for: `focus` when
   * given (a composition's own), else the one reported now.
   */
  send(input: BrowserInput, focus?: number): { done: Promise<BrowserAck> }
  /** The focus generation text would be typed for now; undefined when there is none (the Secure keyboard). */
  generation?(): number | undefined
  /** The followed tab's epoch now: a composition never goes on across a tab change, whatever the generations say. */
  epoch?(): number | undefined
  /** Says a short line about typing that didn't go through; never the typed text. */
  note(text: string): void
  now?(): number
}

type Field = HTMLTextAreaElement | HTMLInputElement

/** Typed text sent but never confirmed: it may be in the field already. */
export const NOT_CONFIRMED_TYPING = 'Not confirmed: check the field before typing again.'

/** The longest part of the computer's own words a refusal line shows. */
export const REFUSAL_TEXT_MAX = 80

/**
 * The computer's own words for a refusal, as a line can show them: on one line, cut at a word to `REFUSAL_TEXT_MAX`,
 * a plain first word lowercased to follow "Not typed:". Undefined when there are none, or when they hold `typed` (what
 * was typed is never shown, whatever the computer sends back).
 */
function computerWords(text: string | undefined, typed: string | undefined): string | undefined {
  let words = text?.replace(/\s+/g, ' ').trim().replace(/[.:;,\s]+$/, '')
  if (!words) return undefined
  const sent = typed?.trim()
  if (sent && sent.length >= 3 && words.toLowerCase().includes(sent.toLowerCase())) return undefined
  if (words.length > REFUSAL_TEXT_MAX) {
    const cut = words.slice(0, REFUSAL_TEXT_MAX)
    const space = cut.lastIndexOf(' ')
    words = `${(space > REFUSAL_TEXT_MAX / 2 ? cut.slice(0, space) : cut).replace(/[.:;,\s]+$/, '')}…`
  }
  // "The browser did not answer" reads "the browser did not answer"; "CDP" or "iPhone" stay as they are.
  return /^[A-Z][a-z]/.test(words) ? words[0]!.toLowerCase() + words.slice(1) : words
}

/**
 * What a refusal of typed text says: why, never what. A reason the phone has no words for says the computer's own
 * (`ack.text`); `typed`, the text that was refused, only keeps those words off the screen if they hold it.
 */
export function notTypedText(ack: BrowserAck, typed?: string): string {
  switch (ack.reason) {
    case 'focus-changed': return 'Not typed: the focused field changed. Check it, then type again.'
    case 'not-held': return 'Not typed: you don’t have control now.'
    case 'dialog': return 'Not typed: answer the page’s dialog first.'
    // Sent but never answered: it may have been typed. Saying "Not typed" would invite typing it twice.
    case 'dropped': return ack.text === NOT_CONFIRMED_TEXT ? NOT_CONFIRMED_TYPING : 'Not typed: the page didn’t answer in time.'
    case 'busy': return 'Not typed: the page isn’t taking input now.'
    // Refused on the phone while it holds the page: never "you don't have control", which it has.
    case 'not-ready': return 'Not typed: the page is updating. Type again in a moment.'
    case 'focus-pending': return 'Not typed: the page hasn’t said where the cursor is yet. Type again in a moment.'
    case 'no-field': return 'Not typed: tap a text field on the page first.'
    default: {
      const words = computerWords(ack.text, typed)
      if (!words) return 'Not typed.'
      return words.endsWith('…') ? `Not typed: ${words}` : `Not typed: ${words}.`
    }
  }
}

export class PageKeyboard {
  private field?: Field
  /** What the field holds after the sentinel, as the page has it from this field: each change of it goes to the page. */
  private mirror = ''
  /** The keyboard is composing a word. */
  composing = false
  /** The focus generation the composition began on: all of it goes with that one, never with a later field's. */
  private compositionFocus?: number
  /** The tab epoch the composition began on. */
  private compositionEpoch?: number
  /** The composition was cancelled (focus moved during it): its remaining edits are ignored until it ends. */
  private cancelled = false
  /** An Enter went from its `keydown`: the line break the same press makes is not sent again. */
  private enterKeyDown = false
  private resetTimer?: ReturnType<typeof setTimeout>
  private readonly listeners: Array<[string, EventListener]> = []

  constructor(private readonly sink: KeyboardSink) {}

  /** Types through `field` from now on (it may be the text field or the password field). */
  attach(field: Field): void {
    if (this.field === field) return
    this.detach()
    this.field = field
    const on = (type: string, handler: (event: never) => void) => {
      const listener = handler as unknown as EventListener
      field.addEventListener(type, listener)
      this.listeners.push([type, listener])
    }
    on('beforeinput', (event: InputEvent) => this.beforeInput(event))
    on('input', (event: InputEvent) => this.input(event))
    on('compositionstart', () => this.compositionStart())
    on('compositionupdate', () => { if (!this.composing) this.compositionStart() })
    on('compositionend', () => this.compositionEnd())
    on('keydown', (event: KeyboardEvent) => this.keyDown(event))
    on('keyup', (event: KeyboardEvent) => { if (event.key === 'Enter') this.enterKeyDown = false })
    on('paste', (event: ClipboardEvent) => this.paste(event))
    this.toSentinel()
  }

  detach(): void {
    for (const [type, listener] of this.listeners.splice(0)) this.field?.removeEventListener(type, listener)
    this.field = undefined
    this.composing = false
    clearTimeout(this.resetTimer)
  }

  /** The link dropped or control ended: the composition is dropped here, and the field holds nothing typed. */
  reset(): void {
    this.composing = false
    this.cancelled = false
    this.compositionFocus = undefined
    this.compositionEpoch = undefined
    clearTimeout(this.resetTimer)
    this.toSentinel()
  }

  /**
   * Focus moved (a new report with another generation): what the field holds belonged to the field before. A composition
   * under way is dropped (what the keyboard still makes of it goes nowhere), and the field starts afresh once it ends.
   */
  focusMoved(): void {
    if (this.composing) {
      if (!this.cancelled && !this.sameField()) this.cancelled = true
      return
    }
    clearTimeout(this.resetTimer)
    this.toSentinel()
  }

  private compositionStart(): void {
    this.composing = true
    this.cancelled = false
    this.compositionFocus = this.sink.generation?.()
    this.compositionEpoch = this.sink.epoch?.()
  }

  /** The field the composition began in still has focus: the same tab epoch and the same generation. */
  private sameField(): boolean {
    return this.sink.epoch?.() === this.compositionEpoch && this.sink.generation?.() === this.compositionFocus
  }

  /** Whether the composition still belongs to the field it began in; if not, it is cancelled now. */
  private stillSameField(): boolean {
    if (this.cancelled) return false
    if (!this.sameField()) {
      this.cancelled = true
      return false
    }
    return true
  }

  /**
   * Edits are left to the field, and go to the page as it changes: Android's WebView doesn't always let a keyboard's
   * edit be cancelled (a Backspace still deletes after `preventDefault`), so cancelling them would send some twice.
   * Only what the field can't show goes from here: Delete (the caret is always at the end) and a paste (its own event).
   */
  private beforeInput(event: InputEvent): void {
    if (this.composing || event.isComposing || event.inputType === 'insertCompositionText') return
    switch (event.inputType) {
      case 'deleteContentForward':
      case 'deleteWordForward':
        event.preventDefault()
        this.key('Delete')
        return
      case 'insertFromPaste':
        // The paste event says the text.
        event.preventDefault()
        return
      default:
    }
  }

  private input(event: InputEvent): void {
    if (this.composing || event.isComposing) {
      // A composition's edits go with the field it began in; once that moved on, none of it goes.
      if (this.stillSameField()) this.sync(this.compositionFocus)
      return
    }
    this.sync()
    this.keepSentinel()
  }

  private compositionEnd(): void {
    const focus = this.compositionFocus
    const keep = this.composing && this.stillSameField()
    this.composing = false
    this.cancelled = false
    this.compositionFocus = undefined
    this.compositionEpoch = undefined
    clearTimeout(this.resetTimer)
    if (keep) {
      // The end may change the word once more (a commit that differs from the last update).
      this.sync(focus)
      this.keepSentinel()
      return
    }
    // Typed for a field that has gone: once the keyboard is done with this event, the field starts afresh.
    this.resetTimer = setTimeout(() => { if (!this.composing) this.toSentinel() }, 0)
  }

  /** What the field holds now against what the page has from it: Backspace for each character gone, then the new text. */
  private sync(focus?: number): void {
    const field = this.field
    if (!field) return
    const value = field.value
    const now = value.split(SENTINEL).join('')
    const before = [...this.mirror]
    const after = [...now]
    let same = 0
    while (same < before.length && same < after.length && before[same] === after[same]) same++
    // The keyboard deleted the sentinel too: one more character of the page's own goes.
    const gone = before.length - same + (value.includes(SENTINEL) ? 0 : 1)
    const added = after.slice(same).join('')
    this.mirror = now
    for (let i = 0; i < gone; i++) this.key('Backspace')
    // A line break the field took is Enter on the page (once, if its keydown went already).
    added.split('\n').forEach((part, index) => {
      if (index > 0) {
        if (this.enterKeyDown) this.enterKeyDown = false
        else this.key('Enter')
      }
      if (part) this.text({ kind: 'type', text: part }, focus)
    })
  }

  /** The keyboard deleted the sentinel: put it back in front, once it is done with this event, keeping what is after. */
  private keepSentinel(): void {
    const field = this.field
    if (!field || field.value.startsWith(SENTINEL)) return
    clearTimeout(this.resetTimer)
    this.resetTimer = setTimeout(() => {
      const now = this.field
      if (!now || this.composing || now.value.startsWith(SENTINEL)) return
      now.value = SENTINEL + now.value.split(SENTINEL).join('')
      const end = now.value.length
      try {
        now.setSelectionRange(end, end)
      } catch {
        // A field type without a selection (none here): its caret stays where it is.
      }
    }, 0)
  }

  private keyDown(event: KeyboardEvent): void {
    if (this.composing || event.isComposing || event.keyCode === 229 || event.key === 'Unidentified') return
    if (event.key === 'Enter') {
      event.preventDefault()
      // Every Enter keydown is a press of its own; only the line break the same press makes is not sent again.
      this.enterKeyDown = true
      this.key('Enter')
      return
    }
    // Backspace is the field's to delete (the sentinel too, when nothing of ours is left): the page gets it as the field
    // changes.
    if (event.key === 'Backspace') return
    if (event.key in KEYS) {
      event.preventDefault()
      this.key(event.key)
    }
  }

  private paste(event: ClipboardEvent): void {
    event.preventDefault()
    const text = event.clipboardData?.getData('text/plain') ?? ''
    if (text) this.text({ kind: 'paste', text })
  }

  /** A key down then up, as the desktop's own view sends one. */
  private key(name: string): void {
    const { code, keyCode } = KEYS[name] ?? { code: name, keyCode: 0 }
    this.watch(this.sink.send({ kind: 'keys', type: 'down', key: name, code, keyCode, modifiers: 0 }))
    this.sink.send({ kind: 'keys', type: 'up', key: name, code, keyCode, modifiers: 0 })
  }

  private text(input: BrowserInput, focus?: number): void {
    this.watch(this.sink.send(input, focus), typeof input.text === 'string' ? input.text : undefined)
  }

  /** A refusal is said in a short line: why it wasn't typed, never what (`typed` only keeps it out of the line). */
  private watch(sent: { done: Promise<BrowserAck> }, typed?: string): void {
    void sent.done.then((ack) => {
      if (ack.status === 'refused' && ack.reason !== 'skipped') this.sink.note(notTypedText(ack, typed))
    })
  }

  /** The field back to the sentinel alone: the page has nothing from it now. */
  private toSentinel(): void {
    this.mirror = ''
    const field = this.field
    if (!field) return
    field.value = SENTINEL
    try {
      field.setSelectionRange(1, 1)
    } catch {
      // A field type without a selection (none here): its caret stays where it is.
    }
  }
}
