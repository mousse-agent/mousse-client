// A bot's command sandbox in About (desktop renderer/components/bots/BotSandboxSettings.tsx, BotSandboxServers.tsx): one
// Sandbox row under Run commands with its state, which opens the Sandbox settings: Limit commands, Files (with the
// folders the bot reaches), Network, Local servers with the servers the owner opened, what the owner keeps allowing,
// then what commands reach and, where a launcher can't start, Repair and Turn off this limit. Changes save at once on
// the bot's computer, under the revision shown; one made elsewhere meanwhile shows what holds there now.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BOTS_FULL_NEEDED, type BotKeptLaunch, type BotSandboxNetworkKind, type BotSandboxReason, type BotSandboxServers, type ComputerBots, type ListBot } from '../../connection/bots'
import { ChevronRight, Shield, X } from '../components/icons'
import { Segmented } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { copyText } from '../timeline/actions'
import { showToast } from '../toast/toastStore'
import { PermissionSwitch } from './BotAboutSections'
import { BotFileAccessSection } from './BotFileAccessSection'
import { BOT_SANDBOX_ALLOW_ONCE, BOT_SANDBOX_KEEP_ALLOWING } from './botAsks'
import {
  BOT_SANDBOX_INSTALL,
  BOT_SANDBOX_LABEL,
  BOT_SANDBOX_NETWORK_KINDS,
  BOT_SANDBOX_NETWORK_NAMES,
  BOT_SANDBOX_NETWORK_TIPS,
  BOT_SANDBOX_OFF_TIP,
  BOT_SANDBOX_OPEN_NETWORK,
  BOT_SANDBOX_SERVERS_CHOICES,
  BOT_SANDBOX_SERVERS_NAMES,
  BOT_SANDBOX_SERVERS_TIPS,
  BOT_SANDBOX_SWITCH,
  BOT_SANDBOX_TURN_OFF,
  botSandboxAllowanceText,
  botSandboxCardActions,
  botSandboxProblem,
  botSandboxReachLines,
  botSandboxReasonText,
  botSandboxState,
  forwardText,
  keepAllowingTip,
  serversHoldText,
} from './botSandbox'
import {
  allowLaunch,
  closeServer,
  installKey,
  installSandbox,
  loadSandbox,
  recheckSandbox,
  setSandbox,
  useBotSandbox,
} from './botSandboxStore'

/**
 * About → Can use: the Sandbox row, its state on the right, opening the Sandbox settings. A phone at Use is told it
 * needs Full control there; a computer that offers no sandbox to phones shows no row.
 */
export function BotSandboxRow({ bot, bots, refresh }: { bot: ListBot; bots: ComputerBots; refresh?: unknown }) {
  const state = useBotSandbox(bots, bot.id)
  const [open, setOpen] = useState(false)
  useEffect(() => { void loadSandbox(bots, bot.id) }, [bots, bot.id, refresh])
  if (state.needsFull) {
    return (
      <div className="bot-about__row bot-sandbox-entry is-locked" data-testid="bot-sandbox">
        <Shield size={15} aria-hidden />
        <span>
          <span className="bot-about__title-line">{BOT_SANDBOX_LABEL}</span>
          <small>{BOTS_FULL_NEEDED}</small>
        </span>
      </div>
    )
  }
  const view = state.view
  if (!view) return null
  const shown = botSandboxState(view)
  return (
    <>
      <button type="button" className="bot-about__row bot-sandbox-entry" data-testid="bot-sandbox" aria-haspopup="dialog" aria-label={`Sandbox: ${shown.text}`} onClick={() => setOpen(true)}>
        <Shield size={15} aria-hidden />
        <span><span className="bot-about__title-line">{BOT_SANDBOX_LABEL}</span></span>
        <span className={`bot-sandbox-entry__value${shown.warn ? ' is-warn' : ''}`}>{shown.text}</span>
        <ChevronRight size={14} aria-hidden />
      </button>
      <BotSandboxSheet open={open} bot={bot} bots={bots} onClose={() => setOpen(false)} />
    </>
  )
}

/**
 * One row of the Sandbox settings: its name, what holds or its switch or remove button (`action`), a choice under it
 * (`control`), and its details under that (a phone has no tooltips).
 */
function Item({ title, value, note, action, control, dimmed = false, warn = false, testId }: {
  title: ReactNode
  value?: ReactNode
  note?: string
  action?: ReactNode
  control?: ReactNode
  dimmed?: boolean
  warn?: boolean
  testId?: string
}) {
  return (
    <div className={`bot-sandbox-item${dimmed ? ' is-dimmed' : ''}`} data-testid={testId}>
      <div className="bot-sandbox-item__line">
        <span className="bot-sandbox-item__title">{title}</span>
        {value !== undefined && <span className={`bot-sandbox-item__value${warn ? ' is-warn' : ''}`}>{value}</span>}
        {action}
      </div>
      {control}
      {note && <small className="bot-sandbox-item__note">{note}</small>}
    </div>
  )
}

/** The Sandbox settings: every setting of the bot's command sandbox on its computer, then what commands reach now. */
export function BotSandboxSheet({ open, bot, bots, onClose }: { open: boolean; bot: ListBot; bots: ComputerBots; onClose(): void }) {
  const state = useBotSandbox(bots, bot.id)
  const view = state.view
  const reach = useMemo(() => (view ? botSandboxReachLines(view) : []), [view])
  // What it is there now, each time it opens.
  useEffect(() => { if (open) void loadSandbox(bots, bot.id) }, [open, bots, bot.id])
  if (!view) return <Sheet open={false} title={BOT_SANDBOX_LABEL} onClose={onClose}>{null}</Sheet>

  const on = view.setting.sandbox === 'on'
  const locked = Boolean(state.busy) || !bots.setSandbox
  const kind = view.setting.network.kind
  const problem = botSandboxProblem(view)
  const servers = view.servers
  const serversLine = reach.find((line) => line.id === 'servers')
  const summary = reach.filter((line) => line.id !== 'servers')
  const change = (next: Parameters<typeof setSandbox>[2]) => void setSandbox(bots, bot.id, next, true)
  const networkNote = !on ? 'Applies when the sandbox is on.' : kind === 'open' ? BOT_SANDBOX_OPEN_NETWORK : BOT_SANDBOX_NETWORK_TIPS[kind]
  const held = on && servers?.hold === 'inside'
  // The work's own commands on a provider's sandbox don't share the network: said once.
  const apart = servers?.apart ? ` Its ${servers.apart} commands keep their own: it starts servers as background commands.` : ''
  const serversShown = servers && !held
    ? { text: serversHoldText(servers.hold).text, note: servers.note ?? serversHoldText(servers.hold).tip, warn: servers.hold === 'unavailable' }
    : !servers
      ? serversLine
        ? { text: serversLine.text, note: serversLine.tip, warn: false }
        : on
          ? { text: "Commands can't start", note: 'See what commands reach below.', warn: true }
          : { text: 'Like your own threads', note: 'The sandbox is off.', warn: false }
      : undefined
  const files = reach.find((line) => line.id === 'files')

  return (
    <Sheet open={open} title={BOT_SANDBOX_LABEL} onClose={onClose}>
      <div className="bot-sandbox-sheet" data-testid="bot-sandbox-settings" aria-busy={state.busy ? true : undefined}>
        <p className="bot-sandbox-where">On {view.computer}</p>
        {!bots.setSandbox && <p className="bot-about__empty">Update Mousse on the computer to change this from your phone.</p>}
        <div className="bot-sandbox-section">
          <Item title={BOT_SANDBOX_SWITCH} testId="bot-sandbox-switch" {...(on ? {} : { note: BOT_SANDBOX_OFF_TIP })}
            action={<PermissionSwitch label={BOT_SANDBOX_SWITCH} checked={on} disabled={locked} onChange={(next) => change({ sandbox: next ? 'on' : 'off' })} />} />
          <Item title="Files" testId="bot-sandbox-files" dimmed={!on}
            value={!on ? 'Like your own threads' : files?.text ?? 'Its folders only'}
            note={!on ? 'The sandbox is off: commands reach the files you can.' : files?.tip ?? "Commands change files only in the bot's folders."} />
          <BotFileAccessSection bot={bot} bots={bots} />
          <Item title="Network" testId="bot-sandbox-network" dimmed={!on} note={networkNote}
            control={(
              <Segmented<BotSandboxNetworkKind | 'open'>
                label="Network"
                value={kind}
                disabled={locked || !on}
                options={BOT_SANDBOX_NETWORK_KINDS.map((option) => ({ value: option, label: BOT_SANDBOX_NETWORK_NAMES[option] }))}
                onChange={(next) => { if (next !== 'open' && next !== kind) change({ network: { kind: next } }) }}
              />
            )} />
          {held ? (
            <Item title="Local servers" testId="bot-sandbox-servers" note={`${BOT_SANDBOX_SERVERS_TIPS[view.setting.servers ?? 'inside']}${apart}`}
              control={(
                <Segmented<BotSandboxServers>
                  label="Local servers"
                  value={view.setting.servers ?? 'inside'}
                  disabled={locked}
                  options={BOT_SANDBOX_SERVERS_CHOICES.map((choice) => ({ value: choice, label: BOT_SANDBOX_SERVERS_NAMES[choice] }))}
                  onChange={(next) => { if (next !== (view.setting.servers ?? 'inside')) change({ servers: next }) }}
                />
              )} />
          ) : serversShown && (
            <Item title="Local servers" testId="bot-sandbox-servers" dimmed={!on} value={serversShown.text} warn={serversShown.warn} {...(serversShown.note ? { note: serversShown.note } : {})} />
          )}
          {servers?.forwards.map((forward) => {
            const text = forwardText(forward)
            return (
              <Item key={forward.id} title={text.title} testId="bot-sandbox-forward" value={text.value} note={text.tip}
                action={<RemoveButton label={`Close port ${forward.port}`} disabled={locked || !bots.closeServer} onRemove={() => void closeServer(bots, bot.id, forward.id)} />} />
            )
          })}
          {view.setting.allowances.map((allowance) => {
            const said = botSandboxAllowanceText(allowance)
            return (
              <Item key={allowance.id} title="Background commands" testId="bot-sandbox-allowance" dimmed={!on} value={said.text} note={said.tip}
                action={<RemoveButton label={`Stop allowing: ${said.text}`} disabled={locked} onRemove={() => change({ removeAllowance: allowance.id })} />} />
            )
          })}
        </div>
        <h4 className="bot-sandbox-heading">What commands reach</h4>
        <div className="bot-sandbox-section" data-testid="bot-sandbox-reach">
          {summary.map((line) => (
            <Item key={`${line.id}:${line.label}`} title={line.label} value={<span className="bot-sandbox-item__lines">{line.text}</span>} warn={Boolean(line.warn)} {...(line.tip ? { note: line.tip } : {})} />
          ))}
        </div>
        {problem && <p className="bot-sandbox-problem">{botSandboxReasonText(problem)}</p>}
        {problem && <BotSandboxActions bots={bots} botId={bot.id} computer={view.computer} policy={problem} />}
        {state.error && <p className="bot-file-ask__refused" role="alert">{state.error}</p>}
      </div>
    </Sheet>
  )
}

function RemoveButton({ label, disabled, onRemove }: { label: string; disabled: boolean; onRemove(): void }) {
  return (
    <button type="button" className="bot-sandbox-remove" aria-label={label} title={label} disabled={disabled} onClick={onRemove}>
      <X size={14} aria-hidden />
    </button>
  )
}

/**
 * The buttons for a launcher that can't start, as the bot's computer can act on them now: Repair (the command that
 * installs what's missing, or a fresh start), Allow once and Keep allowing for a kept background command (`launch`, a
 * card's while its computer keeps it), and Turn off this limit. A phone opens no terminal on the bot's computer, so
 * Repair's install command shows here, to run there, with Check again.
 */
export function BotSandboxActions({ bots, botId, computer, policy, entry, cardKey, launch }: {
  bots: ComputerBots
  botId: string
  computer?: string
  /** The launcher that can't start; a card from an older computer may name no reason. */
  policy: { reason?: BotSandboxReason; repair: 'install' | 'none'; network?: BotSandboxNetworkKind }
  /** The card's launcher (`BotSandboxCard.entry`), for Repair. */
  entry?: string
  /** The card's own place, under which "nothing to install" is kept; none in the settings. */
  cardKey?: string
  launch?: BotKeptLaunch
}) {
  const state = useBotSandbox(bots, botId)
  const [command, setCommand] = useState<string>()
  const key = installKey(botId, cardKey)
  const install = policy.repair === 'install' && !state.noInstall.has(key) && Boolean(bots.installSandbox)
  const actions = botSandboxCardActions(policy, { install, held: Boolean(launch && bots.answerLaunch) })
  const off = Boolean(state.busy)
  const repair = async () => {
    if (!install) return void recheckSandbox(bots, botId)
    setCommand(await installSandbox(bots, botId, entry, key))
  }
  return (
    <span className="bot-sandbox-actions">
      <span className="bot-ask-buttons" role="group" aria-label="Command sandbox">
        {actions.map((action) => {
          switch (action) {
            case 'repair':
              return <button key={action} type="button" disabled={off} onClick={() => void repair()}>{BOT_SANDBOX_INSTALL}</button>
            case 'allow_once':
            case 'keep_allowing':
              return (
                <button key={action} type="button" disabled={off} title={action === 'allow_once' ? `Runs it once outside the sandbox: ${launch!.command}` : keepAllowingTip(policy)}
                  onClick={() => void allowLaunch(bots, botId, launch!, action)}>
                  {action === 'allow_once' ? BOT_SANDBOX_ALLOW_ONCE : BOT_SANDBOX_KEEP_ALLOWING}
                </button>
              )
            case 'turn_off':
              // Under the revision shown: changed on another device meanwhile, nothing is written, what holds there now
              // shows with a line saying so, and the person chooses again.
              return <button key={action} type="button" disabled={off || !bots.setSandbox} onClick={() => void setSandbox(bots, botId, { sandbox: 'off' }, true, true)}>{BOT_SANDBOX_TURN_OFF}</button>
          }
        })}
      </span>
      {state.notice && <span className="bot-ask-refusal" role="status">{state.notice}</span>}
      {command && (
        <span className="bot-sandbox-install" role="status">
          <span className="bot-ask-refusal">Run this in a terminal on {computer ?? 'the computer'}, then check again.</span>
          <code className="bot-card-code bot-sandbox-launch__command">{command}</code>
          <span className="bot-ask-buttons">
            <button type="button" onClick={() => void copyText(command).then((ok) => showToast({ key: 'bot-sandbox-copy', tone: ok ? 'success' : 'error', message: ok ? 'Copied' : 'Couldn’t copy' }))}>Copy</button>
            <button type="button" disabled={off} onClick={() => { setCommand(undefined); void recheckSandbox(bots, botId) }}>Check again</button>
          </span>
        </span>
      )}
    </span>
  )
}
