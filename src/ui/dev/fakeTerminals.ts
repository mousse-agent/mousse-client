// A computer's terminals for the fake connection: the dev preview and UI tests open, type into and close
// terminals without a desktop. The shell echoes what is typed and answers a few commands.
import type { TerminalAttachment, TerminalEvent, TerminalRow, ThreadTerminals } from '../../connection/terminals'

interface FakeTerminal {
  id: string
  threadId: string
  /** What a computer that says it tells of its program (`TerminalRow`). */
  shows?: Pick<TerminalRow, 'program' | 'busy' | 'detail'>
  scrollback: string
  line: string
  listeners: Set<(event: TerminalEvent) => void>
  size?: { cols: number; rows: number }
}

const PROMPT = '\x1b[32mmousse\x1b[0m:\x1b[34m~/project\x1b[0m$ '

function answer(command: string): string {
  const [name] = command.trim().split(/\s+/)
  if (!name) return ''
  if (name === 'ls') return 'README.md  package.json  src  tests\r\n'
  if (name === 'pwd') return '/home/mousse/project\r\n'
  if (name === 'echo') return `${command.trim().slice(5)}\r\n`
  if (name === 'git') return 'On branch main\r\nnothing to commit, working tree clean\r\n'
  return `${name}: command not found\r\n`
}

export class FakeTerminals implements ThreadTerminals {
  private readonly terminals = new Map<string, FakeTerminal>()
  private next = 1
  /** Every resize the screen sent, for tests. */
  readonly resizes: Array<{ id: string; cols: number; rows: number }> = []
  /** What was typed without a screen (a quick action's command), for tests. */
  readonly typed: Array<{ id: string; text: string }> = []

  constructor(private readonly latencyMs = 0, seed: Array<{ threadId: string; history?: string; shows?: FakeTerminal['shows'] }> = []) {
    for (const entry of seed) this.add(entry.threadId, entry.history, entry.shows)
  }

  private add(threadId: string, history = '', shows?: FakeTerminal['shows']): FakeTerminal {
    const id = `pty-${this.next++}`
    const terminal: FakeTerminal = { id, threadId, scrollback: history + (shows?.busy ? '' : PROMPT), line: '', listeners: new Set(), ...(shows ? { shows } : {}) }
    this.terminals.set(id, terminal)
    return terminal
  }

  private wait(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.latencyMs))
  }

  async supported(_threadId: string): Promise<boolean> {
    return true
  }

  async list(threadId: string): Promise<TerminalRow[]> {
    await this.wait()
    return [...this.terminals.values()].filter((entry) => entry.threadId === threadId).map((entry, index) => ({ id: entry.id, label: `Terminal ${index + 1}`, ...entry.shows }))
  }

  async create(threadId: string): Promise<string> {
    await this.wait()
    return this.add(threadId).id
  }

  async kill(_threadId: string, ptyId: string): Promise<void> {
    await this.wait()
    const terminal = this.terminals.get(ptyId)
    this.terminals.delete(ptyId)
    for (const listener of terminal?.listeners ?? []) listener({ type: 'exited' })
  }

  async type(_threadId: string, ptyId: string, text: string): Promise<void> {
    await this.wait()
    const terminal = this.terminals.get(ptyId)
    if (!terminal) throw new Error('The terminal closed.')
    this.typed.push({ id: ptyId, text })
    this.input(terminal, text)
  }

  /** The shell's answer to what was typed: echoed, and each line run. */
  private input(terminal: FakeTerminal, data: string): void {
    let output = ''
    for (const char of data) {
      if (char === '\r') {
        output += `\r\n${answer(terminal.line)}${PROMPT}`
        terminal.line = ''
      } else if (char === '\x7f') {
        if (terminal.line) output += '\b\x1b[K'
        terminal.line = terminal.line.slice(0, -1)
      } else if (char === '\x03') {
        output += `^C\r\n${PROMPT}`
        terminal.line = ''
      } else if (char >= ' ') {
        terminal.line += char
        output += char
      }
    }
    terminal.scrollback += output
    for (const listener of terminal.listeners) listener({ type: 'output', text: output, reset: false, past: false })
  }

  attach(_threadId: string, ptyId: string, onEvent: (event: TerminalEvent) => void): TerminalAttachment {
    const terminal = this.terminals.get(ptyId)
    let stopped = false
    const timer = setTimeout(() => {
      if (stopped) return
      if (!terminal || !this.terminals.has(ptyId)) return onEvent({ type: 'exited' })
      terminal.listeners.add(onEvent)
      onEvent({ type: 'output', text: terminal.scrollback, reset: true, past: true })
      onEvent({ type: 'ready', generation: 1 })
    }, this.latencyMs)
    const live = (generation: number) => !stopped && generation === 1 && !!terminal && this.terminals.has(ptyId)
    return {
      write: (generation, data) => {
        if (!live(generation) || !terminal) return false
        this.input(terminal, data)
        return true
      },
      resize: (generation, cols, rows) => {
        if (!live(generation)) return false
        terminal!.size = { cols, rows }
        this.resizes.push({ id: ptyId, cols, rows })
        return true
      },
      use: () => undefined,
      stop: () => {
        stopped = true
        clearTimeout(timer)
        terminal?.listeners.delete(onEvent)
      },
    }
  }
}
