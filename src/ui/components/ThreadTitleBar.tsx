import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PermissionMode, RunState } from '../../connection/types'
import type { ThreadSettings } from '../hooks/useThreadSettings'
import { ContextRing, ContextSheet, ModelSheet, SheetOption, effortsOf, isPlanless, modelLabel, modelWithEffort, reasoningLevelLabel, runSettingsOf, PERMISSION_META } from './ComposerSheets'
import { ProviderIcon } from './providerIcons'
import { AlertTriangle, ChevronDown, CircleAlert, Pencil, ShieldCheck, ShieldOff, SignalFull, SignalLow, SignalMedium, SignalNone, Sparkles, Wand2 } from './icons'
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
  /** The thread's state in the computer's lists, for Needs you and Failed when this screen has not seen them itself. */
  status?: { state: RunState; error?: string }
}

/** The live state under the title (rulebook §12): one glyph each, its word for screen readers only. */
export type ThreadLiveState = { kind: 'working' } | { kind: 'waiting' } | { kind: 'failed'; error?: string }

function stateLabel(state: ThreadLiveState): string {
  if (state.kind === 'working') return 'Working'
  if (state.kind === 'waiting') return 'Needs you'
  return state.error ? `Failed: ${state.error}` : 'Failed'
}

function StateIcon({ state }: { state: ThreadLiveState }) {
  if (state.kind === 'working') return <Spinner size={14} />
  if (state.kind === 'waiting') return <CircleAlert size={14} strokeWidth={1.75} />
  return <AlertTriangle size={14} strokeWidth={1.75} />
}

type Open = 'thread' | 'model' | 'effort' | 'access' | 'context'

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

/**
 * A thread's title bar, as the phone app's (ThreadScreen.kt's DetailBar): Back, the title with where the thread is under
 * it (after a spinner while a reply runs, or the Needs you or Failed mark), then the thread settings button and the screen's own actions. The button is the
 * model's provider mark, with a shield at its corner for Full access, the one mode that acts without asking. It opens
 * the Thread sheet (ThreadSettings.kt): Model, Effort and Access rows, each showing its value. Model opens the model
 * sheet; Effort and Access open their own choices. On a wide screen the context ring sits beside the button.
 */
export function ThreadTitleBar({ header, settings, state, wide }: { header: ThreadHeader; settings: ThreadSettings; state?: ThreadLiveState; wide: boolean }) {
  const [open, setOpen] = useState<Open>()
  const close = () => setOpen(undefined)
  const { options, providerId, modelId } = settings
  const providers = options?.providers ?? []
  const label = options ? modelLabel(providers, providerId, modelId) : undefined
  const modelName = label ? [label.title, label.context].filter(Boolean).join(' · ') : 'Default'
  const efforts = effortsOf(providers, providerId, modelId)
  const effortName = efforts.current ? reasoningLevelLabel(efforts.current) : 'Default'
  const access = settings.permission?.mode
  const accessName = access ? PERMISSION_META[access].label : 'Default'
  const full = access === 'full'
  const ring = wide && settings.usage && !isPlanless(settings.providerId)
  const disabled = !settings.ready

  // The bar floats over the conversation: the transcript scrolls under it, and starts below it by the height written
  // here on the thread around it (the bar, plus the bot's bar under it when there is one).
  const top = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = top.current
    const thread = element?.parentElement
    if (!element || !thread) return undefined
    const update = () => thread.style.setProperty('--m-thread-top', `${element.offsetHeight}px`)
    update()
    if (typeof ResizeObserver === 'undefined') return () => thread.style.removeProperty('--m-thread-top')
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      observer.disconnect()
      thread.style.removeProperty('--m-thread-top')
    }
  }, [])

  const fast = runSettingsOf(providers, providerId, modelId).fast
  const summary = [fast ? `${modelName} Fast` : modelName, efforts.current ? `${effortName} effort` : '', access ? accessName : ''].filter(Boolean).join(', ')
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
          {ring && settings.usage && <ContextRing usage={settings.usage} onClick={() => setOpen('context')} />}
          {options && (
            <button
              type="button"
              className="m-icon-button m-thread-model"
              aria-label={`Thread settings: ${summary}`}
              aria-haspopup="dialog"
              onClick={() => { setOpen('thread'); settings.refresh() }}
            >
              {providerId ? <ProviderIcon providerId={providerId} size={24} /> : <Sparkles size={24} />}
              {full && <span className="m-thread-model__access" aria-hidden="true"><ShieldOff size={14} /></span>}
            </button>
          )}
          {header.trailing}
        </div>
      </header>
      {header.below}
      </div>
      {options && (
        <>
          <Sheet open={open === 'thread'} title="Thread" onClose={close}>
            <div className="m-thread-settings">
              <SettingRow label="Model" value={modelName} icon={providerId ? <ProviderIcon providerId={providerId} size={24} /> : <Sparkles size={24} />} onClick={() => setOpen('model')} />
              {efforts.levels.length > 0 && (
                <SettingRow label="Effort" value={effortName} icon={<EffortIcon level={efforts.current} />} onClick={() => setOpen('effort')} />
              )}
              <SettingRow label="Access" value={accessName} icon={<AccessIcon mode={access} />} warning={full} onClick={() => setOpen('access')} />
              {settings.error && <p className="m-settings__note m-settings__note--error" role="alert">{settings.error}</p>}
            </div>
          </Sheet>
          <ModelSheet
            open={open === 'model'}
            onClose={close}
            providers={providers}
            providerId={providerId}
            modelId={modelId}
            favorites={settings.favorites}
            onToggleFavorite={settings.toggleFavorite}
            onSelect={settings.selectModel}
            permission={settings.permission}
            disabled={disabled}
          />
          <Sheet open={open === 'effort'} title="Effort" onClose={close}>
            <fieldset className="m-sheet__fieldset" disabled={disabled} aria-busy={disabled || undefined}><div className="m-options" role="menu" aria-label="Effort">
              {efforts.levels.map((level) => (
                <SheetOption
                  key={level}
                  selected={efforts.current === level}
                  leading={<EffortIcon level={level} />}
                  title={reasoningLevelLabel(level)}
                  onClick={() => {
                    close()
                    if (providerId && modelId && level !== efforts.current) settings.selectModel(providerId, modelWithEffort(providers, providerId, modelId, level))
                  }}
                />
              ))}
            </div></fieldset>
          </Sheet>
          <Sheet open={open === 'access'} title="Access" onClose={close}>
            {settings.accessChoices.length ? (
              <fieldset className="m-sheet__fieldset" disabled={disabled} aria-busy={disabled || undefined}><div className="m-options" role="menu" aria-label="Access">
                {settings.accessChoices.map((mode) => (
                  <SheetOption
                    key={mode}
                    selected={access === mode}
                    leading={<span className={mode === 'full' ? 'm-settings__warning' : undefined}><AccessIcon mode={mode} /></span>}
                    title={PERMISSION_META[mode].label}
                    detail={ACCESS_DETAIL[mode]}
                    onClick={() => { close(); if (mode !== access) settings.selectAccess(mode) }}
                  />
                ))}
              </div></fieldset>
            ) : (
              <p className="m-settings__note">{settings.permission?.computer ? `Change access in Mousse on ${settings.permission.computer}.` : 'Change access in Mousse on the computer.'}</p>
            )}
          </Sheet>
          {wide && <ContextSheet open={open === 'context'} onClose={close} usage={settings.usage} />}
        </>
      )}
    </>
  )
}

/** One row of the Thread sheet: icon, name, the current value and a chevron (ThreadSettings.kt's SettingRow). */
export function SettingRow({ label, value, icon, warning = false, disabled = false, onClick }: { label: string; value: string; icon: ReactNode; warning?: boolean; disabled?: boolean; onClick(): void }) {
  return (
    <button type="button" className="m-setting-row" aria-label={`${label}, ${value}`} aria-haspopup="dialog" disabled={disabled} onClick={onClick}>
      <span className={warning ? 'm-setting-row__icon m-settings__warning' : 'm-setting-row__icon'} aria-hidden="true">{icon}</span>
      <span className="m-setting-row__label">{label}</span>
      <span className="m-setting-row__value">{value}</span>
      <ChevronDown size={20} className="m-setting-row__chevron" aria-hidden="true" />
    </button>
  )
}
