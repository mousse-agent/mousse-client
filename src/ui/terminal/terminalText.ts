// Turns a terminal's raw output into plain lines for the phone's simple terminal view. It follows the
// carriage returns, backspaces and line erases a shell prompt uses, drops colors and other escape sequences, and
// keeps a bounded tail: at most MAX_LINES lines of at most MAX_LINE_CHARS characters (longer lines wrap), and at
// most MAX_TEXT_CHARS characters in all. Full-screen programs are not drawn; their text shows as it comes.

export const MAX_LINES = 2_000
/** Characters in one line before it wraps; the cursor never goes further right. */
export const MAX_LINE_CHARS = 1_024
/** Characters kept in all; the oldest lines go first. */
export const MAX_TEXT_CHARS = 256 * 1024
/** Characters of a control sequence's parameters that are kept; a longer one is still consumed, its parameters dropped. */
const MAX_PARAMS = 32

type State = 'text' | 'escape' | 'csi' | 'osc' | 'osc-escape' | 'string' | 'string-escape' | 'escape-final'

export class TerminalText {
  private lines: string[] = ['']
  private col = 0
  /** Characters in every line but the last. */
  private stored = 0
  /** Where the parser is: escape sequences may be cut between chunks, and only a bounded part of one is kept. */
  private state: State = 'text'
  private params = ''
  private paramsOverflow = false

  reset(): void {
    this.lines = ['']
    this.col = 0
    this.stored = 0
    this.state = 'text'
    this.params = ''
    this.paramsOverflow = false
  }

  write(chunk: string): void {
    let run = ''
    const flush = () => {
      if (run) this.put(run)
      run = ''
    }
    for (const char of chunk) {
      switch (this.state) {
        case 'text':
          if (char === '\x1b') {
            flush()
            this.state = 'escape'
          } else if (char >= ' ' && char !== '\x7f') run += char
          else {
            flush()
            this.controlChar(char)
          }
          break
        case 'escape':
          if (char === '[') this.begin('csi')
          else if (char === ']') this.begin('osc')
          // Device control, privacy and application strings: consumed through their terminator.
          else if (char === 'P' || char === '^' || char === '_' || char === 'X') this.begin('string')
          // A two-character escape (a charset choice takes one more): dropped.
          else this.state = char === '(' || char === ')' || char === '#' ? 'escape-final' : 'text'
          break
        case 'csi':
          if (char >= '@' && char <= '~') {
            if (!this.paramsOverflow) this.control(this.params.replace(/[ -/]+$/, ''), char)
            this.state = 'text'
          } else if (this.params.length < MAX_PARAMS) this.params += char
          else this.paramsOverflow = true
          break
        case 'osc':
        case 'string':
          if (char === '\x07' && this.state === 'osc') this.state = 'text'
          else if (char === '\x1b') this.state = this.state === 'osc' ? 'osc-escape' : 'string-escape'
          break
        case 'osc-escape':
        case 'string-escape':
          // ESC \ ends the string; any other character after ESC is part of a string still going on.
          this.state = char === '\\' ? 'text' : this.state === 'osc-escape' ? 'osc' : 'string'
          break
        default:
          // The one character after `ESC (`, `ESC )` or `ESC #`.
          this.state = 'text'
      }
    }
    flush()
  }

  toString(): string {
    return this.lines.join('\n')
  }

  private begin(state: State): void {
    this.state = state
    this.params = ''
    this.paramsOverflow = false
  }

  private controlChar(char: string): void {
    if (char === '\n') this.newLine()
    else if (char === '\r') this.col = 0
    else if (char === '\b') this.col = Math.max(0, this.col - 1)
    else if (char === '\t') this.put(' '.repeat(8 - (this.col % 8)))
  }

  private get line(): string {
    return this.lines[this.lines.length - 1]
  }

  private set line(value: string) {
    this.lines[this.lines.length - 1] = value
  }

  private put(text: string): void {
    let rest = text
    while (rest) {
      // A line that is full wraps onto the next, as a terminal of that width would.
      if (this.col >= MAX_LINE_CHARS) this.newLine()
      const room = MAX_LINE_CHARS - this.col
      let piece = rest.slice(0, room)
      // Never split a character made of two UTF-16 units: it wraps whole onto the next line.
      const last = piece.charCodeAt(piece.length - 1)
      if (piece.length < rest.length && last >= 0xd800 && last <= 0xdbff) piece = piece.slice(0, -1)
      if (!piece) {
        this.newLine()
        continue
      }
      rest = rest.slice(piece.length)
      const line = this.line.padEnd(this.col, ' ')
      this.line = line.slice(0, this.col) + piece + line.slice(this.col + piece.length)
      this.col += piece.length
    }
    this.trim()
  }

  private newLine(): void {
    this.stored += this.line.length + 1
    this.lines.push('')
    this.col = 0
    this.trim()
  }

  /** Drops the oldest lines past the line and character bounds. */
  private trim(): void {
    let drop = 0
    while (this.lines.length - drop > 1 && (this.lines.length - drop > MAX_LINES || this.stored + this.line.length > MAX_TEXT_CHARS)) {
      this.stored -= this.lines[drop].length + 1
      drop += 1
    }
    if (drop) this.lines.splice(0, drop)
  }

  private moveTo(col: number): void {
    this.col = Math.min(MAX_LINE_CHARS - 1, Math.max(0, col))
  }

  /** The few controls a prompt uses: erase in line and display, cursor left and right, column. */
  private control(params: string, final: string): void {
    const n = Number.parseInt(params, 10)
    const count = Number.isFinite(n) && n > 0 ? n : 1
    switch (final) {
      case 'K':
        if (params === '' || params === '0') this.line = this.line.slice(0, this.col)
        else if (params === '2') this.line = ''
        break
      case 'J':
        if (params === '2' || params === '3') {
          this.lines = ['']
          this.col = 0
          this.stored = 0
        }
        break
      case 'D':
        this.moveTo(this.col - count)
        break
      case 'C':
        this.moveTo(this.col + count)
        break
      case 'G':
        this.moveTo(count - 1)
        break
      case 'H':
        // Home with no position: the start of the current line, as a cleared screen's prompt expects.
        if (params === '' || params === '1;1') this.col = 0
        break
    }
  }
}
