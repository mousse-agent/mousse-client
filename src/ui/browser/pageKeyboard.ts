// The phone's soft keyboard, typing into the agent's page (plan decision 10 and section 1.4). Text is read from a hidden
// field the keyboard types into, never from `keydown` (Gboard sends `key: "Unidentified"`, keyCode 229, for most
// letters):
//
// - Composition (Gboard composes word by word): `compose` while it changes, then `type` once at its end. The field's
//   value is never touched while composing; it goes back to the sentinel (one zero-width space, caret after it) only
//   after `compositionend`, or after a plain `input`. The sentinel lets Backspace on an "empty" field still fire.
// - `insertText` and paste: `type` / `paste` at once. `deleteContentBackward`: Backspace. `insertReplacementText`
//   (autocorrect): Backspace once per replaced character, then the new text. Enter, from `keydown` or as a line break,
//   goes once.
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

/** What a refusal of typed text says: why, never what. */
export function notTypedText(ack: BrowserAck): string {
  switch (ack.reason) {
    case 'focus-changed': return 'Not typed: the focused field changed. Check it, then type again.'
    case 'not-held': return 'Not typed: you don’t have control now.'
    case 'dialog': return 'Not typed: answer the page’s dialog first.'
    // Sent but never answered: it may have been typed. Saying "Not typed" would invite typing it twice.
    case 'dropped': return ack.text === NOT_CONFIRMED_TEXT ? NOT_CONFIRMED_TYPING : 'Not typed: the page didn’t answer in time.'
    case 'busy': return 'Not typed: the page isn’t taking input now.'
    default: return 'Not typed.'
  }
}

export class PageKeyboard {
  private field?: Field
  private composing = false
  /** The focus generation the composition began on: all of it goes with that one, never with a later field's. */
  private compositionFocus?: number
  /** The tab epoch the composition began on. */
  private compositionEpoch?: number
  /** The composition was cancelled (focus moved during it): its remaining events are ignored until it ends. */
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
    on('compositionupdate', (event: CompositionEvent) => this.compositionUpdate(event))
    on('compositionend', (event: CompositionEvent) => this.compositionEnd(event))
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
   * Focus moved (a new report with another generation): a composition under way belonged to the field before, so it is
   * cancelled on the page and dropped here; what the keyboard still sends of it is ignored.
   */
  focusMoved(): void {
    if (!this.composing || this.cancelled) return
    if (this.sameField()) return
    this.cancelComposition()
  }

  private compositionStart(): void {
    this.composing = true
    this.cancelled = false
    this.compositionFocus = this.sink.generation?.()
    this.compositionEpoch = this.sink.epoch?.()
  }

  private cancelComposition(): void {
    this.cancelled = true
    this.sink.send({ kind: 'compose', text: '', selectionStart: 0, selectionEnd: 0 }, this.compositionFocus)
  }

  /** Whether the composition still belongs to the field it began in; if not, it is cancelled now. */
  /** The field the composition began in still has focus: the same tab epoch and the same generation. */
  private sameField(): boolean {
    return this.sink.epoch?.() === this.compositionEpoch && this.sink.generation?.() === this.compositionFocus
  }

  private stillSameField(): boolean {
    if (this.cancelled) return false
    if (!this.sameField()) {
      this.cancelComposition()
      return false
    }
    return true
  }

  private beforeInput(event: InputEvent): void {
    // The keyboard is composing: it owns the field until the composition ends.
    if (this.composing || event.isComposing || event.inputType === 'insertCompositionText') return
    switch (event.inputType) {
      case 'deleteContentBackward':
        event.preventDefault()
        this.key('Backspace')
        return
      case 'deleteContentForward':
        event.preventDefault()
        this.key('Delete')
        return
      case 'insertLineBreak':
      case 'insertParagraph':
        event.preventDefault()
        if (this.enterKeyDown) this.enterKeyDown = false
        else this.key('Enter')
        return
      case 'insertReplacementText': {
        event.preventDefault()
        const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
        const replaced = replacedLength(event, this.field)
        for (let i = 0; i < replaced; i++) this.key('Backspace')
        if (text) this.text({ kind: 'type', text })
        return
      }
      case 'insertText':
        if (event.data) {
          event.preventDefault()
          this.text({ kind: 'type', text: event.data })
        }
        return
      case 'insertFromPaste':
        // The paste event says the text.
        event.preventDefault()
        return
      default:
    }
  }

  /** An `input` the field took on its own (an emoji picker, an event that couldn't be cancelled): what it added goes. */
  private input(event: InputEvent): void {
    if (this.composing || event.isComposing || event.inputType === 'insertCompositionText') return
    const field = this.field
    if (!field) return
    const added = field.value.split(SENTINEL).join('')
    if (added) this.text({ kind: 'type', text: added })
    this.toSentinel()
  }

  private compositionUpdate(event: CompositionEvent): void {
    if (!this.composing) this.compositionStart()
    if (!this.stillSameField()) return
    const text = event.data ?? ''
    this.text({ kind: 'compose', text, selectionStart: text.length, selectionEnd: text.length }, this.compositionFocus)
  }

  private compositionEnd(event: CompositionEvent): void {
    const focus = this.compositionFocus
    const keep = this.composing && this.stillSameField()
    this.composing = false
    this.cancelled = false
    this.compositionFocus = undefined
    this.compositionEpoch = undefined
    if (keep) {
      if (event.data) this.text({ kind: 'type', text: event.data }, focus)
      else this.text({ kind: 'compose', text: '', selectionStart: 0, selectionEnd: 0 }, focus)
    }
    // Back to the sentinel once the keyboard is done with this event, never during the composition.
    clearTimeout(this.resetTimer)
    this.resetTimer = setTimeout(() => { if (!this.composing) this.toSentinel() }, 0)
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
    this.watch(this.sink.send(input, focus))
  }

  /** A refusal is said in a short line: why it wasn't typed, never what. */
  private watch(sent: { done: Promise<BrowserAck> }): void {
    void sent.done.then((ack) => {
      if (ack.status === 'refused' && ack.reason !== 'skipped') this.sink.note(notTypedText(ack))
    })
  }

  private toSentinel(): void {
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

/** How many characters an autocorrection replaces: its target range, else the field's selection. */
function replacedLength(event: InputEvent, field: Field | undefined): number {
  const range = typeof event.getTargetRanges === 'function' ? event.getTargetRanges()[0] : undefined
  if (range && range.startContainer === range.endContainer) return Math.max(0, range.endOffset - range.startOffset)
  if (field && field.selectionStart !== null && field.selectionEnd !== null) {
    const selected = field.value.slice(field.selectionStart, field.selectionEnd).split(SENTINEL).join('')
    return [...selected].length
  }
  return 0
}
