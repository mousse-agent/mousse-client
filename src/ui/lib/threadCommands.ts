// The thread composer's slash commands the phone runs itself, ported from mousse/src/renderer/lib/slashCommands.ts. The
// computer lists only the ones it needs nothing of the phone for (`composer.options`: /new, /stop, /steer, /skills);
// these ask the computer by calls of their own, or open a screen of the phone.
import type { ComposerCommand } from '../../connection/types'
import { parseSecform, type SecformField } from '../bots/secform'

/** What a thread and its screen can do. A command whose action is missing here is not offered. */
export interface ThreadCommandActions {
  /** Opens `/secform`'s form above the message box. */
  secform?(fields: SecformField[]): Promise<void> | void
  /** Answers the thread's goal in words (`show`). */
  goal?(action: 'show' | 'set' | 'clear', text?: string): Promise<string | undefined>
  compact?(focus: string): Promise<void>
  clear?(): Promise<void>
  fork?(): Promise<void>
  sideChat?(question: string): Promise<void>
  /** Without a title, opens the thread's rename box. */
  rename?(title: string): Promise<void> | void
  /** Throws in plain words when the thread is archived already. */
  archive?(): void
  usage?(): void
}

interface ThreadCommand {
  command: ComposerCommand
  action: keyof ThreadCommandActions
  /** Takes nothing after its name. */
  bare?: true
  /** Refused while a reply runs. */
  idleOnly?: true
  /** Asks the computer nothing. */
  offline?: true
  /** Answers a line to show, if it has one. */
  run(args: string, actions: Required<ThreadCommandActions>): Promise<string | void> | string | void
}

/** In the order the desktop lists them. */
const COMMANDS: readonly ThreadCommand[] = [
  { action: 'secform', command: { name: 'secform', description: 'Share secrets securely', argsHint: '[n]' }, run: (args, { secform }) => secform(parseSecform(`/secform ${args}`) ?? []) },
  {
    action: 'goal',
    command: { name: 'goal', description: 'Keep working until a goal is met', argsHint: '[what done looks like | clear]' },
    run: async (args, { goal }) => {
      if (!args) return (await goal('show')) ?? 'This thread has no goal.'
      if (args.toLowerCase() !== 'clear') return void (await goal('set', args))
      await goal('clear')
      return 'Goal cleared.'
    },
  },
  { action: 'compact', command: { name: 'compact', description: 'Summarize the context now', argsHint: '[focus]' }, run: (args, { compact }) => compact(args) },
  { action: 'clear', command: { name: 'clear', description: 'Start a fresh session in this thread' }, bare: true, idleOnly: true, run: (_args, { clear }) => clear() },
  { action: 'fork', command: { name: 'fork', description: 'Fork this thread into a new one' }, bare: true, idleOnly: true, run: (_args, { fork }) => fork() },
  { action: 'sideChat', command: { name: 'sidechat', description: 'Ask on the side in a new side chat', argsHint: '[question]' }, run: (args, { sideChat }) => sideChat(args) },
  { action: 'rename', command: { name: 'rename', description: 'Rename this thread', argsHint: '[title]' }, run: (args, { rename }) => rename(args) },
  { action: 'archive', command: { name: 'archive', description: 'Archive this thread', aliases: ['settle'] }, bare: true, run: (_args, { archive }) => archive() },
  { action: 'usage', command: { name: 'usage', description: 'Open subscription usage' }, bare: true, offline: true, run: (_args, { usage }) => usage() },
]

/** The commands a thread offers: those `actions` can carry out. */
export const threadCommands = (actions: ThreadCommandActions): ComposerCommand[] =>
  COMMANDS.filter((entry) => actions[entry.action]).map((entry) => entry.command)

/** All of them: one a thread doesn't offer now, or typed in a new thread, says so instead of going to the agent as text. */
export const THREAD_COMMANDS: readonly ComposerCommand[] = COMMANDS.map((entry) => entry.command)

const takesNoText = (name: string): string => `/${name} takes no text.`

/** Why one typed in a new thread, where nothing is sent yet, can't run; undefined for one that needs no thread. */
export function newThreadRefusal(name: string, args: string): string | undefined {
  if (name !== 'usage') return `Send a message first, then /${name}.`
  return args ? takesNoText(name) : undefined
}

/**
 * Runs one of `threadCommands`, and answers a line to show, if it has one. Throws in plain words when it can't: the
 * typed command then goes back to the message box.
 */
export async function runThreadCommand(name: string, args: string, actions: ThreadCommandActions, thread: { replying: boolean; connected: boolean }): Promise<string | undefined> {
  const entry = COMMANDS.find(({ command }) => command.name === name)
  if (!entry || !actions[entry.action]) throw new Error(`/${name} can’t be used in this thread.`)
  if (entry.bare && args) throw new Error(takesNoText(name))
  if (!entry.offline && !thread.connected) throw new Error(`Couldn’t reach the computer. Try /${name} again once it’s back.`)
  if (entry.idleOnly && thread.replying) throw new Error(`Wait for the reply to finish to use /${name}.`)
  return (await entry.run(args, actions as Required<ThreadCommandActions>)) ?? undefined
}
