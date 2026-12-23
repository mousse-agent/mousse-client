// Reads an approval's prompt into the parts a card can show. The computer sends one text: sometimes a line saying why it
// asks, then the question, then what would run, which for many tools is the call's arguments as JSON
// (mousse ClaudeSubscriptionProviderService, CodexProviderService, mcp/relay). Nothing in it is dropped: text that is
// not such JSON shows as it came, and every argument shows.
import type { AnsweredQuestion, PendingQuestionOption, PendingQuestions } from '../../connection/types'
import { languageForPath } from './useHighlight'

export interface ApprovalPrompt {
  /** The question: "Allow Claude Code to run a command (Bash)?". */
  title: string
  /** Why it asks, when the prompt opens with that. */
  reason?: string
  /** What it would run or touch: the command, the file, or the rest of the prompt as it came. */
  main?: string
  /** `main` is one of the call's arguments: a command, a path or an address on its own. */
  argument?: boolean
  /** The call's other arguments, each with its name. */
  fields: Array<{ name: string; value: string }>
  /** The computer cut a long request short: its end is not here. */
  cut?: boolean
}

/** The argument that says most about a call, shown first and without its name. */
const MAIN_ARGUMENTS = ['command', 'file_path', 'notebook_path', 'path', 'url']

/** Claude Code's own reason, which the computer writes above the question. */
const REASON_LINE = /^Claude Code asks (?:even in Full access|for this itself)\b/

export function readApprovalPrompt(prompt: string): ApprovalPrompt {
  let lines = prompt.trim().split('\n')
  let reason: string | undefined
  if (lines.length > 1 && REASON_LINE.test(lines[0]!)) {
    reason = lines[0]!.trim()
    lines = lines.slice(1)
  }
  const title = lines[0] ?? ''
  const detail = lines.slice(1).join('\n').trim()
  const base = { title, ...(reason ? { reason } : {}) }
  const read = detail.startsWith('{') ? readArguments(detail) : undefined
  if (!read) return { ...base, ...(detail ? { main: detail } : {}), fields: [] }
  const entries = Object.entries(read.args)
  const mainName = MAIN_ARGUMENTS.find((name) => typeof read.args[name] === 'string' && read.args[name] !== '')
  return {
    ...base,
    ...(mainName ? { main: read.args[mainName] as string, argument: true } : {}),
    fields: entries
      .filter(([name]) => name !== mainName)
      .map(([name, value]) => ({ name, value: typeof value === 'string' ? value : JSON.stringify(value, null, 2) })),
    ...(read.cut ? { cut: true } : {}),
  }
}

type Arguments = Record<string, unknown>

function parseObject(text: string): Arguments | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Arguments) : undefined
  } catch {
    return undefined
  }
}

/** The arguments of a call written as JSON, also when the computer cut the text part way. Undefined when it is not that. */
function readArguments(text: string): { args: Arguments; cut?: true } | undefined {
  const whole = parseObject(text)
  if (whole) return Object.keys(whole).length ? { args: whole } : undefined
  // Close what the cut left open: the string being written, then each object and list around it.
  const closers: string[] = []
  let inString = false
  let lastComma = -1
  let end = text.length
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!
    if (inString) {
      if (char === '\\') {
        // An escape cut in half (`\` or `\u12`) goes with the cut.
        const size = text[at + 1] === 'u' ? 6 : 2
        if (at + size > text.length) {
          end = at
          break
        }
        at += size - 1
      } else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '{' || char === '[') closers.unshift(char === '{' ? '}' : ']')
    else if (char === '}' || char === ']') closers.shift()
    else if (char === ',' && closers.length === 1) lastComma = at
  }
  if (!closers.length) return undefined
  const closed = `${text.slice(0, end)}${inString ? '"' : ''}${closers.join('')}`
  // Cut in a name or before its value: that argument goes too.
  const args = parseObject(closed) ?? (lastComma > 0 ? parseObject(`${text.slice(0, lastComma)}}`) : undefined)
  return args && Object.keys(args).length ? { args, cut: true } : undefined
}

/** "Allow Claude Code to run a command (Bash)?" as a heading: "Run this command?". Other words stay as they came. */
export function approvalHeading(title: string): string {
  const what = /^Allow [^?\n]{1,40}? to ((?:run|edit|write|read|use|watch|change) [^\n]*\?)$/.exec(title)?.[1]
  if (!what) return title
  const plain = what.replace(/^run a command \([^()]*\)\?$/, 'run this command?').replace(/^edit files \([^()]*\)\?$/, 'edit this file?')
  return plain[0]!.toUpperCase() + plain.slice(1)
}

/** What the request is about, split so that only code is coloured. The two parts together are `prompt.main`. */
export function approvalCode(prompt: ApprovalPrompt): { code: string; language?: string; rest: string } {
  const main = prompt.main ?? ''
  const plain = { code: main, rest: '' }
  const shell = /\bcommand\b[^?]*\?$/.test(prompt.title) && !/powershell/i.test(prompt.title)
  if (!shell) return plain
  if (prompt.argument) return { ...plain, language: 'bash' }
  // Codex writes the command, then "in <folder>" and its reason: words, not code.
  const lines = main.split('\n')
  let folder = lines.length - 1
  while (folder > 0 && !/^in (?:[/~]|[A-Za-z]:\\)/.test(lines[folder]!)) folder -= 1
  if (folder > 0) return { code: lines.slice(0, folder).join('\n'), language: 'bash', rest: `\n${lines.slice(folder).join('\n')}` }
  return lines.length === 1 ? { ...plain, language: 'bash' } : plain
}

/** The language of one of the call's other arguments: an edit's text is in its file's language. */
export function fieldLanguage(prompt: ApprovalPrompt, name: string): string | undefined {
  return prompt.argument && ['old_string', 'new_string', 'content', 'new_source'].includes(name) ? languageForPath(prompt.main ?? '') : undefined
}

const REFUSES = /^(?:reject|deny|don['’]t allow)\b/i

/** What an option does. An older computer sends only its words. */
export function optionRefuses(option: PendingQuestionOption): boolean {
  return option.decision ? option.decision === 'reject' : REFUSES.test(option.id) || REFUSES.test(option.label)
}

/** One request to allow or refuse something, not a question the agent asks: it is answered with one tap. */
export function isApprovalRequest(pending: PendingQuestions): boolean {
  if (pending.questions.length !== 1) return false
  const { id, options } = pending.questions[0]!
  if (!options.length) return false
  return id === 'approval' || !!pending.approval || (options.some((option) => option.decision === 'allow') && options.some((option) => option.decision === 'reject'))
}

/** The lines under a waiting approval: why it asks, and what answering does once the process that asked is gone. */
export function approvalNotes(pending: PendingQuestions, prompt: ApprovalPrompt): string[] {
  const notes: string[] = []
  const reason = pending.approval?.reason ?? prompt.reason
  // A provider's own reason may be in the text above already.
  if (reason && !prompt.main?.includes(reason)) notes.push(reason)
  if (pending.approval?.continues) {
    const tools = pending.approval.uncertainTools
    notes.push(tools ? `The agent's process ended; ${tools.join(', ') || 'a tool'} may already have run. Answering continues the thread.` : "The agent's process ended. Answering continues the thread.")
  }
  if (prompt.cut) notes.push('This request is cut short here. Read all of it on the computer.')
  return notes
}

/** What the row says once an approval got its answer, by the label the computer gave the option. */
const DECIDED: Record<string, string> = {
  'Allow once': 'Allowed once',
  'Always for this thread': 'Always allowed',
  'Allow this action': 'Allowed',
  'Allow this change': 'Allowed',
  'Allow this edit': 'Allowed',
  Approve: 'Approved',
  Reject: 'Rejected',
  Deny: 'Denied',
}

export interface AnsweredApproval {
  /** "Allowed once", "Rejected". */
  decision: string
  /** The command or file on one line, else what was asked. */
  subject: string
  /** The subject is a command or a path. */
  code: boolean
  prompt: ApprovalPrompt
}

/** An answered approval, or undefined for a question the agent asked. The transcript keeps only words, so both are told by them. */
export function answeredApproval(question: AnsweredQuestion): AnsweredApproval | undefined {
  const decision = question.chosen.length === 1 && !question.reply && Object.hasOwn(DECIDED, question.chosen[0]!) ? DECIDED[question.chosen[0]!] : undefined
  if (!decision) return undefined
  const prompt = readApprovalPrompt(question.prompt)
  // Text that did not come as arguments may open with more than a command: only a question about one says it does.
  const code = !!prompt.main && (prompt.argument || /\bcommand\b[^?]*\?$/.test(prompt.title))
  const subject = code ? prompt.main!.replace(/\s+/g, ' ').trim() : prompt.title
  return { decision, subject, code, prompt }
}
