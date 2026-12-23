// The commands run from this phone's terminals, kept on the phone for each computer, newest first. A command is read
// from the terminal's screen (phoneTerminal.ts), so a password, which a terminal never shows, is never among them. Nor
// is an answer to a question, which is not typed at a shell's prompt, or what the computer says a running program was
// told (TerminalScreen.tsx).
const KEY = 'mousse.terminalHistory.'
const MAX_KEPT = 100
/** Longer than anyone types: pasted text, not a command to run again. */
const MAX_LENGTH = 1_000

export function loadCommands(nodeId: string): string[] {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(KEY + nodeId) ?? '[]') as unknown
    return Array.isArray(saved) ? saved.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

/** Nothing of a forgotten computer stays on the phone. */
export function forgetCommands(nodeId: string): void {
  try { globalThis.localStorage?.removeItem(KEY + nodeId) } catch { /* storage unavailable */ }
}

/** Keeps `command` as the newest. One that starts with a space is not kept, as in a shell. */
export function rememberCommand(nodeId: string, command: string): void {
  const text = command.trimEnd()
  if (text.length < 2 || text.length > MAX_LENGTH || text.startsWith(' ')) return
  try {
    const kept = [text, ...loadCommands(nodeId).filter((entry) => entry !== text)].slice(0, MAX_KEPT)
    globalThis.localStorage?.setItem(KEY + nodeId, JSON.stringify(kept))
  } catch {
    // Storage full or unavailable: this one is not kept.
  }
}
