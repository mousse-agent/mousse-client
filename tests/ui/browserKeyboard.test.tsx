import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { NOT_CONFIRMED_TYPING, PageKeyboard, SENTINEL, notTypedText } from '../../src/ui/browser/pageKeyboard'
import { NOT_CONFIRMED_TEXT, NOT_SENT_TEXT } from '../../src/connection/browserInput'
import { BrowserKeyboard, currentFocus, focusToSend, SECURE_NOTE, typingMode, WAITING_MS, WAITING_TEXT } from '../../src/ui/browser/BrowserKeyboard'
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

const compose = (field: Element, words: string[]) => {
  fireEvent(field, new CompositionEvent('compositionstart', { data: '' }))
  for (const word of words) {
    fireEvent(field, new InputEvent('beforeinput', { inputType: 'insertCompositionText', data: word, isComposing: true, cancelable: true }))
    fireEvent(field, new CompositionEvent('compositionupdate', { data: word }))
  }
}
const commit = (field: Element, word: string) => fireEvent(field, new CompositionEvent('compositionend', { data: word }))
const before = (field: Element, inputType: string, data?: string) => fireEvent(field, new InputEvent('beforeinput', { inputType, ...(data !== undefined ? { data } : {}), cancelable: true }))

describe('typing into the page', () => {
  it('types "hello wörld" as Gboard sends it, then two Backspaces leave "hello wör"', () => {
    const field = document.createElement('textarea')
    document.body.append(field)
    const { sent } = keyboardOn(field)
    compose(field, ['h', 'he', 'hel', 'hell', 'hello'])
    commit(field, 'hello')
    before(field, 'insertText', ' ')
    compose(field, ['w', 'wö', 'wör', 'wörl', 'wörld'])
    commit(field, 'wörld')
    before(field, 'deleteContentBackward')
    before(field, 'deleteContentBackward')
    const page = pageModel()
    for (const input of sent) page.apply(input)
    expect(page.shown).toBe('hello wör')
    // Each commit goes once, as `type`; composition goes as `compose`.
    expect(sent.filter((input) => input.kind === 'type').map((input) => input.text)).toEqual(['hello', ' ', 'wörld'])
    expect(sent.filter((input) => input.kind === 'keys' && input.type === 'down')).toEqual([
      { kind: 'keys', type: 'down', key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 0 },
      { kind: 'keys', type: 'down', key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 0 },
    ])
  })

  it('never touches the field while composing, and goes back to the sentinel after the composition ends', async () => {
    vi.useFakeTimers()
    const field = document.createElement('textarea')
    const { keyboard } = keyboardOn(field)
    expect(field.value).toBe(SENTINEL)
    compose(field, ['ab'])
    field.value = `${SENTINEL}ab`
    fireEvent(field, new InputEvent('input', { inputType: 'insertCompositionText', data: 'ab', isComposing: true }))
    expect(field.value).toBe(`${SENTINEL}ab`)
    commit(field, 'ab')
    expect(field.value).toBe(`${SENTINEL}ab`)
    await vi.advanceTimersByTimeAsync(0)
    expect(field.value).toBe(SENTINEL)
    expect(field.selectionStart).toBe(1)
    keyboard.detach()
  })

  it('sends an autocorrection as Backspaces for what it replaced, then the new text', () => {
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    field.value = `${SENTINEL}wrold`
    field.setSelectionRange(1, 6)
    before(field, 'insertReplacementText', 'world')
    expect(sent.filter((input) => input.kind === 'keys' && input.type === 'down').length).toBe(5)
    expect(sent.at(-1)).toEqual({ kind: 'type', text: 'world' })
  })

  it('sends Enter once when it comes as a key and as a line break', () => {
    const field = document.createElement('textarea')
    const { sent } = keyboardOn(field)
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 13 })
    before(field, 'insertLineBreak')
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
    before(field, 'insertLineBreak')
    const downs = sent.filter((input) => input.kind === 'keys' && input.type === 'down' && input.key === 'Enter')
    expect(downs).toHaveLength(3)
  })

  it('keeps a composition on the generation it began with, and cancels it when focus moves', () => {
    const field = document.createElement('textarea')
    const sent: Array<{ input: BrowserInput; focus?: number }> = []
    let generation = 1
    const keyboard = new PageKeyboard({
      send: (input, focus) => { sent.push({ input, ...(focus !== undefined ? { focus } : {}) }); return { done: Promise.resolve<BrowserAck>({ seq: 1, status: 'applied' }) } },
      generation: () => generation,
      note: () => undefined,
    })
    keyboard.attach(field)
    compose(field, ['ha'])
    expect(sent).toEqual([{ input: { kind: 'compose', text: 'ha', selectionStart: 2, selectionEnd: 2 }, focus: 1 }])
    // The page moves focus to field B mid-composition.
    generation = 2
    keyboard.focusMoved()
    expect(sent.at(-1)).toEqual({ input: { kind: 'compose', text: '', selectionStart: 0, selectionEnd: 0 }, focus: 1 })
    const count = sent.length
    // The keyboard goes on with A's word: none of it goes, and its late end commits nothing into B.
    fireEvent(field, new CompositionEvent('compositionupdate', { data: 'hal' }))
    commit(field, 'hallo')
    expect(sent).toHaveLength(count)
    // A new composition in B goes with B's generation.
    compose(field, ['x'])
    commit(field, 'x')
    expect(sent.slice(count)).toEqual([
      { input: { kind: 'compose', text: 'x', selectionStart: 1, selectionEnd: 1 }, focus: 2 },
      { input: { kind: 'type', text: 'x' }, focus: 2 },
    ])
  })

  it('cancels a composition whose field changed before its next update', () => {
    const field = document.createElement('textarea')
    const sent: Array<{ input: BrowserInput; focus?: number }> = []
    let generation = 1
    const keyboard = new PageKeyboard({
      send: (input, focus) => { sent.push({ input, ...(focus !== undefined ? { focus } : {}) }); return { done: Promise.resolve<BrowserAck>({ seq: 1, status: 'applied' }) } },
      generation: () => generation,
      note: () => undefined,
    })
    keyboard.attach(field)
    compose(field, ['ha'])
    generation = 2
    commit(field, 'hallo')
    expect(sent.map((s) => [s.input.kind, s.input.text, s.focus])).toEqual([['compose', 'ha', 1], ['compose', '', 1]])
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
    expect(screen.getByText(SECURE_NOTE)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Secure keyboard' }))
    fireEvent.click(screen.getByRole('button', { name: 'Secure keyboard' }))
    const password = container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(password)
    before(password, 'insertText', 'x')
    expect(sent).toEqual([{ input: { kind: 'type', text: 'x' } }])
  })

  it('drops the composition and closes the keyboard when the page stops being usable', () => {
    const { control, sent } = fakeControl()
    const { rerender, container } = render(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 1 }} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    const textarea = container.querySelector('textarea')!
    compose(textarea, ['hal'])
    textarea.value = `${SENTINEL}hal`
    // The link dropped: the generation went on, so the page isn't usable until a fresh picture and focus report.
    rerender(<BrowserKeyboard control={control} usable={false} focus={undefined} focusChecks />)
    expect(textarea.value).toBe(SENTINEL)
    expect(document.activeElement).not.toBe(textarea)
    const before = sent.length
    commit(textarea, 'hallo')
    expect(sent.length).toBe(before)
  })

  it('keeps typing after the page blips unusable and back (the fields it listens on stay)', () => {
    const { control, sent } = fakeControl()
    const focus = { kind: 'text' as const, generation: 1 }
    const { rerender, container } = render(<BrowserKeyboard control={control} usable focus={focus} focusChecks />)
    rerender(<BrowserKeyboard control={control} usable={false} focus={focus} focusChecks />)
    rerender(<BrowserKeyboard control={control} usable focus={focus} focusChecks />)
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    before(container.querySelector('textarea')!, 'insertText', 'h')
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
    before(password, 'insertText', 'p')
    compose(password, ['pa'])
    expect(sent).toEqual([])

    // The answer: a password field, newer generation. It stays on the password field and types with that generation.
    rerender(<BrowserKeyboard control={control} usable focus={{ kind: 'password', generation: 2 }} focusChecks />)
    expect(document.activeElement).toBe(password)
    commit(password, '')
    before(password, 'insertText', 'q')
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
    before(password, 'insertText', 'hunter2-dummy')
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
    before(view.container.querySelector('textarea')!, 'insertText', 'a')
    control.heardFocus({ kind: 'password', generation: 5 })
    view.rerender(draw(control))
    // The answer to that input comes now, still naming the text field (generation 4).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    view.rerender(draw(control))
    expect(control.current.focus).toEqual({ kind: 'password', generation: 5 })
    const password = view.container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(password)
    before(password, 'insertText', 'b')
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
    before(password, 'insertText', 'x')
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

  it('cancels a composition when the tab changes, even if the generation matches', () => {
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
    compose(field, ['ha'])
    epoch = 1
    keyboard.focusMoved()
    commit(field, 'hallo')
    expect(sent.map((s) => [s.input.kind, s.input.text, s.focus])).toEqual([['compose', 'ha', 1], ['compose', '', 1]])
  })

  it('keeps the Secure keyboard on a computer without focus checks when focus goes unknown', () => {
    const { control } = fakeControl()
    render(<BrowserKeyboard control={control} usable focus={undefined} focusChecks={false} focusPending />)
    expect(screen.getByRole('button', { name: 'Secure keyboard' })).toBeInTheDocument()
    expect(screen.getByText(SECURE_NOTE)).toBeInTheDocument()
  })

  it('says it is waiting after 2 s of unknown focus, then offers the Secure keyboard; a report clears both', async () => {
    vi.useFakeTimers()
    const { control, sent } = fakeControl()
    const focus = { kind: 'text' as const, generation: 1 }
    const view = render(<BrowserKeyboard control={control} usable focus={focus} focusChecks focusPending />)
    await act(async () => { await vi.advanceTimersByTimeAsync(WAITING_MS - 100) })
    expect(screen.queryByText(WAITING_TEXT)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Secure keyboard' })).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(screen.getByText(WAITING_TEXT)).toBeInTheDocument()
    expect(screen.getByText(SECURE_NOTE)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Secure keyboard' }))
    fireEvent.click(screen.getByRole('button', { name: 'Secure keyboard' }))
    const password = view.container.querySelector('input[type="password"]')!
    expect(document.activeElement).toBe(password)
    before(password, 'insertText', 'x')
    // Through the password field, without a generation.
    expect(sent).toEqual([{ input: { kind: 'type', text: 'x' } }])
    // A report comes: the line and the Secure keyboard go, and typing goes into the reported field again.
    view.rerender(<BrowserKeyboard control={control} usable focus={{ kind: 'text', generation: 2 }} focusChecks />)
    expect(screen.queryByText(WAITING_TEXT)).toBeNull()
    expect(screen.queryByText(SECURE_NOTE)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard' }))
    before(view.container.querySelector('textarea')!, 'insertText', 'y')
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
