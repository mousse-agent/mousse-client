import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NOT_CONFIRMED_TYPING, PageKeyboard, SENTINEL, notTypedText } from '../../src/ui/browser/pageKeyboard'
import { NOT_CONFIRMED_TEXT, NOT_SENT_TEXT } from '../../src/connection/browserInput'
import { BrowserKeyboard, currentFocus, FOCUS_PENDING, focusToSend, NO_FIELD, SECURE_NOTE, typingMode, WAITING_MS } from '../../src/ui/browser/BrowserKeyboard'
import { BrowserInputSender, type BrowserAck, type BrowserFocus, type BrowserInput, type BrowserSent } from '../../src/connection/browserInput'
import * as toasts from '../../src/ui/toast/toastStore'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A page field as the computer applies typing: committed text, the word being composed, and Backspace. */
function pageModel() {
  let committed = ''
  let composing = ''
  return {
    apply(input: BrowserInput) {
      if (input.kind === 'compose') composing = String(input.text)
      else if (input.kind === 'type' || input.kind === 'paste') { committed += String(input.text); composing = '' }
      else if (input.kind === 'keys' && input.type === 'down' && input.key === 'Backspace') committed = [...committed].slice(0, -1).join('')
    },
    get shown() { return committed + composing },
  }
}

function keyboardOn(field: HTMLTextAreaElement | HTMLInputElement) {
  const sent: BrowserInput[] = []
  const notes: string[] = []
  let ack: BrowserAck = { seq: 1, status: 'applied' }
  const keyboard = new PageKeyboard({
    send: (input) => { sent.push(input); return { done: Promise.resolve(ack) } },
    note: (text) => notes.push(text),
  })
  keyboard.attach(field)
  return { keyboard, sent, notes, refuseWith: (next: BrowserAck) => { ack = next } }
}

/**
 * A soft keyboard editing `field` as Android's WebView shows it to the page: a composition replaces its region of the
 * field (at the caret, or over a word already there, as Gboard takes one back), then an `input`; plain text and
 * Backspace go through a cancelable `beforeinput`, and change the field only when it isn't cancelled.
 */
function ime(target: Element) {
  const field = target as HTMLTextAreaElement | HTMLInputElement
  let start = -1
  let end = -1
  const caret = () => field.selectionStart ?? field.value.length
  const set = (value: string, at: number) => {
    field.value = value
    field.setSelectionRange(at, at)
  }
  const keyboard = {
    /** A composition begins at the caret, or over text already in the field (`from` to `to`). */
    start(from = caret(), to = from) {
      start = from
      end = to
      fireEvent(field, new CompositionEvent('compositionstart', { data: field.value.slice(from, to) }))
    },
    update(text: string) {
      if (start < 0) keyboard.start()
      fireEvent(field, new CompositionEvent('compositionupdate', { data: text }))
      set(field.value.slice(0, start) + text + field.value.slice(end), start + text.length)
      end = start + text.length
      fireEvent(field, new InputEvent('input', { inputType: 'insertCompositionText', data: text, isComposing: true }))
    },
    end() {
      fireEvent(field, new CompositionEvent('compositionend', { data: field.value.slice(start, end) }))
      start = -1
      end = -1
    },
    /** A word composed letter by letter, then committed. */
    word(...steps: string[]) {
      for (const step of steps) keyboard.update(step)
      keyboard.end()
    },
    text(data: string) {
      if (!fireEvent(field, new InputEvent('beforeinput', { inputType: 'insertText', data, cancelable: true }))) return
      const at = caret()
      set(field.value.slice(0, at) + data + field.value.slice(at), at + data.length)
      fireEvent(field, new InputEvent('input', { inputType: 'insertText', data }))
    },
    backspace() {
      if (!fireEvent(field, new InputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true }))) return
      const at = caret()
      if (at > 0) set(field.value.slice(0, at - 1) + field.value.slice(at), at - 1)
      fireEvent(field, new InputEvent('input', { inputType: 'deleteContentBackward' }))
    },
    lineBreak() {
      if (!fireEvent(field, new InputEvent('beforeinput', { inputType: 'insertLineBreak', cancelable: true }))) return
      const at = caret()
      set(`${field.value.slice(0, at)}\n${field.value.slice(at)}`, at + 1)
      fireEvent(field, new InputEvent('input', { inputType: 'insertLineBreak' }))
    },
  }
  return keyboard
}
const before = (field: Element, inputType: string, data?: string) => fireEvent(field, new InputEvent('beforeinput', { inputType, ...(data !== undefined ? { data } : {}), cancelable: true }))
const typed = (sent: BrowserInput[]) => sent.filter((input) => input.kind === 'type').map((input) => input.text).join('')
const backspaces = (sent: BrowserInput[]) => sent.filter((input) => input.kind === 'keys' && input.type === 'down' && input.key === 'Backspace').length

describe('typing into the page', () => {
  it('types "hello wörld" as Gboard sends it, then two Backspaces leave "hello wör"', () => {
    const field = document.createElement('textarea')
    document.body.append(field)
    const { sent } = keyboardOn(field)
    const keyboard = ime(field)
    keyboard.word('h', 'he', 'hel', 'hell', 'hello')
    keyboard.text(' ')
    keyboard.word('w', 'wö', 'wör', 'wörl', 'wörld')
    keyboard.backspace()
    keyboard.backspace()
    const page = pageModel()
    for (const input of sent) page.apply(input)
    expect(page.shown).toBe('hello wör')
    // Each letter goes once, as the field takes it; nothing is composed on the page.
    expect(sent.filter((input) => input.kind === 'type').map((input) => input.text)).toEqual(['h', 'e', 'l', 'l', 'o', ' ', 'w', 'ö', 'r', 'l', 'd'])
    expect(sent.some((input) => input.kind === 'compose')).toBe(false)
    expect(sent.filter((input) => input.kind === 'keys' && input.type === 'down')).toEqual([
      { kind: 'keys', type: 'down', key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 0 },
      { kind: 'keys', type: 'down', key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 0 },
    ])
  })

  it('never types a word twice when the keyboard takes it back into a composition', () => {
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    const keyboard = ime(field)
    keyboard.word('T', 'Te', 'Tes', 'Test')
    // Gboard takes "Test" back (a Backspace after it, a tap on a suggestion) and goes on with it.
    keyboard.start(1, 5)
    keyboard.update('Test')
    keyboard.update('Tests')
    keyboard.end()
    // A word picked from the suggestions replaces the one being composed.
    keyboard.text(' ')
    keyboard.word('I', 'Is')
    keyboard.start(7, 9)
    keyboard.update('It’s')
    keyboard.end()
    const page = pageModel()
    for (const input of sent) page.apply(input)
    expect(page.shown).toBe('Tests It’s')
  })

  it('keeps what was typed in the field, and starts it afresh only when the page’s field changes', async () => {
    vi.useFakeTimers()
    const field = document.createElement('textarea')
    const { keyboard } = keyboardOn(field)
    expect(field.value).toBe(SENTINEL)
    const soft = ime(field)
    soft.update('ab')
    expect(field.value).toBe(`${SENTINEL}ab`)
    soft.end()
    await vi.advanceTimersByTimeAsync(0)
    // The keyboard may take the word back: it stays where the keyboard put it.
    expect(field.value).toBe(`${SENTINEL}ab`)
    keyboard.focusMoved()
    expect(field.value).toBe(SENTINEL)
    expect(field.selectionStart).toBe(1)
    keyboard.detach()
  })

  it('sends an autocorrection as Backspaces for what it replaced, then the new text', () => {
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    const keyboard = ime(field)
    keyboard.word('w', 'wr', 'wro', 'wrol', 'wrold')
    // The spell checker's replacement goes through the field like any other edit.
    field.setSelectionRange(1, 6)
    expect(before(field, 'insertReplacementText', 'world')).toBe(true)
    field.value = `${SENTINEL}world`
    field.setSelectionRange(6, 6)
    fireEvent(field, new InputEvent('input', { inputType: 'insertReplacementText', data: 'world' }))
    const page = pageModel()
    for (const input of sent) page.apply(input)
    expect(page.shown).toBe('world')
    expect(backspaces(sent)).toBe(4)
    expect(sent.at(-1)).toEqual({ kind: 'type', text: 'orld' })
  })

  it('sends Backspace past what was typed as a Backspace for the page’s own text, and puts the sentinel back', async () => {
    vi.useFakeTimers()
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    const keyboard = ime(field)
    keyboard.text('a')
    keyboard.backspace()
    expect(backspaces(sent)).toBe(1)
    // Nothing of ours left: the keyboard deletes the sentinel, which is one Backspace on the page.
    keyboard.backspace()
    expect(backspaces(sent)).toBe(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(field.value).toBe(SENTINEL)
    keyboard.backspace()
    await vi.advanceTimersByTimeAsync(0)
    expect(field.value).toBe(SENTINEL)
    expect(backspaces(sent)).toBe(3)
    expect(typed(sent)).toBe('a')
  })

  it('sends a Backspace once even when the WebView deletes after the edit was cancelled', () => {
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    // As Android's WebView does with a keyboard's delete: cancelled, and applied all the same.
    before(field, 'deleteContentBackward')
    field.value = ''
    fireEvent(field, new InputEvent('input', { inputType: 'deleteContentBackward' }))
    expect(backspaces(sent)).toBe(1)
  })

  it('sends Enter once when it comes as a key and as a line break', () => {
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 13 })
    // The key's own line break, should the WebView make it after all.
    ime(field).lineBreak()
    expect(sent).toEqual([
      { kind: 'keys', type: 'down', key: 'Enter', code: 'Enter', keyCode: 13, modifiers: 0 },
      { kind: 'keys', type: 'up', key: 'Enter', code: 'Enter', keyCode: 13, modifiers: 0 },
    ])
  })

  it('sends two Enter presses 80 ms apart, and a lone line break, each once', async () => {
    vi.useFakeTimers()
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 13 })
    fireEvent.keyUp(field, { key: 'Enter', keyCode: 13 })
    await vi.advanceTimersByTimeAsync(80)
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 13 })
    fireEvent.keyUp(field, { key: 'Enter', keyCode: 13 })
    ime(field).lineBreak()
    const downs = sent.filter((input) => input.kind === 'keys' && input.type === 'down' && input.key === 'Enter')
    expect(downs).toHaveLength(3)
  })

  it('keeps a composition on the generation it began with, and drops the rest of it when focus moves', async () => {
    vi.useFakeTimers()
    const field = document.createElement('textarea')
    const sent: Array<{ input: BrowserInput; focus?: number }> = []
    let generation = 1
    const keyboard = new PageKeyboard({
      send: (input, focus) => { sent.push({ input, ...(focus !== undefined ? { focus } : {}) }); return { done: Promise.resolve<BrowserAck>({ seq: 1, status: 'applied' }) } },
      generation: () => generation,
      note: () => undefined,
    })
    keyboard.attach(field)
    const soft = ime(field)
    soft.update('h')
    soft.update('ha')
    expect(sent).toEqual([{ input: { kind: 'type', text: 'h' }, focus: 1 }, { input: { kind: 'type', text: 'a' }, focus: 1 }])
    // The page moves focus to field B mid-composition.
    generation = 2
    keyboard.focusMoved()
    // The keyboard goes on with A's word: none of it goes, and its late end commits nothing into B.
    soft.update('hal')
    soft.update('hallo')
    soft.end()
    expect(sent).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(field.value).toBe(SENTINEL)
    // A new composition in B goes with B's generation.
    soft.word('x')
    expect(sent.slice(2)).toEqual([{ input: { kind: 'type', text: 'x' }, focus: 2 }])
  })

  it('drops a composition whose field changed before its next edit', () => {
    const field = document.createElement('textarea')
    const sent: Array<{ input: BrowserInput; focus?: number }> = []
    let generation = 1
    const keyboard = new PageKeyboard({
      send: (input, focus) => { sent.push({ input, ...(focus !== undefined ? { focus } : {}) }); return { done: Promise.resolve<BrowserAck>({ seq: 1, status: 'applied' }) } },
      generation: () => generation,
      note: () => undefined,
    })
    keyboard.attach(field)
    const soft = ime(field)
    soft.update('ha')
    generation = 2
    soft.update('hallo')
    soft.end()
    expect(sent.map((s) => [s.input.kind, s.input.text, s.focus])).toEqual([['type', 'ha', 1]])
  })

  it('ignores the keydown Gboard sends for letters (keyCode 229)', () => {
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    fireEvent.keyDown(field, { key: 'Unidentified', keyCode: 229 })
    expect(sent).toEqual([])
  })
})

describe('the focus typed text goes with', () => {
  const field: BrowserFocus = { kind: 'text', generation: 7 }
  it('is attached only with a current report on a computer that checks it', () => {
    expect(focusToSend({ kind: 'type', text: 'a' }, 'field', field)).toBe(7)
    expect(focusToSend({ kind: 'compose', text: 'a' }, 'field', field)).toBe(7)
    expect(focusToSend({ kind: 'keys', type: 'down', key: 'Enter' }, 'field', field)).toBeUndefined()
    expect(focusToSend({ kind: 'type', text: 'a' }, 'secure', undefined)).toBeUndefined()
    expect(focusToSend({ kind: 'type', text: 'a' }, 'none', field)).toBeUndefined()
    expect(currentFocus({ kind: 'text', generation: 3 }, { kind: 'password', generation: 4 })).toEqual({ kind: 'password', generation: 4 })
  })

  it('types into a field only with a report; otherwise only through the explicit Secure keyboard', () => {
    expect(typingMode({ usable: true, focusChecks: true, focus: field, secure: false })).toBe('field')
    expect(typingMode({ usable: true, focusChecks: true, focus: { kind: 'none', generation: 1 }, secure: true })).toBe('none')
    expect(typingMode({ usable: true, focusChecks: true, focus: undefined, secure: false })).toBe('none')
    expect(typingMode({ usable: true, focusChecks: false, focus: field, secure: false })).toBe('none')
    expect(typingMode({ usable: true, focusChecks: false, focus: undefined, secure: true })).toBe('secure')
    expect(typingMode({ usable: false, focusChecks: true, focus: field, secure: true })).toBe('none')
  })

  it('skips a focus-changed refusal and never sends it again', async () => {
    vi.useFakeTimers()
    const sent: BrowserSent[][] = []
    const sender = new BrowserInputSender({
      send: (inputs) => {
        sent.push(inputs)
        return Promise.resolve({ acks: inputs.map((input) => ({ seq: input.seq, status: 'refused' as const, reason: 'focus-changed', focus: { kind: 'text' as const, generation: 9 } })), lastSeq: inputs.at(-1)!.seq })
      },
    })
    const done = sender.push({ kind: 'type', text: 'secret' }, undefined, 8).done
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sent).toEqual([[{ seq: 1, focus: 8, input: { kind: 'type', text: 'secret' } }]])
    const ack = await done
    expect(ack).toMatchObject({ status: 'refused', reason: 'focus-changed' })
    expect(notTypedText(ack)).not.toContain('secret')
  })
})

function fakeControl() {
  const sent: Array<{ input: BrowserInput; focus?: number }> = []
  let answer: BrowserAck = { seq: 1, status: 'applied' }
  const control = {
    send: (input: BrowserInput, _picture?: number, focus?: number) => {
      sent.push({ input, ...(focus !== undefined ? { focus } : {}) })
      return { seq: 1, done: Promise.resolve(answer) }
    },
  }
  return { control: control as never, sent, refuse: (ack: BrowserAck) => { answer = ack } }
}

describe('the keyboard bar', () => {
  it('switches to the password field when the page’s field is a password, blurring the text field', () => {
    const { control } = fakeControl()
    const { rerender, container } = render(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 1 }} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    const textarea = container.querySelector('textarea')!
    const password = container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(textarea)
    rerender(<BrowserKeyboard control={control} usable focus={{ kind: 'password', generation: 2 }} focusChecks />)
    expect(document.activeElement).toBe(password)
    expect(password.getAttribute('autocomplete')).toBe('off')
    expect(password.getAttribute('spellcheck')).toBe('false')
  })

  it('offers the Secure keyboard on a computer without focus checks, typing with no generation', () => {
    const { control, sent } = fakeControl()
    const { container } = render(<BrowserKeyboard control={control} usable focus={undefined} focusChecks={false} />)
    expect(screen.queryByRole('button', { name: 'Keyboard' })).toBeNull()
    expect(screen.queryByText(SECURE_NOTE)).toBeNull()
    // One tap turns it on and opens the keyboard; the line says how it types while it is open.
    fireEvent.click(screen.getByRole('button', { name: 'Secure keyboard' }))
    const password = container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(password)
    expect(screen.getByText(SECURE_NOTE)).toBeInTheDocument()
    ime(password).text('x')
    expect(sent).toEqual([{ input: { kind: 'type', text: 'x' } }])
  })

  it('keeps the Keyboard icon in place, dimmed, while no field on the page takes text', () => {
    const { control } = fakeControl()
    const view = render(<BrowserKeyboard control={control} usable focus={{ kind: 'none', generation: 3 }} focusChecks />)
    expect(screen.getByRole('button', { name: 'Keyboard' })).toBeDisabled()
    view.rerender(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 4 }} focusChecks />)
    expect(screen.getByRole('button', { name: 'Keyboard' })).toBeEnabled()
    view.rerender(<BrowserKeyboard control={control} usable={false} focus={{ kind: 'text', generation: 4 }} focusChecks />)
    expect(screen.queryByRole('button', { name: 'Keyboard' })).toBeNull()
  })

  it('drops the composition and closes the keyboard when the page stops being usable', () => {
    const { control, sent } = fakeControl()
    const { rerender, container } = render(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 1 }} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    const textarea = container.querySelector('textarea')!
    const soft = ime(textarea)
    soft.update('hal')
    // The link dropped: the generation went on, so the page isn't usable until a fresh picture and focus report.
    rerender(<BrowserKeyboard control={control} usable={false} focus={undefined} focusChecks />)
    expect(textarea.value).toBe(SENTINEL)
    expect(document.activeElement).not.toBe(textarea)
    const count = sent.length
    soft.update('hallo')
    soft.end()
    expect(sent.length).toBe(count)
  })

  it('keeps typing after the page blips unusable and back (the fields it listens on stay)', () => {
    const { control, sent } = fakeControl()
    const focus = { kind: 'text' as const, generation: 1 }
    const { rerender, container } = render(<BrowserKeyboard control={control} usable focus={focus} focusChecks />)
    rerender(<BrowserKeyboard control={control} usable={false} focus={focus} focusChecks />)
    rerender(<BrowserKeyboard control={control} usable focus={focus} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    ime(container.querySelector('textarea')!).text('h')
    expect(sent).toEqual([{ input: { kind: 'type', text: 'h' }, focus: 1 }])
  })

  it('after a tap on the page, sends no text and moves to the password field until the answer says where focus went', () => {
    const { control, sent } = fakeControl()
    const text = { kind: 'text' as const, generation: 1 }
    const { rerender, container } = render(<BrowserKeyboard control={control} usable focus={text} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    const textarea = container.querySelector('textarea')!
    const password = container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(textarea)
    // A tap went to the page; its answer hasn't come.
    rerender(<BrowserKeyboard control={control} usable focus={text} focusChecks focusPending />)
    expect(document.activeElement).toBe(password)
    const soft = ime(password)
    soft.text('p')
    soft.update('pa')
    expect(sent).toEqual([])

    // The answer: a password field, newer generation. It stays on the password field and types with that generation.
    rerender(<BrowserKeyboard control={control} usable focus={{ kind: 'password', generation: 2 }} focusChecks />)
    expect(document.activeElement).toBe(password)
    soft.end()
    soft.text('q')
    expect(sent.at(-1)).toEqual({ input: { kind: 'type', text: 'q' }, focus: 2 })
  })

  it('goes back to the text field when the answer says text', () => {
    const { control } = fakeControl()
    const text = { kind: 'text' as const, generation: 1 }
    const { rerender, container } = render(<BrowserKeyboard control={control} usable focus={text} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    rerender(<BrowserKeyboard control={control} usable focus={text} focusChecks focusPending />)
    expect(document.activeElement).toBe(container.querySelector('input[type="password"]'))
    rerender(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 3 }} focusChecks />)
    expect(document.activeElement).toBe(container.querySelector('textarea'))
  })

  it('never puts a typed password in logs, toasts or the line it shows', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined))
    const toast = vi.spyOn(toasts, 'showToast')
    const { control, refuse } = fakeControl()
    refuse({ seq: 1, status: 'refused', reason: 'focus-changed', text: 'The focused field changed: check it, then type again' })
    const { container } = render(<BrowserKeyboard control={control} usable focus={{ kind: 'password', generation: 3 }} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Type password' }))
    const password = container.querySelector('input[type="password"]')!
    ime(password).text('hunter2-dummy')
    await act(async () => { await Promise.resolve() })
    const line = await screen.findByRole('status')
    expect(line.textContent).toMatch(/^Not typed:/)
    expect(document.body.textContent).not.toContain('hunter2-dummy')
    for (const spy of spies) for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain('hunter2-dummy')
    expect(toast).not.toHaveBeenCalled()
  })
})

describe('the demo fixture', () => {
  it('escapes what was typed into its picture instead of dropping characters', async () => {
    const { xmlText } = await import('../../src/ui/dev/fakePanels')
    expect(xmlText('AT&T <b>')).toBe('AT&amp;T &lt;b&gt;')
  })
})

describe('the keyboard in picture-in-picture', () => {
  it('shows no Keyboard or Secure keyboard button, and no typing field, in picture-in-picture', async () => {
    const { BrowserView } = await import('../../src/ui/browser/BrowserView')
    const current = { phase: 'held' as const, health: 'ok' as const, usable: true, typable: true, focus: { kind: 'text' as const, generation: 1 } }
    const control = { send: () => ({ seq: 1, done: new Promise(() => undefined) }), setInputReady: () => undefined, current } as never
    const handle = { state: current, control, focusChecks: true }
    const state = { open: true, control: 'owner' as const, tabs: [], loading: false, windowed: false, holder: 'this-view' as const, focus: { kind: 'text' as const, generation: 1 } }
    const view = render(<BrowserView state={state} live control={handle} />)
    expect(screen.getByRole('button', { name: 'Keyboard' })).toBeInTheDocument()
    view.rerender(<BrowserView state={state} live control={handle} pip />)
    expect(screen.queryByRole('button', { name: 'Keyboard' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Secure keyboard' })).toBeNull()
    expect(view.container.querySelector('textarea, input[type="password"]')).toBeNull()
  })
})

describe('the focus the keyboard types with', () => {
  /** A held control whose sends are answered by `reply`, the keyboard drawn over its focus. */
  async function heldControl(reply: (inputs: BrowserSent[]) => { acks: BrowserAck[]; lastSeq: number }) {
    const { BrowserControl } = await import('../../src/connection/browserControl')
    const sent: BrowserSent[][] = []
    const control = new BrowserControl({
      transport: {
        hold: async () => ({ hold: { id: 'h', lastSeq: 0 } }),
        send: async (_hold, inputs) => { sent.push(inputs); return reply(inputs) },
      },
      listener: () => undefined,
    })
    await control.take()
    control.setInputReady(true)
    return { control, sent }
  }
  const draw = (control: import('../../src/connection/browserControl').BrowserControl) => (
    <BrowserKeyboard control={control} usable={control.current.typable} focus={control.current.focus} focusChecks focusPending={control.current.focusPending === true} />
  )

  it('keeps the newest report: a late answer carrying an older text field never puts it back over a password field', async () => {
    const { control, sent } = await heldControl((inputs) => ({ acks: inputs.map((i) => ({ seq: i.seq, status: 'applied' as const, focus: { kind: 'text' as const, generation: 4 } })), lastSeq: inputs.at(-1)!.seq }))
    control.heardFocus({ kind: 'text', generation: 4 })
    const view = render(draw(control))
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    // Input sent while the text field had focus; before its answer, the stream says focus moved to a password field.
    ime(view.container.querySelector('textarea')!).text('a')
    control.heardFocus({ kind: 'password', generation: 5 })
    view.rerender(draw(control))
    // The answer to that input comes now, still naming the text field (generation 4).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    view.rerender(draw(control))
    expect(control.current.focus).toEqual({ kind: 'password', generation: 5 })
    const password = view.container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(password)
    ime(password).text('b')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(sent.flat().at(-1)).toMatchObject({ focus: 5, input: { kind: 'type', text: 'b' } })
  })

  it('makes focus unknown when the followed tab changes, until that tab’s first report, whatever its generation', async () => {
    const { renderHook } = await import('@testing-library/react')
    const { useBrowserControl } = await import('../../src/ui/browser/BrowserControlBar')
    const panels = {
      browserControl: async () => true,
      browserFocusChecks: async () => true,
      holdBrowser: async () => ({ hold: { id: 'h', lastSeq: 0 } }),
      sendBrowser: async () => ({ acks: [], lastSeq: 0 }),
    } as never
    const base = { open: true, control: 'owner' as const, tabs: [], loading: false, windowed: false }
    const liveOn = (tabId: string, focus?: BrowserFocus) => ({ live: true, state: { ...base, tabId, ...(focus ? { focus } : {}) } })
    const hook = renderHook(({ live }) => useBrowserControl(panels, 't', 'v', live, true, true), { initialProps: { live: liveOn('A') } })
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    await act(async () => { await hook.result.current.control!.take() })
    hook.result.current.control!.setInputReady(true)
    hook.rerender({ live: liveOn('A', { kind: 'text', generation: 9 }) })
    expect(hook.result.current.state.focus).toEqual({ kind: 'text', generation: 9 })
    const { control, sent } = fakeControl()
    const keyboard = () => <BrowserKeyboard control={control} usable focus={hook.result.current.state.focus} focusChecks focusPending={hook.result.current.state.focusPending === true} />
    const view = render(keyboard())
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    // Tab B, with no report yet: unknown, so nothing is typed and the keyboard keeps to the password field.
    hook.rerender({ live: liveOn('B') })
    expect(hook.result.current.state.focus).toBeUndefined()
    expect(hook.result.current.state.focusPending).toBe(true)
    view.rerender(keyboard())
    const password = view.container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(password)
    expect(screen.queryByRole('button', { name: 'Secure keyboard' })).toBeNull()
    ime(password).text('x')
    expect(sent).toEqual([])
    // B's first report counts though its generation is lower than A's.
    hook.rerender({ live: liveOn('B', { kind: 'text', generation: 2 }) })
    expect(hook.result.current.state.focus).toEqual({ kind: 'text', generation: 2 })
    expect(hook.result.current.state.focusPending).toBeUndefined()
  })
})

describe('focus across tabs and while it is unknown', () => {
  it('throws away a late answer from an earlier tab, and compares generations only within one tab', async () => {
    const { BrowserControl } = await import('../../src/connection/browserControl')
    let answer: (() => void) | undefined
    const control = new BrowserControl({
      transport: {
        hold: async () => ({ hold: { id: 'h', lastSeq: 0 } }),
        send: (_hold, inputs) => new Promise((resolve) => { answer = () => resolve({ acks: inputs.map((i) => ({ seq: i.seq, status: 'applied' as const, focus: { kind: 'text' as const, generation: 9 } })), lastSeq: inputs.at(-1)!.seq }) }),
      },
      listener: () => undefined,
    })
    await control.take()
    control.setInputReady(true)
    control.heardFocus({ kind: 'text', generation: 9 })
    // Typed on tab A; before its answer the tab changes to B, which reports a password field at generation 2.
    control.send({ kind: 'type', text: 'a' }, undefined, 9)
    await new Promise((resolve) => setTimeout(resolve, 10))
    control.focusInvalidated()
    control.heardFocus({ kind: 'password', generation: 2 })
    answer!()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(control.current.focus).toEqual({ kind: 'password', generation: 2 })
    control.heardFocus({ kind: 'password', generation: 3 })
    expect(control.current.focus).toEqual({ kind: 'password', generation: 3 })
  })

  it('drops a composition when the tab changes, even if the generation matches', () => {
    const field = document.createElement('textarea')
    const sent: Array<{ input: BrowserInput; focus?: number }> = []
    let epoch = 0
    const keyboard = new PageKeyboard({
      send: (input, focus) => { sent.push({ input, ...(focus !== undefined ? { focus } : {}) }); return { done: Promise.resolve<BrowserAck>({ seq: 1, status: 'applied' }) } },
      generation: () => 1,
      epoch: () => epoch,
      note: () => undefined,
    })
    keyboard.attach(field)
    const soft = ime(field)
    soft.update('ha')
    epoch = 1
    keyboard.focusMoved()
    soft.update('hallo')
    soft.end()
    expect(sent.map((s) => [s.input.kind, s.input.text, s.focus])).toEqual([['type', 'ha', 1]])
  })

  it('keeps the Secure keyboard on a computer without focus checks when focus goes unknown', () => {
    const { control } = fakeControl()
    render(<BrowserKeyboard control={control} usable focus={undefined} focusChecks={false} focusPending />)
    fireEvent.click(screen.getByRole('button', { name: 'Secure keyboard' }))
    expect(screen.getByText(SECURE_NOTE)).toBeInTheDocument()
  })

  it('offers the Secure keyboard after 2 s of unknown focus; a report takes it back', async () => {
    vi.useFakeTimers()
    const { control, sent } = fakeControl()
    const focus = { kind: 'text' as const, generation: 1 }
    const view = render(<BrowserKeyboard control={control} usable focus={focus} focusChecks focusPending />)
    await act(async () => { await vi.advanceTimersByTimeAsync(WAITING_MS - 100) })
    expect(screen.getByRole('button', { name: 'Keyboard' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Secure keyboard' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    // The same icon, in the same place, now the Secure keyboard: one tap turns it on and opens the keyboard.
    expect(screen.queryByRole('button', { name: 'Keyboard' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Secure keyboard' }))
    const password = view.container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(password)
    expect(screen.getByText(SECURE_NOTE)).toBeInTheDocument()
    ime(password).text('x')
    // Through the password field, without a generation.
    expect(sent).toEqual([{ input: { kind: 'type', text: 'x' } }])
    // A report comes: the Secure keyboard and its line go, and typing goes into the reported field again.
    view.rerender(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 2 }} focusChecks />)
    expect(screen.queryByText(SECURE_NOTE)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    ime(view.container.querySelector('textarea')!).text('y')
    expect(sent.at(-1)).toEqual({ input: { kind: 'type', text: 'y' }, focus: 2 })
  })
})

describe('what an unanswered text input says', () => {
  it('asks to check the field when the text went but was never confirmed, and says Not typed when it never went', () => {
    expect(notTypedText({ seq: 1, status: 'refused', reason: 'dropped', text: NOT_CONFIRMED_TEXT })).toBe(NOT_CONFIRMED_TYPING)
    expect(NOT_CONFIRMED_TYPING).toBe('Not confirmed: check the field before typing again.')
    expect(notTypedText({ seq: 1, status: 'refused', reason: 'dropped', text: NOT_SENT_TEXT })).toMatch(/^Not typed/)
  })
})

describe('a refusal made on the phone while it holds the page', () => {
  it('says why, and never that the person lacks the control they have', () => {
    const lines = ['not-ready', FOCUS_PENDING, NO_FIELD].map((reason) => notTypedText({ seq: 0, status: 'refused', reason }))
    expect(lines).toEqual([
      'Not typed: the page is updating. Type again in a moment.',
      'Not typed: the page hasn’t said where the cursor is yet. Type again in a moment.',
      'Not typed: tap a text field on the page first.',
    ])
    for (const line of lines) expect(line).not.toMatch(/control/i)
    // Only a real loss of control says so.
    expect(notTypedText({ seq: 0, status: 'refused', reason: 'not-held' })).toBe('Not typed: you don’t have control now.')
  })

  it('refuses typing while the page hasn’t said where the cursor went, saying so', async () => {
    const { control, sent } = fakeControl()
    const view = render(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 1 }} focusChecks focusPending />)
    // Waiting for a tap's answer: the keyboard is open on the password field, and nothing goes.
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    ime(view.container.querySelector('input[type="password"]')!).text('x')
    await act(async () => { await Promise.resolve() })
    expect(sent).toEqual([])
    expect((await screen.findByRole('status')).textContent).toBe('Not typed: the page hasn’t said where the cursor is yet. Type again in a moment.')
  })
})

describe('a refusal the phone has no words for', () => {
  const refused = (reason: string, text?: string): BrowserAck => ({ seq: 1, status: 'refused', reason, ...(text !== undefined ? { text } : {}) })

  it('says the computer’s own words, on one line, after "Not typed:"', () => {
    expect(notTypedText(refused('failed', 'The browser did not answer'))).toBe('Not typed: the browser did not answer.')
    expect(notTypedText(refused('tab-closed', 'The tab closed.'))).toBe('Not typed: the tab closed.')
    expect(notTypedText(refused('too-large', '  That is\n too much   at once: '))).toBe('Not typed: that is too much at once.')
    // A first word that isn't a plain capitalised one stays as it is.
    expect(notTypedText(refused('failed', 'CDP session closed'))).toBe('Not typed: CDP session closed.')
  })

  it('shortens long words at a word, and says only "Not typed." without any', () => {
    const long = `Protocol error (Input.insertText): ${'the target page went away while the input was on its way '.repeat(3)}`
    const line = notTypedText(refused('failed', long))
    expect(line.startsWith('Not typed: protocol error (Input.insertText): the target')).toBe(true)
    expect(line.endsWith('…')).toBe(true)
    expect(line.length).toBeLessThanOrEqual('Not typed: '.length + 81)
    expect(line).not.toMatch(/ …$/)
    expect(notTypedText(refused('failed'))).toBe('Not typed.')
    expect(notTypedText(refused('failed', '   '))).toBe('Not typed.')
  })

  it('never shows the typed text, even when the computer’s words hold it', () => {
    expect(notTypedText(refused('failed', 'Could not insert "Hunter2-dummy" here'), 'hunter2-dummy')).toBe('Not typed.')
    // A letter or two typed is no reason to hide the computer's words: they can't show what was typed.
    expect(notTypedText(refused('failed', 'The browser did not answer'), 'e')).toBe('Not typed: the browser did not answer.')
  })

  it('shows the computer’s words in the line over the page, never what was typed', async () => {
    const { control, refuse } = fakeControl()
    refuse({ seq: 1, status: 'refused', reason: 'tab-closed', text: 'The tab you took has closed' })
    const view = render(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 1 }} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    ime(view.container.querySelector('textarea')!).text('hello there')
    await act(async () => { await Promise.resolve() })
    expect((await screen.findByRole('status')).textContent).toBe('Not typed: the tab you took has closed.')
    expect(document.body.textContent).not.toContain('hello there')
    cleanup()

    const echo = fakeControl()
    echo.refuse({ seq: 1, status: 'refused', reason: 'failed', text: 'Could not type "hunter2-dummy"' })
    const again = render(<BrowserKeyboard control={echo.control} usable focus={{ kind: 'password', generation: 3 }} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Type password' }))
    ime(again.container.querySelector('input[type="password"]')!).text('hunter2-dummy')
    await act(async () => { await Promise.resolve() })
    expect((await screen.findByRole('status')).textContent).toBe('Not typed.')
    expect(document.body.textContent).not.toContain('hunter2-dummy')
  })
})

describe('the idle give-back and an ask', () => {
  it('waits for an ask on the page shown, and not for one that names another page', async () => {
    const { renderHook } = await import('@testing-library/react')
    const { useBrowserControl } = await import('../../src/ui/browser/BrowserControlBar')
    const { IDLE_GIVE_BACK_MS } = await import('../../src/connection/browserControl')
    for (const [askTab, keeps] of [['tab_1', true], ['tab_2', false]] as const) {
      const holds: string[] = []
      const panels = {
        browserControl: async () => true,
        browserFocusChecks: async () => true,
        holdBrowser: async (_t: string, _v: string, r: { op: string }) => { holds.push(r.op); return r.op === 'take' ? { hold: { id: 'h', lastSeq: 0 } } : {} },
        sendBrowser: async () => ({ acks: [], lastSeq: 0 }),
      } as never
      const live = { live: true, state: { open: true, control: 'owner' as const, tabs: [], loading: false, windowed: false, tabId: 'tab_1', asks: 'Check the form', ask: { tabId: askTab, requestId: 'r' } } }
      const hook = renderHook(() => useBrowserControl(panels, 't', 'v', live, true, true))
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      vi.useFakeTimers()
      await act(async () => { await hook.result.current.control!.take() })
      await act(async () => { vi.advanceTimersByTime(IDLE_GIVE_BACK_MS + 100) })
      vi.useRealTimers()
      expect(hook.result.current.state.phase).toBe(keeps ? 'held' : 'view')
      expect(holds.includes('release')).toBe(!keeps)
      hook.unmount()
    }
  })
})
