// The `[Attached files: …]` marker a sent message carries for its files that are not images, as the computer writes it
// (the desktop's shared/attachedFilesMarker.ts, kept in step with it). The model reads each file's path from it:
// `[Attached files: a.mp4 (C:\clips\a.mp4), b.pdf (/tmp/b.pdf)]`. Messages from before paths were added name the files
// only: `[Attached files: a.mp4, b.pdf]`. A marker inside a fenced code block is text the person pasted, left alone.

/** One file a marker names. */
export interface AttachedFileEntry {
  name: string
  /** Absolute path on the computer the thread's agent runs on; absent in a name-only (older) marker. */
  path?: string
}

/** An absolute path's start: `C:\` or `C:/`, `\\server`, or `/`. */
const ABSOLUTE = String.raw`(?:[A-Za-z]:[\\/]|\\\\|/)`
/** One `name (path)` entry: the path runs to the `)` that ends the list or comes before the next entry. */
const ENTRY = new RegExp(String.raw`(.+?) \((${ABSOLUTE}.*?)\)(?=, .+? \(${ABSOLUTE}|$)`, 'y')
/**
 * A marker. The computer writes it as its own paragraph, so it ends at a `]` that ends the line, which lets a path hold
 * `]` (a second marker on the line is not swallowed). An older marker written inside a line ends at its first `]`.
 */
const MARKER = /\[Attached files: ((?:(?!\[Attached files: ).)*?)\](?=[ \t]*(?:\r?\n|$))|\[Attached files: ([^\]\n]+)\]/g

/** Text in a marker stays on one line, so a name can never end the marker early. */
const oneLine = (text: string) => text.replace(/[\r\n]+/g, ' ')

/** The marker for `entries`, as the computer writes it; '' for none. */
export function formatAttachedFilesMarker(entries: readonly AttachedFileEntry[]): string {
  if (!entries.length) return ''
  return `[Attached files: ${entries.map(({ name, path }) => (path ? `${oneLine(name)} (${path})` : oneLine(name))).join(', ')}]`
}

/** The entries of a marker's list, `name (path)` ones when every entry has a path, else names split at `, `. */
export function parseAttachedFilesList(list: string): AttachedFileEntry[] {
  const entries: AttachedFileEntry[] = []
  let at = 0
  while (at < list.length) {
    ENTRY.lastIndex = at
    const match = ENTRY.exec(list)
    if (!match) break
    entries.push({ name: match[1]!.trim(), path: match[2]! })
    at = ENTRY.lastIndex
    if (list.startsWith(', ', at)) at += 2
  }
  if (entries.length && at >= list.length) return entries
  return list
    .split(', ')
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ name }))
}

/** A fenced code block's opening line: three or more backticks or tildes. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/

/** `text` cut into the parts outside fenced code blocks and the blocks themselves. */
function fencedParts(text: string): Array<{ text: string; fenced: boolean }> {
  const parts: Array<{ text: string; fenced: boolean }> = []
  const lines = text.split(/(?<=\n)/)
  let outside = ''
  for (let i = 0; i < lines.length; i += 1) {
    const open = FENCE_OPEN.exec(lines[i]!)
    if (!open) {
      outside += lines[i]
      continue
    }
    const fence = open[1]!
    const closes = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \t]*\r?\n?$`)
    let end = i + 1
    while (end < lines.length && !closes.test(lines[end]!)) end += 1
    if (outside) parts.push({ text: outside, fenced: false })
    outside = ''
    parts.push({ text: lines.slice(i, end + 1).join(''), fenced: true })
    i = end
  }
  if (outside) parts.push({ text: outside, fenced: false })
  return parts
}

/**
 * `text` with each marker replaced by what `replace` returns for its entries; fenced code blocks are left alone. The
 * line the computer appends after the message's words is read on its own, so a code block the words leave open never
 * takes it in.
 */
export function replaceAttachedFilesMarkers(text: string, replace: (entries: AttachedFileEntry[]) => string): string {
  if (!text.includes('[Attached files: ')) return text
  const replaceIn = (part: string) => part.replace(MARKER, (_match, list?: string, legacy?: string) => replace(parseAttachedFilesList(list ?? legacy ?? '')))
  const { line } = splitAppendedFiles(text)
  const words = text.slice(0, text.length - line.length)
  return fencedParts(words).map((part) => (part.fenced ? part.text : replaceIn(part.text))).join('') + replaceIn(line)
}

/** Every file the markers in `text` name, in order. */
export function attachedFilesIn(text: string): AttachedFileEntry[] {
  const entries: AttachedFileEntry[] = []
  replaceAttachedFilesMarkers(text, (found) => {
    entries.push(...found)
    return ''
  })
  return entries
}

/** `text` without its markers, and the files they name: what a queued message shows of its text. */
export function withoutAttachedFiles(text: string): { text: string; files: AttachedFileEntry[] } {
  const files: AttachedFileEntry[] = []
  const rest = replaceAttachedFilesMarkers(text, (found) => {
    files.push(...found)
    return ''
  })
  return { text: files.length ? rest.replace(/\n{3,}/g, '\n\n').trim() : text, files }
}

const APPENDED = '[Attached files: '

/**
 * A queued message's words and the files line the computer appended after them (`\n\n[Attached files: …]`), apart, so
 * an edit changes the words and keeps the files. `line` is '' for a message without one.
 */
export function splitAppendedFiles(content: string): { text: string; line: string } {
  if (!content.endsWith(']')) return { text: content, line: '' }
  const at = content.lastIndexOf(APPENDED)
  if (at < 0 || (at > 0 && content.slice(at - 2, at) !== '\n\n') || content.slice(at).includes('\n')) return { text: content, line: '' }
  return { text: content.slice(0, Math.max(0, at - 2)), line: content.slice(at) }
}

/** Edited words with the files line put back after them. */
export function withAppendedFiles(text: string, line: string): string {
  return line ? [text.trim(), line].filter(Boolean).join('\n\n') : text
}
