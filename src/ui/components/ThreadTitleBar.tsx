import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { ContextUsage, ModelChoice, PermissionMode, RunState, ThreadSetupFailure } from '../../connection/types'
import { errorMessage } from '../hooks/useAsync'
import type { ThreadSettings } from '../hooks/useThreadSettings'
import { useTopRoom } from '../hooks/useTopRoom'
import { describeChoice, type ChoiceView } from '../lib/modelChoice'
import { ContextRing, ContextSheet, ModelSheet, SelectionMark, SheetOption, isPlanless, reasoningLevelLabel, PERMISSION_META } from './ComposerSheets'
import { AlertTriangle, ChevronDown, CircleAlert, Copy, Pencil, ShieldCheck, ShieldOff, SignalFull, SignalLow, SignalMedium, SignalNone, Wand2 } from './icons'
import { Sheet } from './Sheet'
import { Spinner } from './primitives'

/** What the screen around a thread puts in its title bar. */
export interface ThreadHeader {
  title: ReactNode
  /** Where the thread is: its project, then its computer. */
  subtitle?: ReactNode
  /** Back, on a phone. */
  leading?: ReactNode
  /** Actions after the thread settings button (the terminal). */
  trailing?: ReactNode
  /** A bar under the title bar (the bot that started the thread). */
  below?: ReactNode
  /** Why the computer can't be reached (`ConnectionNotice`): it comes and goes without moving the conversation. */
  notice?: ReactNode
  /** The thread's state in the computer's lists, for Needs you and Failed when this screen has not seen them itself. */
  status?: { state: RunState; error?: string; secret?: true }
  /** Why the thread's agent could not start on what it was last sent, from the computer's lists. */
  setupFailure?: ThreadSetupFailure
}

/** The live state under the title (rulebook §12): one glyph each, its word for screen readers only. */
export type ThreadLiveState = { kind: 'working' } | { kind: 'waiting'; secret?: true } | { kind: 'failed'; error?: string }

function stateLabel(state: ThreadLiveState): string {
  if (state.kind === 'working') return 'Working'
  if (state.kind === 'waiting') return state.secret ? 'Waiting for your secret' : 'Needs you'
  return state.error ? `Failed: ${state.error}` : 'Failed'
}

function StateIcon({ state }: { state: ThreadLiveState }) {
  if (state.kind === 'working') return <Spinner size={14} />
  if (state.kind === 'waiting') return <CircleAlert size={14} strokeWidth={1.75} />
  return <AlertTriangle size={14} strokeWidth={1.75} />
}

type Open = 'thread' | 'model' | 'access' | 'context'

/** The phone app's effort icon: signal bars that fill with the level. */
export function EffortIcon({ level, size = 24 }: { level?: string; size?: number }) {
  if (!level || level === 'off' || level === 'none') return <SignalNone size={size} />
  if (level === 'minimal' || level === 'low') return <SignalLow size={size} />
  if (level === 'medium') return <SignalMedium size={size} />
  return <SignalFull size={size} />
}

export function AccessIcon({ mode, size = 24 }: { mode?: PermissionMode; size?: number }) {
  if (mode === 'full') return <ShieldOff size={size} />
  if (mode === 'auto') return <Wand2 size={size} />
  if (mode === 'accept_edits') return <Pencil size={size} />
  return <ShieldCheck size={size} />
}

/** What each access mode lets the agent do, as the phone app says it. */
export const ACCESS_DETAIL: Record<PermissionMode, string> = {
  ask: 'Ask before making changes.',
  accept_edits: 'Allow edits. Ask for other actions.',
  auto: 'The agent handles routine approvals.',
  full: 'Allow the agent to act without asking.',
}

/** Permission modes to pick one of. `busy` is the one being carried out. */
export function AccessOptions({ modes, selected, busy, disabled = false, onPick }: { modes: readonly PermissionMode[]; selected?: PermissionMode; busy?: PermissionMode; disabled?: boolean; onPick(mode: PermissionMode): void }) {
  return (
    <fieldset className="m-sheet__fieldset" disabled={disabled || !!busy} aria-busy={disabled || !!busy || undefined}>
      <div className="m-options" role="menu" aria-label="Access">
        {modes.map((mode) => (
          <SheetOption
            key={mode}
            selected={selected === mode}
            leading={<span className={mode === 'full' ? 'm-settings__warning' : undefined}><AccessIcon mode={mode} /></span>}
            title={PERMISSION_META[mode].label}
            detail={ACCESS_DETAIL[mode]}
            trailing={busy === mode ? <Spinner size={18} /> : undefined}
            onClick={() => onPick(mode)}
          />
        ))}
      </div>
    </fieldset>
  )
}

/** A thread keeps the mode it was made with: one tap here copies it into a new one with another mode, and opens that. */
function ForkSheet({ open, onClose, modes, disabled, onFork }: { open: boolean; onClose(): void; modes: readonly PermissionMode[]; disabled: boolean; onFork: ForkInMode }) {
  const [busy, setBusy] = useState<PermissionMode>()
  const [error, setError] = useState<string>()
  // One key for a mode until its fork is made, so a second tap after a lost answer opens the same fork.
  const keys = useRef(new Map<PermissionMode, string>())
  const shown = useRef(open)
  useEffect(() => {
    shown.current = open
    if (!open) setError(undefined)
    return () => { shown.current = false }
  }, [open])
  const fork = async (mode: PermissionMode) => {
    const key = keys.current.get(mode) ?? crypto.randomUUID()
    keys.current.set(mode, key)
    setBusy(mode)
    setError(undefined)
    try {
      const openFork = await onFork(mode, key)
      keys.current.delete(mode)
      // Closed meanwhile: the fork is in the list, and this thread stays.
      if (shown.current) { onClose(); openFork() }
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <Sheet open={open} title="Fork in another mode" onClose={onClose}>
      <AccessOptions modes={modes} busy={busy} disabled={disabled} onPick={(mode) => void fork(mode)} />
      <p className="m-settings__note">Running subagents and the pull request link stay here.</p>
      {error && <p className="m-settings__note m-settings__note--error" role="alert">{error}</p>}
    </Sheet>
  )
}

/** Makes the fork, on `model` when given, and answers how to open it. */
export type ForkInMode = (mode: PermissionMode, clientRequestId: string, model?: ModelChoice) => Promise<() => void>

/**
 * A thread's title bar, as the phone app's (ThreadScreen.kt's DetailBar): Back, the title with where the thread is under
 * it (after a spinner while a reply runs, or the Needs you or Failed mark), then the thread settings button and the screen's own actions. The button is the
 * model's provider mark, with a shield at its corner for Full access, the one mode that acts without asking. It opens
 * the Thread sheet (ThreadSettings.kt): Model and Access rows, each showing its value. Model opens the model
 * sheet, whose Reasoning row sets the effort; Access forks the thread in another mode, or picks a fork's until its first message. Copy reference copies the thread's link.
 * On a wide screen the context ring sits beside the button.
 */
export function ThreadTitleBar({ header, scroller, settings, onFork, onCopyReference, usage, state, wide }: { header: ThreadHeader; scroller: RefObject<HTMLElement>; settings: ThreadSettings; onFork: ForkInMode; onCopyReference(): void; usage?: ContextUsage; state?: ThreadLiveState; wide: boolean }) {
  const [open, setOpen] = useState<Open>()
  const close = () => setOpen(undefined)
  const { options, choice, access } = settings
  const providers = options?.providers ?? []
  const view = describeChoice(providers, choice)
  const modelName = choiceName(view)
  const effortName = view.level ? reasoningLevelLabel(view.level) : 'Default'
  const accessName = access ? PERMISSION_META[access].label : ''
  const modes = view.account?.modes ?? []
  // A fork's mode is a choice until its first message, as in a new thread; after that another one is a fork.
  const { accessOpen } = settings
  const accessModes = accessOpen ? modes : modes.filter((mode) => mode !== access)
  const missingMode = accessOpen && view.account && access && !modes.includes(access) ? `${view.account.label} has no ${accessName}` : undefined
  const full = access === 'full'
  const ring = wide && usage && !isPlanless(view.account?.id)
  const disabled = !settings.ready

  // The bar floats over the conversation, which scrolls under it and starts below it.
  const top = useRef<HTMLDivElement>(null)
  useTopRoom(top, scroller)

  const summary = [view.fast ? `${modelName} Fast` : modelName, view.level ? `${effortName} effort` : '', access ? accessName : ''].filter(Boolean).join(', ')
  return (
    <>
      <div ref={top} className="m-thread-top">
      <header className="m-topbar m-topbar--thread">
        <div className="m-topbar__side">{header.leading}</div>
        <div className="m-topbar__title">
          <h1>{header.title}</h1>
          {(state || header.subtitle) && (
            <p>
              {/* As the phone app's subtitle: the state, then where the thread is. The glyph alone shows it. */}
              {state && <span className={`m-topbar__state m-topbar__state--${state.kind}`} title={stateLabel(state)} aria-hidden="true"><StateIcon state={state} /></span>}
              {header.subtitle && <span className="m-topbar__where">{header.subtitle}</span>}
            </p>
          )}
          <span className="m-sr-only" aria-live="polite">{state ? stateLabel(state) : ''}</span>
        </div>
        <div className="m-topbar__side m-topbar__side--end">
          {ring && usage && <ContextRing usage={usage} onClick={() => setOpen('context')} />}
          {options && (
            <button
              type="button"
              className="m-icon-button m-thread-model"
              aria-label={`Thread settings: ${summary}`}
              aria-haspopup="dialog"
              onClick={() => { setOpen('thread'); settings.refresh() }}
            >
              <SelectionMark providers={providers} instanceId={choice?.instanceId} size={24} />
              {full && <span className="m-thread-model__access" aria-hidden="true"><ShieldOff size={14} /></span>}
            </button>
          )}
          {header.trailing}
        </div>
      </header>
      {header.below}
      <div className="m-thread-notice">{header.notice}</div>
      </div>
      {options && (
        <>
          <Sheet open={open === 'thread'} title="Thread" onClose={close}>
            <div className="m-thread-settings">
              <SettingRow label="Model" value={modelName} icon={<SelectionMark providers={providers} instanceId={choice?.instanceId} size={24} />} onClick={() => setOpen('model')} />
              <SettingRow label="Access" value={accessName} detail={missingMode} icon={<AccessIcon mode={access} />} warning={full} disabled={!accessModes.length} onClick={() => setOpen('access')} />
              <button type="button" className="m-setting-row" onClick={() => { close(); onCopyReference() }}>
                <span className="m-setting-row__icon" aria-hidden="true"><Copy size={24} /></span>
                <span className="m-setting-row__label">Copy reference</span>
              </button>
              {settings.error && <p className="m-settings__note m-settings__note--error" role="alert">{settings.error}</p>}
            </div>
          </Sheet>
          <ModelSheet
            open={open === 'model'}
            onClose={close}
            providers={providers}
            choice={choice}
            favorites={settings.favorites}
            onToggleFavorite={settings.toggleFavorite}
            onSelect={settings.selectModel}
            access={access}
            disabled={disabled}
          />
          <Sheet open={open === 'access' && accessOpen} title="Access" onClose={close}>
            {missingMode && <p className="m-settings__note">{missingMode}.</p>}
            <AccessOptions modes={accessModes} selected={access} disabled={disabled} onPick={(mode) => { close(); settings.selectAccess(mode) }} />
          </Sheet>
          <ForkSheet open={open === 'access' && !accessOpen} onClose={close} modes={accessModes} disabled={disabled} onFork={onFork} />
          {wide && <ContextSheet open={open === 'context'} onClose={close} usage={usage} />}
        </>
      )}
    </>
  )
}

/** A choice's name on the Model rows: "Opus 4.8 · 1M", or "Default" when there is none. */
export function choiceName(view: ChoiceView): string {
  return view.title ? [view.title, view.context].filter(Boolean).join(' · ') : 'Default'
}

/**
 * One row of the Thread sheet: icon, name, the current value and a chevron (ThreadSettings.kt's SettingRow). `detail`
 * is a small line under the name, such as why a computer was chosen.
 */
export function SettingRow({ label, value, detail, icon, warning = false, disabled = false, onClick }: { label: string; value: string; detail?: string; icon: ReactNode; warning?: boolean; disabled?: boolean; onClick(): void }) {
  return (
    <button type="button" className="m-setting-row" aria-label={`${label}, ${value}${detail ? `, ${detail}` : ''}`} aria-haspopup="dialog" disabled={disabled} onClick={onClick}>
      <span className={warning ? 'm-setting-row__icon m-settings__warning' : 'm-setting-row__icon'} aria-hidden="true">{icon}</span>
      <span className="m-setting-row__label">{label}{detail && <span className="m-setting-row__detail">{detail}</span>}</span>
      <span className="m-setting-row__value">{value}</span>
      <ChevronDown size={20} className="m-setting-row__chevron" aria-hidden="true" />
    </button>
  )
}
