// The phone's terminal: the desktop's xterm (mousse/src/renderer/lib/terminalView.ts), typed into with the phone's
// keyboard and worked with fingers. Loaded when a terminal is first shown (TerminalScreen.tsx), not with the app.
import { Terminal, type IBuffer, type IMarker } from '@xterm/xterm'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'
import type { TerminalSize } from '../../connection/terminals'
import { PageKeyboard, SENTINEL } from '../browser/pageKeyboard'
import { keyBytes, typedBytes, type Modifier } from './keys'
import { terminalTheme } from './theme'
import { followTouches } from './touch'

export interface PhoneTerminalOptions {
  fontSize: number
  /** What was typed, or the terminal's own answer to a program, for the shell. */
  send(data: string, typed: boolean): void
  /** The terminal now has room for this many characters. */
  resized(cols: number, rows: number): void
  /** The title a program gave the terminal. */
  title(text: string): void
  /** Text is selected between `top` and `bottom` (pixels from the terminal's top), or a finger rested on an empty place. */
  selected(spot: SelectionSpot | undefined): void
  /** The modifier held for the next key was used. */
  modifierUsed(): void
  /** A command was run: its text as the terminal showed it. */
  ran(command: string): void
  /** Pasting this would run its lines at once: `paste` does it. */
  asksToPaste(text: string, paste: () => void): void
  /** Output came and stopped again: another program may run now. */
  settled(): void
  /** The lines on screen, for a screen reader. */
  shows(text: string): void
  openLink(url: string): void
  /** Swiped sideways: `dx` pixels so far, then where it ended (`TouchTarget.slid`). */
  slide(dx: number): void
  slid(step: -1 | 0 | 1): void
  /** Two fingers chose another text size. */
  fontSizeChosen(size: number): void
}

export interface SelectionSpot {
  text: string
  top: number
  bottom: number
}

export const MIN_FONT_SIZE = 8
export const MAX_FONT_SIZE = 22
/** As on the desktop. */
const SCROLLBACK_LINES = 10_000
/** The keyboard slides in steps: the shell is told the size it ends at. */
const RESIZE_MS = 100
/** Output that stopped for this long has settled. */
const SETTLED_MS = 700
const ECHO_MS = 400
const SHOWS_MS = 500
/** How long a command may take to leave its line after Enter before it is no longer looked for. */
const RAN_MS = 3_000
/** Selecting this close to an edge scrolls. */
const EDGE_PX = 28
const EDGE_SCROLL_MS = 70

const FONT = '"Geist Mono", ui-monospace, monospace'
const WORD_END = /[\s"'`(){}[\]<>|,;]/
/** What may not be pasted: keys that act at once, as Ctrl O runs a line, and the escape that ends a paste early. */
const CONTROLS = /[^\P{Cc}\t\n]/gu
/** How a shell's prompt ends: with `>` only on Windows, after a folder, and in PowerShell. */
const PROMPT_END = /(?:[$#%❯]|(?:^PS |\\)[^>]*>)\s*$/
/** How a question ends. `read -e` asks one the way a shell shows its prompt. */
const QUESTION_END = /[:?]\s*$/
const BRACKETED_PASTE = 2004
const URL_START = /https?:\/\/[^\s"'<>]+/g

interface Cell { col: number; row: number }

export class PhoneTerminal {
  private readonly terminal: Terminal
  private readonly keyboard: PageKeyboard
  private readonly cleanups: Array<() => void> = []
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private modifier?: Modifier
  /** Above 0 while output is drawn that is old, or another terminal's. */
  private replaying = 0
  /** This is the screen of the terminal in use, as of what is drawn so far: only that one answers programs. */
  private answers = true
  /** What xterm sends next is the person's own key or text, not its answer to a program. */
  private byHand = false
  private fontSize: number
  /** What fits here at that text size. */
  private room: TerminalSize
  /** The terminal's size while another screen is in use: its programs draw for that one, so it shows whole, in smaller text. */
  private other?: TerminalSize
  private pinchFrom = 0
  /** Pixels dragged that did not make a whole line yet. */
  private dragged = 0
  private anchor?: { start: Cell; end: Cell }
  private finger?: { x: number; y: number }
  /** What the soft keyboard did in one edit, sent once it is known whole. */
  private edit: string[] = []
  /** Where the command being typed starts (null: not known, or it is no command), and the one Enter just ran. */
  private line?: { marker: IMarker; col: number } | null
  private entered?: { marker: IMarker; col: number; at: number }
  /** The shell says when it takes a paste as one text, which it does only at its prompt. */
  private marksPrompt = false

  constructor(private readonly host: HTMLElement, private readonly options: PhoneTerminalOptions) {
    this.fontSize = options.fontSize
    const terminal = new Terminal({
      allowProposedApi: true,
      allowTransparency: true,
      cursorBlink: true,
      fontFamily: FONT,
      fontSize: options.fontSize,
      lineHeight: 1.18,
      minimumContrastRatio: 4.5,
      scrollback: SCROLLBACK_LINES,
      theme: terminalTheme(),
    })
    this.terminal = terminal
    this.room = { cols: terminal.cols, rows: terminal.rows }
    // Emoji and other wide characters take the two cells programs expect.
    terminal.loadAddon(new Unicode11Addon())
    terminal.unicode.activeVersion = '11'
    terminal.open(host)
    // Draws lines and boxes to fill their cells; without a graphics context xterm draws with page elements.
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => { webgl.dispose(); terminal.options.letterSpacing = 0; this.fit() })
      terminal.loadAddon(webgl)
      // It rounds a character's width down to a whole pixel of the screen: give the pixel back.
      terminal.options.letterSpacing = 1
    } catch { /* drawn with page elements */ }

    // Old output holds what programs asked the terminal then. Shown again, it answers nothing: an answer now would be
    // typed into the shell. What the person types meanwhile goes on.
    terminal.onKey(() => { this.byHand = true })
    terminal.onData((data) => {
      if (this.byHand || (!this.replaying && this.answers)) options.send(data, this.byHand)
      this.byHand = false
    })
    terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (modes) => {
      if (modes.includes(BRACKETED_PASTE)) this.marksPrompt = true
      return false
    })
    terminal.onTitleChange((title) => options.title(title))
    terminal.onSelectionChange(() => { if (!terminal.hasSelection() && !this.anchor) options.selected(undefined) })
    terminal.onScroll(() => { this.placeSelection(); this.tellShown() })
    terminal.onWriteParsed(() => {
      this.lookForCommand()
      if (performance.now() - this.typedAt > ECHO_MS) this.later('settled', SETTLED_MS, () => options.settled())
      this.tellShown()
    })

    this.keyboard = this.listenToKeyboard(terminal.textarea!)
    this.cleanups.push(followTouches(host, {
      tap: (x, y) => this.tap(x, y),
      scroll: (dy, x, y) => this.scroll(dy, x, y),
      flings: () => this.scrollsBack(),
      hold: (x, y) => this.hold(x, y),
      selectTo: (x, y) => this.selectTo(x, y),
      selected: () => this.endSelecting(),
      slide: (dx) => options.slide(dx),
      slid: (step) => options.slid(step),
      pinch: (scale) => this.pinch(scale),
      pinched: () => { this.pinchFrom = 0; options.fontSizeChosen(this.fontSize) },
    }))
    const noMenu = (event: Event) => { event.preventDefault(); event.stopPropagation() }
    host.addEventListener('contextmenu', noMenu, true)
    this.cleanups.push(() => host.removeEventListener('contextmenu', noMenu, true))

    const themes = new MutationObserver(() => { terminal.options.theme = terminalTheme() })
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    this.cleanups.push(() => themes.disconnect())
    if (typeof ResizeObserver !== 'undefined') {
      const sizes = new ResizeObserver(() => this.fit())
      sizes.observe(host)
      this.cleanups.push(() => sizes.disconnect())
    }
    this.fit()
  }

  /** What fits here, whichever screen is in use. */
  get size(): TerminalSize {
    return this.room
  }

  /**
   * Shows output; `reset` clears what was shown first, and `past` says it was printed before now. It is drawn at the
   * `size` it was printed for, which stays until `used` says what it has from there on.
   */
  output(text: string, reset: boolean, past: boolean, size?: TerminalSize): void {
    if (size) this.terminal.write('', () => this.terminal.resize(size.cols, size.rows))
    // xterm draws later, in order: only this text is old, not what came just before it.
    if (past) this.terminal.write('', () => { this.replaying += 1 })
    this.terminal.write(reset ? `\x1bc${text}` : text, () => { if (past) this.replaying -= 1 })
  }

  /**
   * Whether this screen is the one in use from the output so far on; nothing when none is. `size`: what programs draw
   * for from there on, if it is known.
   */
  used(here?: boolean, size?: TerminalSize): void {
    this.terminal.write('', () => {
      const was = this.other
      this.answers = here !== false
      this.other = this.answers ? undefined : size ?? was
      if (this.other) return this.showAll(this.other)
      // One that has its size keeps it: measured again after each answer, it could go back and forth by a column.
      if (was || this.terminal.cols !== this.room.cols || this.terminal.rows !== this.room.rows) this.fit()
    })
  }

  /** Clears the screen for another terminal's. */
  clear(): void {
    // What is still to be drawn asked the terminal before.
    this.replaying += 1
    this.terminal.write('', () => { this.replaying -= 1; this.marksPrompt = false; this.other = undefined; this.fit() })
    this.forgetTyped()
    this.forgetLine()
    this.terminal.reset()
    this.terminal.clearSelection()
  }

  /** Holds `modifier` for the next key. */
  holdModifier(modifier: Modifier | undefined): void {
    if (modifier) this.forgetTyped()
    this.modifier = modifier
  }

  /** A key of the key row or the keys panel. */
  key(name: string): void {
    this.forgetTyped()
    this.input(keyBytes(name, { modifier: this.takeModifier(), application: this.terminal.modes.applicationCursorKeysMode }))
  }

  /** A character of the keys panel, or a key of the strip a held modifier shows. */
  type(text: string): void {
    this.forgetTyped()
    this.input(typedBytes(text, this.takeModifier()))
  }

  /**
   * Puts text on the terminal's line. Most shells and editors take several lines as one paste and run nothing; for any
   * other program a line break is Enter, so there the last one is left out, and more lines are pasted only when `sure`.
   * It takes the place of the last `over` letters.
   */
  paste(text: string, sure = false, over = 0): void {
    this.forgetTyped()
    const lines = text.replace(/\r\n?/g, '\n').replace(CONTROLS, '')
    let data = lines.replaceAll('\n', '\r')
    if (this.terminal.modes.bracketedPasteMode) data = `\x1b[200~${data}\x1b[201~`
    else {
      data = data.replace(/\r+$/, '')
      if (!sure && data.includes('\r')) return this.options.asksToPaste(lines, () => this.paste(text, true, over))
    }
    this.startLine()
    this.emit('\x7f'.repeat(over) + data)
  }

  /**
   * What was typed so far is no longer the keyboard's to correct: a correction deletes letters from the end of the
   * line, where something else is now, or another terminal's line.
   */
  forgetTyped(): void {
    if (this.terminal.textarea!.value === SENTINEL) return
    // A keyboard may go on with a word it is composing. One that comes to a text box anew does not.
    if (this.keyboard.composing && this.focused) this.focus()
    else this.keyboard.reset()
  }

  /** Opens the keyboard; a terminal whose keyboard was put away is focused anew, which is what brings it back. */
  focus(): void {
    if (this.focused) this.terminal.blur()
    this.terminal.focus()
  }

  blur(): void {
    this.terminal.blur()
  }

  get focused(): boolean {
    return document.activeElement === this.terminal.textarea
  }

  clearSelection(): void {
    this.anchor = undefined
    this.terminal.clearSelection()
    this.options.selected(undefined)
  }

  dispose(): void {
    for (const cleanup of this.cleanups) cleanup()
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.keyboard.detach()
    this.terminal.dispose()
  }

  // ---- Size ----

  /** How far the terminal must move up for its cursor's line to show above something `height` pixels tall at its foot. */
  hiddenBy(height: number): number {
    const cell = this.cell()
    if (!cell) return 0
    const bottom = (this.terminal.buffer.active.cursorY + 1) * cell.height
    return Math.max(0, Math.ceil(bottom - (this.host.clientHeight - height)))
  }

  private get screen(): HTMLElement | null {
    return this.host.querySelector<HTMLElement>('.xterm-screen')
  }

  /** One character's size, as drawn; undefined before anything is. */
  private cell(): { width: number; height: number } | undefined {
    const style = this.screen?.style
    const width = parseFloat(style?.width ?? '') / this.terminal.cols
    const height = parseFloat(style?.height ?? '') / this.terminal.rows
    return width > 0 && height > 0 ? { width, height } : undefined
  }

  /** What fits here at the text size it has now. */
  private fits(): TerminalSize | undefined {
    const cell = this.cell()
    const cols = cell ? Math.floor(this.host.clientWidth / cell.width) : 0
    const rows = cell ? Math.floor(this.host.clientHeight / cell.height) : 0
    return cols >= 2 && rows >= 2 ? { cols, rows } : undefined
  }

  private fit(): void {
    const { terminal, room, other } = this
    terminal.options.fontSize = this.fontSize
    const fits = this.fits()
    if (!fits) return
    this.room = fits
    if (other) this.showAll(other)
    else {
      if (fits.cols !== terminal.cols || fits.rows !== terminal.rows) terminal.resize(fits.cols, fits.rows)
      this.placeSelection()
    }
    if (fits.cols === room.cols && fits.rows === room.rows) return
    this.later('resized', RESIZE_MS, () => this.options.resized(this.room.cols, this.room.rows))
  }

  /** Shows all of another screen's size, in smaller text where it must. */
  private showAll({ cols, rows }: TerminalSize): void {
    const { terminal, room } = this
    if (cols !== terminal.cols || rows !== terminal.rows) terminal.resize(cols, rows)
    let font = Math.max(1, Math.floor(this.fontSize * Math.min(1, room.cols / cols, room.rows / rows) * 2) / 2)
    let fits: TerminalSize | undefined
    // A character's size is rounded, so the first guess may be too large.
    do {
      terminal.options.fontSize = font
      fits = this.fits()
      font -= 0.5
    } while (font >= 1 && fits && (fits.cols < cols || fits.rows < rows))
    this.placeSelection()
  }

  private pinch(scale: number): void {
    this.pinchFrom ||= this.fontSize
    const size = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(this.pinchFrom * scale * 2) / 2))
    if (size === this.fontSize) return
    this.fontSize = size
    this.fit()
  }

  // ---- Typing ----

  /** When plain text was last typed: its own echo is no sign of another program. */
  private typedAt = 0

  private takeModifier(): Modifier | undefined {
    const { modifier } = this
    if (!modifier) return undefined
    this.modifier = undefined
    this.options.modifierUsed()
    return modifier
  }

  /** Sends what the person typed, and notes the command it is part of. */
  private input(data: string): void {
    if (!data) return
    if (data === '\r') this.enter()
    else if (data === '\x03' || data === '\x04') this.forgetLine()
    else this.startLine()
    this.typedAt = data >= ' ' && data !== '\x7f' ? performance.now() : 0
    this.emit(data)
  }

  /** The terminal goes to its end and drops a selection, as xterm does for its own keys. */
  private emit(data: string): void {
    this.byHand = true
    this.terminal.input(data, true)
  }

  /**
   * The phone's keyboard types into xterm's own text box, so the cursor shows where it is, but xterm does not read it:
   * it takes a composed word only once it is finished, where a terminal wants each letter. `PageKeyboard` sends every
   * edit as it is made. Keys a real keyboard adds (arrows, Ctrl and Alt) stay xterm's.
   */
  private listenToKeyboard(field: HTMLTextAreaElement): PageKeyboard {
    field.setAttribute('autocomplete', 'off')
    field.setAttribute('autocorrect', 'off')
    field.setAttribute('aria-label', 'Type into the terminal')
    const keyboard = new PageKeyboard({
      send: (input) => {
        if (input.kind === 'keys') { if (input.type === 'down') this.edited(input.key === 'Enter' ? '\r' : keyBytes(String(input.key).toLowerCase())) }
        else if (input.kind === 'paste') this.paste(String(input.text ?? ''))
        else this.edited(String(input.text ?? ''))
        return { done: Promise.resolve({ seq: 0, status: 'applied' as const }) }
      },
      note: () => undefined,
    })
    const forXterm = (event: Event) => {
      if (!(event instanceof KeyboardEvent)) return false
      if (event.isComposing || event.keyCode === 229 || event.key === 'Unidentified') return false
      return event.ctrlKey || event.altKey || event.metaKey || (event.key.length > 1 && event.key !== 'Enter' && event.key !== 'Backspace')
    }
    const on = (type: string, listener: (event: Event) => void) => {
      const first = (event: Event) => {
        if (event.target !== field) return
        if (forXterm(event)) {
          // They may move the cursor, and xterm empties its text box on some.
          queueMicrotask(() => this.forgetTyped())
          return
        }
        event.stopPropagation()
        listener(event)
      }
      this.host.addEventListener(type, first, true)
      return () => this.host.removeEventListener(type, first, true)
    }
    this.cleanups.push(on('keypress', () => undefined), on('keyup', () => undefined))
    const listeners = new Map<unknown, () => void>()
    keyboard.attach({
      addEventListener: (type: string, listener: (event: Event) => void) => listeners.set(listener, on(type, listener)),
      removeEventListener: (_type: string, listener: unknown) => listeners.get(listener)?.(),
      setSelectionRange: (start: number, end: number) => field.setSelectionRange(start, end),
      get value() { return field.value },
      set value(value: string) { field.value = value },
    } as unknown as HTMLTextAreaElement)
    // xterm empties the text box when it loses the focus.
    const afresh = () => keyboard.reset()
    field.addEventListener('focus', afresh)
    return keyboard
  }

  /** One edit of the keyboard may come as several parts. Several lines at once are the keyboard's own paste. */
  private edited(part: string): void {
    this.edit.push(part)
    if (this.edit.length > 1) return
    queueMicrotask(() => {
      const parts = this.edit.splice(0)
      const end = parts.indexOf('\r')
      if (end >= 0 && end < parts.length - 1) {
        const over = parts.filter((part) => part === '\x7f').length
        return this.paste(parts.slice(over).map((part) => (part === '\r' ? '\n' : part)).join(''), false, over)
      }
      const held = this.modifier
      for (const part of parts) {
        const key = part === '\r' || part === '\x7f' || part.startsWith('\x1b')
        const modifier = this.takeModifier()
        this.input(key ? part : typedBytes(part, modifier))
      }
      // The next command is a text of its own to the keyboard, and a key with Ctrl left no letter to correct.
      if (held || end >= 0) this.later('afresh', 0, () => this.forgetTyped())
    })
  }

  // ---- The commands run ----

  /** The first key of a command: it starts where the cursor is, after the prompt. */
  private startLine(): void {
    const buffer = this.terminal.buffer.active
    if (this.line !== undefined || buffer.type !== 'normal') return
    // Without a prompt it is typed ahead, or answers what `read` asks. Most shells mark their prompt; another's is
    // known by how it ends.
    const before = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(false, 0, buffer.cursorX) ?? ''
    const prompt = !this.entered && before && !QUESTION_END.test(before) && (this.marksPrompt ? this.terminal.modes.bracketedPasteMode : PROMPT_END.test(before))
    const marker = prompt ? this.terminal.registerMarker(0) : undefined
    this.line = marker ? { marker, col: buffer.cursorX } : null
  }

  private enter(): void {
    const { line } = this
    this.line = undefined
    this.entered = line ? { ...line, at: performance.now() } : undefined
  }

  private forgetLine(): void {
    this.line = undefined
    this.entered = undefined
  }

  /** Once the cursor left the line Enter was pressed on, what that line shows after the prompt is the command. */
  private lookForCommand(): void {
    const { entered } = this
    if (!entered) return
    // The command stays there also when what it runs fills the screen at once, as an editor does.
    const buffer = this.terminal.buffer.normal
    const row = entered.marker.line
    if (row < 0 || performance.now() - entered.at > RAN_MS) { this.entered = undefined; return }
    const { text, end } = wrappedText(buffer, row, entered.col)
    if (buffer.baseY + buffer.cursorY <= end) return
    this.entered = undefined
    entered.marker.dispose()
    // Words at the far right are the prompt's own (a clock, a branch).
    const command = end === row && text.length + entered.col >= this.terminal.cols - 2 ? text.replace(/\s{3,}\S.*$/, '') : text
    if (command.trim()) this.options.ran(command)
  }

  // ---- Fingers ----

  /** Whether dragging scrolls back through old output, rather than going to a full-screen program. */
  private scrollsBack(): boolean {
    return this.terminal.buffer.active.type === 'normal' && !this.mouseWanted
  }

  private get mouseWanted(): boolean {
    return this.terminal.modes.mouseTrackingMode !== 'none'
  }

  private scroll(dy: number, x: number, y: number): void {
    const cell = this.cell()
    if (!cell) return
    this.dragged += dy
    const lines = Math.trunc(this.dragged / cell.height)
    if (!lines) return
    this.dragged -= lines * cell.height
    if (this.scrollsBack()) return this.terminal.scrollLines(-lines)
    // A full-screen program gets what a mouse wheel sends: its own wheel, or arrow keys.
    for (let i = 0; i < Math.abs(lines); i += 1) {
      this.screen?.dispatchEvent(new WheelEvent('wheel', { deltaY: lines > 0 ? -1 : 1, deltaMode: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }))
    }
  }

  private cellAt(x: number, y: number): Cell | undefined {
    const cell = this.cell()
    const box = this.screen?.getBoundingClientRect()
    if (!cell || !box) return undefined
    const clamp = (value: number, max: number) => Math.min(max, Math.max(0, Math.floor(value)))
    return {
      col: clamp((x - box.left) / cell.width, this.terminal.cols - 1),
      row: this.terminal.buffer.active.viewportY + clamp((y - box.top) / cell.height, this.terminal.rows - 1),
    }
  }

  private tap(x: number, y: number): void {
    if (this.terminal.hasSelection() || this.anchor) return this.clearSelection()
    this.options.selected(undefined)
    const at = this.cellAt(x, y)
    const link = at && this.linkAt(at)
    if (link) return this.options.openLink(link)
    if (this.mouseWanted) {
      const press = { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }
      this.screen?.dispatchEvent(new MouseEvent('mousedown', { ...press, buttons: 1 }))
      this.screen?.dispatchEvent(new MouseEvent('mouseup', press))
    }
    this.focus()
  }

  private hold(x: number, y: number): void {
    const at = this.cellAt(x, y)
    if (!at) return
    try { navigator.vibrate?.(10) } catch { /* no vibration is fine */ }
    const word = this.around(at, WORD_END)
    if (!word) {
      this.terminal.clearSelection()
      const box = this.host.getBoundingClientRect()
      this.options.selected({ text: '', top: y - box.top, bottom: y - box.top })
      return
    }
    this.anchor = word
    this.select(word.start, word.end)
  }

  private selectTo(x: number, y: number): void {
    if (!this.anchor) return
    this.finger = { x, y }
    this.extend()
    const box = this.host.getBoundingClientRect()
    const edge = y < box.top + EDGE_PX ? -1 : y > box.bottom - EDGE_PX ? 1 : 0
    if (!edge) return this.cancel('edge')
    const scroll = () => {
      this.terminal.scrollLines(edge)
      this.extend()
      this.later('edge', EDGE_SCROLL_MS, scroll)
    }
    if (!this.timers.has('edge')) this.later('edge', EDGE_SCROLL_MS, scroll)
  }

  private extend(): void {
    const at = this.finger && this.cellAt(this.finger.x, this.finger.y)
    if (!at || !this.anchor) return
    const { start, end } = this.anchor
    const before = at.row < start.row || (at.row === start.row && at.col < start.col)
    const after = at.row > end.row || (at.row === end.row && at.col > end.col)
    this.select(before ? at : start, after ? at : end)
  }

  private select(start: Cell, end: Cell): void {
    this.terminal.select(start.col, start.row, (end.row - start.row) * this.terminal.cols + end.col - start.col + 1)
  }

  private endSelecting(): void {
    this.cancel('edge')
    this.finger = undefined
    this.anchor = undefined
    this.placeSelection()
  }

  /** Says where the selection is on screen now. */
  private placeSelection(): void {
    const range = this.terminal.getSelectionPosition()
    const cell = this.cell()
    if (!range || !cell || this.anchor) return
    const top = this.terminal.buffer.active.viewportY
    this.options.selected({
      text: this.terminal.getSelection().replace(/[ \t]+$/gm, ''),
      top: (range.start.y - top) * cell.height,
      bottom: (range.end.y - top + 1) * cell.height,
    })
  }

  /** The run of characters around `at` up to `stop`, through lines the terminal wrapped; undefined on a `stop`. */
  private around(at: Cell, stop: RegExp): { start: Cell; end: Cell; text: string } | undefined {
    const buffer = this.terminal.buffer.active
    const { cols } = this.terminal
    // The second cell of a wide character holds nothing of its own.
    const read = ({ col, row }: Cell) => {
      const cell = buffer.getLine(row)?.getCell(col)
      return !cell ? undefined : cell.getWidth() === 0 ? '' : cell.getChars() || ' '
    }
    const step = ({ col, row }: Cell, by: 1 | -1): Cell | undefined => {
      if (col + by >= 0 && col + by < cols) return { col: col + by, row }
      const wrapped = buffer.getLine(by < 0 ? row : row + 1)?.isWrapped
      return wrapped ? { col: by < 0 ? cols - 1 : 0, row: row + by } : undefined
    }
    const inside = (cell: Cell | undefined) => {
      const char = cell && read(cell)
      return char !== undefined && !stop.test(char)
    }
    if (!inside(at)) return undefined
    let start = at
    let end = at
    let text = read(at)!
    for (let next = step(start, -1); inside(next); next = step(start, -1)) { start = next!; text = read(start)! + text }
    for (let next = step(end, 1); inside(next); next = step(end, 1)) { end = next!; text += read(end)! }
    return { start, end, text }
  }

  private linkAt(at: Cell): string | undefined {
    const text = this.around(at, /[\s"'<>]/)?.text
    if (!text) return undefined
    return text.match(URL_START)?.[0]?.replace(/[)\].,:;!?]+$/, '')
  }

  // ---- What it shows ----

  private tellShown(): void {
    if (!this.timers.has('shows')) this.later('shows', SHOWS_MS, () => this.options.shows(this.visibleText()))
  }

  private visibleText(): string {
    const buffer = this.terminal.buffer.active
    const lines: string[] = []
    for (let row = 0; row < this.terminal.rows; row += 1) {
      const line = buffer.getLine(buffer.viewportY + row)
      if (line) lines.push(line.translateToString(true))
    }
    return lines.join('\n').trimEnd()
  }

  private later(name: string, ms: number, run: () => void): void {
    this.cancel(name)
    this.timers.set(name, setTimeout(() => {
      this.timers.delete(name)
      run()
    }, ms))
  }

  private cancel(name: string): void {
    clearTimeout(this.timers.get(name))
    this.timers.delete(name)
  }
}

/** The text of a line from `col` on, with the lines the terminal wrapped it into, and the last of those. */
function wrappedText(buffer: IBuffer, row: number, col: number): { text: string; end: number } {
  let end = row
  while (buffer.getLine(end + 1)?.isWrapped) end += 1
  let text = ''
  for (let at = row; at <= end; at += 1) text += buffer.getLine(at)?.translateToString(at === end, at === row ? col : 0) ?? ''
  return { text, end }
}
