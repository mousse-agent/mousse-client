// Maps the desktop's ChatMessage rows into the phone's ChatItems the same way the desktop's
// renderer adapter does (mousse/src/renderer/chat/adapters/mousseToUI.ts): tool names are
// normalized, composer markers are lifted out of user text, consecutive thoughts merge and
// repeated assistant text folds. Everything here reads untrusted JSON from the computer.
import { noticeOf, sentByAgent } from './mousseNotices'
import { publishedAppletParts, streamingAppletParts } from './applets'
import { replyWords } from './chatOnly'
import type {
  AnsweredQuestion,
  ChatImage,
  ChatItem,
  ChatItemKind,
  ChatPart,
  ChatReference,
  ChatResponseMeta,
  ChatToolCall,
  PendingApprovalInfo,
  PendingQuestion,
  PendingQuestions,
  TurnEnd,
} from './types'
import type { DesktopMessage } from './threadProjection'
import { handedFilesOf } from './handedFiles'
import { isSecretRequestCall } from './secretRequests'
import { shownPictureSizes } from './pictureSizes'
import { replaceAttachedFilesMarkers, type AttachedFileEntry } from './attachedFilesMarker'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const finite = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

const TOOL_KINDS = new Set(['thinking', 'tool_call', 'mcp_tool_call', 'mcp_tool_result', 'skill_loaded', 'build_tool_call', 'build_tool_result'])

/** Same mapping as the desktop's normalizeToolName. */
export function normalizeToolName(rawName: string | undefined, kind?: string): string {
  const known = knownToolName(rawName)
  if (known) return known
  if (!rawName) return kind === 'mcp_tool_call' || kind === 'mcp_tool_result' ? 'Mcp' : 'Generic'
  // Already-PascalCase names (Bash, Grep, ...) stay; others start with a capital.
  if (/^[A-Z][A-Za-z]*$/.test(rawName)) return rawName
  return rawName.charAt(0).toUpperCase() + rawName.slice(1)
}

/** The card name a tool name maps to ("ls" is `Glob`, "read_file" is `Read`), or undefined for one it does not know. */
export function knownToolName(rawName: string | undefined): string | undefined {
  const lower = (rawName ?? '').toLowerCase().replace(/[^a-z]/g, '')
  switch (lower) {
    case 'read':
    case 'readfile':
      return 'Read'
    case 'edit':
    case 'notebookedit':
    case 'declarefiles':
      return 'Edit'
    case 'write':
      return 'Write'
    case 'bash':
    case 'bashoutput':
    case 'killshell':
      return 'Bash'
    case 'grep':
      return 'Grep'
    case 'glob':
    case 'find':
    case 'ls':
    case 'listdir':
      return 'Glob'
    case 'todo':
    case 'todowrite':
      return 'TodoWrite'
    case 'plan':
    case 'planwrite':
    case 'presentplan':
    case 'exitplanmode':
      return rawName === 'ExitPlanMode' ? 'ExitPlanMode' : 'PlanWrite'
    case 'websearch':
      return 'WebSearch'
    case 'webfetch':
      return 'WebFetch'
    case 'skill':
    case 'loadskill':
    case 'listskills':
      return 'Skill'
    case 'agent':
      return 'Agent'
    case 'task':
      return 'Task'
    case 'question':
      return 'Question'
    case 'createquickaction':
      return 'QuickAction'
    case 'thinking':
      return 'Thinking'
    case 'cloning':
      return 'cloning'
    default:
      return undefined
  }
}

const RICH_TOOLS = new Set([
  'Read', 'Edit', 'Write', 'Bash', 'Grep', 'Glob', 'TodoWrite', 'PlanWrite', 'ExitPlanMode',
  'WebSearch', 'WebFetch', 'Skill', 'Task', 'Agent', 'Question', 'Thinking', 'cloning', 'QuickAction', 'ToolSearch',
])

/** Built-in tools a runtime names in camel case: on an MCP-kind row without a server they keep that name. */
const BUILTIN_TOOL_NAMES = new Set(['TaskOutput', 'TaskStop', 'ListMcpResources', 'ListMcpResourcesTool', 'ReadMcpResource', 'ReadMcpResourceTool'])

/**
 * A title that is a tool's name rather than a sentence: a full MCP name (`mcp__mousse__thread_list`), a camel-case
 * name (`ToolSearch`, `WebFetch`) or a name the cards know (`Read`, `Bash`). A single word such as "Terminal" or
 * "Reading" is not one: it is guessed from its words.
 */
function titleIsToolName(title: string): boolean {
  return /^mcp__\w+$/.test(title) || /^[A-Z][a-z]+(?:[A-Z][a-z]*)+$/.test(title) || (/^\w+$/.test(title) && knownToolName(title) !== undefined)
}

/** A runtime's full MCP tool name (`mcp__<server>__<tool>`), split. */
function splitMcpName(rawName: string | undefined): { server: string; tool: string } | undefined {
  const match = rawName?.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/)
  return match ? { server: match[1], tool: match[2] } : undefined
}

function fallbackToolName(title: string, details: string[]): string | undefined {
  const named = details.find((line) => line.startsWith('Tool:'))?.replace('Tool:', '').trim().split(/\s+/)[0]
  if (named) return named
  const trimmed = title.trim()
  if (titleIsToolName(trimmed)) return trimmed
  // Older rows named only by a sentence: a guess from its words. A search is not guessed (a web search, a tool search
  // and a code search all say "search"): it stays a generic row rather than a wrong one.
  const lower = trimmed.toLowerCase()
  if (lower.includes('read')) return 'Read'
  if (lower.includes('edit')) return 'Edit'
  if (lower.includes('write') && !lower.includes('plan')) return 'Write'
  if (lower.includes('bash') || lower.includes('command') || lower.includes('terminal')) return 'Bash'
  if (lower.includes('grep')) return 'Grep'
  if (lower.includes('glob') || lower.includes('exploring files')) return 'Glob'
  if (lower.includes('todo')) return 'TodoWrite'
  if (lower.includes('quickaction') || lower.includes('quick action')) return 'QuickAction'
  if (lower.includes('plan')) return 'PlanWrite'
  if (lower.includes('webfetch') || lower.includes('fetch')) return 'WebFetch'
  if (lower.includes('skill')) return 'Skill'
  if (lower.includes('agent') || lower.includes('spawning')) return 'Agent'
  if (lower.includes('task')) return 'Task'
  return undefined
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{')) return undefined
  try {
    const value: unknown = JSON.parse(trimmed)
    return isObject(value) ? value : undefined
  } catch {
    return undefined
  }
}

function parseJson(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text
  try {
    return JSON.parse(trimmed)
  } catch {
    return text
  }
}

/** What a row's activity item says of its call: the card it draws as, its arguments, its output and its status. */
interface ActivityTool {
  /** The card a typed item draws as (`tool-Bash` for a command, whatever the runtime named the tool). */
  name?: string
  input?: Record<string, unknown>
  output?: Record<string, unknown>
  /** A typed item's own status: it, not the row's tool call, says whether the call runs, failed or was stopped. */
  status?: 'running' | 'failed' | 'interrupted' | 'done'
}

/**
 * What a row's activity item says of its call (desktop's mousseToUI `toolPart` and `activityPart`). The runtime's
 * boundary keeps a call's arguments there, so a row whose `toolCall` carries none still names its command, file,
 * search or subagent. A typed item (a command, a file change, a search, a web search, a to-do list, a subagent) also
 * names the card the row draws as and its status, as on the desktop: Codex's `shell` is a command, and a command
 * stopped part way says so. A generic item gives only its arguments. Undefined when the item says nothing a card reads.
 */
function activityTool(activity: unknown): ActivityTool | undefined {
  if (!isObject(activity)) return undefined
  const status = activity.status === 'running' ? 'running' : activity.status === 'failed' ? 'failed' : activity.status === 'interrupted' ? 'interrupted' : activity.status === 'completed' ? 'done' : undefined
  const running = status === 'running'
  const typed = (name: string, input: Record<string, unknown> | undefined, output?: Record<string, unknown>): ActivityTool => ({
    name,
    ...(input ? { input } : {}),
    ...(output ? { output } : {}),
    ...(status ? { status } : {}),
  })
  switch (activity.kind) {
    case 'command': {
      const command = str(activity.command)
      const cwd = str(activity.cwd)
      const text = str(activity.output)
      const exitCode = !running && typeof activity.exitCode === 'number' ? activity.exitCode : undefined
      const output = {
        ...(text ? { stdout: text } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(!running && typeof activity.durationMs === 'number' ? { durationMs: activity.durationMs } : {}),
        ...(activity.outputTruncated === true ? { truncated: true } : {}),
        ...(typeof activity.outputBytes === 'number' ? { bytes: activity.outputBytes } : {}),
      }
      return typed('Bash', command ? { command, ...(cwd ? { cwd } : {}) } : undefined, text || exitCode !== undefined ? output : undefined)
    }
    case 'file_change': {
      const changes = Array.isArray(activity.changes) ? activity.changes.filter(isObject) : []
      const first = changes[0] ? str(changes[0].path) : ''
      const write = changes.length > 0 && changes.every((change) => change.change === 'add')
      return typed(write ? 'Write' : 'Edit', first ? { file_path: first } : undefined)
    }
    case 'search': {
      const query = str(activity.query)
      const path = str(activity.path)
      return typed(activity.scope === 'code' ? 'Grep' : 'Glob', query ? { pattern: query, query, ...(path ? { path } : {}) } : undefined)
    }
    case 'web_search':
      return typed('WebSearch', str(activity.query) ? { query: str(activity.query) } : undefined)
    case 'todo':
      return typed('TodoWrite', Array.isArray(activity.items) ? { todos: activity.items } : undefined)
    case 'subagent': {
      // The fields a subagent card reads (desktop's `nativeSubagentInput`): a helper named only on its item still
      // shows its card, with its name, while it works.
      const input: Record<string, unknown> = {}
      if (str(activity.agentType)) input.subagent_type = str(activity.agentType)
      if (str(activity.model)) input.model = str(activity.model)
      if (str(activity.description)) input.description = str(activity.description)
      if (str(activity.prompt)) input.prompt = str(activity.prompt)
      if (str(activity.nativeId)) input.task_id = str(activity.nativeId)
      if (activity.background === true) input.run_in_background = true
      return typed(normalizeToolName(str(activity.toolName)) === 'Task' ? 'Task' : 'Agent', Object.keys(input).length ? input : undefined)
    }
    case 'generic':
      return isObject(activity.input) ? { input: activity.input } : undefined
    default:
      return undefined
  }
}

/** The status of a typed activity item, when the row has one (`activityTool`). */
export function activityStatusOf(message: DesktopMessage): ActivityTool['status'] {
  return activityTool(message.activity)?.status
}

function toolCall(message: DesktopMessage, kind: string): ChatToolCall | undefined {
  const raw = message.toolCall
  if (!isObject(raw)) return undefined
  const title = str(raw.title)
  const summary = str(raw.summary)
  const details = Array.isArray(raw.details) ? raw.details.filter((line): line is string => typeof line === 'string') : []
  let rawName = str(raw.toolName) || fallbackToolName(title, details)
  const mcpName = splitMcpName(rawName)
  let name = normalizeToolName(rawName, kind)
  const server = details.find((line) => line.startsWith('Server:'))?.replace('Server:', '').trim().split(/\s+/)[0] || mcpName?.server || undefined
  // MCP rows are MCP rows unless they carry a rich or built-in tool without a server (Pi/build tools). The full
  // `mcp__<server>__<tool>` name is an MCP tool whatever the row's kind.
  if (mcpName) {
    name = 'Mcp'
    rawName = mcpName.tool
  } else if ((kind === 'mcp_tool_call' || kind === 'mcp_tool_result') && (server || (!RICH_TOOLS.has(name) && !BUILTIN_TOOL_NAMES.has(rawName ?? '')))) name = 'Mcp'
  const response = str(raw.response)
  const typed = activityTool(message.activity)
  // A typed item names the card the row draws as, whatever the runtime called the tool (desktop's `activityPart`).
  if (typed?.name) name = typed.name
  const structured = isObject(raw.input) ? raw.input : (typed?.input ?? parseJsonObject(response))
  let input: Record<string, unknown> = structured ? { ...structured } : {}
  if (!structured) {
    const detail = (prefix: string) => details.find((line) => line.startsWith(prefix))?.slice(prefix.length).trim()
    if (name === 'Bash') input = { command: detail('Command:') ?? '' }
    else if (name === 'Read' || name === 'Edit' || name === 'Write')
      input = { file_path: detail('File:') ?? summary.match(/[^\s]+\.[a-z]{1,4}/i)?.[0] ?? '' }
    else if (name === 'Grep' || name === 'Glob' || name === 'WebSearch') {
      // A runtime that sends no arguments puts the tool's own name in the summary: that is not what it searched for.
      const query = summary === rawName ? '' : summary
      input = { pattern: query, query }
    }
  }
  // A running call's response is its arguments, never its output. A command's own item holds its output, as the
  // desktop shows it.
  const argsOnly = !!structured && raw.status === 'processing'
  const output = typed?.output ?? (argsOnly || !response ? undefined : parseJson(response))
  return {
    name,
    ...(rawName ? { rawName } : {}),
    ...(server ? { server } : {}),
    title,
    summary,
    details,
    input,
    ...(output !== undefined ? { output } : {}),
    // A call stopped part way says so, as the desktop's `withInterruption` does.
    ...(typed?.status === 'interrupted' ? { interrupted: true } : {}),
  }
}

// ---- User message markers (mousse/src/renderer/utils/messageAttachments.ts) ----

const REFERENCE_BLOCK = /\n?\[Mousse references data="([^"]+)"\]\n[\s\S]*?\n\[\/Mousse references\]\s*/g
const BROWSER_BLOCK = /\[Selected browser element\]\n([\s\S]*?)\n\[\/Selected browser element\]/g
const REFERENCE_KINDS = new Set(['file', 'project', 'thread', 'terminal', 'browser', 'agent'])

function cleanField(value: unknown, max = 4096): string | undefined {
  if (typeof value !== 'string') return undefined
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return clean && clean.length <= max ? clean : undefined
}

/** The words a message of pictures alone carries for the agent (the desktop's composer writes them too). */
export const IMAGE_ONLY_TEXT = '[Image attachment]'

/** A message's words as a person sees them beside its `images`: none when it is pictures alone. */
export function wordsBesideImages(text: string, images: readonly unknown[] | undefined): string {
  return images?.length && text.trim() === IMAGE_ONLY_TEXT ? '' : text
}

/** What shows of a message sent with `images`: its words, its other files, and what it points at. */
export function shownContent(content: string, images: readonly ChatImage[] = []): ReturnType<typeof parseUserContent> {
  if (!content.includes('[')) return { text: content, files: [], references: [] }
  const { text, files, references } = parseUserContent(content)
  const imageNames = new Set(images.map((image) => image.name))
  return { text: wordsBesideImages(text, images), files: files.filter((file) => !imageNames.has(file.name)), references }
}

/** Lifts references, attached-file markers, voice markers and browser element blocks out of user text. */
export function parseUserContent(content: string): { text: string; files: AttachedFileEntry[]; references: ChatReference[] } {
  const references: ChatReference[] = []
  const files: AttachedFileEntry[] = []
  let text = content.replace(REFERENCE_BLOCK, (_block, encoded: string) => {
    try {
      const values: unknown = JSON.parse(decodeURIComponent(encoded))
      if (Array.isArray(values))
        for (const value of values.slice(0, 100)) {
          if (!isObject(value) || !REFERENCE_KINDS.has(value.kind as string)) continue
          const title = cleanField(value.title, 512)
          if (!title) continue
          const path = cleanField(value.path)
          const url = cleanField(value.url)
          references.push({ kind: value.kind as string, title, ...(path ? { path } : {}), ...(url ? { url } : {}) })
        }
    } catch {
      // Malformed reference data stays hidden.
    }
    return '\n'
  })
  // Each file by its name, and its path on the computer when the marker gives one; a marker in a code block stays.
  text = replaceAttachedFilesMarkers(text, (entries) => {
    files.push(...entries)
    return ''
  })
  text = text.replace(/\[(?:Voice message \([^)]+\)(?:, )?)+\]/g, '')
  text = text.replace(BROWSER_BLOCK, (_match, body: string) => {
    const line = (prefix: string) => body.split('\n').find((entry) => entry.startsWith(prefix))?.slice(prefix.length)
    const label = line('Text: ')?.trim() || line('Accessible label: ')?.trim() || line('Element: ')?.match(/^<[^>\s]+>/)?.[0] || 'element'
    const url = cleanField(line('URL: '))
    references.push({ kind: 'browser', title: label.slice(0, 80), ...(url ? { url } : {}) })
    return ''
  })
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), files, references }
}

export function imagesOf(value: unknown): ChatImage[] {
  if (!Array.isArray(value)) return []
  const out: ChatImage[] = []
  for (const entry of value.slice(0, 32)) {
    if (!isObject(entry)) continue
    const mimeType = str(entry.mimeType)
    if (!/^image\/(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/i.test(mimeType)) continue
    // An image sent from a phone is kept as its data URL; the timeline keeps the bytes alone.
    const data = str(entry.data).replace(/^data:[^,]*;base64,/i, '')
    out.push({ name: str(entry.name) || 'image', mimeType, ...(data && /^[A-Za-z0-9+/=_-]+$/.test(data) ? { data } : {}) })
  }
  return out
}

function metaOf(value: unknown): ChatResponseMeta | undefined {
  if (!isObject(value)) return undefined
  const meta: ChatResponseMeta = {}
  if (str(value.modelName)) meta.modelName = str(value.modelName)
  if (finite(value.totalResponseTimeMs) !== undefined) meta.totalResponseTimeMs = finite(value.totalResponseTimeMs)
  if (finite(value.tokensUsed) !== undefined) meta.tokensUsed = finite(value.tokensUsed)
  if (finite(value.tokensPerSecond) !== undefined) meta.tokensPerSecond = finite(value.tokensPerSecond)
  return Object.keys(meta).length ? meta : undefined
}

function errorOf(value: unknown): { message: string; code?: string; resetsAt?: number; estimated?: boolean } | undefined {
  if (!value) return undefined
  if (typeof value === 'string') return { message: value }
  if (isObject(value)) {
    let message = str(value.message).trim() || 'The computer reported an error.'
    // The reference the error was logged under, when the message does not name it (mousseToUI.ts errorText).
    const supportId = isObject(value.details) ? str(value.details.supportId) : ''
    if (supportId && !message.includes(supportId)) message = `${message} Reference: ${supportId}`
    // A usage limit's reset (providerErrors.ts usageLimitError): when the run can go on, or Mousse's own guess.
    const details = isObject(value.details) ? value.details : undefined
    const resetsAt = details && typeof details.resetsAt === 'string' ? Date.parse(details.resetsAt) : NaN
    return {
      message,
      ...(str(value.code) ? { code: str(value.code) } : {}),
      ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
      ...(details?.estimated === true ? { estimated: true } : {}),
    }
  }
  return { message: 'The computer reported an error.' }
}

/** The transcript lines of a turn a Stop or a restart cut off; lines older than `turnEnd` are read by them. */
const TURN_STOPPED_TEXT = 'Turn stopped.'
const RESTART_INTERRUPTED_TEXT = 'Turn interrupted by a Mousse restart.'
const TURN_END_CAUSES = new Set(['user', 'agent', 'launcher', 'daemon_restart', 'crash'])

/** The form and names of a line of shared secrets; undefined without both. */
function secretShareOf(value: unknown): ChatItem['secretShare'] {
  if (!isObject(value) || typeof value.shareId !== 'string' || !value.shareId || !Array.isArray(value.names)) return undefined
  const names = value.names.filter((name): name is string => typeof name === 'string' && !!name)
  return names.length ? { shareId: value.shareId, names } : undefined
}

/** Why a Mousse line says its turn was cut off, or undefined when it says nothing of the kind. */
function turnEndOf(message: DesktopMessage): TurnEnd | undefined {
  const end = message.turnEnd
  if (isObject(end) && TURN_END_CAUSES.has(str(end.cause))) {
    const tools = Array.isArray(end.tools) ? end.tools.filter((tool): tool is string => typeof tool === 'string').slice(0, 20) : []
    return { cause: str(end.cause) as TurnEnd['cause'], ...(tools.length ? { tools } : {}) }
  }
  if (message.content === TURN_STOPPED_TEXT) return { cause: 'user' }
  if (message.content === RESTART_INTERRUPTED_TEXT) return { cause: 'daemon_restart' }
  return undefined
}

/** A reasoning level as the desktop names it (shared/modelVariants.ts formatEffortLabel): "High", "XHigh". */
const effortLabel = (effort: string): string => (effort === 'xhigh' ? 'XHigh' : effort.charAt(0).toUpperCase() + effort.slice(1))

/** A model's name from its id when nothing names it ("gemini-4-neon" reads "Gemini 4 Neon"). */
const nameFromId = (id: string): string =>
  (id.split('/').pop() ?? id).split(/[-_\s]+/).filter(Boolean).map((word) => (/^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1))).join(' ')

/**
 * A model as the desktop's transcript names it (shared/modelChoice.ts modelLabel): the name the computer stored with
 * the switch ("Claude Opus 5.5"), else one made from its id, then its reasoning level: "Claude Opus 5.5 · High".
 */
const modelLabel = (value: unknown): string => {
  if (!isObject(value)) return ''
  const name = str(value.name).trim() || nameFromId(str(value.model))
  const effort = str(value.effort)
  return name && effort && effort !== 'off' ? `${name} · ${effortLabel(effort)}` : name
}

/**
 * What a handoff marker says (message-list.tsx ContextHandoffMarker): a thread transfer names its source ("Forked from
 * Draft"), a switch of only the reasoning level is "Reasoning" from one level to the other, any other is "Model changed".
 */
function handoffOf(handoff: Record<string, unknown>, text: string): NonNullable<ChatItem['handoff']> {
  const from = isObject(handoff.from) ? handoff.from : {}
  const to = isObject(handoff.to) ? handoff.to : {}
  const transfer = handoff.transfer === 'fork' || handoff.transfer === 'merge_back' ? handoff.transfer : undefined
  const sameModel = str(from.provider) === str(to.provider) && str(from.model) === str(to.model)
  if (!transfer && sameModel && str(from.effort) !== str(to.effort)) {
    const level = (value: unknown) => (str(value) ? effortLabel(str(value)) : 'Default')
    return { status: 'Reasoning', from: level(from.effort), to: level(to.effort) }
  }
  const status = transfer ? text.trim() || (transfer === 'fork' ? 'Forked' : 'Merged back') : 'Model changed'
  // A transfer that kept the model names it once.
  return { status, ...(sameModel ? {} : { from: modelLabel(from) }), to: modelLabel(to), ...(transfer ? { transfer } : {}) }
}

/** From when to when a call that waits on the person ran; undefined for an ended one saved without its end. */
function callTimes(activity: unknown, createdAt: number, running: boolean): ChatItem['waited'] {
  const typed = isObject(activity) ? activity : {}
  const started = Date.parse(str(typed.startedAt))
  const from = Number.isFinite(started) ? started : createdAt
  if (running) return { from }
  const to = Date.parse(str(typed.endedAt))
  return to > from ? { from, to } : undefined
}

/** One desktop message as a phone item, following the desktop adapter. Hidden or empty rows map to nothing. */
export function toChatItem(message: DesktopMessage): ChatItem | undefined {
  if (message.hidden) return undefined
  const kind = str(message.kind)
  const createdAt = Date.parse(message.timestamp)
  const endedAt = Date.parse(str(message.completedAt))
  // The provider a user message's turn ran on, so the turn's subagent rows keep its logo after the thread switches.
  const ranOn = message.role === 'user' && isObject(message.modelSelection) ? str(message.modelSelection.provider).trim() : ''
  const base = {
    id: message.id,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    ...(Number.isFinite(endedAt) ? { endedAt } : {}),
    ...(str(message.turnId) ? { turnId: str(message.turnId) } : {}),
    ...(message.incomplete === true ? { incomplete: true } : {}),
    ...(ranOn ? { modelProvider: ranOn } : {}),
  }
  const error = errorOf(message.error)
  const streaming = message.streaming === true

  if (kind === 'thinking' && isObject(message.thinking)) {
    const text = str(message.thinking.content)
    const pending = message.thinking.status === 'processing' || streaming
    return { ...base, role: 'assistant', kind: 'thinking', text, status: pending ? 'streaming' : 'done' }
  }

  if (kind === 'plan_card' && isObject(message.planCard)) {
    const request = str(message.planCard.originalRequest).trim() || 'Implementation plan'
    const markdown = str(message.planCard.planMarkdown).trim() || message.content.trim() || 'No plan generated.'
    const title = request.length > 90 ? `${request.slice(0, 87)}…` : request
    return {
      ...base,
      role: 'assistant',
      kind: 'plan',
      text: markdown,
      plan: { title, markdown, request },
      status: streaming ? 'streaming' : 'done',
    }
  }

  if (TOOL_KINDS.has(kind) || (!kind && isObject(message.toolCall))) {
    const tool = toolCall(message, kind)
    if (tool) {
      const raw = message.toolCall!
      // A typed item's own status wins over the row's tool call, as on the desktop.
      const typedStatus = activityStatusOf(message)
      const failed = typedStatus ? typedStatus === 'failed' : /returned an error/i.test(tool.summary) || raw.status === 'error' || raw.status === 'failed'
      const running = typedStatus ? typedStatus === 'running' : raw.status === 'processing' || raw.status === 'running' || raw.status === 'pending' || streaming
      const item: ChatItem = {
        ...base,
        role: 'tool',
        kind: 'tool',
        text: [tool.title, tool.summary].filter((part) => part.trim()).join('\n'),
        toolName: tool.name,
        tool,
        status: failed ? 'error' : running ? 'streaming' : 'done',
      }
      const waited = isSecretRequestCall(item) ? callTimes(message.activity, base.createdAt, running) : undefined
      return waited ? { ...item, waited } : item
    }
  }

  if (kind === 'context_handoff' && isObject(message.contextHandoff)) {
    const providerOf = (side: unknown) => (isObject(side) ? str(side.provider).trim() : '')
    const from = providerOf(message.contextHandoff.from)
    const to = providerOf(message.contextHandoff.to)
    return {
      ...base,
      role: 'system',
      kind: 'handoff',
      text: message.content,
      handoff: handoffOf(message.contextHandoff, message.content),
      ...(to ? { modelProvider: to } : {}),
      ...(from ? { switchedFrom: from } : {}),
      status: 'done',
    }
  }

  if (kind === 'progress' || kind === 'warning' || kind === 'context_compaction') {
    const itemKind: ChatItemKind = kind === 'context_compaction' ? 'compaction' : kind
    if (!message.content.trim() && itemKind !== 'compaction') return undefined
    const manual = itemKind === 'compaction' && isObject(message.compaction) && message.compaction.manual === true
    return { ...base, role: 'system', kind: itemKind, text: message.content, status: streaming ? 'streaming' : 'done', ...(manual ? { compactionManual: true } : {}) }
  }

  // The line a Stop, a restart or a crash wrote as it cut the turn off: a marker the turn's Worked line reads.
  const turnEnd = message.role === 'system' ? turnEndOf(message) : undefined
  if (turnEnd) return { ...base, role: 'system', kind: 'message', text: message.content, status: 'done', turnEnd }

  // The secrets the person shared with `/secform`: a chip with their names. The line's own words are for the agent.
  const secretShare = message.role === 'system' ? secretShareOf(message.secretShare) : undefined
  if (secretShare) return { ...base, role: 'system', kind: 'message', text: message.content, status: 'done', secretShare }

  // `/clear`: a line where the agent's memory of the thread starts anew.
  if (message.kind === 'context_cleared') return { ...base, role: 'system', kind: 'message', text: message.content, status: 'done' }

  // What changed on the pull request the thread watches, in the words for a person.
  if (message.role === 'system' && typeof message.noticeLine === 'string' && message.noticeLine) return { ...base, role: 'system', kind: 'message', text: message.noticeLine, status: 'done', meanwhile: true }

  // Mousse's other lines are kept for agents (thread_read) and not shown, as on the desktop (mousseToUI.ts and
  // OrchestratorService.addSystemMessage): "Created thread «…» in project …", "Changed by an agent in thread «…»". The
  // agent's own reply names what it did. A line with an error, or the names of secrets the person shared, still shows.
  if (message.role === 'system' && !error && !isObject(message.secretShare) && !isObject(message.ownerRelay)) return undefined

  // What the person answered is a step of the agent's turn, not a message of theirs (mousseToUI.ts). An older computer
  // sends only the `Q:`/`A:` text, which stays a message: typed text can look the same, so it is not parsed.
  const answered = message.role === 'user' ? answeredQuestionsOf(message.questionAnswers) : []
  if (answered.length) {
    const sent = imagesOf(message.images)
    const askedAt = Date.parse(str(message.askedAt))
    return {
      ...base,
      ...(Number.isFinite(askedAt) ? { waited: { from: askedAt, to: base.createdAt } } : {}),
      role: 'tool',
      kind: 'tool',
      text: message.content,
      toolName: 'QuestionAnswers',
      tool: { name: 'QuestionAnswers', title: 'Answered', summary: '', details: [], input: { questions: answered } },
      status: 'done',
      ...(sent.length ? { images: sent } : {}),
    }
  }

  // Mousse's notices to the agent show as rows drawn from what they carry (mousse/src/renderer/chat/adapters/mousseToUI.ts).
  const notice = message.role === 'user' ? noticeOf(message) : undefined
  if (notice === 'answers') return undefined
  if (notice || (message.role === 'user' && /^\s*<mousse_notice(?![\w-])/i.test(message.content)))
    return { ...base, role: 'user', kind: 'message', text: message.content, status: 'done', ...(notice ? { notice } : {}), ...(message.steered === true ? { steered: true } : {}) }

  // Plain user / assistant / system text.
  if (message.role === 'assistant' && streaming && !message.content.trim() && !error) return undefined
  // Another thread's agent's message: its words, without the header and closing line Mousse wrote for the model.
  const sent = message.role === 'user' ? sentByAgent(message.content, message.origin) : undefined
  const agent = sent?.origin
  let text = sent ? sent.words : message.content
  let files: AttachedFileEntry[] = []
  let references: ChatReference[] = []
  const images = imagesOf(message.images)
  if (message.role === 'user') ({ text, files, references } = shownContent(text, images))
  let parts: ChatPart[] | undefined
  let voiceText: string | undefined
  if (message.role === 'assistant') {
    text = text.replace(/(?:[ \t]*\r?\n)*[ \t]*\(Stopped\)\s*$/u, '')
    // Like the desktop: applets run only once the reply is finished and the computer published them.
    parts = streaming ? (text.includes('mousse-applet') ? streamingAppletParts(text) : undefined) : publishedAppletParts(message.content, message.presentationParts)
    if (parts && !parts.some((part) => part.type !== 'text')) parts = undefined
    // Chat-only blocks are shown as the rest of the reply, and kept out of what voice chat says.
    const words = (parts ?? [{ type: 'text' as const, text }]).map((part) => (part.type === 'text' ? replyWords(part.text, streaming) : { text: '' }))
    const joined = (pieces: string[]) => (parts ? pieces.join('').replace(/\n{3,}/g, '\n\n').trim() : pieces.join(''))
    text = joined(words.map((piece) => piece.text))
    // Not tidied as the shown text is: voice chat goes on only from the exact words it has begun to read.
    const said = words.map((piece) => piece.voiceText ?? piece.text).join('')
    if (words.some((piece) => piece.voiceText !== undefined) || said.trimEnd() !== text.trimEnd()) voiceText = said
    parts = parts?.map((part, index) => (part.type === 'text' ? { ...part, text: words[index]!.text } : part))
  }
  const handedFiles = handedFilesOf(message.role === 'assistant' ? message.handedFiles ?? message.attachments : message.attachments)
  if (!text.trim() && !parts && !images.length && !files.length && !references.length && !handedFiles.length && !error) return undefined
  const meta = message.role === 'assistant' ? metaOf(message.responseMetadata) : undefined
  const pictures = message.role === 'assistant' ? shownPictureSizes(message.shownPictures) : undefined
  return {
    ...base,
    role: message.role,
    kind: 'message',
    text,
    ...(voiceText !== undefined ? { voiceText } : {}),
    status: error ? 'error' : streaming ? 'streaming' : 'done',
    ...(images.length ? { images } : {}),
    ...(handedFiles.length ? { handedFiles } : {}),
    ...(pictures ? { pictures } : {}),
    ...(files.length ? { files } : {}),
    ...(references.length ? { references } : {}),
    ...(error ? { error } : {}),
    ...(meta ? { meta } : {}),
    ...(parts ? { parts } : {}),
    ...(message.role === 'user' && message.steered === true ? { steered: true, ...steerItemOf(message) } : {}),
    ...(message.role === 'user' && typeof message.queueItemId === 'string' && message.queueItemId ? { queueItemId: message.queueItemId } : {}),
    ...(agent ? { agent } : {}),
  }
}

/** The queue item a steered message is the copy of, when the computer names it: a steer sent here knows its copy by it. */
function steerItemOf(message: DesktopMessage): Pick<ChatItem, 'steerItemId'> {
  return typeof message.steerItemId === 'string' && message.steerItemId ? { steerItemId: message.steerItemId } : {}
}

/** Thoughts merged before, by the two that were: the same two give the same item, so a row no word changed is not drawn again. */
const mergedThoughts = new WeakMap<ChatItem, WeakMap<ChatItem, ChatItem>>()

function mergeThoughts(first: ChatItem, next: ChatItem): ChatItem {
  const known = mergedThoughts.get(first) ?? new WeakMap<ChatItem, ChatItem>()
  let merged = known.get(next)
  if (!merged) {
    merged = { ...first, text: [first.text, next.text].filter((part) => part.trim()).join('\n\n'), status: next.status }
    mergedThoughts.set(first, known.set(next, merged))
  }
  return merged
}

/**
 * Merges back-to-back thoughts into one row (the latest segment owns the live state) and folds an
 * assistant text that exactly repeats the one before it, like the desktop.
 */
export function foldItems(items: ChatItem[]): ChatItem[] {
  const out: ChatItem[] = []
  for (const item of items) {
    const previous = out[out.length - 1]
    if (previous?.kind === 'thinking' && item.kind === 'thinking') {
      out[out.length - 1] = mergeThoughts(previous, item)
      continue
    }
    if (
      previous &&
      item.role === 'assistant' &&
      previous.role === 'assistant' &&
      item.kind === 'message' &&
      previous.kind === 'message' &&
      item.status === 'done' &&
      previous.status === 'done' &&
      !item.images &&
      item.text.trim() &&
      item.text.trim() === previous.text.trim()
    )
      continue
    out.push(item)
  }
  return out
}

function questionOf(value: unknown): PendingQuestion | undefined {
  if (!isObject(value) || !str(value.id) || !Array.isArray(value.options)) return undefined
  const options = value.options
    .filter(isObject)
    .map((option) => ({
      id: str(option.id),
      label: str(option.label) || str(option.id),
      ...(option.decision === 'allow' || option.decision === 'reject' ? { decision: option.decision as 'allow' | 'reject' } : {}),
    }))
    .filter((option) => option.id)
  const tabId = isObject(value.browser) ? str(value.browser.tabId) : ''
  return { id: str(value.id), prompt: str(value.prompt), options, ...(value.allowMultiple === true ? { allowMultiple: true } : {}), ...(tabId ? { browser: { tabId } } : {}), ...(value.workflow === 'allow' || value.workflow === 'ask' ? { workflow: value.workflow } : {}) }
}

/** Reads the desktop's `AnsweredQuestion[]`: what the person chose or typed for each question. */
function answeredQuestionsOf(value: unknown): AnsweredQuestion[] {
  if (!Array.isArray(value)) return []
  return value.filter(isObject).map((entry) => {
    const reply = str(entry.reply).trim()
    const chosen = Array.isArray(entry.chosen) ? entry.chosen.filter((label): label is string => typeof label === 'string' && !!label.trim()) : []
    return { prompt: str(entry.prompt), chosen, ...(reply ? { reply } : {}) }
  })
}

function approvalInfoOf(value: unknown): PendingApprovalInfo | undefined {
  if (!isObject(value)) return undefined
  const reason = str(value.reason).trim()
  const tools = value.uncertain === true && Array.isArray(value.uncertainTools) ? value.uncertainTools.filter((tool): tool is string => typeof tool === 'string' && !!tool) : []
  return {
    ...(reason ? { reason } : {}),
    ...(value.answerPath === 'continue' ? { continues: true } : {}),
    ...(value.uncertain === true ? { uncertainTools: tools } : {}),
  }
}

/** Reads the desktop's `PendingUserQuestions[]` for one thread. */
export function pendingQuestionsOf(value: unknown, threadId: string): PendingQuestions[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: PendingQuestions[] = []
  for (const entry of value) {
    if (!isObject(entry) || !str(entry.requestId) || !Array.isArray(entry.questions)) continue
    if (entry.threadId !== undefined && entry.threadId !== threadId) continue
    const questions = entry.questions.map(questionOf).filter((question): question is PendingQuestion => !!question)
    const approval = approvalInfoOf(entry.approval)
    const askedAt = entry.wait === false ? NaN : Date.parse(str(entry.askedAt))
    if (questions.length) out.push({ requestId: str(entry.requestId), questions, ...(approval ? { approval } : {}), ...(entry.wait === false ? { wait: false as const } : {}), ...(Number.isFinite(askedAt) ? { askedAt } : {}) })
  }
  return out
}
