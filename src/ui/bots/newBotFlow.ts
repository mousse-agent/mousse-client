// New bot's steps on the phone, after the desktop's NewBotDialog: what each step needs, the computers a bot can be made
// on, and the defaults each step starts from. Kept apart from the sheet so the rules can be tested alone.
import type { BotModelPick, BotModelRows, NewBotChoices, NewBotHost } from '../../connection/bots'

export type NewBotStep = 'look' | 'about' | 'computer' | 'models' | 'sandbox' | 'devices' | 'review'

export const NEW_BOT_STEP_LABELS: Record<NewBotStep, string> = {
  look: 'Look',
  about: 'What it does',
  computer: 'Computer',
  models: 'Models',
  sandbox: 'Sandbox',
  devices: 'Devices',
  review: 'Review',
}

/**
 * The steps for the computer picked: Look, What it does and Computer always; Models while its choices are read and
 * when it offers models; Sandbox and Devices only where its `bots.create` takes them; Review, which holds Create bot.
 * `choices`: undefined while read or not readable, null from a computer without `bots.model.choices`.
 */
export function newBotSteps(choices: NewBotChoices | null | undefined): NewBotStep[] {
  return [
    'look',
    'about',
    'computer',
    ...(choices === undefined || (choices && choices.entries.length) ? ['models' as const] : []),
    ...(choices?.sandbox ? ['sandbox' as const] : []),
    ...(choices?.devices.length ? ['devices' as const] : []),
    'review',
  ]
}

/**
 * The rows a new bot starts with on a computer: the owner's newest bot's picks there that are still offered, and for a
 * row without one, Work's pick (else Talk's), else the computer's first model at its default level.
 */
export function defaultNewBotRows(choices: NewBotChoices): BotModelRows | undefined {
  const entry = choices.entries[0]
  const model = entry?.models[0]
  if (!entry || !model) return undefined
  const first: BotModelPick = { instanceId: entry.instanceId, model: model.id, ...(model.defaultEffort ? { effort: model.defaultEffort } : {}) }
  const { last } = choices
  const work = last.medium ?? last.talk ?? last.light ?? last.hard ?? first
  return { talk: last.talk ?? work, light: last.light ?? work, medium: work, hard: last.hard ?? work }
}

/** What the phone knows about a computer as a place for a new bot. `checking`: asked now; `unknown`: it didn't answer. */
export type NewBotHostState = NewBotHost | 'checking' | 'unknown'

/** One of the phone's computers as the Computer step shows it. */
export interface NewBotComputerRow {
  nodeId: string
  name: string
  offline: boolean
  host: NewBotHostState | undefined
  /** It made bots for this phone before, or lists bots: shown while offline. */
  knownHost: boolean
}

/**
 * The computers the Computer step lists: online ones that make bots (one where this phone is at Use too, so it says
 * why it can't be picked, and one still being asked), and offline ones known to have made bots before. A computer
 * that makes no bots for this phone (bots off, an older Mousse) is left out.
 */
export function newBotComputerRows(rows: readonly NewBotComputerRow[]): NewBotComputerRow[] {
  return rows.filter((row) => (row.offline || row.host === undefined ? row.knownHost : row.host !== 'off' && row.host !== 'older'))
}

/** Whether a new bot can be made on this computer now. */
export const canPickHost = (row: NewBotComputerRow): boolean => !row.offline && row.host === 'ready'

/** The computer a new bot starts on: `preferred` (the last one a bot was made on, else the last used) if it can be picked, else the first that can. */
export function defaultNewBotComputer(rows: readonly NewBotComputerRow[], preferred: readonly (string | undefined)[]): string | undefined {
  for (const nodeId of preferred) {
    const row = nodeId ? rows.find((entry) => entry.nodeId === nodeId) : undefined
    if (row && canPickHost(row)) return row.nodeId
  }
  return rows.find(canPickHost)?.nodeId
}

/** A computer's line under its name on the Computer step. */
export function hostDetail(row: NewBotComputerRow): string {
  if (row.offline) return 'Offline'
  switch (row.host) {
    case 'needsFull': return 'Online · Give this phone Full access to bots there to make one'
    case 'checking': return 'Online · Checking…'
    case 'unknown': return 'Online · Didn’t answer. Tap to ask again'
    default: return 'Online'
  }
}

const LAST_KEY = 'mousse.newBot.computer'
const HOSTS_KEY = 'mousse.newBot.hosts'

function read(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value)
  } catch {
    // Storage can be unavailable (private mode); New bot then starts on the last used computer.
  }
}

/** The computer the last bot was made on. */
export function loadLastBotComputer(): string | undefined {
  return read(LAST_KEY) ?? undefined
}

export function saveLastBotComputer(nodeId: string): void {
  write(LAST_KEY, nodeId)
}

/** Computers that said they make bots for this phone, so they stay listed while offline. */
export function loadKnownBotHosts(): Set<string> {
  try {
    const parsed: unknown = JSON.parse(read(HOSTS_KEY) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [])
  } catch {
    return new Set()
  }
}

export function rememberBotHost(nodeId: string): void {
  const known = loadKnownBotHosts()
  if (known.has(nodeId)) return
  known.add(nodeId)
  write(HOSTS_KEY, JSON.stringify([...known]))
}
