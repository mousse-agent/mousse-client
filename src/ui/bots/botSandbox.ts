// Words of a bot's command sandbox and its Sandbox settings, as the desktop says them
// (mousse/src/shared/bots/personal/sandbox.ts and localServers.ts): its state in About, why it can't start, what its
// commands reach, its local servers and allowances, and the buttons a card or the settings offer.
import {
  openedServerUrl,
  type BotLocalForward,
  type BotSandboxAllowance,
  type BotSandboxCard,
  type BotSandboxNetworkKind,
  type BotSandboxPolicy,
  type BotSandboxReach,
  type BotSandboxReason,
  type BotSandboxServers,
  type BotSandboxUnavailable,
  type BotSandboxView,
  type BotServersHold,
} from '../../connection/bots'
import { BOT_SANDBOX_KEEP_ALLOWING } from './botAsks'

/** Labels and buttons, as About, the Sandbox settings and the card show them. */
export const BOT_SANDBOX_LABEL = 'Sandbox'
export const BOT_SANDBOX_SWITCH = 'Limit commands'
export const BOT_SANDBOX_TURN_OFF = 'Turn off this limit'
export const BOT_SANDBOX_INSTALL = 'Repair'
export const BOT_SANDBOX_WAITING = "This bot's work is waiting. Mousse checks again on the next turn."
/** A change refused because the setting changed on another device since it was shown: nothing was written. */
export const BOT_SANDBOX_CHANGED = 'The sandbox changed on another device. This is how it is now. Choose again if you still want to.'
/** The provider name Mousse's own runner reports. */
const RUNNER_PROVIDER = 'Mousse'
const RUNNER_NAME = 'Background commands'

export const BOT_SANDBOX_NETWORK_KINDS: readonly BotSandboxNetworkKind[] = ['blocked', 'public', 'direct']
export const BOT_SANDBOX_NETWORK_NAMES: Readonly<Record<BotSandboxNetworkKind, string>> = { blocked: 'Blocked', public: 'Public web', direct: 'Direct' }
export const BOT_SANDBOX_NETWORK_TIPS: Readonly<Record<BotSandboxNetworkKind, string>> = {
  blocked: 'No network for commands.',
  public: 'Public internet sites only, such as GitHub, git, npm and pip. Not this computer or your local network.',
  direct: "This computer's network as it is, your local network and services on this computer included.",
}

export const BOT_SANDBOX_SERVERS_CHOICES: readonly BotSandboxServers[] = ['inside', 'ask']
export const BOT_SANDBOX_SERVERS_NAMES: Readonly<Record<BotSandboxServers, string>> = { inside: 'Inside only', ask: 'Ask to open' }
export const BOT_SANDBOX_SERVERS_TIPS: Readonly<Record<BotSandboxServers, string>> = {
  inside: 'Servers its commands start are reachable only by its own commands. Nothing on this computer can reach them.',
  ask: 'It can ask you to open one to your browser or to a port on this computer. You decide each time.',
}

/** What Off means, under the switch. */
export const BOT_SANDBOX_OFF_TIP = 'Off: commands run like your own threads. Bot permissions, approvals and secret masking still apply.'
/** A network saved before Public web and Direct were split shows no choice picked. */
export const BOT_SANDBOX_OPEN_NETWORK = 'Saved before Public web and Direct were separate choices. Pick one to change it.'

function packagesText(missing: readonly string[] | undefined): string {
  const names = [...new Set(missing ?? [])].sort((a, b) => (a === 'socat' ? -1 : b === 'socat' ? 1 : 0))
  return names.length ? names.join(' and ') : 'socat and bubblewrap'
}

/** Why the sandbox can't start, as one plain sentence. */
export function botSandboxReasonText(unavailable: Pick<BotSandboxUnavailable, 'reason' | 'provider' | 'os' | 'missing' | 'network'>): string {
  const { provider } = unavailable
  switch (unavailable.reason) {
    case 'missing_packages': return `${provider} needs ${packagesText(unavailable.missing)} to start sandboxed commands.`
    case 'wsl1': return 'This computer uses WSL 1. The sandbox needs WSL 2.'
    case 'userns_blocked': return 'This computer blocks the Linux feature the sandbox needs.'
    case 'unsupported_os': return `${provider} has no command sandbox on ${unavailable.os ?? 'this computer'}.`
    case 'network_mode':
      return unavailable.network === 'public' ? `${provider} can't limit commands to the public web here.`
        : unavailable.network === 'direct' ? `${provider} can't give commands this computer's network here.`
          : `${provider} can't block command network access here.`
    case 'unsandboxed_retry': return `${provider} can't keep a failed command from running again outside the sandbox on ${unavailable.os ?? 'this computer'}.`
    case 'command_rules': return `${provider} can't keep commands in the sandbox while you have ${provider} command rules.`
    case 'start_failed': return `${provider} couldn't start the sandbox.`
  }
}

export type BotSandboxProblem = Extract<BotSandboxPolicy, { kind: 'unavailable' }>

/** The launcher that can't start now, the work's first, then Mousse's runner. */
export function botSandboxProblem(view: Pick<BotSandboxView, 'policy' | 'runner'>): BotSandboxProblem | undefined {
  if (view.policy.kind === 'unavailable') return view.policy
  return view.runner?.kind === 'unavailable' ? view.runner : undefined
}

/** The Sandbox row's value in About: Off, On with its network, or that commands can't start. */
export function botSandboxState(view: Pick<BotSandboxView, 'setting' | 'policy' | 'runner'>): { text: string; warn: boolean } {
  if (view.setting.sandbox === 'off') return { text: 'Off', warn: false }
  if (botSandboxProblem(view)) return { text: "On · Can't start", warn: true }
  const network = view.setting.network.kind
  return { text: `On · ${network === 'open' ? 'Network on' : BOT_SANDBOX_NETWORK_NAMES[network]}`, warn: false }
}

/**
 * What the launcher a card was posted for runs with now: Mousse's runner for a card of the runner, else the work's. With
 * the sandbox off every card settles. Undefined while the view says nothing of the card's launcher.
 */
export function botSandboxCardPolicy(view: Pick<BotSandboxView, 'setting' | 'policy' | 'runner' | 'entries'>, card: Pick<BotSandboxCard, 'provider' | 'entry'>): BotSandboxPolicy | undefined {
  if (view.setting.sandbox === 'off') return view.policy
  if (card.entry !== undefined) return view.entries?.[card.entry]
  return card.provider === RUNNER_PROVIDER && view.runner ? view.runner : view.policy
}

/** Reasons a fresh start may clear without installing anything. */
const RECHECKABLE: ReadonlySet<BotSandboxReason> = new Set(['start_failed', 'command_rules', 'userns_blocked', 'missing_packages'])

export type BotSandboxAction = 'repair' | 'allow_once' | 'keep_allowing' | 'turn_off'

/**
 * The buttons for a launcher that can't start, in order: only what the bot's computer can do. `install`: Repair has a
 * command to offer; `held`: a kept background command the card can let through.
 */
export function botSandboxCardActions(policy: { reason?: BotSandboxReason }, options: { install: boolean; held?: boolean }): BotSandboxAction[] {
  const repair = options.install || (policy.reason !== undefined && RECHECKABLE.has(policy.reason))
  return [...(repair ? ['repair' as const] : []), ...(options.held ? ['allow_once' as const, 'keep_allowing' as const] : []), 'turn_off']
}

/** Keep allowing's words: only what the card states, for background commands; the rest stays as it is. */
export function keepAllowingTip(policy: { reason?: BotSandboxReason; network?: BotSandboxNetworkKind }): string {
  return policy.reason === 'network_mode' && policy.network !== 'direct'
    ? "Background commands use this computer's network from now on, then it runs. You can remove this in Sandbox"
    : "Background commands run outside the sandbox while it can't start here, then it runs. You can remove this in Sandbox"
}

/** An allowance in the owner's words: what it lets background commands do, and when. */
export function botSandboxAllowanceText(allowance: BotSandboxAllowance): { text: string; tip: string } {
  const why = botSandboxReasonText({ reason: allowance.reason, provider: RUNNER_PROVIDER, ...(allowance.network ? { network: allowance.network } : {}) })
  return allowance.access === 'direct'
    ? { text: "This computer's network", tip: `You chose ${BOT_SANDBOX_KEEP_ALLOWING} on a card: ${why} Background commands use this computer's network instead. Their files stay limited.` }
    : { text: 'Outside the sandbox', tip: `You chose ${BOT_SANDBOX_KEEP_ALLOWING} on a card: ${why} Until the sandbox can start, background commands run outside it.` }
}

/** The Local servers row's value where the choice can't be made (`hold` other than `inside`). */
export function serversHoldText(hold: BotServersHold): { text: string; tip: string } {
  switch (hold) {
    case 'inside': return { text: '', tip: '' }
    case 'each': return { text: 'Inside each command', tip: "Each command's servers are reachable only by that command here: this computer lacks what a shared sandbox network needs (nsenter)." }
    case 'host': return { text: 'Reachable on this computer', tip: 'Servers its commands start can be reached by any program on this computer.' }
    case 'none': return { text: "Can't listen", tip: "With the network Blocked, commands here can't start servers. Choose another network to let them." }
    case 'open': return { text: 'Like your own threads', tip: 'The sandbox is off.' }
    case 'unavailable': return { text: "Commands can't start", tip: 'See what commands reach below.' }
  }
}

/** A server the owner opened, as its row says it. */
export function forwardText(forward: BotLocalForward): { title: string; value: string; tip: string } {
  return {
    title: `Port ${forward.port}`,
    value: forward.browser ? `Your browser · ${forward.hostPort}` : `Port ${forward.hostPort} here`,
    tip: `Reached at ${openedServerUrl(forward)} on this computer, by any program here, until you remove it.`,
  }
}

/** One row of the summary of what commands reach. `warn`: a launcher can't start. */
export interface BotSandboxReachLine {
  id: 'commands' | 'files' | 'network' | 'servers' | 'stops'
  label: string
  text: string
  tip?: string
  warn?: true
}

type LauncherReach = { name: string } & ({ problem: string } | { files: string; filesTip: string; network: string; servers: string })

function launcherReach(name: string, policy: BotSandboxPolicy, reach: BotSandboxReach | undefined): LauncherReach {
  if (policy.kind === 'unavailable') return { name, problem: botSandboxReasonText(policy) }
  if (policy.kind === 'open') return { name, files: 'Like your own threads', filesTip: 'The sandbox is off for these commands.', network: 'Like your own threads', servers: 'Like your own threads' }
  const reads = policy.readsAll ? 3 : reach?.reads ?? 0
  const read = reads === 0 ? 'system files' : reads === 1 ? 'all but your home folder' : 'every file'
  return {
    name,
    files: reads === 0 ? 'Its folders only' : `Changes its folders, reads ${read}`,
    filesTip: `Commands change files only in the bot's folders. They read ${reads === 0 ? "its folders and the system's" : read}.`,
    network: BOT_SANDBOX_NETWORK_NAMES[policy.network],
    servers: reach?.servers ? 'Reachable on this computer' : 'Inside only',
  }
}

/**
 * What the bot's commands reach now, row by row (desktop `botSandboxReachLines`): off, one row; on, files, network and
 * local servers, naming a launcher only where the work's and Mousse's runner differ.
 */
export function botSandboxReachLines(view: Pick<BotSandboxView, 'setting' | 'policy' | 'runner' | 'provider' | 'reach' | 'runnerLifetime'>): BotSandboxReachLine[] {
  const ends = view.runnerLifetime === 'job_object' || view.runnerLifetime === 'pid_namespace'
  const stops: BotSandboxReachLine[] = view.runnerLifetime
    ? [{ id: 'stops', label: 'Stopping', text: ends ? 'Ends all it started' : 'Ends what it started', tip: `Background commands. ${ends ? 'Stopping one ends everything it started.' : 'Stopping one ends what it started, unless a program moved itself out of reach.'}` }]
    : []
  if (view.setting.sandbox === 'off') return [{ id: 'commands', label: 'Commands', text: 'Like your own threads', tip: 'Bot permissions, approvals and secret masking still apply.' }, ...stops]
  const launchers = [launcherReach(view.provider, view.policy, view.reach?.work), ...(view.runner ? [launcherReach(RUNNER_NAME, view.runner, view.reach?.runner)] : [])]
  const lines: BotSandboxReachLine[] = []
  for (const launcher of launchers) {
    if ('problem' in launcher) lines.push({ id: 'commands', label: launchers.length > 1 ? launcher.name : 'Commands', text: "Can't start", tip: launcher.problem, warn: true })
  }
  const held = launchers.filter((launcher): launcher is Exclude<LauncherReach, { problem: string }> => !('problem' in launcher))
  const row = (id: 'files' | 'network' | 'servers', label: string, pick: (launcher: (typeof held)[number]) => string, tip?: (launcher: (typeof held)[number]) => string) => {
    if (!held.length) return
    const texts = held.map(pick)
    const same = texts.every((text) => text === texts[0])
    const text = same ? texts[0]! : held.map((launcher, index) => `${launcher.name}: ${texts[index]}`).join('\n')
    const tips = tip ? [...new Set(held.map(tip))] : []
    lines.push({ id, label, text, ...(tips.length ? { tip: tips.join(' ') } : {}) })
  }
  row('files', 'Files', (launcher) => launcher.files, (launcher) => launcher.filesTip)
  row('network', 'Network', (launcher) => launcher.network)
  row('servers', 'Local servers', (launcher) => launcher.servers)
  const network = lines.find((line) => line.id === 'network')
  if (network && view.setting.network.kind === 'open') network.tip = BOT_SANDBOX_OPEN_NETWORK
  return [...lines, ...stops]
}
