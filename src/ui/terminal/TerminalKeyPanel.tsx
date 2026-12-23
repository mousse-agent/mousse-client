// What ••• opens in the keyboard's place under a terminal: the keys a phone keyboard lacks, the commands run before
// from this phone, and the project's quick actions that are commands.
import { useEffect, useState, type ReactNode } from 'react'
import type { QuickAction } from '../../connection/quickActions'
import { panelMessage } from '../../connection/threadPanels'
import { useComputer } from '../hooks/connection'
import { Play } from '../components/icons'
import { Spinner } from '../components/primitives'
import { loadCommands } from './commandHistory'
import type { Modifier } from './keys'

const TABS = [{ id: 'keys', label: 'Keys' }, { id: 'history', label: 'History' }, { id: 'actions', label: 'Quick actions' }] as const
type Tab = (typeof TABS)[number]['id']

const NAMED: Array<{ key: string; label: string; name: string }> = [
  { key: 'backtab', label: '⇧ tab', name: 'Shift Tab' },
  { key: 'home', label: 'home', name: 'Home' },
  { key: 'end', label: 'end', name: 'End' },
  { key: 'pageup', label: 'pg up', name: 'Page up' },
  { key: 'pagedown', label: 'pg dn', name: 'Page down' },
  { key: 'delete', label: 'del', name: 'Delete' },
]
const SYMBOLS = [...'|&;<>~/$*`"\'\\-{}[]()_']
const FUNCTION_KEYS = Array.from({ length: 12 }, (_, index) => `F${index + 1}`)

export const keepFocus = { onPointerDown: (event: { preventDefault(): void }) => event.preventDefault(), onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() }

export interface TerminalKeyPanelProps {
  nodeId: string
  threadId: string
  disabled: boolean
  onKey(name: string): void
  onType(text: string): void
  onModifier(modifier: Modifier): void
  /** Puts a command on the terminal's line, and runs it when `run`. */
  onCommand(text: string, run: boolean): void
}

export function TerminalKeyPanel({ nodeId, threadId, disabled, onKey, onType, onModifier, onCommand }: TerminalKeyPanelProps) {
  const [tab, setTab] = useState<Tab>('keys')
  return (
    <div className="m-terminal__panel" role="region" aria-label="More keys">
      <div className="m-terminal__panel-tabs" role="tablist" aria-label="More keys">
        {TABS.map(({ id, label }) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} {...keepFocus} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      <div className="m-terminal__panel-body">
        {tab === 'keys' && (
          <div className="m-terminal__grid">
            <button type="button" disabled={disabled} {...keepFocus} onClick={() => onModifier('alt')}>alt</button>
            {NAMED.map(({ key, label, name }) => <button key={key} type="button" aria-label={name} disabled={disabled} {...keepFocus} onClick={() => onKey(key)}>{label}</button>)}
            {SYMBOLS.map((symbol) => <button key={symbol} type="button" disabled={disabled} {...keepFocus} onClick={() => onType(symbol)}>{symbol}</button>)}
            {FUNCTION_KEYS.map((name) => <button key={name} type="button" disabled={disabled} {...keepFocus} onClick={() => onKey(name.toLowerCase())}>{name}</button>)}
          </div>
        )}
        {tab === 'history' && <History nodeId={nodeId} disabled={disabled} onCommand={onCommand} />}
        {tab === 'actions' && <CommandActions nodeId={nodeId} threadId={threadId} disabled={disabled} onCommand={onCommand} />}
      </div>
    </div>
  )
}

type OnCommand = TerminalKeyPanelProps['onCommand']

function History({ nodeId, disabled, onCommand }: { nodeId: string; disabled: boolean; onCommand: OnCommand }) {
  const commands = loadCommands(nodeId)
  if (!commands.length) return <p className="m-terminal__panel-empty">Commands you run from this phone show here.</p>
  return <Commands items={commands.map((command) => ({ id: command, command }))} disabled={disabled} onCommand={onCommand} />
}

function CommandActions({ nodeId, threadId, disabled, onCommand }: { nodeId: string; threadId: string; disabled: boolean; onCommand: OnCommand }) {
  const { session, lists } = useComputer(nodeId)
  const api = session?.quickActions
  const projectId = lists?.threads.find((entry) => entry.id === threadId)?.projectId
  const [actions, setActions] = useState<QuickAction[]>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!api) return undefined
    let live = true
    setError(undefined)
    api.list({ threadId, ...(projectId ? { projectId } : {}) }).then(
      (listed) => { if (live) setActions(listed.actions.filter((action) => action.kind === 'bash')) },
      (failed: unknown) => { if (live) setError(panelMessage(failed, 'Couldn’t read the quick actions.')) },
    )
    return () => { live = false }
  }, [api, threadId, projectId])
  let empty: ReactNode
  if (error && !actions) empty = error
  else if (!actions) empty = <Spinner size={18} label="Loading quick actions" />
  else if (!actions.length) empty = 'No quick actions that run a command. Add them in Mousse on the computer.'
  if (empty) return <p className="m-terminal__panel-empty">{empty}</p>
  return <Commands items={actions!.map((action) => ({ id: action.id, name: action.label, command: action.payload.trim() }))} disabled={disabled} onCommand={onCommand} />
}

/** Commands to pick: a tap puts one on the terminal's line, the button at its end runs it at once. */
function Commands({ items, disabled, onCommand }: { items: Array<{ id: string; name?: string; command: string }>; disabled: boolean; onCommand: OnCommand }) {
  return (
    <ul className="m-terminal__commands">
      {items.map(({ id, name, command }) => (
        <li key={id}>
          <button type="button" className="m-terminal__command" disabled={disabled} {...keepFocus} onClick={() => onCommand(command, false)}>
            {name && <span>{name}</span>}
            <code>{command}</code>
          </button>
          <button type="button" className="m-terminal__run" aria-label={`Run ${name ?? command}`} disabled={disabled} {...keepFocus} onClick={() => onCommand(command, true)}><Play size={16} /></button>
        </li>
      ))}
    </ul>
  )
}
