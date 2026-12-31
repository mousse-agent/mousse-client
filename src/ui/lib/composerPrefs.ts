import { isPermissionMode, type ComposerSkill, type ModelChoice, type PermissionMode } from '../../connection/types'
import { isModelChoice } from './modelChoice'
import { remapBotTokens, type BotToken } from './composerText'
import { appendSharedText } from './sharedItems'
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

/** False when storage refused it (full, unavailable) or there is none: nothing was saved then. */
function write(key: string, value: string | null): boolean {
  try {
    const storage = globalThis.localStorage
    if (!storage) return false
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
    return true
  } catch {
    // Storage can be unavailable (private mode, tests); the composer still works without it.
    return false
  }
}

export function loadDraft(key: string): string {
  return read(`mousse.composer.draft.${key}`) ?? ''
}

/** `origin`: the computer a bot's draft is written for, saved beside it before the words (`ensureDraftOrigin`). */
export function saveDraft(key: string, text: string, origin?: string): void {
  if (text && origin && !ensureDraftOrigin(key, origin)) return
  write(`mousse.composer.draft.${key}`, text ? text : null)
}

/** Words handed back to the message box with this draft key; the composer on screen takes them (`returnToComposer`). */
export const COMPOSER_RETURN_EVENT = 'mousse:composer-return'
export interface ReturnedWords { draftKey: string; text: string }

/**
 * Puts words that were not sent after whatever the message box holds: the one on screen, else its saved draft, which it
 * opens with. The person sends them again, never the app; `maybeSent` warns that they may have arrived.
 */
export function returnToComposer(draftKey: string, text: string, maybeSent = false, origin?: string): void {
  const event = new CustomEvent<ReturnedWords>(COMPOSER_RETURN_EVENT, { detail: { draftKey, text }, cancelable: true })
  globalThis.dispatchEvent?.(event)
  if (!event.defaultPrevented) saveDraft(draftKey, appendSharedText(loadDraft(draftKey), text), origin)
  if (maybeSent) saveDraftSending(draftKey, true)
}

/** The message boxes of a computer: its threads' and its new thread's (`<nodeId>.…`), and its bots' (`bot:<botId>`). */
function composersOf(nodeId: string, botIds: Iterable<string>): (draftKey: string) => boolean {
  const bots = new Set([...botIds].map((botId) => `bot:${botId}`))
  return (draftKey) => draftKey.startsWith(`${nodeId}.`) || bots.has(draftKey)
}

/** Some computer's phone changed hands: a message box on screen whose `handoverOf` moved empties (Composer). */
export const COMPOSER_HANDOVER_EVENT = 'mousse:composer-handover'

/** What a message box saves with its draft key, beside the attachments (`draftAttachments.ts`). */
const SAVED_WITH_DRAFT = ['draft', 'unsent', 'sending', 'skill', 'botTags', 'quotes', 'origin'].map((kind) => `mousse.composer.${kind}.`)
/** The last handover of each computer, counted across all, and the bots its message boxes were known to include. */
const handovers = new Map<string, { at: number; bots: Set<string> }>()
let handoverCount = 0

/**
 * The owner gave the phone to somebody else, or took it back: what the last person left in this computer's message boxes
 * goes: the saved drafts, their flags, the words held while sending. Returns which draft keys were the computer's, for
 * their attachments (`dropDraftAttachments`). Sends from before may still settle later; whatever would put their words
 * back checks `handoverOf` first.
 */
export function handOverComposers(nodeId: string, botIds: Iterable<string>): (draftKey: string) => boolean {
  const bots = new Set([...(handovers.get(nodeId)?.bots ?? []), ...botIds, ...botsWrittenOn(nodeId)])
  handovers.set(nodeId, { at: ++handoverCount, bots })
  const matches = composersOf(nodeId, bots)
  try {
    const storage = globalThis.localStorage
    const keys = storage ? Array.from({ length: storage.length }, (_, index) => storage.key(index)) : []
    for (const key of keys) if (key && SAVED_WITH_DRAFT.some((prefix) => key.startsWith(prefix) && matches(key.slice(prefix.length)))) storage!.removeItem(key)
  } catch {
    // Storage can be unavailable; there is nothing saved then.
  }
  globalThis.dispatchEvent?.(new Event(COMPOSER_HANDOVER_EVENT))
  return matches
}

/**
 * Bots this app has seen on a computer: their drafts (`bot:<botId>`, which names no computer) are that computer's, also
 * once a removal or a forget took its lists, for a handover found when the phone is paired again. Kept in memory only.
 */
export function noteComputerBots(nodeId: string, botIds: Iterable<string>): void {
  const known = handovers.get(nodeId)
  handovers.set(nodeId, { at: known?.at ?? 0, bots: new Set([...(known?.bots ?? []), ...botIds]) })
}

const ORIGIN = 'mousse.composer.origin.'

function readOrigins(draftKey: string): string[] {
  try {
    const value: unknown = JSON.parse(read(ORIGIN + draftKey) ?? '[]')
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
  } catch {
    return []
  }
}

/**
 * Saved beside a bot's draft (`bot:<botId>`, which names no computer): the computers whose chat with that bot wrote it.
 * Every save of what the draft keeps saves it too: before words, words on their way, quotes or a skill, and none of them
 * when it can't be saved; after attachments, once they are. Only `forgetDraftOrigin` removes it, once nothing is kept. A handover finds the draft by it once nothing else
 * names the bot: after a restart, a removal or a forget, a cleared list, or the bot deleted there. Two computers' bots
 * with one id share one draft: both are kept, and a handover on either drops it. It stays as long as its draft, also
 * through a sign-out, which keeps drafts: forgotten alone, it would leave the draft to a later handover unprotected.
 */
export function ensureDraftOrigin(draftKey: string, nodeId: string): boolean {
  const origins = readOrigins(draftKey)
  return origins.includes(nodeId) || write(ORIGIN + draftKey, JSON.stringify([...origins, nodeId]))
}

/** What the draft keeps in this storage: words, words on their way, quotes or a skill (attachments: `forgetDraftOrigin`). */
export function draftKeepsWords(draftKey: string): boolean {
  return !!loadDraft(draftKey) || readHeld(draftKey).length > 0 || !!read(`mousse.composer.quotes.${draftKey}`) || !!loadDraftSkill(draftKey)
}

/** Removes the computer saved beside a draft; only `forgetDraftOrigin` calls it, once nothing is kept. */
export function dropDraftOrigin(draftKey: string): void {
  write(ORIGIN + draftKey, null)
}

/** The bots whose saved drafts were written in this computer's chats (`ensureDraftOrigin`). */
function botsWrittenOn(nodeId: string): string[] {
  try {
    const storage = globalThis.localStorage
    const keys = storage ? Array.from({ length: storage.length }, (_, index) => storage.key(index)) : []
    return keys.flatMap((key) => key?.startsWith(`${ORIGIN}bot:`) && readOrigins(key.slice(ORIGIN.length)).includes(nodeId) ? [key.slice(`${ORIGIN}bot:`.length)] : [])
  } catch {
    return []
  }
}

/** Forgets the handovers and the bots noted, as an app restart does; tests start clean. */
export function resetHandovers(): void {
  handovers.clear()
}

/** The last handover of the computer of this message box: words taken under another were the last person's. */
export function handoverOf(draftKey: string): number {
  let at = 0
  for (const [nodeId, handover] of handovers) if (handover.at > at && composersOf(nodeId, handover.bots)(draftKey)) at = handover.at
  return at
}

/** The last handover of a computer, for words dictated on it into a box that is none of its own (a Group channel's). */
export function handoverOfComputer(nodeId: string): number {
  return handovers.get(nodeId)?.at ?? 0
}

/**
 * The message boxes of a computer as this app knows them: its threads', and its bots' as noted (`noteComputerBots`) or
 * as their saved drafts say (`botsWrittenOn`), which no list may name any more.
 */
export function composersOfComputer(nodeId: string): (draftKey: string) => boolean {
  return composersOf(nodeId, [...(handovers.get(nodeId)?.bots ?? []), ...botsWrittenOn(nodeId)])
}

/** Whether a draft, its flags or words held while sending are saved for a message box `matches` names. */
export function savedInComposers(matches: (draftKey: string) => boolean): boolean {
  try {
    const storage = globalThis.localStorage
    for (let index = 0; storage && index < storage.length; index++) {
      const key = storage.key(index)
      if (key && SAVED_WITH_DRAFT.some((prefix) => key.startsWith(prefix) && matches(key.slice(prefix.length)))) return true
    }
  } catch {
    // Storage can be unavailable; there is nothing saved then.
  }
  return false
}

const UNSENT = 'mousse.composer.unsent.'
/** This app process: words held by an earlier one were cut off by a force-kill or a cold restart. */
const PROCESS = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}`

interface HeldWords {
  key: string
  text: string
  process: string
}

function readHeld(draftKey: string): HeldWords[] {
  try {
    const value: unknown = JSON.parse(read(UNSENT + draftKey) ?? '[]')
    return Array.isArray(value)
      ? value.filter((entry): entry is HeldWords => !!entry && typeof entry.key === 'string' && typeof entry.text === 'string' && typeof entry.process === 'string')
      : []
  } catch {
    return []
  }
}

function writeHeld(draftKey: string, entries: HeldWords[]): void {
  write(UNSENT + draftKey, entries.length ? JSON.stringify(entries) : null)
}

/** Keeps a message's words on the phone while its send is on its way, so a force-kill never loses them. */
export function holdUnsent(draftKey: string, key: string, text: string, origin?: string): void {
  if (!text || (origin && !ensureDraftOrigin(draftKey, origin))) return
  writeHeld(draftKey, [...readHeld(draftKey), { key, text, process: PROCESS }])
}

/** The send was taken, or its words went back into the box: nothing is held any more. */
export function releaseUnsent(draftKey: string, key: string): void {
  writeHeld(draftKey, readHeld(draftKey).filter((entry) => entry.key !== key))
}

/**
 * The words an earlier app process was still sending when it ended, put back in front of the saved draft so newer
 * typing stays. They are never sent again by themselves: the person sends them. Sends of this process are left alone,
 * since its own quiet reconnect still recovers them.
 */
export function recoverUnsent(draftKey: string): string {
  const entries = readHeld(draftKey)
  const lost = entries.filter((entry) => entry.process !== PROCESS)
  const draft = loadDraft(draftKey)
  if (!lost.length) return draft
  const words = lost.map((entry) => entry.text).filter((text) => !draft.includes(text))
  const merged = [...words, ...(draft ? [draft] : [])].join('\n\n')
  saveDraft(draftKey, merged)
  writeHeld(draftKey, entries.filter((entry) => entry.process === PROCESS))
  return merged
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

// One choice for the whole app, set in Settings (Steer replies). The phone once kept it per thread
// (`mousse.composer.steerThreads.v1`); those choices are no longer read.
const SEND_MODE = 'mousse.composer.sendMode.v1'
const sendModeListeners = new Set<() => void>()

/** Where a message sent while a reply runs goes. Queue until it is changed in Settings. */
export function sendModeWhileReplying(): SendMode {
  return read(SEND_MODE) === 'steer' ? 'steer' : 'queue'
}

export function setSendModeWhileReplying(mode: SendMode): void {
  write(SEND_MODE, mode === 'steer' ? 'steer' : null)
  for (const listener of sendModeListeners) listener()
}

/** Composers open now follow a change at once. */
export function subscribeSendMode(listener: () => void): () => void {
  sendModeListeners.add(listener)
  return () => sendModeListeners.delete(listener)
}

/**
 * What a new thread in a project starts with, as last picked on this phone for one of the project's new
 * threads: the model (with its level) and whether it starts in a worktree. Like the desktop's per-project
 * choice (`Project.newThread`); the computer keeps that one for its own windows, so the phone keeps its own.
 */
export interface ProjectChoice {
  model?: ModelChoice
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
    if (isModelChoice(model)) choice.model = model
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
  model?: ModelChoice
  permissionMode?: PermissionMode
  firstSendPending?: true
}

const threadSettingsKey = (key: string) => `mousse.composer.threadSettings.${key}`

export function loadThreadSettings(key: string): KnownThreadSettings {
  try {
    const parsed: unknown = JSON.parse(read(threadSettingsKey(key)) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null) return {}
    const { model, permissionMode, firstSendPending } = parsed as Record<string, unknown>
    return {
      ...(isModelChoice(model) ? { model } : {}),
      ...(isPermissionMode(permissionMode) ? { permissionMode } : {}),
      ...(firstSendPending === true ? { firstSendPending } : {}),
    }
  } catch {
    return {}
  }
}

export function saveThreadSettings(key: string, settings: KnownThreadSettings): void {
  const value = { ...(settings.model ? { model: settings.model } : {}), ...(settings.permissionMode ? { permissionMode: settings.permissionMode } : {}), ...(settings.firstSendPending ? { firstSendPending: true } : {}) }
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

export function saveDraftSkill(key: string, skill: ComposerSkill | undefined, origin?: string): void {
  if (skill && origin && !ensureDraftOrigin(key, origin)) return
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
