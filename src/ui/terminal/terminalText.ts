// Turns a terminal's raw output into plain lines for the phone's simple terminal view. It follows the
// carriage returns, backspaces and line erases a shell prompt uses, drops colors and other escape sequences, and
// keeps the last MAX_LINES lines. Full-screen programs are not drawn; their text shows as it comes.

export const MAX_LINES = 2_000

// eslint-disable-next-line no-control-regex
const CSI = /^\x1b\[([0-?]*)([ -/]*)([@-~])/
// eslint-disable-next-line no-control-regex
const OSC = /^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/

export class TerminalText {
  private lines: string[] = ['']
  private col = 0
  /** An escape sequence cut off at the end of the last chunk. */
  private pending = ''

  reset(): void {
    this.lines = ['']
    this.col = 0
    this.pending = ''
  }

  write(chunk: string): void {
    const text = this.pending + chunk
    this.pending = ''
    let index = 0
    while (index < text.length) {
      const char = text[index]
      if (char === '\x1b') {
        const rest = text.slice(index)
        const sequence = CSI.exec(rest) ?? OSC.exec(rest)
        if (sequence) {
          if (sequence[0][1] === '[') this.control(sequence[1] ?? '', sequence[3] ?? '')
          index += sequence[0].length
          continue
        }
        // Possibly the start of a sequence the next chunk finishes.
        if (rest.length < 64 && (rest.length === 1 || rest[1] === '[' || rest[1] === ']')) {
          this.pending = rest
          break
        }
        // Another two-character escape (a charset choice, a keypad mode): dropped.
        index += 2
        continue
      }
      index += 1
      if (char === '\n') this.newLine()
      else if (char === '\r') this.col = 0
      else if (char === '\b') this.col = Math.max(0, this.col - 1)
      else if (char === '\t') this.put(' '.repeat(8 - (this.col % 8)))
      else if (char >= ' ' && char !== '\x7f') this.put(char)
    }
  }

  toString(): string {
    return this.lines.join('\n')
  }

  private get line(): string {
    return this.lines[this.lines.length - 1]
  }

  private set line(value: string) {
    this.lines[this.lines.length - 1] = value
  }

  private put(text: string): void {
    const line = this.line.padEnd(this.col, ' ')
    this.line = line.slice(0, this.col) + text + line.slice(this.col + text.length)
    this.col += text.length
  }

  private newLine(): void {
    this.lines.push('')
    this.col = 0
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES)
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
        if (params === '2' || params === '3') this.reset()
        break
      case 'D':
        this.col = Math.max(0, this.col - count)
        break
      case 'C':
        this.col += count
        break
      case 'G':
        this.col = count - 1
        break
      case 'H':
        // Home with no position: the start of the current line, as a cleared screen's prompt expects.
        if (params === '' || params === '1;1') this.col = 0
        break
    }
  }
}
