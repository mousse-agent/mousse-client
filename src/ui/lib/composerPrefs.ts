import type { ComposerSkill, ModelSelection, PermissionMode } from '../../connection/types'
import { remapBotTokens, type BotToken } from './composerText'
// Composer choices kept on this phone, like the desktop keeps them per profile: unsent drafts per
// thread, and favourite models per computer. The thread's model and
// effort live on the computer (the thread record), not here.

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key)
    else globalThis.localStorage?.setItem(key, value)
  } catch {
    // Storage can be unavailable (private mode, tests); the composer still works without it.
  }
}

export function loadDraft(key: string): string {
  return read(`mousse.composer.draft.${key}`) ?? ''
}

export function saveDraft(key: string, text: string): void {
  write(`mousse.composer.draft.${key}`, text ? text : null)
}

export function loadFavorites(nodeId: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(read(`mousse.composer.favorites.${nodeId}`) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [])
  } catch {
    return new Set()
  }
}

export function saveFavorites(nodeId: string, favorites: Set<string>): void {
  write(`mousse.composer.favorites.${nodeId}`, favorites.size ? JSON.stringify([...favorites]) : null)
}

/** The computer the user last opened or started a thread on: a new thread starts there. */
export function loadLastComputer(): string | undefined {
  return read('mousse.newThread.computer') ?? undefined
}

export function saveLastComputer(nodeId: string): void {
  write('mousse.newThread.computer', nodeId)
}

/** Whether the last new thread was a Quick chat: the screen opens the same way next time. */
export function loadQuickChat(): boolean {
  return read('mousse.newThread.quickChat') === '1'
}

export function saveQuickChat(on: boolean): void {
  write('mousse.newThread.quickChat', on ? '1' : null)
}

/** The project a new thread on this computer last went to; an empty string is no project. */
export function loadLastProject(nodeId: string): string | undefined {
  return read(`mousse.newThread.project.${nodeId}`) ?? undefined
}

export function saveLastProject(nodeId: string, projectId: string): void {
  write(`mousse.newThread.project.${nodeId}`, projectId)
}

/** The computer a new thread in a project of this name last started on, for projects found on several computers. */
export function loadProjectComputer(groupKey: string): string | undefined {
  return read(`mousse.newThread.projectComputer.${groupKey}`) ?? undefined
}

export function saveProjectComputer(groupKey: string, nodeId: string): void {
  if (groupKey) write(`mousse.newThread.projectComputer.${groupKey}`, nodeId)
}

/** What the composer's send does while a reply runs: queue the message, or steer it into the reply. */
export type SendMode = 'queue' | 'steer'

const STEER_THREADS = 'mousse.composer.steerThreads.v1'
/** More threads than anyone keeps in Steer; past it the oldest choice is dropped. */
const MAX_STEER_THREADS = 500

function steerThreads(): string[] {
  try {
    const parsed: unknown = JSON.parse(read(STEER_THREADS) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

/** The thread's send mode, as the desktop keeps it per thread; a thread queues until it is switched. */
export function loadSendMode(key: string): SendMode {
  return steerThreads().includes(key) ? 'steer' : 'queue'
}

export function saveSendMode(key: string, mode: SendMode): void {
  const others = steerThreads().filter((entry) => entry !== key)
  const next = mode === 'steer' ? [...others, key].slice(-MAX_STEER_THREADS) : others
  write(STEER_THREADS, next.length ? JSON.stringify(next) : null)
}

/**
 * What a new thread in a project starts with, as last picked on this phone for one of the project's new
 * threads: the model (with its level) and whether it starts in a worktree. Like the desktop's per-project
 * choice (`Project.newThread`); the computer keeps that one for its own windows, so the phone keeps its own.
 */
export interface ProjectChoice {
  model?: ModelSelection
  worktree?: boolean
  /** The branch a new worktree starts from; '' for the project folder's own branch. */
  baseBranch?: string
}

// No project ('') has a key of its own on each computer, so a Quick chat starts with the model last picked for one.
const choiceKey = (nodeId: string, projectId: string) => (projectId ? `mousse.newThread.choice.${nodeId}.${projectId}` : `mousse.newThread.noProjectChoice.${nodeId}`)

export function loadProjectChoice(nodeId: string, projectId: string): ProjectChoice {
  try {
    const parsed: unknown = JSON.parse(read(choiceKey(nodeId, projectId)) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null) return {}
    const { model, worktree, baseBranch } = parsed as Record<string, unknown>
    const choice: ProjectChoice = {}
    if (isModelSelection(model)) choice.model = model
    if (typeof worktree === 'boolean') choice.worktree = worktree
    if (typeof baseBranch === 'string') choice.baseBranch = baseBranch
    return choice
  } catch {
    return {}
  }
}

/** Remembers what was picked; what was not picked this time keeps what was remembered before. */
export function rememberProjectChoice(nodeId: string, projectId: string, choice: ProjectChoice): void {
  const next = { ...loadProjectChoice(nodeId, projectId), ...Object.fromEntries(Object.entries(choice).filter(([, value]) => value !== undefined)) }
  write(choiceKey(nodeId, projectId), JSON.stringify(next))
}

function isModelSelection(value: unknown): value is ModelSelection {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.llmProvider === 'string' && typeof entry.model === 'string' && (entry.instanceId === undefined || typeof entry.instanceId === 'string')
}

const RECENT_COMMANDS_KEY = 'mousse.composer.recentCommands'
const MAX_RECENT_COMMANDS = 8

/** The slash commands run lately on this phone, newest first; the `/` list shows the computer's ones first. */
export function loadRecentCommands(): string[] {
  try {
    const parsed: unknown = JSON.parse(read(RECENT_COMMANDS_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string').slice(0, MAX_RECENT_COMMANDS) : []
  } catch {
    return []
  }
}

export function rememberCommand(name: string): void {
  write(RECENT_COMMANDS_KEY, JSON.stringify([name, ...loadRecentCommands().filter((entry) => entry !== name)].slice(0, MAX_RECENT_COMMANDS)))
}

/** The bots picked in a draft (composerText.ts BotToken), kept beside it; tokens that no longer match the text go. */
export function loadBotTokens(key: string, text: string): BotToken[] {
  try {
    const parsed: unknown = JSON.parse(read(`mousse.composer.botTags.${key}`) ?? '[]')
    if (!Array.isArray(parsed)) return []
    const tokens = parsed.filter((entry): entry is BotToken => typeof entry === 'object' && entry !== null
      && typeof entry.id === 'string' && typeof entry.name === 'string' && Number.isInteger(entry.start) && Number.isInteger(entry.end))
    return remapBotTokens(text, text, tokens)
  } catch {
    return []
  }
}

export function saveBotTokens(key: string, tokens: readonly BotToken[]): void {
  write(`mousse.composer.botTags.${key}`, tokens.length ? JSON.stringify(tokens) : null)
}

/**
 * The thread's model and permission mode as last read from (or saved to) its computer. The computer keeps the real
 * choice; this copy shows it at once when the thread opens again (after the app comes back from the background or the
 * page reloads) and while the computer cannot be reached, until the computer's own answer arrives.
 */
export interface KnownThreadSettings {
  model?: ModelSelection
  permissionMode?: PermissionMode
}

const PERMISSION_MODES: readonly PermissionMode[] = ['ask', 'accept_edits', 'auto', 'full']
const threadSettingsKey = (key: string) => `mousse.composer.threadSettings.${key}`

export function loadThreadSettings(key: string): KnownThreadSettings {
  try {
    const parsed: unknown = JSON.parse(read(threadSettingsKey(key)) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null) return {}
    const { model, permissionMode } = parsed as Record<string, unknown>
    return {
      ...(isModelSelection(model) ? { model } : {}),
      ...(PERMISSION_MODES.includes(permissionMode as PermissionMode) ? { permissionMode: permissionMode as PermissionMode } : {}),
    }
  } catch {
    return {}
  }
}

export function saveThreadSettings(key: string, settings: KnownThreadSettings): void {
  const value = { ...(settings.model ? { model: settings.model } : {}), ...(settings.permissionMode ? { permissionMode: settings.permissionMode } : {}) }
  write(threadSettingsKey(key), Object.keys(value).length ? JSON.stringify(value) : null)
}

/** The skill picked for the unsent message, kept with its draft. */
export function loadDraftSkill(key: string): ComposerSkill | undefined {
  try {
    const parsed: unknown = JSON.parse(read(`mousse.composer.skill.${key}`) ?? 'null')
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const entry = parsed as Record<string, unknown>
    return typeof entry.id === 'string' && typeof entry.name === 'string' ? parsed as ComposerSkill : undefined
  } catch {
    return undefined
  }
}

export function saveDraftSkill(key: string, skill: ComposerSkill | undefined): void {
  write(`mousse.composer.skill.${key}`, skill ? JSON.stringify(skill) : null)
}

/**
 * Whether the draft is a thread message with files that went to the computer before it answered. The draft stays
 * saved until the answer; one still marked when a composer opens (after the app restarted) may have been sent.
 */
export function loadDraftSending(key: string): boolean {
  return read(`mousse.composer.sending.${key}`) === '1'
}

export function saveDraftSending(key: string, sending: boolean): void {
  write(`mousse.composer.sending.${key}`, sending ? '1' : null)
}
