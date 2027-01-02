// Pure helpers for the thread timeline. Labels, truncation and grouping follow the desktop's
// agent-elements (mousse/src/renderer/chat/components/agent-elements): tool-registry.ts,
// utils/format-tool.ts, utils/assistant-blocks.ts, turn-edit-summary.tsx and message-list.tsx.
import type { ChatItem, ChatToolCall, TurnSetupStep, TurnStep } from '../../connection/types'
import { mousseToolLabels, mousseToolOf, mousseToolSubject } from './mousseTools'
import { isNoticeText } from './mousseContent'
import { isUsageLimitError } from '../lib/usageLimit'
import { galleryPictureSource } from './replyImageSources'
import { activeMs, type WaitSpan } from './activeTime'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string => (typeof value === 'string' ? value : '')

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text
}

// ---- Text helpers (utils/format-tool.ts) ----

function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|[\s(])(\*|_)([^*_]+)\2/g, '$1$3')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .trim()
}

/** Fewer visible characters than this, and a live thought's newest paragraph has only begun (`thoughtHeadline`). */
const STUB_MIN = 4

function paragraphBody(block: string): string {
  const lines = block.split('\n').map((line) => line.trim()).filter(Boolean)
  // List markers and quote marks are not words of the sentence.
  return lines.map((line) => line.replace(/^>\s?/, '').replace(/^(?:[-*+]|\d+[.)])\s+/, '')).join(' ')
}

function isStub(paragraph: string): boolean {
  const visible = plainLine(paragraphBody(paragraph)).replace(/^#{1,6}(?=\s|$)/, '').replace(/\s/g, '')
  return visible.length < STUB_MIN
}

/** Longest headline, in code points: a row cuts it at its width well before this. */
const HEADLINE_MAX = 200

/** Words that end in a dot without ending a sentence, lower case and without their last dot. */
const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'eg', 'ie', 'etc', 'vs', 'cf', 'approx', 'incl', 'esp', 'resp', 'viz', 'al', 'fig', 'no', 'nos',
  'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'inc', 'ltd', 'co', 'corp', 'dept', 'est', 'min', 'max', 'ca',
])

function plainLine(text: string): string {
  return stripInlineMarkdown(text).replace(/(\*\*|__)/g, '').replace(/\s+/g, ' ').trim()
}

/** A paragraph's title line: `**Title**`, `__Title__` or a markdown heading. The title in plain text, or undefined. */
function titleOf(line: string): string | undefined {
  const trimmed = line.trim()
  const bold = /^(\*\*|__)(?=\S)(.+?)\1[:.]?$/.exec(trimmed)
  if (bold) return plainLine(bold[2]!).replace(/:$/, '')
  const heading = /^#{1,6}\s+(.+)$/.exec(trimmed)
  return heading ? plainLine(heading[1]!) : undefined
}

/**
 * A code fence at any indent, after any quote marks and a list marker (`- ```sh`, `1. ~~~`): a thought nests them in
 * list items and quotes, and is no full markdown document.
 */
const FENCE_LINE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/

/** Which of `lines` belong to a fenced code block, its fence lines included. A fence still open at the end runs to the last line. */
function fencedLines(lines: readonly string[]): boolean[] {
  let fence: string | null = null
  return lines.map((line) => {
    const match = FENCE_LINE.exec(line)
    if (fence === null) {
      if (match) fence = match[1]!
      return fence !== null
    }
    if (match && match[1]![0] === fence[0] && match[1]!.length >= fence.length && !match[2]!.trim()) fence = null
    return true
  })
}

/** `text` cut to `max` code points (never inside a surrogate pair), with an ellipsis when cut. */
function cutCodePoints(text: string, max: number): string {
  const points = Array.from(text)
  return points.length <= max ? text : `${points.slice(0, max - 1).join('').trimEnd()}…`
}

const WORD_CHAR = /^[\p{L}\p{N}.]$/u

/**
 * The letters, digits and dots right before `index`, read backward a code point at a time: an unanchored search of the
 * text before it would retry from every point of a long run of them.
 */
function wordBefore(text: string, index: number): string {
  let start = index
  while (start > 0) {
    const low = text.charCodeAt(start - 1)
    const pair = low >= 0xdc00 && low <= 0xdfff && start > 1 && text.charCodeAt(start - 2) >= 0xd800 && text.charCodeAt(start - 2) <= 0xdbff
    const width = pair ? 2 : 1
    if (!WORD_CHAR.test(text.slice(start - width, start))) break
    start -= width
  }
  return text.slice(start, index)
}

/**
 * Where the first sentence of `text` ends (the index after its closing mark), or -1 while it has not ended. A sentence
 * ends at `.`, `?` or `!` (with any closing quotes, brackets or emphasis after it) followed by white space or the end.
 * It does not end inside inline code, on an abbreviation ("e.g.", "etc."), on a single initial, on an ellipsis, or on a
 * dot inside a name or path ("config.ts", "v1.2"), which has no space after it.
 */
function firstSentenceEnd(text: string): number {
  let inCode = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if (char === '`') {
      inCode = !inCode
      continue
    }
    if (inCode || (char !== '.' && char !== '?' && char !== '!')) continue
    let end = index + 1
    while (end < text.length && /["'”’)\]*_]/.test(text[end]!)) end += 1
    if (end < text.length && !/\s/.test(text[end]!)) continue
    if (char === '.') {
      // A dot of an ellipsis does not end the sentence.
      if (text[index - 1] === '.' || text[index + 1] === '.') continue
      // The word the dot closes: an abbreviation or an initial does not end the sentence.
      const word = wordBefore(text, index)
      if (ABBREVIATIONS.has(word.toLowerCase()) || /^\p{L}$/u.test(word)) continue
    }
    return end
  }
  return -1
}

/**
 * A thought's headline (format-tool.ts `thoughtHeadline`): one still line that stands for it wherever a thought is
 * summarised (its row, a group's heading, the live row). A thought written in titled sections reads as its latest
 * title: a `**Title**` or `# Heading` line heads every paragraph after it, until the next title. Text with no title
 * above it reads as its newest paragraph's first sentence. Plain text, cut by code point.
 *
 * So the line changes only when a new section or a new untitled paragraph starts: a long thought moves on section by
 * section, and never reflows with every word.
 *
 * `live`: the thought is still being written. Its newest paragraph may be only a first word or two ("I", "**"); until
 * it has STUB_MIN visible characters the line keeps the paragraph before it. A finished thought reads as written.
 */
export function thoughtHeadline(content: string | undefined, options: { live?: boolean } = {}): string {
  if (!content?.trim()) return ''
  const allLines = content.split('\n')
  const code = fencedLines(allLines)
  for (let index = allLines.length - 1; index >= 0; index -= 1) {
    // A `# comment` or a bold line in a code block is code, not a title.
    if (code[index]) continue
    const title = titleOf(allLines[index]!)
    if (title) return cutCodePoints(title, HEADLINE_MAX)
  }
  // The newest paragraph of prose: a code block is no paragraph, so a thought that ends in code reads as the prose
  // before it.
  const prose = allLines.map((line, index) => (code[index] ? '' : line)).join('\n')
  const paragraphs = prose.split(/\n\s*\n/).filter((block) => block.trim())
  let newest = paragraphs[paragraphs.length - 1]
  if (!newest) return ''
  if (options.live && isStub(newest)) newest = [...paragraphs].reverse().find((block) => !isStub(block)) ?? newest
  const body = paragraphBody(newest)
  const end = firstSentenceEnd(body)
  return cutCodePoints(plainLine(end === -1 ? body : body.slice(0, end)), HEADLINE_MAX)
}

const SHELL_WRAPPER = /^(?:\S*[\\/])?(?:bash|sh|zsh|dash|fish|ksh)(?:\.exe)?\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c\s+([\s\S]+)$/
const CMD_WRAPPER = /^(?:\S*[\\/])?cmd(?:\.exe)?\s+(?:\/[a-zA-Z]\s+)*\/[ck]\s+([\s\S]+)$/i
const POWERSHELL_WRAPPER =
  /^(?:\S*[\\/])?(?:powershell|pwsh)(?:\.exe)?\s+(?:-(?:NoProfile|NoLogo|NonInteractive|NoExit|Login)\s+|-(?:ExecutionPolicy|ep|WindowStyle)\s+\S+\s+)*-(?:Command|c)\s+([\s\S]+)$/i
const ENV_WRAPPER = /^env\s+(?:(?:-\S+|[A-Za-z_][A-Za-z0-9_]*=\S*)\s+)*([\s\S]+)$/
const SUDO_WRAPPER = /^sudo\s+(?:-\S+\s+)*([\s\S]+)$/

function unquote(text: string): string {
  const trimmed = text.trim()
  const quote = trimmed[0]
  if ((quote === '"' || quote === "'") && trimmed.length >= 2 && trimmed.endsWith(quote)) {
    const inner = trimmed.slice(1, -1)
    return quote === '"' ? inner.replace(/\\(["\\$`])/g, '$1') : inner
  }
  return trimmed
}

/**
 * The command a shell invocation runs, for a one-line label (shared/agentActivity.ts commandLabel): `bash -lc '…'`,
 * `sh -c`, `env FOO=1 …`, `sudo …`, `cmd /c …` and `powershell -Command …` are unwrapped and spacing collapses.
 */
export function commandLabel(command: string): string {
  let current = command.trim()
  for (let depth = 0; depth < 5; depth += 1) {
    const match =
      SHELL_WRAPPER.exec(current) ?? POWERSHELL_WRAPPER.exec(current) ?? CMD_WRAPPER.exec(current) ?? ENV_WRAPPER.exec(current) ?? SUDO_WRAPPER.exec(current)
    if (!match) break
    const inner = unquote(match[1]!)
    if (!inner || inner === current) break
    current = inner
  }
  return current.replace(/\s+/g, ' ').trim()
}

/** Strips sandbox prefixes and starts at the first apps|packages|src|lib|components folder. */
export function displayPath(filePath: string): string {
  if (!filePath) return ''
  for (const prefix of ['/project/sandbox/repo/', '/project/sandbox/', '/project/', '/workspace/'])
    if (filePath.startsWith(prefix)) return filePath.slice(prefix.length)
  if (filePath.startsWith('/')) {
    const parts = filePath.split('/')
    const root = parts.findIndex((part) => ['apps', 'packages', 'src', 'lib', 'components'].includes(part))
    if (root > 0) return parts.slice(root).join('/')
  }
  return filePath
}

export const baseName = (path: string): string => path.split(/[\\/]/).pop() || path

/** Keeps the end of a long path, where the file name is: "…/net/resume.test.ts". */
export function shortPath(path: string, max = 40): string {
  if (path.length <= max) return path
  const parts = path.split('/')
  let out = parts.pop() ?? path
  while (parts.length && out.length + parts[parts.length - 1].length + 1 <= max - 2) out = `${parts.pop()}/${out}`
  return `…/${out}`
}

export function filePathOf(input: unknown): string {
  if (!isObject(input)) return ''
  const raw = input.file_path ?? input.path ?? input.filePath ?? input.file ?? input.notebook_path
  return typeof raw === 'string' ? raw : ''
}

// ---- Tool status ----

export type ToolState = 'running' | 'done' | 'error' | 'interrupted'

/** A tool that is not finished counts as running while the turn is live, and interrupted after it. */
export function toolState(item: ChatItem, turnLive: boolean): ToolState {
  if (item.status === 'error') return 'error'
  // A call the runtime says was stopped part way (desktop's `withInterruption`), whatever its output says, as
  // `toolFailed` reads it.
  if (item.tool?.interrupted) return 'interrupted'
  if (isObject(item.tool?.output) && item.tool.output.success === false) return 'error'
  if (item.status === 'streaming') return turnLive ? 'running' : 'interrupted'
  return 'done'
}

// ---- Bash ----

export function bashCommand(tool: ChatToolCall): string {
  return str(tool.input?.command)
}

/** The line some runtimes (Claude Code) put before a failed command's output: `Exit code 1`. */
const EXIT_CODE_LINE = /^Exit code (-?\d+)(?:\r?\n|$)/

/** A command's result text split into its exit code and its output, when it starts with `Exit code N`. */
export function splitExitCode(result: string): { exitCode?: number; output: string } {
  const match = EXIT_CODE_LINE.exec(result)
  if (!match) return { output: result }
  return { exitCode: Number(match[1]), output: result.slice(match[0].length) }
}

export interface BashResult {
  text: string
  /** False when the exit code says it failed. */
  ok: boolean
  exitCode?: number
  durationMs?: number
  /** Earlier output was cut; `bytes` is how much there was. */
  truncated?: boolean
  bytes?: number
  cwd?: string
}

/** stdout and stderr, or the plain result text, with the exit code, time and folder when the result says. */
export function bashOutput(tool: ChatToolCall): BashResult {
  const output = tool.output
  const cwd = str(tool.input?.cwd) || undefined
  if (typeof output === 'string') {
    const { exitCode, output: text } = splitExitCode(output)
    return { text, ok: exitCode === undefined || exitCode === 0, ...(exitCode !== undefined ? { exitCode } : {}), ...(cwd ? { cwd } : {}) }
  }
  if (isObject(output)) {
    const stdout = str(output.stdout) || str(output.output)
    const stderr = str(output.stderr)
    let text = [stdout, stderr].filter(Boolean).join('\n')
    let exit = typeof output.exitCode === 'number' ? output.exitCode : typeof output.exit_code === 'number' ? output.exit_code : undefined
    if (exit === undefined) {
      const split = splitExitCode(text)
      if (split.exitCode !== undefined) ({ exitCode: exit, output: text } = split)
    }
    const durationMs = typeof output.durationMs === 'number' ? output.durationMs : undefined
    const bytes = typeof output.bytes === 'number' ? output.bytes : undefined
    return {
      text,
      ok: exit === undefined || exit === 0,
      ...(exit !== undefined ? { exitCode: exit } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(output.truncated === true ? { truncated: true } : {}),
      ...(bytes !== undefined ? { bytes } : {}),
      ...(cwd || str(output.cwd) ? { cwd: cwd || str(output.cwd) } : {}),
    }
  }
  return { text: output === undefined ? '' : JSON.stringify(output, null, 2), ok: true, ...(cwd ? { cwd } : {}) }
}

/** Terminal escape sequences (colours, cursor moves, titles): plain text shows them as noise. */
// eslint-disable-next-line no-control-regex
const ESCAPE_PATTERN = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g
/** A line a test runner or compiler marks as a failure: `× adds`, `FAIL a.test.ts`, `Error: …`, `npm ERR! …`. */
const FAILURE_LINE = /^\s*(?:[×✗✘✕]\s|(?:FAIL|FAILED)\b|ERR!|npm ERR!|[A-Za-z]*Error:|error(?:\[[A-Z0-9]+\])?:)/

/** The output as lines, escape sequences removed, with failure lines marked for the danger colour. */
export function bashOutputLines(output: string): Array<{ text: string; failed: boolean }> {
  return output
    .replace(ESCAPE_PATTERN, '')
    .split('\n')
    .map((text) => ({ text, failed: FAILURE_LINE.test(text) }))
}

/** "850ms", "2.4s", "1m 5s", for a command's exit line. */
export function formatCommandDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Whether a call failed, finished or not. */
export function toolFailed(item: ChatItem): boolean {
  if (item.status === 'error') return true
  // A call stopped part way did not fail.
  if (item.tool?.interrupted) return false
  const tool = item.tool
  if (!tool) return false
  if (isObject(tool.output) && tool.output.success === false) return true
  return tool.name === 'Bash' && item.status === 'done' && !bashOutput(tool).ok
}

/**
 * The failed calls of a turn the agent got past (mousseToUI.ts markRecoveredFailures): a later call succeeded, a
 * reply followed, or the turn ended normally. Their rows stay quiet. A failure is loud only when nothing came after
 * it and the turn ended on an error or was cut off (`endedBadly`).
 */
export function recoveredFailures(replies: ChatItem[], endedBadly: boolean): Set<string> {
  const recovered = new Set<string>()
  let pending: string[] = []
  const settle = (failed: boolean) => {
    if (!failed) for (const id of pending) recovered.add(id)
    pending = []
  }
  for (const item of replies) {
    if (item.error) {
      settle(true)
      continue
    }
    if (item.kind === 'tool' && item.tool) {
      if (toolFailed(item)) pending.push(item.id)
      else if (item.status === 'done') settle(false)
      continue
    }
    if (item.role === 'assistant' && item.kind === 'message' && item.text.trim()) settle(false)
  }
  settle(endedBadly)
  return recovered
}

// ---- Diffs ----

export interface DiffLine {
  type: 'add' | 'remove' | 'context'
  text: string
}

const MAX_DIFF_CELLS = 400_000

/** A line diff by longest common subsequence; very large inputs fall back to remove-all/add-all. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before ? before.split('\n') : []
  const b = after ? after.split('\n') : []
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const head = a.slice(0, start).map((text): DiffLine => ({ type: 'context', text }))
  const tail = a.slice(endA).map((text): DiffLine => ({ type: 'context', text }))
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const middle: DiffLine[] = []
  if (midA.length * midB.length > MAX_DIFF_CELLS) {
    for (const text of midA) middle.push({ type: 'remove', text })
    for (const text of midB) middle.push({ type: 'add', text })
  } else {
    const n = midA.length
    const m = midB.length
    const w = m + 1
    const table = new Uint32Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        table[i * w + j] = midA[i] === midB[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        middle.push({ type: 'context', text: midA[i] })
        i++
        j++
      } else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) middle.push({ type: 'remove', text: midA[i++] })
      else middle.push({ type: 'add', text: midB[j++] })
    }
    while (i < n) middle.push({ type: 'remove', text: midA[i++] })
    while (j < m) middle.push({ type: 'add', text: midB[j++] })
  }
  return [...head, ...middle, ...tail]
}

/** Keeps changed lines with up to `context` lines around them; `null` marks a skipped stretch. */
export function hunks(lines: DiffLine[], context = 3): Array<DiffLine | null> {
  const keep = new Array<boolean>(lines.length).fill(false)
  lines.forEach((line, index) => {
    if (line.type === 'context') return
    for (let k = Math.max(0, index - context); k <= Math.min(lines.length - 1, index + context); k++) keep[k] = true
  })
  const out: Array<DiffLine | null> = []
  let skipped = false
  lines.forEach((line, index) => {
    if (keep[index]) {
      out.push(line)
      skipped = false
    } else if (!skipped) {
      out.push(null)
      skipped = true
    }
  })
  return out
}

function patchLines(patches: unknown): DiffLine[] | undefined {
  if (!Array.isArray(patches)) return undefined
  const out: DiffLine[] = []
  for (const patch of patches) {
    const lines = isObject(patch) ? patch.lines : undefined
    if (!Array.isArray(lines)) continue
    for (const line of lines) {
      if (typeof line !== 'string' || line.startsWith('+++') || line.startsWith('---')) continue
      if (line.startsWith('+')) out.push({ type: 'add', text: line.slice(1) })
      else if (line.startsWith('-')) out.push({ type: 'remove', text: line.slice(1) })
      else out.push({ type: 'context', text: line.startsWith(' ') ? line.slice(1) : line })
    }
  }
  return out.length ? out : undefined
}

/** The change an Edit or Write call made, from whichever shape the provider used. */
export function editDiff(tool: ChatToolCall): DiffLine[] {
  const input = tool.input ?? {}
  const output = isObject(tool.output) ? tool.output : undefined
  const fromPatch = patchLines(output?.structuredPatch)
  if (fromPatch) return fromPatch
  if (tool.name === 'Write') {
    const content = str(output?.content) || str(input.content) || str(input.contents)
    const body = content.endsWith('\n') ? content.slice(0, -1) : content
    return content ? body.split('\n').map((text): DiffLine => ({ type: 'add', text })) : []
  }
  if (Array.isArray(input.edits)) {
    const out: DiffLine[] = []
    for (const edit of input.edits) {
      if (!isObject(edit)) continue
      out.push(...diffLines(str(edit.oldText ?? edit.old_string), str(edit.newText ?? edit.new_string)))
    }
    return out
  }
  const before = str(input.old_string ?? input.oldText) || str(output?.old_content)
  const after = str(input.new_string ?? input.newText) || (input.old_string === undefined ? str(output?.content) : '')
  return before || after ? diffLines(before, after) : []
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of lines) {
    if (line.type === 'add') added++
    else if (line.type === 'remove') removed++
  }
  return { added, removed }
}

// ---- Search ----

/** How many results a search returned, when the result says, and the result lines. */
export function searchResults(tool: ChatToolCall): { count: number; lines: string[] } {
  const output = tool.output
  if (isObject(output)) {
    const names = Array.isArray(output.filenames) ? output.filenames.map(String) : []
    if (typeof output.numFiles === 'number') return { count: output.numFiles, lines: names }
    if (Array.isArray(output.results)) {
      const lines = output.results
        .map((entry) => (isObject(entry) ? str(entry.title) || str(entry.url) || str(entry.source) : String(entry)))
        .filter(Boolean)
      return { count: lines.length, lines }
    }
    if (names.length) return { count: names.length, lines: names }
  }
  if (Array.isArray(output)) return { count: output.length, lines: output.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))) }
  if (typeof output === 'string') {
    const lines = output.split('\n').filter((line) => line.trim())
    if (!lines.length || /^no (matches|files|results)/i.test(lines[0])) return { count: 0, lines: [] }
    return { count: lines.length, lines }
  }
  return { count: 0, lines: [] }
}

/** "Found 3 results" / "No matches", and `Grep "query"` as the detail. */
export function searchLabels(tool: ChatToolCall, found: number): { done: string; detail: string } {
  const name = tool.name === 'WebSearch' ? 'Web search' : tool.name
  const query = (str(tool.input?.query) || str(tool.input?.pattern)).trim()
  const detail = query ? `${name} “${query}”` : name
  return { done: found > 0 ? `Found ${found} ${found === 1 ? 'result' : 'results'}` : 'No matches', detail }
}

// ---- Todos ----

export interface TodoEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export function todosOf(tool: ChatToolCall): TodoEntry[] {
  const todos = tool.input?.todos
  if (!Array.isArray(todos)) return []
  return todos.filter(isObject).map((todo) => ({
    content: str(todo.content) || str(todo.activeForm) || str(todo.title),
    status: todo.status === 'completed' || todo.status === 'in_progress' ? todo.status : 'pending',
  }))
}

// ---- MCP (tools/mcp-tool.tsx) ----

const ACTIVE_VERBS: Record<string, string> = {
  List: 'Listing', Get: 'Getting', Create: 'Creating', Update: 'Updating', Delete: 'Deleting', Search: 'Searching',
  Fetch: 'Fetching', Retrieve: 'Retrieving', Send: 'Sending', Generate: 'Generating', Add: 'Adding', Remove: 'Removing',
  Modify: 'Modifying', Draft: 'Drafting', Manage: 'Managing', Query: 'Querying', Start: 'Starting', Set: 'Setting',
  Check: 'Checking', Find: 'Finding',
}
const DONE_VERBS: Record<string, string> = {
  List: 'Listed', Get: 'Got', Create: 'Created', Update: 'Updated', Delete: 'Deleted', Search: 'Searched',
  Fetch: 'Fetched', Retrieve: 'Retrieved', Send: 'Sent', Generate: 'Generated', Add: 'Added', Remove: 'Removed',
  Modify: 'Modified', Draft: 'Drafted', Manage: 'Managed', Query: 'Queried', Start: 'Started', Set: 'Set',
  Check: 'Checked', Find: 'Found',
}
const PRIORITY_ARGS = ['query', 'question', 'email', 'name', 'id', 'customer', 'url', 'issue', 'body', 'summary', 'title']

/** "list_issues" → "List issues". */
export function mcpDisplayName(tool: ChatToolCall): string {
  const raw = tool.rawName || tool.title || 'tool'
  const words = raw
    .replace(/^mcp__[^_]+__/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Tool'
}

export function mcpTitle(tool: ChatToolCall, state: ToolState): string {
  const name = mcpDisplayName(tool)
  if (state === 'interrupted') return `${name} interrupted`
  const [verb, ...rest] = name.split(' ')
  const mapped = (state === 'running' ? ACTIVE_VERBS : DONE_VERBS)[verb]
  return mapped ? [mapped, ...rest].join(' ') : name
}

export function mcpArgs(input: unknown): string {
  if (!isObject(input)) return ''
  const entries = Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== '')
  entries.sort(([a], [b]) => {
    const ai = PRIORITY_ARGS.indexOf(a)
    const bi = PRIORITY_ARGS.indexOf(b)
    if (ai !== -1 && bi !== -1) return ai - bi
    if (ai !== -1) return -1
    if (bi !== -1) return 1
    return 0
  })
  return entries
    .slice(0, 2)
    .map(([key, value]) => `${key}: ${truncate(typeof value === 'string' ? value : JSON.stringify(value), 30)}`)
    .join('  ')
}

/** MCP results are often `[{type:'text', text}]`; unwrap them and parse JSON text. */
export function unwrapOutput(output: unknown): unknown {
  if (!Array.isArray(output)) return output
  const text = output
    .filter((block) => isObject(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => (block as { text: string }).text)
    .join('')
  if (!text) return output
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** A result as display text, capped, and whether it is JSON. */
export function outputText(output: unknown, max = 3000): { text: string; json: boolean } {
  const value = unwrapOutput(output)
  if (value === undefined || value === null || value === '') return { text: '', json: false }
  if (typeof value === 'string') return { text: value.length > max ? `${value.slice(0, max)}…` : value, json: false }
  const text = JSON.stringify(value, null, 2)
  return { text: text.length > max ? `${text.slice(0, max)}…` : text, json: true }
}

// ---- Generic tool titles (tool-registry.ts) ----

/** Title and subtitle for tools without their own card. */
export function genericTitle(tool: ChatToolCall, state: ToolState): { title: string; subtitle: string } {
  const pending = state === 'running'
  const input = tool.input ?? {}
  const path = filePathOf(input)
  switch (tool.name) {
    case 'Read':
      return { title: pending ? 'Reading' : 'Read', subtitle: path ? baseName(path) : '' }
    case 'WebFetch': {
      const url = str(input.url)
      let host = url.slice(0, 30)
      try {
        host = new URL(url).hostname.replace('www.', '')
      } catch {
        // Not a URL.
      }
      return { title: pending ? 'Fetching' : 'Fetched', subtitle: host }
    }
    case 'Skill':
      return { title: 'Skill', subtitle: str(input.skill) || str(input.name) || tool.summary }
    case 'ExitPlanMode':
      return { title: pending ? 'Finishing plan' : 'Plan complete', subtitle: '' }
    case 'NotebookEdit':
      return { title: pending ? 'Editing notebook' : 'Edited notebook', subtitle: path ? baseName(path) : '' }
    case 'KillShell':
      return { title: pending ? 'Stopping shell' : 'Shell stopped', subtitle: typeof input.pid === 'number' ? `pid ${input.pid}` : '' }
    case 'cloning':
      return { title: pending ? 'Cloning repo' : 'Repo cloned', subtitle: str(input.repo) }
    case 'ToolSearch': {
      // Claude Code's tool search: `select:A,B` loads those tools by name; anything else is a search.
      const query = str(input.query).trim()
      const subtitle = query.startsWith('select:')
        ? query
            .slice('select:'.length)
            .split(',')
            .map((name) => name.trim().split('__').pop() ?? '')
            .filter(Boolean)
            .join(', ')
        : query
      return { title: pending ? 'Loading tools' : state === 'error' ? "Couldn't load tools" : 'Loaded tools', subtitle }
    }
    default: {
      const name = tool.rawName || tool.title || 'Tool'
      const subtitle = tool.title && tool.title !== name ? tool.title : truncate(tool.summary, 50)
      return { title: pending ? `Running ${name}` : name, subtitle }
    }
  }
}

// ---- Turns (message-list.tsx, utils/assistant-blocks.ts) ----

/** The note above the first item the phone has, of how many are further up on the computer. */
export const EARLIER_NOTE_ID = 'local-earlier'

export interface Turn {
  key: string
  user?: ChatItem
  replies: ChatItem[]
}

/** A notice from Mousse: carried structured, or only as its text (an older computer's). */
const isNotice = (item: ChatItem): boolean => !!item.notice || isNoticeText(item.text)

/** A turn's model or reasoning switch (not a fork or a merge back): one at most, drawn over the turn's work line. */
export const isModelSwitch = (item: ChatItem): boolean => item.kind === 'handoff' && !item.handoff?.transfer

/** A switch that sits just ahead of its own prompt: saved threads can hold one stamped a moment too early. */
const isSwitchOf = (item: ChatItem, prompt: ChatItem | undefined): boolean =>
  prompt?.role === 'user' && !prompt.steered && !isNotice(prompt) && isModelSwitch(item) && item.turnId !== undefined && item.turnId === prompt.turnId

/**
 * Splits the timeline into turns: each user message and everything after it (message-list.tsx groupMessagesIntoTurns).
 * What Mousse reports to the agent (a subagent's result, a monitor's or a background command's end, a watched thread)
 * is no prompt: it joins the turn it arrived in, steered or not, and what the agent does about it follows it there.
 * The line that a run was cut off goes to where that run ends, after the items sent without their run that follow it:
 * after a restart it can be written below newer turns.
 */
export function groupTurns(items: ChatItem[]): Turn[] {
  const turns: Turn[] = []
  const turnOf = new Map<string, Turn>()
  for (const [index, item] of items.entries()) {
    const cutOff = item.turnEnd && item.turnId ? turnOf.get(item.turnId) : undefined
    if (cutOff) {
      let end = cutOff.replies.map(({ turnId }) => turnId).lastIndexOf(item.turnId) + 1
      while (cutOff.replies[end] && !cutOff.replies[end].turnId) end += 1
      cutOff.replies.splice(end, 0, item)
      continue
    }
    // A message steered into a running reply joins that reply where it entered it, and so does a notice.
    if (item.role === 'user' && (item.steered || isNotice(item)) && turns.length) turns[turns.length - 1].replies.push(item)
    else if (item.role === 'user') turns.push({ key: item.id, user: item, replies: index && isSwitchOf(items[index - 1]!, item) ? [items[index - 1]!] : [] })
    else if (isSwitchOf(item, items[index + 1])) continue
    else if (turns.length) turns[turns.length - 1].replies.push(item)
    else turns.push({ key: `lead-${item.id}`, replies: [item] })
    if (item.turnId && !turnOf.has(item.turnId)) turnOf.set(item.turnId, turns[turns.length - 1])
  }
  return turns
}

/** Calls drawn on their own surface, never inside a group or folded behind a finished turn's line. */
const STANDALONE_TOOLS = new Set(['Question', 'QuestionAnswers', 'QuickAction', 'ExitPlanMode', 'PlanWrite'])
/** A runtime's own subagent: a card of its own, outside any group. */
export const isSubagentItem = (item: ChatItem): boolean => item.kind === 'tool' && (item.tool?.name === 'Task' || item.tool?.name === 'Agent')

/** Thoughts and tool calls group together; questions, plans, quick actions and subagents stand alone. */
export function isActivity(item: ChatItem): boolean {
  if (item.kind === 'thinking') return true
  // Items from older code paths name a tool but carry no call: they are work too.
  if (item.role === 'tool' && !item.tool) return true
  return item.kind === 'tool' && !!item.tool && !STANDALONE_TOOLS.has(item.tool.name) && !isSubagentItem(item)
}

/** A call (not a thought) that has not finished. */
export const isRunningCall = (item: ChatItem): boolean => (item.kind === 'tool' || item.role === 'tool') && item.status === 'streaming'
/** A thought still being written. */
export const isLiveThought = (item: ChatItem | undefined): boolean => item?.kind === 'thinking' && item.status === 'streaming'

/** `steers`: messages steered into the reply one after another by the person, or by agents, with nothing between them. */
export type Segment =
  | { kind: 'item'; item: ChatItem }
  | { kind: 'group'; items: ChatItem[] }
  | { kind: 'cards'; items: ChatItem[] }
  | { kind: 'steers'; items: ChatItem[] }

/** Who sent a steered message: the person, or other threads' agents (and bots), whose messages share one line. */
const senderOf = (item: ChatItem): 'agents' | 'person' => (item.agent ? 'agents' : 'person')

/**
 * Runs of activity rows with two or more calls fold into one group; narration between them splits them. While the
 * turn runs (`live`), every run with a call is a group, even a run of one, so a row never turns into a group (or back)
 * as the turn goes on (message-list.tsx `partitionTurnSegments`). The run at the very end is the live row's
 * (`liveRunOf`) until text closes it. Messages steered into the reply one after another by the person, or by agents, are one
 * block (`steers`, message-list.tsx `steerGroupRow`), a single steer too, so a second one joins it in place. Those the
 * reply has not taken yet are a block apart: what the agent does now stands above them (`waitingSteersFrom`).
 */
export function segmentReplies(replies: ChatItem[], live = false): Segment[] {
  const segments: Segment[] = []
  let run: ChatItem[] = []
  let cards: ChatItem[] = []
  const flush = () => {
    if (run.length >= 2 || (live && run.some((item) => item.kind !== 'thinking'))) segments.push({ kind: 'group', items: run })
    else for (const item of run) segments.push({ kind: 'item', item })
    run = []
    // Consecutive subagents form one list, outside any group.
    if (cards.length) segments.push({ kind: 'cards', items: cards })
    cards = []
  }
  for (const item of replies) {
    if (isSteered(item)) {
      flush()
      const last = segments.at(-1)
      if (last?.kind === 'steers' && senderOf(last.items[0]) === senderOf(item) && !last.items[0].steering === !item.steering) last.items.push(item)
      else segments.push({ kind: 'steers', items: [item] })
    } else if (isSubagentItem(item)) {
      if (run.length) flush()
      cards.push(item)
    } else if (isActivity(item)) {
      if (cards.length) flush()
      run.push(item)
    } else {
      flush()
      segments.push({ kind: 'item', item })
    }
  }
  flush()
  return segments
}

/** Where the steers the reply has not taken yet begin, at the end of its segments; their number when none waits. */
export function waitingSteersFrom(segments: Segment[]): number {
  let from = segments.length
  while (from > 0) {
    const segment = segments[from - 1]
    if (segment.kind !== 'steers' || !segment.items[0].steering) break
    from -= 1
  }
  return from
}

/**
 * The turn's current run of work while it runs: its last segment before the steers that still wait, when that is
 * thoughts and calls (message-list.tsx `liveRun`). The live row stands for it, so it has no group line of its own
 * until text starts or the turn ends. Answers the segment's index and its rows, or undefined.
 */
export function liveRunOf(segments: Segment[], live: boolean): { index: number; items: ChatItem[] } | undefined {
  if (!live) return undefined
  const index = waitingSteersFrom(segments) - 1
  const last = segments[index]
  if (!last || last.kind === 'cards' || last.kind === 'steers') return undefined
  if (last.kind === 'group') return { index, items: last.items }
  return isActivity(last.item) ? { index, items: [last.item] } : undefined
}

/** The latest thought heading in a group, or "". */
export function groupLabel(items: ChatItem[]): string {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item.kind === 'thinking') {
      const heading = thoughtHeadline(item.text)
      if (heading) return heading
    }
  }
  return ''
}

// ---- Work groups (assistant-blocks.ts workGroupTitle) ----

type WorkKind = 'edit' | 'command' | 'read' | 'search' | 'web' | 'fetch' | 'agent' | 'other' | 'thought'

function workKindOf(item: ChatItem): WorkKind {
  if (item.kind === 'thinking') return 'thought'
  switch (item.tool?.name) {
    case 'Read':
      return 'read'
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return 'edit'
    case 'Bash':
      return 'command'
    case 'Grep':
    case 'Glob':
      return 'search'
    case 'WebSearch':
      return 'web'
    case 'WebFetch':
      return 'fetch'
    case 'Task':
    case 'Agent':
      return 'agent'
    default:
      return 'other'
  }
}

/** Which kinds a title names first when a group did more than three kinds of thing: changes before reads. */
const KIND_PRIORITY: WorkKind[] = ['edit', 'command', 'read', 'search', 'web', 'fetch', 'agent', 'other']
const times = (count: number) => (count === 1 ? 'once' : count === 2 ? 'twice' : `${count} times`)

function kindPhrase(kind: WorkKind, count: number): string {
  switch (kind) {
    case 'edit':
      return `Edited ${plural(count, 'file')}`
    case 'command':
      return `Ran ${plural(count, 'command')}`
    case 'read':
      return `Read ${plural(count, 'file')}`
    case 'search':
      return `Searched code ${times(count)}`
    case 'web':
      return `Searched the web ${times(count)}`
    case 'fetch':
      return `Fetched ${plural(count, 'page')}`
    case 'agent':
      return `Ran ${plural(count, 'subagent')}`
    default:
      return `Used ${plural(count, 'tool')}`
  }
}

type KindTally = { kind: WorkKind; calls: number; files: Set<string>; first: number; item: ChatItem }

function tallyKinds(items: ChatItem[]): KindTally[] {
  const tallies = new Map<WorkKind, KindTally>()
  items.forEach((item, index) => {
    const kind = workKindOf(item)
    let tally = tallies.get(kind)
    if (!tally) tallies.set(kind, (tally = { kind, calls: 0, files: new Set(), first: index, item }))
    // Reading one file twice counts once.
    const file = kind === 'read' || kind === 'edit' ? filePathOf(item.tool?.input).trim() : ''
    if (file) {
      if (!tally.files.has(file)) tally.calls += 1
      tally.files.add(file)
    } else tally.calls += 1
  })
  return [...tallies.values()]
}

/**
 * What a group of calls did, by kind: "Read 3 files and ran 2 commands". Up to three kinds are named in the order
 * they first ran; with more, the two that changed most are named and the rest counted as other actions. Thoughts
 * are left out; a group of thoughts alone takes its latest thought's line.
 */
export function workGroupTitle(items: ChatItem[]): string {
  const tallies = tallyKinds(items)
  const work = tallies.filter((tally) => tally.kind !== 'thought')
  if (work.length === 0) return groupLabel(items) || (tallies.length ? 'Thought' : '')
  const named = [...work]
    .sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind))
    .slice(0, work.length === 3 ? 3 : 2)
    .sort((a, b) => a.first - b.first)
  const rest = work.filter((tally) => !named.includes(tally)).reduce((sum, tally) => sum + tally.calls, 0)
  const phrases = named.map((tally, index) => {
    const phrase = kindPhrase(tally.kind, tally.calls)
    return index === 0 ? phrase : phrase[0].toLowerCase() + phrase.slice(1)
  })
  if (rest > 0) phrases.push(plural(rest, 'other action'))
  return phrases.length > 1 ? `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}` : phrases[0]
}

/**
 * A group's header (assistant-blocks.ts workGroupHeading): the headline of the run's latest thought before its last
 * call, with a short tag of what the calls did ("Ran 1 command", or "8 actions" for a mix); otherwise what the calls
 * did (`workGroupTitle`). `thought` is set when a thought is the title, so the row shows the thinking icon beside it.
 */
export function workGroupHeading(items: ChatItem[]): { title: string; summary?: string; thought?: true } {
  const title = workGroupTitle(items)
  let lastCall = -1
  items.forEach((item, index) => {
    if (workKindOf(item) !== 'thought') lastCall = index
  })
  const thought = lastCall > 0 ? groupLabel(items.slice(0, lastCall)) : ''
  if (!thought) return { title }
  const kinds = tallyKinds(items).filter((tally) => tally.kind !== 'thought').length
  const calls = items.filter((item) => workKindOf(item) !== 'thought').length
  return { title: thought, summary: kinds === 1 ? title : plural(calls, 'action'), thought: true }
}

/** The icon key of a work row's tool: its normalized name, or `Mousse` for Mousse's own tools (their logo). */
export function toolIconKey(tool: ChatToolCall | undefined): string | undefined {
  return mousseToolOf(tool) ? 'Mousse' : tool?.name
}

/** The tool whose icon stands for a group: its calls' tool when all are one kind, 'Thinking' for thoughts alone. */
export function workGroupIcon(items: ChatItem[]): string | undefined {
  const tallies = tallyKinds(items)
  const work = tallies.filter((tally) => tally.kind !== 'thought')
  if (work.length === 0) return tallies.length ? 'Thinking' : undefined
  return work.length === 1 ? toolIconKey(work[0].item.tool) : undefined
}

// ---- Settling and folding a finished turn (assistant-blocks.ts) ----

const isReplyText = (item: ChatItem): boolean => item.role === 'assistant' && item.kind === 'message' && !!item.text.trim() && !item.error

/**
 * A finished turn as it reads once the work is done: its answer, the last reply with text, comes last, and work
 * after it moves above it. A run cut off by a Stop or a restart (`cutOff`: the ids of its items) has no answer: when its
 * work followed its last text, that text was written before the work and the turn keeps the order it ran in.
 */
export function settleFinishedTurn(replies: ChatItem[], cutOff: ReadonlySet<string> = new Set()): ChatItem[] {
  // A steered message splits the turn: each part settles on its own answer, and the message stays where it entered.
  const steer = replies.findIndex(isSteered)
  if (steer !== -1) return [...settlePart(replies.slice(0, steer), cutOff), replies[steer], ...settleFinishedTurn(replies.slice(steer + 1), cutOff)]
  return settlePart(replies, cutOff)
}

/** A message of the person's steered into the turn's reply. A notice steered in is no message of the person's. */
export const isSteered = (item: ChatItem): boolean => item.role === 'user' && !!item.steered && !isNotice(item)

/**
 * A notice that only reports this thread's own background work: its monitors, background commands and holds ending,
 * or the runtime's own background tasks finishing (subagentNotice.ts `isMonitorOnlyNotice`, nativeSubagents.ts
 * `readBackgroundNotice`). It is the work's own bookkeeping: a finished turn folds it with the work, and the bar above
 * the message box shows what still runs.
 */
export function isWorkNotice(item: ChatItem): boolean {
  const notice = item.notice
  if (!notice || notice.settle?.length) return false
  if (notice.subagent?.length) return notice.subagent.every((entry) => entry.event === 'monitor')
  return !!notice.background?.length
}

/**
 * A compaction the agent made by itself in its turn, once it is over: part of the turn's work, it folds with it
 * (assistant-blocks.ts isWorkCompaction). One that runs, or that a person started (which can be hours after the
 * answer), stays in view.
 */
export const isWorkCompaction = (item: ChatItem): boolean => item.kind === 'compaction' && item.status !== 'streaming' && !item.compactionManual

function settlePart(replies: ChatItem[], cutOff: ReadonlySet<string>): ChatItem[] {
  let answer = -1
  for (let index = replies.length - 1; index >= 0; index--) {
    if (isReplyText(replies[index])) {
      answer = index
      break
    }
  }
  if (answer === -1) return replies
  const after = replies.slice(answer + 1)
  const lastCall = after.filter(isActivity).at(-1)
  // An answer that another run ended on is still the answer.
  if (!lastCall || (cutOff.has(replies[answer].id) && cutOff.has(lastCall.id))) return replies
  // The compactions made before that work go with it, in the order they happened.
  const lastWork = after.map(isActivity).lastIndexOf(true)
  const isWork = (item: ChatItem, index: number) => isActivity(item) || (index < lastWork && isWorkCompaction(item))
  return [...replies.slice(0, answer), ...after.filter(isWork), replies[answer], ...after.filter((item, index) => !isWork(item, index))]
}

/** A Markdown picture in a reply: its words, and its address. */
const PICTURE = /!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g
const CODE = /(`{3,}|~{3,})[\s\S]*?(?:\1|$)|`[^`\n]*`/g

/** True for a reply that shows something beside its words: pictures, an applet, files it hands over (assistant-blocks.ts `showsMore`). */
export const showsMore = (item: ChatItem): boolean =>
  item.role === 'assistant' && item.kind === 'message' && (!!item.parts || !!item.pictures || !!item.handedFiles?.length || item.text.replace(CODE, '').search(PICTURE) !== -1)

/** The pictures a reply shows in its words, in order. */
export const replyPictures = (item: ChatItem): Array<{ src: string; alt: string }> =>
  [...item.text.replace(CODE, '').matchAll(PICTURE)].map((match) => ({ src: match[2]!, alt: match[1]!.trim() }))

// ---- An older answer as a row (its title) ----

/** The words of a reply, a paragraph, list item or heading each, without its code blocks and pictures. */
function proseBlocks(markdown: string): string[] {
  const lines = markdown.replace(PICTURE, '').split('\n')
  const code = fencedLines(lines)
  const blocks: string[] = []
  let open = false
  lines.forEach((line, index) => {
    const words = code[index] ? '' : plainResultText(line)
    if (open && words && !/^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|>|\|)/.test(line)) blocks.push(`${blocks.pop()!} ${words}`)
    else if (words) blocks.push(words)
    open = !!words && !/^\s*#{1,6}\s/.test(line)
  })
  return blocks
}

/** A first sentence shorter than this says too little to stand for an answer ("Got it."). */
const TITLE_MIN = 16

/**
 * The title of an answer: its first sentence, with the next one when that says too little or only leads up to it ("Two
 * updates:"). An answer without words has the name of what it shows, or its first line of code.
 */
export function answerTitle(item: ChatItem): string {
  const blocks = proseBlocks(item.text)
  const next = () => {
    const block = blocks.shift() ?? ''
    const end = firstSentenceEnd(block)
    if (end !== -1 && end < block.length) blocks.unshift(block.slice(end).trim())
    return end === -1 ? block : block.slice(0, end)
  }
  let title = next()
  if (title && blocks.length && (title.length < TITLE_MIN || title.endsWith(':'))) title += `${/[\p{L}\p{N})]$/u.test(title) ? ':' : ''} ${next()}`
  if (title) return cutCodePoints(title.replace(/(?<!\.)[.:]$/, ''), HEADLINE_MAX)
  const applet = item.parts?.find((part) => part.type === 'applet')
  const code = () => item.text.split('\n').map((line) => line.trim()).find((line) => line && !/^(?:`{3,}|~{3,})/.test(line))
  return (applet?.type === 'applet' && applet.applet.title) || item.handedFiles?.[0]?.name || replyPictures(item)[0]?.alt || (showsMore(item) ? 'Picture' : cutCodePoints(code() ?? 'Code', HEADLINE_MAX))
}

/** An answer of up to this many lines on a phone, of about this many letters, is a short one. */
const SHORT_LINES = 8
const LINE_LETTERS = 38
const isShort = (text: string): boolean =>
  text.trim().split('\n').reduce((lines, line) => lines + (line.trim() ? Math.ceil(stripInlineMarkdown(line).length / LINE_LETTERS) : 0.5), 0) <= SHORT_LINES

/** How many of a turn's newest answers are in view, when wake-ups made it say several. */
const ANSWERS_IN_VIEW = 4

/**
 * How each answer of a turn shows (`answers`: what each says, in order; none for a part that was cut off before it said
 * anything): the last one in `full`, and the ones before it in a `row` with their title. After a short last answer ("The
 * checks passed too") the newest longer one is in full too, with what came after it. Answers older than the newest few
 * are `behind` one line for all of them, except the ones that show a picture, an applet or a file.
 */
export function answerViews(answers: ReadonlyArray<readonly ChatItem[]>): Array<'full' | 'row' | 'behind'> {
  const shows = answers.map((said) => said.some(showsMore))
  const inView = answers.length - ANSWERS_IN_VIEW
  const longer = answers.map((said, index) => index >= inView && (shows[index] || !said.every(({ text }) => isShort(text)))).lastIndexOf(true)
  const full = longer === -1 ? answers.length - 1 : longer
  return answers.map((said, index) => (index >= full || (index >= inView && !said.length) ? 'full' : index >= inView || shows[index] ? 'row' : 'behind'))
}

/** A part of a finished turn: an answer, and the work that led to it. `id` names it for as long as the turn is there (the first: ''). */
export type TurnSection = { id: string; items: ChatItem[] }

/** Where a turn's items start, and each run a wake-up made it go on with. */
function wakeUps(items: ChatItem[], promptRun?: string): number[] {
  const starts: number[] = []
  let run = promptRun
  items.forEach((item, index) => {
    const woken = index > 0 && !!item.turnId && !!run && item.turnId !== run && !isSteered(item) && !isSteered(items[index - 1])
    if (woken || !index) starts.push(index)
    if (item.turnId && !isSteered(item)) run = item.turnId
  })
  return starts
}

/**
 * Where the run at work (`running`) starts in its turn: what is before it is finished. The message that starts a run
 * names it at once, its other items once it ended. After a restart no message may start it: it is what came since
 * `startedAt` then. After the last item when nothing of it is there yet.
 */
export function runningFrom(items: ChatItem[], promptRun?: string, running?: string, startedAt?: number): number {
  const named = !running || promptRun === running || items.some((item) => item.turnId === running)
  if (named || startedAt === undefined) return wakeUps(items, promptRun).at(-1) ?? 0
  const first = items.findIndex((item) => !item.turnId && item.createdAt >= startedAt)
  return first === -1 ? items.length : first
}

/** A turn whose prompt is further up than the items the phone has: the note of how many are there is its first item. */
export const isPartial = (turn: Turn): boolean => !turn.user && turn.replies[0]?.id === EARLIER_NOTE_ID

/**
 * The sections of a finished turn, one per answer. When the thread is woken (a background task or a subagent finished,
 * a reminder, a restart), what it said before was an answer, and the new run says its own. A run that says nothing
 * stays in the section before it. A steered message, and the run it starts, stay in the section they are in, and items
 * without their run (a crash, a restart) start none: they are of the one before them, the prompt's (`promptRun`) at first.
 */
export function turnSections(items: ChatItem[], promptRun?: string): TurnSection[] {
  const starts = wakeUps(items, promptRun)
  const sections: TurnSection[] = []
  const unsaid: ChatItem[] = []
  starts.forEach((start, at) => {
    const run = items.slice(start, starts[at + 1])
    if (run.some((item) => isReplyText(item) || showsMore(item))) sections.push({ id: start ? items[start]!.id : '', items: [...unsaid.splice(0), ...run] })
    else (sections.at(-1)?.items ?? unsaid).push(...run)
  })
  return sections.length ? sections : [{ id: '', items }]
}

/**
 * How long these items were at work from `startedAt` on, leaving out the time between two runs, when the thread had
 * stopped and nothing had woken it yet, and the time it waited on the person (an approval, a question, a secret), as on
 * the desktop. A compaction a person started, and a line of what happened meanwhile, come after the turn, maybe hours
 * later: they are no part of its time.
 *
 * Mousse may write its line about a restart or a crash only as it starts again: the work ended before it. Undefined when
 * that work was saved without its end, as nothing says how long it took.
 */
export function workedMs(items: ChatItem[], startedAt: number): number | undefined {
  if (startedAt <= 0) return undefined
  const runs = new Set<string>()
  const idle: WaitSpan[] = []
  let end = startedAt
  let last: ChatItem | undefined
  let offUntil: number | undefined
  for (const item of items) {
    if (item.compactionManual || item.meanwhile) continue
    if (item.turnEnd?.cause === 'daemon_restart' || item.turnEnd?.cause === 'crash') {
      if (last?.endedAt === undefined) return undefined
      offUntil = item.createdAt
      continue
    }
    // The next run can have written before that line was.
    if (offUntil !== undefined) idle.push({ from: end, to: Math.min(offUntil, item.createdAt) })
    offUntil = undefined
    if (item.turnId && !runs.has(item.turnId)) {
      if (runs.size) idle.push({ from: end, to: item.createdAt })
      runs.add(item.turnId)
    }
    if (item.waited?.to !== undefined) idle.push(item.waited)
    end = Math.max(end, item.endedAt ?? item.createdAt)
    last = item
  }
  return activeMs(startedAt, end, idle) || undefined
}

/** What `foldTurnWork` knows of one segment of a finished turn. */
export type FoldRow = {
  /** `steer`: a message steered into the turn; the work on each side of it folds apart, each keeping its answer. */
  kind: 'message' | 'tools' | 'cards' | 'steer'
  /** Tool calls and thoughts only. */
  toolsOnly?: boolean
  /** A reply with text (narration, or the answer). */
  text?: boolean
  /** A reply with text that shows more than words (`showsMore`): it stays in view, whatever follows. */
  shows?: boolean
  /** Stays in view whatever the fold: an error, a question, a plan, a notice, a marker, an unrecovered failure. */
  keep?: boolean
  /** A notice of the turn's own background work (`isWorkNotice`) or a compaction the agent made (`isWorkCompaction`): it folds with the work and is never the answer. */
  work?: boolean
  /** A subagent still working. */
  running?: boolean
}

/**
 * Which segments of a finished turn fold behind its "Worked for" line: the work (thoughts, groups, narration,
 * finished subagents), not the answer. The answer is the last reply with text and no work after it; a turn cut off
 * before it wrote one folds all of its work. What needs the person stays in view, and so does a reply that shows
 * pictures, an applet or files.
 */
export function foldTurnWork(rows: FoldRow[]): boolean[] {
  const steer = rows.findIndex((row) => row.kind === 'steer')
  if (steer !== -1) return [...foldPart(rows.slice(0, steer)), false, ...foldTurnWork(rows.slice(steer + 1))]
  return foldPart(rows)
}

function foldPart(rows: FoldRow[]): boolean[] {
  let answer = -1
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]
    if (row.kind === 'tools') break
    if (row.kind === 'cards') continue
    if (row.toolsOnly) break
    if (row.keep || row.work) continue
    if (row.text) answer = index
    break
  }
  return rows.map((row, index) => {
    if (row.kind === 'tools') return !row.keep
    if (row.kind === 'cards') return !row.running
    if (row.keep || row.shows || index === answer) return false
    return !!row.toolsOnly || !!row.text || !!row.work
  })
}

// ---- A thought as it is written (format-tool.ts) ----

/** The latest paragraph of a thought, as plain text on one line. */
export function liveThoughtText(content: string | undefined): string {
  if (!content?.trim()) return ''
  const paragraphs = content.split(/\n\s*\n/).filter((block) => block.trim())
  const latest = paragraphs[paragraphs.length - 1]
    .split('\n')
    .map((line) => line.trim().replace(/^#{1,6}\s+/, '').replace(/^>\s?/, ''))
    .filter(Boolean)
    .join(' ')
  return stripInlineMarkdown(latest).replace(/(\*\*|__)/g, '').replace(/\s+/g, ' ').trim()
}

// ---- The live line under Working (turn-progress.tsx) ----

/** What a running turn does now: the second line of its live row (turn-progress.tsx). */
export interface TurnProgress {
  kind: 'starting' | 'waiting' | 'thinking' | 'writing' | 'preparing-tool' | 'running-tool' | 'ran-tool' | 'failed-tool' | 'command' | 'retrying' | 'finishing'
  label: string
  /** What the call works on, shown dim after the label. */
  detail?: string
  /** Other calls that run beside the one named: "+2 running". */
  more?: number
  /** When a retry starts: the label counts down to it. */
  until?: number
  /** The call's tool: the line shows its icon, pulsing while it runs. */
  tool?: string
}

/** What the computer says of a running turn beside its phase. */
export interface TurnNow {
  /** What its setup does, before its agent starts. */
  setup?: TurnSetupStep
  /** A new thread's first turn. */
  starting?: boolean
  step?: TurnStep
}

/** The kinds with the thinking icon, whose words shimmer: one steady look from Starting to the first output. */
const THINKING_KINDS: ReadonlySet<TurnProgress['kind']> = new Set<TurnProgress['kind']>(['starting', 'waiting', 'thinking', 'finishing'])
export const progressThinks = (progress: Pick<TurnProgress, 'kind'>): boolean => THINKING_KINDS.has(progress.kind)

const cutDetail = (line: string): string => (line.length > 120 ? `${line.slice(0, 117)}…` : line)

/** What a call works on, in a few words: a command as run (no shell around it), a file's name, a query. */
function callDetail(tool: ChatToolCall): string | undefined {
  const input = tool.input
  if (!isObject(input)) return undefined
  if (tool.name === 'Bash' && typeof input.command === 'string' && input.command.trim()) return cutDetail(commandLabel(input.command))
  const path = FILE_TOOLS.has(tool.name) ? filePathOf(input).trim() : ''
  if (path) return baseName(path)
  for (const key of ['command', 'pattern', 'query', 'url', 'description', 'prompt']) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return cutDetail(value.trim().split('\n')[0])
  }
  return undefined
}

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit'])
/** Fields a call's row has before its arguments arrive; they say nothing about what it will do. */
const PLACEHOLDER_INPUT_KEYS = new Set(['label', 'cwd'])

const callName = (tool: ChatToolCall): string => (tool.name === 'Mcp' ? mcpDisplayName(tool) : tool.name === 'Generic' ? tool.rawName || 'tool' : tool.name)

function toolProgress(item: ChatItem): TurnProgress {
  const tool = item.tool
  if (!tool) return { kind: 'running-tool', label: 'Running tools…' }
  const detail = callDetail(tool)
  if (isSubagentItem(item)) return { kind: 'running-tool', label: 'Running subagent…', detail }
  // A tool search loads tools for the model: the line says what its row says.
  if (tool.name === 'ToolSearch') return { kind: 'running-tool', label: 'Loading tools…', detail, tool: tool.name }
  // Mousse's own tools say what they do ("Creating a thread in Mousse"), and what they work on.
  const mousse = mousseToolOf(tool)
  if (mousse) return { kind: 'running-tool', label: `${mousseToolLabels(mousse, tool.input).running}…`, detail: mousseToolSubject(mousse, tool.input) ?? '', tool: 'Mousse' }
  const noInput = !tool.input || Object.entries(tool.input).every(([key, value]) => PLACEHOLDER_INPUT_KEYS.has(key) || value === undefined || value === null || value === '')
  if (noInput) return { kind: 'preparing-tool', label: `Preparing ${callName(tool)}…`, tool: tool.name }
  return { kind: 'running-tool', label: `Running ${callName(tool)}…`, detail, tool: tool.name }
}

/** What a finished call did, by its tool; any other reads "Used …". */
const RAN: Readonly<Record<string, string>> = { Bash: 'Ran', Read: 'Read', Edit: 'Edited', Write: 'Edited', NotebookEdit: 'Edited', Grep: 'Searched', Glob: 'Searched', WebSearch: 'Searched the web', WebFetch: 'Fetched', ToolSearch: 'Loaded tools' }

/** A call that has just finished, in the past tense: "Ran npm test", "Failed npm test" (turn-progress.tsx `callPhrase`). */
function finishedCall(item: ChatItem & { tool: ChatToolCall }): TurnProgress {
  const { tool } = item
  const failed = toolFailed(item)
  const kind = failed ? 'failed-tool' as const : 'ran-tool' as const
  const mousse = mousseToolOf(tool)
  if (mousse) return { kind, label: mousseToolLabels(mousse, tool.input)[failed ? 'failed' : 'done'], detail: mousseToolSubject(mousse, tool.input) ?? '', tool: 'Mousse' }
  const label = failed ? (tool.name === 'Bash' ? 'Failed' : `${callName(tool)} failed`) : RAN[tool.name] ?? `Used ${callName(tool)}`
  return { kind, label, detail: callDetail(tool), tool: tool.name }
}

/** The desktop's words for each step of a turn's setup (turn-progress.tsx `PREPARING`). */
export const SETUP_LABELS: Record<TurnSetupStep, string> = {
  folder: 'Waiting for the folder…',
  check: 'Checking worktree…',
  worktree: 'Creating worktree…',
  restore: 'Restoring worktree…',
  snapshot: 'Taking snapshot…',
}

/** A turn before its agent starts: "Starting…", or what the computer's setup does. */
export function startingLabel(setup: TurnSetupStep | undefined): string {
  return setup ? SETUP_LABELS[setup] : 'Starting…'
}

const WAITING: TurnProgress = { kind: 'waiting', label: 'Waiting…' }

/**
 * What a running turn does now, in a few words, for the line under its work (turn-progress.tsx `describeProgress`).
 * Null where something else already says it: a question waiting, or a compaction running. A call that just finished
 * is said in the past tense until something new starts. A turn not started yet reads "Starting…", or what the
 * computer's setup does once that takes a moment, and one the model has sent nothing for yet "Waiting…".
 */
export function describeTurnProgress(replies: ChatItem[], phase: string | undefined, waiting: boolean, { setup, starting, step }: TurnNow = {}, now = Date.now()): TurnProgress | null {
  if (waiting || phase === 'awaiting_input') return null
  // Its row says it, also with a steer that came in since under it.
  if (replies.some((item) => item.kind === 'compaction' && item.status === 'streaming')) return null
  if (step?.kind === 'retrying') {
    const seconds = step.until === undefined ? 0 : Math.ceil((step.until - now) / 1000)
    return seconds > 0 ? { kind: 'retrying', label: `Retrying in ${seconds}s…`, until: step.until } : { kind: 'retrying', label: 'Retrying…' }
  }
  // The agent is done for now, and the reply stays open for a command that went on in the background.
  if (step?.kind === 'command') return { kind: 'command', label: 'Waiting for', detail: cutDetail(commandLabel(step.command)) || 'a command' }
  const last = replies.filter((item) => !item.steering).at(-1)
  // Subagents still starting have no row yet: the line stands for them until each has a name.
  const spawning = replies.filter((item) => isSubagentItem(item) && !subagentStarted(item)).length
  if (spawning) return { kind: 'preparing-tool', label: spawning === 1 ? 'Starting subagent…' : `Starting ${spawning} subagents…` }
  const running = replies.filter(isRunningCall)
  if (running.length) {
    const named = last && isRunningCall(last) ? last : running.at(-1)!
    return { ...toolProgress(named), ...(running.length > 1 ? { more: running.length - 1 } : {}) }
  }
  if (isLiveThought(last) || step?.kind === 'reasoning') return { kind: 'thinking', label: 'Thinking…' }
  // One that was stopped part way did not do it.
  if (last?.tool && !last.tool.interrupted && isActivity(last)) return finishedCall(last as ChatItem & { tool: ChatToolCall })
  if (setup || step?.kind === 'starting') return { kind: 'starting', label: startingLabel(setup) }
  if (step?.kind === 'waiting') return WAITING
  // The words being written are on screen, and say it themselves, also while the turn wraps up under them.
  const writes = last?.role === 'assistant' && (last.kind ?? 'message') === 'message' && !!last.text.trim()
  switch (phase) {
    case 'streaming':
      if (writes) return null
      // Under a steer it has read, the answer to that is what is waited for.
      return last?.role === 'user' ? WAITING : { kind: 'writing', label: 'Writing…' }
    case 'tool_running':
      return { kind: 'running-tool', label: 'Running tools…' }
    case 'finalizing':
      return writes ? null : { kind: 'finishing', label: 'Thinking…' }
    case 'thinking':
      return replies.length ? { kind: 'thinking', label: 'Thinking…' } : WAITING
    case 'queued':
      return { kind: 'starting', label: startingLabel(undefined) }
  }
  return replies.length && !starting ? { kind: 'thinking', label: 'Thinking…' } : { kind: 'starting', label: startingLabel(undefined) }
}

/** What a screen reader hears of a step: a few calm words, never a countdown (turn-progress.tsx `announcementOf`). */
export function progressWords(progress: TurnProgress | null | undefined): string {
  if (!progress) return ''
  if (progress.kind === 'retrying') return 'Retrying'
  const words = progress.label.replace(/…$/, '')
  return progress.detail ? `${words} ${progress.detail}` : words
}

export interface FileEdit {
  path: string
  added: number
  removed: number
}

/** Files the turn's finished Edit and Write calls changed, with line counts. */
export function turnEdits(replies: ChatItem[]): { files: FileEdit[]; added: number; removed: number } | undefined {
  const byPath = new Map<string, FileEdit>()
  for (const item of replies) {
    const tool = item.tool
    if (!tool || item.status !== 'done' || (tool.name !== 'Edit' && tool.name !== 'Write')) continue
    const path = filePathOf(tool.input)
    if (!path) continue
    const { added, removed } = diffStats(editDiff(tool))
    const shown = displayPath(path)
    const entry = byPath.get(shown) ?? { path: shown, added: 0, removed: 0 }
    entry.added += added
    entry.removed += removed
    byPath.set(shown, entry)
  }
  if (!byPath.size) return undefined
  const files = [...byPath.values()]
  return {
    files,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
  }
}

// ---- Durations and times (message-list.tsx, utils/assistantMessageActions.ts) ----

function durationParts(ms: number): { hours: number; minutes: number; seconds: number } {
  const total = Math.max(0, Math.floor(ms / 1000))
  return { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60 }
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** "12s", "4m 12s", "4m", "1h 2m", "1h": seconds only under an hour (utils/responseTimeline.ts). */
export function formatDurationShort(ms: number): string {
  const { hours, minutes, seconds } = durationParts(ms)
  if (hours) return minutes ? `${hours}h ${minutes}m` : `${hours}h`
  if (minutes) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`
  return `${seconds}s`
}

/** A finished span: "<1s" under a second (work a steer followed at once is not "0s"), else the short form. */
export const formatSpanShort = (ms: number): string => (ms < 1000 ? '<1s' : formatDurationShort(ms))

/** "1 hour and 2 minutes", "4 minutes and 12 seconds": the short form spelled out, for screen readers and tooltips. */
export function formatDurationLong(ms: number): string {
  if (ms < 1000) return 'less than a second'
  const { hours, minutes, seconds } = durationParts(ms)
  if (hours) return minutes ? `${plural(hours, 'hour')} and ${plural(minutes, 'minute')}` : plural(hours, 'hour')
  if (minutes) return seconds ? `${plural(minutes, 'minute')} and ${plural(seconds, 'second')}` : plural(minutes, 'minute')
  return plural(seconds, 'second')
}

/** "Working · 4m 12s" while a turn runs. */
export const formatWorkingFor = (ms: number): string => `Working · ${formatDurationShort(ms)}`

/** "Worked for 4m 12s" under a finished turn; "Continued for 12s" over what a wake-up made it say after that. */
export const formatWorkedFor = (ms: number, continued = false): string => `${continued ? 'Continued' : 'Worked'} for ${formatSpanShort(ms)}`

/** "12s" or "2m 5s", for subagent cards. */
export function formatElapsed(ms: number): string {
  const { hours, minutes, seconds } = durationParts(ms)
  if (hours) return `${hours}h ${minutes}m`
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`
}

export type SubagentState = 'starting' | 'working' | 'done' | 'failed' | 'interrupted' | 'limited'

/**
 * A runtime's own subagent call (Claude Code's Task / Agent) in its state. A call still open after its turn ended was
 * cut off, unless it runs in the background: then it still works, and never flashes done.
 */
export function subagentState(item: ChatItem, turnLive: boolean): SubagentState {
  const state = toolState(item, turnLive)
  // A usage limit is a wait the computer sees through, not a failure (the desktop's "Subagent hit a usage limit").
  if (state === 'error') return item.tool && subagentHitLimit(item.tool) ? 'limited' : 'failed'
  if (state === 'done') return 'done'
  const input = item.tool?.input ?? {}
  if (state === 'interrupted') return input.run_in_background === true ? 'working' : 'interrupted'
  return str(input.description).trim() ? 'working' : 'starting'
}

/** Whether a subagent's result says it stopped at a provider's usage limit. */
function subagentHitLimit(tool: ChatToolCall): boolean {
  const report = rawSubagentReport(tool)
  return /provider_usage_limit/.test(report) || isUsageLimitError({ message: report })
}

/** Whether a subagent call has a name to show: until then the turn's live line says "Starting subagent…". */
export const subagentStarted = (item: ChatItem): boolean => !!str(item.tool?.input?.description).trim() || item.status !== 'streaming'

/** How long a finished subagent ran, when its result says. */
export function subagentDuration(tool: ChatToolCall): number | undefined {
  const output = isObject(tool.output) ? tool.output : undefined
  const ms = output?.totalDurationMs ?? output?.durationMs ?? output?.duration_ms
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined
}

/** A subagent's report as Markdown with its line breaks: text blocks join by lines, not run together. */
export function subagentReport(tool: ChatToolCall): string {
  // Claude Code ends a report with the id to resume the agent by; it is not part of what the agent said.
  return rawSubagentReport(tool).replace(/\n*^agentId: \S+ \(for resuming[^)]*\)\s*$/m, '').trim()
}

function rawSubagentReport(tool: ChatToolCall): string {
  const output = tool.output
  if (typeof output === 'string') return output.trim()
  const blocks = Array.isArray(output) ? output : isObject(output) && Array.isArray(output.content) ? output.content : undefined
  if (blocks) {
    const text = blocks
      .filter((block) => isObject(block) && block.type === 'text' && typeof block.text === 'string')
      .map((block) => (block as { text: string }).text.trim())
      .filter(Boolean)
      .join('\n\n')
    if (text) return text
  }
  if (isObject(output)) return (str(output.summary) || str(output.result) || str(output.text)).trim()
  return ''
}

/** A report as one line of plain text: no fences, rules, table dividers, list marks, headings or inline marks. */
export function plainResultText(markdown: string): string {
  const words: string[] = []
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    let line = raw.trim()
    if (/^(`{3,}|~{3,})/.test(line) || /^([-*_]\s*){3,}$/.test(line) || /^\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?$/.test(line)) continue
    line = line
      .replace(/^(>\s?)+/, '')
      .replace(/^#{1,6}\s+/, '')
      .replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, '')
    if (line.startsWith('|'))
      line = line
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(' · ')
    line = stripInlineMarkdown(line).replace(/(\*\*|__)/g, '').trim()
    if (line) words.push(line)
  }
  return words.join(' ').replace(/\s+/g, ' ').trim()
}

/** "3:04 PM" today, otherwise "Oct 3". */
// Made once: a formatter costs far more to make than to use, and every message row shows a time.
let timeOfDay: Intl.DateTimeFormat | undefined
let dayOfYear: Intl.DateTimeFormat | undefined

export function formatTimestamp(at: number, now = Date.now()): string {
  if (!at) return ''
  const date = new Date(at)
  const today = new Date(now)
  const sameDay =
    date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
  return sameDay
    ? (timeOfDay ??= new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })).format(date)
    : (dayOfYear ??= new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })).format(date)
}

export function formatResponseTime(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'Unavailable'
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s`
}

export function formatTokens(tokens?: number): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return 'Unavailable'
  return new Intl.NumberFormat().format(Math.round(tokens))
}

export function formatTokensPerSecond(rate?: number): string {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) return 'Unavailable'
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(rate)
}

interface ThreadImage { src: string; name: string }

/** One message's pictures. An item that changes is a new object, so each is read once, not with every word of a reply. */
const imagesOfItem = new WeakMap<ChatItem, readonly ThreadImage[]>()

function itemImages(item: ChatItem, safe: (href: string) => string | undefined): readonly ThreadImage[] {
  const known = imagesOfItem.get(item)
  if (known) return known
  const out: ThreadImage[] = []
  for (const image of item.images ?? []) if (image.data) out.push({ src: `data:${image.mimeType};base64,${image.data}`, name: image.name })
  if (item.role === 'assistant' && item.kind === 'message') {
    const texts = item.parts ? item.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])) : [item.text]
    for (const text of texts)
      for (const match of text.matchAll(PICTURE)) {
        // A picture file on the computer stays named by its path: the viewer opens it once read (replyImageSources.ts).
        const src = safe(match[2]) ?? galleryPictureSource(match[2])
        if (src && !src.startsWith('mailto:')) out.push({ src, name: match[1].trim() || 'Image' })
      }
  }
  imagesOfItem.set(item, out)
  return out
}

/** Every image the thread shows, in order: prompt attachments, then images in replies (image-sources.ts). */
export function threadImages(items: ChatItem[], safe: (href: string) => string | undefined): ThreadImage[] {
  const out: ThreadImage[] = []
  const seen = new Set<string>()
  for (const item of items)
    for (const image of itemImages(item, safe)) {
      if (seen.has(image.src)) continue
      seen.add(image.src)
      out.push(image)
    }
  return out
}
