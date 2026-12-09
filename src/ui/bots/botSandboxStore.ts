// A bot's command sandbox as this phone last read it from the bot's computer (`bots.sandbox.get`), shared by About's
// Sandbox row and settings and by the card Mousse posts in the chat when the sandbox can't start, so a change in one
// shows in the others (desktop renderer/stores/botSandboxStore.ts). Kept per session (`ComputerBots`) and bot.
import { useCallback, useSyncExternalStore } from 'react'
import {
  BOT_CHANGE_UNCONFIRMED,
  BotStaleError,
  isBotsFullNeeded,
  isBotsUnsupported,
  isUncertainOutcome,
  type BotKeptLaunch,
  type BotLaunchAnswer,
  type BotSandboxChange,
  type BotSandboxView,
  type ComputerBots,
} from '../../connection/bots'
import { BOT_SANDBOX_CHANGED } from './botSandbox'

export interface BotSandboxState {
  /** What the bot's computer last said; absent until it answers. */
  view?: BotSandboxView
  /** This phone is at Use there: the sandbox can't be read or changed from it. */
  needsFull?: true
  /** The computer offers no sandbox to phones (an older Mousse there). */
  unsupported?: true
  /** A change or a check on its way: the controls wait for it. */
  busy?: true
  /** Why the last change failed. */
  error?: string
  /** The last change was refused because the setting changed elsewhere since it was shown: what holds now shows. */
  notice?: string
  /** Where the computer had nothing to install (`installKey`): Repair isn't offered as an install there again. */
  noInstall: ReadonlySet<string>
}

const EMPTY: BotSandboxState = { noInstall: new Set() }
const states = new WeakMap<ComputerBots, Map<string, BotSandboxState>>()
/** Reads in flight, and changes counted: a read started before a change never answers over what the change showed. */
const books = new WeakMap<ComputerBots, Map<string, { reading?: { read: Promise<void>; changes: number }; saving: number; changes: number }>>()
const listeners = new Set<() => void>()

const errorText = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Something went wrong.')
/** Why a change failed, in words; one the computer didn't confirm is read again, and says so. */
const failureText = (error: unknown) => (isUncertainOutcome(error) ? BOT_CHANGE_UNCONFIRMED : errorText(error))

function stateOf(bots: ComputerBots, botId: string): BotSandboxState {
  return states.get(bots)?.get(botId) ?? EMPTY
}

function put(bots: ComputerBots, botId: string, change: Partial<BotSandboxState> | ((state: BotSandboxState) => Partial<BotSandboxState>)): void {
  let map = states.get(bots)
  if (!map) states.set(bots, (map = new Map()))
  const before = map.get(botId) ?? EMPTY
  const patch = typeof change === 'function' ? change(before) : change
  const next = { ...before, ...patch }
  // An `undefined` in the patch clears that field.
  for (const key of Object.keys(patch) as Array<keyof BotSandboxState>) if (patch[key] === undefined) delete next[key]
  map.set(botId, next)
  for (const listener of [...listeners]) listener()
}

function book(bots: ComputerBots, botId: string) {
  let map = books.get(bots)
  if (!map) books.set(bots, (map = new Map()))
  let entry = map.get(botId)
  if (!entry) map.set(botId, (entry = { saving: 0, changes: 0 }))
  return entry
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The bot's sandbox as last read, kept current as it changes. */
export function useBotSandbox(bots: ComputerBots, botId: string): BotSandboxState {
  const get = useCallback(() => stateOf(bots, botId), [bots, botId])
  return useSyncExternalStore(subscribe, get, get)
}

/** Where Repair was pressed: the bot (its settings), or one card. A later card for the same launcher offers it again. */
export function installKey(botId: string, card?: string): string {
  return card === undefined ? botId : `${botId}\u0000${card}`
}

/** Reads the view again; `recheck` starts the sandbox again first. A failed read leaves what was shown. */
export function loadSandbox(bots: ComputerBots, botId: string, recheck = false): Promise<void> {
  if (!bots.sandbox) return Promise.resolve()
  const books = book(bots, botId)
  // A read already on its way is shared, unless a change was made since it started: its answer would be dropped.
  if (books.reading && !recheck && books.reading.changes === books.changes) return books.reading.read
  const before = books.changes
  const read = bots.sandbox(botId, recheck).then(
    (view) => {
      if (!books.saving && books.changes === before) put(bots, botId, { view, needsFull: undefined, unsupported: undefined })
    },
    (error) => {
      if (isBotsFullNeeded(error)) put(bots, botId, { needsFull: true })
      else if (isBotsUnsupported(error)) put(bots, botId, { unsupported: true })
    },
  ).finally(() => { if (books.reading?.read === read) books.reading = undefined })
  books.reading = { read, changes: before }
  return read
}

/** How a change ended: made, refused because the setting changed elsewhere since it was shown, or failed. */
export type BotSandboxChangeOutcome = 'done' | 'stale' | 'failed'

/**
 * One change of the setting, shown at once. `withRevision`: sent under the revision shown, so a change made on another
 * device meanwhile is refused (`stale`); then what holds there now is read and shown, with no error (`sayStale`: with a
 * line saying so), and nothing is written until the person chooses again. Without a revision shown, such a change is not sent: the setting is read.
 * A change the computer didn't confirm (an older one fails a stale change that way) reads the setting again too, so the
 * next change goes under its revision there.
 */
export async function setSandbox(bots: ComputerBots, botId: string, change: BotSandboxChange, withRevision = false, sayStale = false): Promise<BotSandboxChangeOutcome> {
  if (!bots.setSandbox) return 'failed'
  const before = stateOf(bots, botId).view
  put(bots, botId, { notice: undefined })
  if (withRevision && !before) {
    await loadSandbox(bots, botId)
    return 'stale'
  }
  const books = book(bots, botId)
  books.saving += 1
  books.changes += 1
  put(bots, botId, {
    busy: true,
    error: undefined,
    ...(before ? {
      view: {
        ...before,
        setting: {
          ...before.setting,
          ...(change.sandbox ? { sandbox: change.sandbox } : {}),
          ...(change.network ? { network: change.network } : {}),
          ...(change.servers ? { servers: change.servers } : {}),
          ...(change.removeAllowance ? { allowances: before.setting.allowances.filter((allowance) => allowance.id !== change.removeAllowance) } : {}),
        },
        // Turned off, commands run like the owner's own threads from now on.
        ...(change.sandbox === 'off' ? { policy: { kind: 'open' as const } } : {}),
      },
    } : {}),
  })
  let outcome: BotSandboxChangeOutcome = 'done'
  let reread = false
  try {
    const view = await bots.setSandbox(botId, change, withRevision && before ? before.setting.revision : undefined)
    put(bots, botId, { view })
  } catch (error) {
    const stale = error instanceof BotStaleError
    outcome = stale ? 'stale' : 'failed'
    reread = stale || isUncertainOutcome(error)
    put(bots, botId, { ...(before ? { view: before } : {}), ...(stale ? (sayStale ? { notice: BOT_SANDBOX_CHANGED } : {}) : { error: failureText(error) }) })
  } finally {
    books.saving -= 1
    put(bots, botId, { busy: undefined })
  }
  if (reread) await loadSandbox(bots, botId)
  return outcome
}

/** Repair without a package to install: the sandbox is started again, and what holds then shows. */
export async function recheckSandbox(bots: ComputerBots, botId: string): Promise<void> {
  if (stateOf(bots, botId).busy) return
  put(bots, botId, { busy: true, error: undefined })
  try {
    await loadSandbox(bots, botId, true)
  } finally {
    put(bots, botId, { busy: undefined })
  }
}

/**
 * Repair where a package fixes it: the command that installs it on the bot's computer (`bots.sandbox.install`), which
 * the desktop types into a terminal there. Resolves to the command, or undefined when the computer had none for this
 * place (`key`), which then stops offering it.
 */
export async function installSandbox(bots: ComputerBots, botId: string, entry?: string, key = installKey(botId)): Promise<string | undefined> {
  if (!bots.installSandbox || stateOf(bots, botId).busy) return undefined
  put(bots, botId, { busy: true, error: undefined })
  let reread = false
  try {
    const { command } = await bots.installSandbox(botId, entry)
    if (!command) put(bots, botId, (state) => ({ noInstall: new Set([...state.noInstall, key]) }))
    return command
  } catch (error) {
    // Changed elsewhere meanwhile, or not confirmed: what holds there now shows.
    reread = error instanceof BotStaleError || isUncertainOutcome(error)
    put(bots, botId, { error: failureText(error) })
    return undefined
  } finally {
    put(bots, botId, { busy: undefined })
    if (reread) void loadSandbox(bots, botId)
  }
}

/**
 * A kept background command's Allow once or Keep allowing, under the revision its card shows. Gone or changed meanwhile:
 * what holds now is read, and only a command still kept says why it failed.
 */
export async function allowLaunch(bots: ComputerBots, botId: string, launch: BotKeptLaunch, answer: BotLaunchAnswer): Promise<void> {
  if (!bots.answerLaunch || stateOf(bots, botId).busy) return
  const books = book(bots, botId)
  books.saving += 1
  books.changes += 1
  put(bots, botId, { busy: true, error: undefined })
  let failure: unknown
  try {
    put(bots, botId, { view: await bots.answerLaunch(botId, launch, answer) })
  } catch (error) {
    failure = error
  } finally {
    books.saving -= 1
    put(bots, botId, { busy: undefined })
  }
  if (failure === undefined) return
  await loadSandbox(bots, botId)
  const view = stateOf(bots, botId).view
  if (!view || view.launches.includes(launch.id)) put(bots, botId, { error: failureText(failure) })
}

/** Closes a server the owner opened, under the revision shown; one changed meanwhile says so and shows what holds now. */
export async function closeServer(bots: ComputerBots, botId: string, forwardId: string): Promise<void> {
  const before = stateOf(bots, botId).view
  if (!bots.closeServer || !before || stateOf(bots, botId).busy) return
  const books = book(bots, botId)
  books.saving += 1
  books.changes += 1
  put(bots, botId, { busy: true, error: undefined })
  let reread = false
  try {
    put(bots, botId, { view: await bots.closeServer(botId, forwardId, before.setting.revision) })
  } catch (error) {
    reread = true
    put(bots, botId, { error: failureText(error) })
  } finally {
    books.saving -= 1
    put(bots, botId, { busy: undefined })
  }
  if (reread) await loadSandbox(bots, botId)
}
