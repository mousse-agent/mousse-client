import { useState, type ReactNode } from 'react'
import type { ThreadSettings } from '../hooks/useThreadSettings'
import { ContextRing, ContextSheet, ModelSheet, isPlanless, modelSummary } from './ComposerSheets'
import { ProviderIcon } from './providerIcons'
import { ShieldOff, Sparkles } from './icons'
import { Spinner } from './primitives'

/** What the screen around a thread puts in its title bar. */
export interface ThreadHeader {
  title: ReactNode
  /** Where the thread is: its project, then its computer. */
  subtitle?: ReactNode
  /** Back, on a phone. */
  leading?: ReactNode
  /** Actions after the model button (the terminal). */
  trailing?: ReactNode
  /** A bar under the title bar (the bot that started the thread). */
  below?: ReactNode
}

/**
 * A thread's title bar, as the phone app's (ThreadScreen.kt's DetailBar): Back, the title with where the thread is
 * under it (and Working while a reply runs), then the model button and the screen's own actions. The model button is
 * the model's provider mark; it opens the model sheet with its reasoning levels, speed and permission mode. Full
 * access, the one mode that acts without asking, adds a shield at its corner. On a wide screen the context ring sits
 * beside it; a phone leaves it out.
 */
export function ThreadTitleBar({ header, settings, working, wide }: { header: ThreadHeader; settings: ThreadSettings; working: boolean; wide: boolean }) {
  const [sheet, setSheet] = useState<'model' | 'context'>()
  const { options } = settings
  const summary = options ? modelSummary(options.providers, settings.providerId, settings.modelId) : undefined
  const full = settings.permission?.mode === 'full'
  const ring = wide && settings.usage && !isPlanless(settings.providerId)
  return (
    <>
      <header className="m-topbar m-topbar--thread">
        <div className="m-topbar__side">{header.leading}</div>
        <div className="m-topbar__title">
          <h1>{header.title}</h1>
          {(working || header.subtitle) && (
            <p>
              {working && <span className="m-topbar__working"><Spinner size={11} />Working</span>}
              {working && header.subtitle && <span className="m-topbar__dot" aria-hidden="true">·</span>}
              {header.subtitle && <span className="m-topbar__where">{header.subtitle}</span>}
            </p>
          )}
        </div>
        <div className="m-topbar__side m-topbar__side--end">
          {ring && settings.usage && <ContextRing usage={settings.usage} onClick={() => setSheet('context')} />}
          {options && summary && (
            <button
              type="button"
              className="m-icon-button m-thread-model"
              aria-label={`Model: ${summary}${full ? ', Full access' : ''}`}
              title={summary}
              aria-haspopup="dialog"
              onClick={() => { setSheet('model'); settings.refresh() }}
            >
              {settings.providerId ? <ProviderIcon providerId={settings.providerId} size={22} /> : <Sparkles size={22} />}
              {full && <span className="m-thread-model__access" aria-hidden="true"><ShieldOff size={11} strokeWidth={2.2} /></span>}
            </button>
          )}
          {header.trailing}
        </div>
      </header>
      {header.below}
      {options && (
        <>
          <ModelSheet
            open={sheet === 'model'}
            onClose={() => setSheet(undefined)}
            providers={options.providers}
            providerId={settings.providerId}
            modelId={settings.modelId}
            favorites={settings.favorites}
            onToggleFavorite={settings.toggleFavorite}
            onSelect={settings.selectModel}
            permission={settings.permission}
            disabled={!settings.ready}
          />
          {wide && <ContextSheet open={sheet === 'context'} onClose={() => setSheet(undefined)} usage={settings.usage} />}
        </>
      )}
    </>
  )
}
