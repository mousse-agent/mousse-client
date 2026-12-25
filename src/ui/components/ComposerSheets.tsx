// Phone versions of the desktop composer's menus (ModelFamilyMenu with its run settings from
// ComposerEffortPicker, the /skills picker and the context-usage popover), as bottom sheets.
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { isUncertain, type ComposerSkill, type ContextUsage, type LlmProviderOption, type ModelChoice, type PermissionMode, type QueuedMessage } from '../../connection/types'
import { withoutAttachedFiles } from '../../connection/attachedFilesMarker'
import { wordsBesideImages } from '../../connection/timelineItems'
import { formatEffortLabel, groupModelsByFamily, type ModelFamily } from '../lib/modelVariants'
import { describeChoice, familyOfChoice, pickEffort, pickSpeed, pickVariant } from '../lib/modelChoice'
import { ArrowDown, ArrowTurnForward, ArrowUp, Check, Copy, LayoutGrid, Pencil, ShieldCheck, ShieldOff, Sparkles, Star, Trash2, Wand2, Zap } from './icons'
import { ProviderIcon, providerMakerId } from './providerIcons'
import { accountOf, favoriteKey, instanceBadges, sharedLogos } from '../lib/providerListings'
import { SearchField } from './primitives'
import { Sheet } from './Sheet'

/** Providers that cannot plan (the desktop hides Plan for them). */
export const isPlanless = (providerId: string | undefined) => !!providerId && providerId.toLowerCase().includes('antigravity')

export function SheetOption({ selected, onClick, leading, title, detail, trailing, label }: {
  selected?: boolean
  onClick(): void
  leading?: ReactNode
  title: ReactNode
  detail?: ReactNode
  trailing?: ReactNode
  label?: string
}) {
  return (
    <button type="button" role="menuitemradio" aria-checked={selected ?? false} aria-label={label} className={`m-option${selected ? ' m-option--selected' : ''}`} onClick={onClick}>
      {leading && <span className="m-option__leading">{leading}</span>}
      <span className="m-option__body">
        <span className="m-option__title">{title}</span>
        {detail && <span className="m-option__detail">{detail}</span>}
      </span>
      {trailing}
      {selected && <Check size={18} className="m-option__check" />}
    </button>
  )
}

interface FlatEntry {
  /** The account (provider instance) serving the model; models are listed under a heading per account. */
  account: LlmProviderOption
  /** Initials telling apart accounts that share a logo (`instanceBadges`). */
  badge?: string
  /** Another account shares the logo: the row names its account. */
  sharedLogo: boolean
  /** The model's maker ("Anthropic") where the provider lists several makers' models and it is not the provider's own. */
  maker?: string
  family: ModelFamily
}

/**
 * The maker to name under a model of a provider that lists several makers' models (the desktop's makerLabelOf): its
 * display name, never a raw id, and not the provider itself.
 */
function makerLabelOf(providerId: string, providerLabel: string, family: Pick<ModelFamily, 'brandId' | 'brandLabel'>): string | undefined {
  if (family.brandLabel === family.brandId || family.brandId === 'other') return undefined
  const same = providerMakerId(family.brandId) === providerMakerId(providerId) || family.brandLabel.trim().toLowerCase() === providerLabel.trim().toLowerCase()
  return same ? undefined : family.brandLabel
}

/** A provider's mark, with the badge that tells it apart from another account sharing its logo. */
export function ListingMark({ providerId, badge, size }: { providerId: string; badge?: string; size: number }) {
  return (
    <span className="m-listing-mark">
      <ProviderIcon providerId={providerId} size={size} />
      {badge && <span className="m-listing-mark__badge" aria-hidden="true">{badge}</span>}
    </span>
  )
}

/** The mark of the account a choice runs on, with its badge; the generic mark when the computer doesn't list it. */
export function SelectionMark({ providers, instanceId, size }: { providers: LlmProviderOption[]; instanceId?: string; size: number }) {
  const account = accountOf(providers, instanceId)
  if (!account) return <Sparkles size={size} />
  const badge = instanceBadges(providers.filter((provider) => provider.models.length)).get(account.instanceId)
  return <ListingMark providerId={account.id} badge={badge} size={size} />
}

export function ModelSheet({ open, onClose, providers, choice, favorites, onToggleFavorite, onSelect, permission, disabled = false }: {
  open: boolean
  onClose(): void
  providers: LlmProviderOption[]
  /** The choice shown now: the thread's, else the computer's default. */
  choice?: ModelChoice
  favorites: Set<string>
  onToggleFavorite(key: string): void
  onSelect(choice: ModelChoice): void
  permission?: PermissionView
  /** While the thread's settings are read again: everything shows, nothing can be picked. */
  disabled?: boolean
}) {
  const [query, setQuery] = useState('')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [rail, setRail] = useState<string>('all')

  // An account that lists no models is not offered.
  const accounts = useMemo(() => providers.filter((provider) => provider.models.length), [providers])

  const entries = useMemo((): FlatEntry[] => {
    const badges = instanceBadges(accounts)
    const shared = sharedLogos(accounts)
    return accounts.flatMap((account) => {
      const families = groupModelsByFamily(account.id, account.models)
      const multiBrand = new Set(families.map((family) => family.brandId)).size > 1
      const badge = badges.get(account.instanceId)
      return families.map((family) => {
        const maker = multiBrand ? makerLabelOf(account.id, account.label, family) : undefined
        return { account, ...(badge ? { badge } : {}), sharedLogo: shared.has(account.instanceId), ...(maker ? { maker } : {}), family }
      })
    })
  }, [accounts])

  const sameNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const account of accounts) counts.set(account.label, (counts.get(account.label) ?? 0) + 1)
    return new Set([...counts].filter(([, count]) => count > 1).map(([label]) => label))
  }, [accounts])

  const badges = useMemo(() => instanceBadges(accounts), [accounts])
  const keyOf = (entry: FlatEntry) => favoriteKey(entry.account.instanceId, entry.family.familyId)
  const needle = query.trim().toLowerCase()
  const visible = entries.filter((entry) => {
    if (rail !== 'all' && entry.account.instanceId !== rail) return false
    if (favoritesOnly && !favorites.has(keyOf(entry))) return false
    if (!needle) return true
    return [entry.family.familyLabel, entry.family.brandLabel, entry.account.label, ...entry.family.variants.flatMap((variant) => [variant.id, variant.label])]
      .some((text) => text.toLowerCase().includes(needle))
  })
  // Only the row of the choice's own account shows selected.
  const selectedFamily = familyOfChoice(accounts, choice)
  const view = describeChoice(accounts, choice)

  const choose = (entry: FlatEntry, context?: string) => {
    const next = pickVariant(entry.account, entry.family, choice, context)
    if (next) onSelect(next)
    onClose()
  }

  return (
    <Sheet
      open={open}
      title="Model"
      onClose={onClose}
      footer={<fieldset className="m-sheet__fieldset" disabled={disabled} aria-busy={disabled || undefined}><RunSettings providers={providers} choice={choice} permission={permission} onSelect={onSelect} onClose={onClose} /></fieldset>}
    >
      {accounts.length === 0 ? (
        <p className="m-sheet__lead">No providers connected. Connect one in Mousse on the computer.</p>
      ) : (
        <fieldset className="m-sheet__fieldset" disabled={disabled} aria-busy={disabled || undefined}>
          <div className="m-model-search">
            <button
              type="button"
              className="m-model-search__favorites"
              aria-pressed={favoritesOnly}
              aria-label="Favorites only"
              onClick={() => setFavoritesOnly((value) => !value)}
            >
              <Star size={17} />
            </button>
            <SearchField value={query} onChange={setQuery} placeholder="Search models" />
          </div>
          {accounts.length > 1 && (
            <div className="m-chips m-model-rail" role="tablist" aria-label="Providers">
              <button type="button" role="tab" className="m-chip m-chip--icon" aria-pressed={rail === 'all'} aria-selected={rail === 'all'} onClick={() => setRail('all')}>
                <LayoutGrid size={15} /> All
              </button>
              {accounts.map((account) => (
                <button key={account.instanceId} type="button" role="tab" className="m-chip m-chip--icon" aria-pressed={rail === account.instanceId} aria-selected={rail === account.instanceId} onClick={() => setRail(account.instanceId)}>
                  <ListingMark providerId={account.id} badge={badges.get(account.instanceId)} size={15} /> {account.label}
                </button>
              ))}
            </div>
          )}
          <div className="m-options" role="menu" aria-label="Models">
            {visible.length === 0 && <p className="m-sheet__lead">{favoritesOnly ? 'No favorite models yet. Tap a star to add one.' : 'No models match.'}</p>}
            {visible.map((entry, index) => {
              const instanceId = entry.account.instanceId
              // A heading with the provider's mark starts each account's models.
              const heading = accounts.length > 1 && visible[index - 1]?.account.instanceId !== instanceId
              // The account where another shares its logo, then the model's maker where the provider lists several.
              const detail = [entry.sharedLogo ? entry.account.label : undefined, entry.maker].filter(Boolean).join(' · ')
              const selected = !!selectedFamily && choice?.instanceId === instanceId && selectedFamily.familyId === entry.family.familyId
              const starred = favorites.has(keyOf(entry))
              // Two accounts of one name are told apart by the badge alone: a screen reader reads it too.
              const account = entry.badge && sameNames.has(entry.account.label) ? `${entry.account.label} (${entry.badge})` : entry.account.label
              return (
                <Fragment key={`${instanceId}:${entry.family.familyId}`}>
                {heading && (
                  <h3 className="m-model-heading">
                    <span className="m-model-heading__mark" aria-hidden="true"><ListingMark providerId={entry.account.id} badge={entry.badge} size={18} /></span>
                    {entry.account.label}
                  </h3>
                )}
                <div className="m-model-row">
                  <SheetOption
                    selected={selected}
                    label={`${entry.family.familyLabel}, ${account}`}
                    leading={<ListingMark providerId={entry.account.id} badge={entry.badge} size={20} />}
                    title={entry.family.familyLabel}
                    detail={detail || undefined}
                    onClick={() => choose(entry)}
                  />
                  <button
                    type="button"
                    className="m-model-row__star"
                    aria-pressed={starred}
                    aria-label={starred ? `Remove ${entry.family.familyLabel} from favorites` : `Add ${entry.family.familyLabel} to favorites`}
                    onClick={() => onToggleFavorite(keyOf(entry))}
                  >
                    <Star size={17} />
                  </button>
                  {entry.family.contexts.length > 1 && (
                    <div className="m-model-row__contexts" role="group" aria-label={`${entry.family.familyLabel} context`}>
                      <span>Context</span>
                      {entry.family.contexts.map((context) => (
                        <button
                          key={context}
                          type="button"
                          className="m-context-chip"
                          aria-pressed={selected && view.context === context}
                          onClick={() => choose(entry, context)}
                        >
                          {context}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                </Fragment>
              )
            })}
          </div>
        </fieldset>
      )}
    </Sheet>
  )
}

/** A level as the desktop names it ("Extra high"). */
export function reasoningLevelLabel(level: string): string {
  return level === 'xhigh' ? 'Extra high' : formatEffortLabel(level)
}

/** How the desktop names a permission mode. */
export const PERMISSION_META: Record<PermissionMode, { label: string; icon: ReactNode }> = {
  ask: { label: 'Ask before acting', icon: <ShieldCheck size={14} /> },
  accept_edits: { label: 'Auto-accept edits', icon: <Pencil size={14} /> },
  auto: { label: 'Auto', icon: <Wand2 size={14} /> },
  full: { label: 'Full access', icon: <ShieldOff size={14} /> },
}

/** The thread's permission mode as the composer shows it; the computer that runs the thread sets it. */
export interface PermissionView {
  mode: PermissionMode
  /** The computer's name, where the mode can be changed. */
  computer?: string
}

const PERMISSION_ORDER: readonly PermissionMode[] = ['ask', 'accept_edits', 'auto', 'full']

/**
 * The mode a turn from this phone runs in: the thread's own, else the computer's default, never more
 * than the computer lets this phone have. Undefined when the computer does not say (an older Mousse).
 */
export function shownPermission(
  options: { defaultMode: PermissionMode; limit?: PermissionMode } | undefined,
  threadMode: PermissionMode | undefined,
  computer?: string,
): PermissionView | undefined {
  if (!options) return undefined
  const wanted = threadMode ?? options.defaultMode
  const mode = options.limit && PERMISSION_ORDER.indexOf(options.limit) < PERMISSION_ORDER.indexOf(wanted) ? options.limit : wanted
  return { mode, ...(computer ? { computer } : {}) }
}

/**
 * The desktop model picker's run settings at phone size, under the model list: the chosen model's reasoning levels,
 * then its speed toggle on the left and the thread's permission mode on the right. Picking a level or a speed changes
 * the choice and closes the sheet, as on the desktop.
 */
function RunSettings({ providers, choice, permission, onSelect, onClose }: {
  providers: LlmProviderOption[]
  choice?: ModelChoice
  permission?: PermissionView
  onSelect(choice: ModelChoice): void
  onClose(): void
}) {
  const view = describeChoice(providers, choice)
  const toggle = view.speedToggle
  if (!view.levels.length && !toggle && !permission) return null
  const name = view.model ? view.title : undefined
  const select = (next: ModelChoice | undefined) => { onClose(); if (next) onSelect(next) }
  const permissionMeta = permission ? PERMISSION_META[permission.mode] : undefined
  return (
    <div className="m-run-settings">
      {choice && view.levels.length > 0 && (
        <div className="m-run-settings__reasoning" role="radiogroup" aria-label={name ? `Reasoning for ${name}` : 'Reasoning'}>
          <div className="m-run-settings__head">
            <span>Reasoning</span>
            {name && <span className="m-run-settings__model">{name}</span>}
          </div>
          <div className="m-run-levels">
            {view.levels.map((value) => (
              <button key={value} type="button" role="radio" aria-checked={view.level === value} className="m-run-level" onClick={() => select(value === view.level ? undefined : pickEffort(choice, value))}>
                {reasoningLevelLabel(value)}
              </button>
            ))}
          </div>
        </div>
      )}
      {(toggle || permissionMeta) && (
        <div className="m-run-settings__foot">
          {choice && toggle ? (
            <div className="m-speed" role="radiogroup" aria-label="Speed">
              {[false, true].map((enabled) => (
                <button
                  key={String(enabled)}
                  type="button"
                  role="radio"
                  aria-checked={toggle.active === enabled}
                  className="m-speed__option"
                  onClick={() => select(toggle.active === enabled ? undefined : pickSpeed(providers, choice, toggle.target))}
                >
                  {enabled && <Zap size={13} />}
                  <span>{enabled ? 'Fast' : 'Standard'}</span>
                </button>
              ))}
            </div>
          ) : <span />}
          {permission && permissionMeta && (
            <span
              className="m-run-permission"
              role="note"
              aria-label={`Permission mode: ${permissionMeta.label}`}
              title={permission.computer ? `Change it in Mousse on ${permission.computer}` : undefined}
            >
              {permissionMeta.icon}
              <span>{permissionMeta.label}</span>
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export function SkillSheet({ open, onClose, skills, initialQuery = '', onSelect }: {
  open: boolean
  onClose(): void
  skills: ComposerSkill[]
  initialQuery?: string
  onSelect(skill: ComposerSkill): void
}) {
  const [query, setQuery] = useState(initialQuery)
  const needle = query.trim().toLowerCase()
  const visible = skills.filter((skill) => !needle || skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle))
  return (
    <Sheet open={open} title="Skills" onClose={onClose}>
      {skills.length === 0 ? (
        <p className="m-sheet__lead">No skills are enabled on this computer.</p>
      ) : (
        <>
          <SearchField value={query} onChange={setQuery} placeholder="Search skills" />
          <div className="m-options" role="menu" aria-label="Skills">
            {visible.length === 0 && <p className="m-sheet__lead">No skills match.</p>}
            {visible.map((skill) => (
              <SheetOption key={skill.id} leading={<Sparkles size={16} />} title={skill.name} detail={skill.description} onClick={() => { onSelect(skill); onClose() }} />
            ))}
          </div>
        </>
      )}
    </Sheet>
  )
}

const tokens = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}K` : String(value)

export function ContextRing({ usage, onClick }: { usage: ContextUsage; onClick(): void }) {
  const percent = Math.max(0, Math.min(100, usage.percent))
  const circumference = 2 * Math.PI * 9
  return (
    <button type="button" className="m-composer__icon" aria-label={`Context ${Math.round(percent)}% used`} onClick={onClick}>
      <svg width="20" height="20" viewBox="0 0 22 22" aria-hidden className="m-context-ring">
        <circle cx="11" cy="11" r="9" className="m-context-ring__track" />
        <circle cx="11" cy="11" r="9" className="m-context-ring__value" strokeDasharray={circumference} strokeDashoffset={circumference * (1 - percent / 100)} />
      </svg>
    </button>
  )
}

export function ContextSheet({ open, onClose, usage }: { open: boolean; onClose(): void; usage?: ContextUsage }) {
  const total = usage?.categories.reduce((sum, row) => sum + row.tokens, 0) ?? 0
  return (
    <Sheet open={open} title="Context" onClose={onClose}>
      {usage && (
        <div className="m-context">
          <div className="m-context__head">
            <strong>{Math.round(usage.percent)}%</strong>
            <span>~{tokens(usage.used)} / {tokens(usage.limit)} tokens</span>
          </div>
          {usage.modelName && <p className="m-sheet__lead">{usage.modelName}</p>}
          {total > 0 && (
            <>
              <div className="m-context__bar" aria-hidden>
                {usage.categories.map((row) => <span key={row.label} style={{ flexGrow: row.tokens, background: row.color }} />)}
                <span style={{ flexGrow: Math.max(0, usage.limit - total), background: 'transparent' }} />
              </div>
              <ul className="m-context__list">
                {usage.categories.map((row) => (
                  <li key={row.label}><span className="m-context__swatch" style={{ background: row.color }} />{row.label}<span>{tokens(row.tokens)}</span></li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Sheet>
  )
}

export function QueueItemSheet({ item, onClose, canSteer, canEdit, isFirst, isLast, onSteer, onEdit, onMove, onRemove }: {
  item?: QueuedMessage
  onClose(): void
  canSteer: boolean
  canEdit: boolean
  isFirst: boolean
  isLast: boolean
  onSteer(item: QueuedMessage): void
  onEdit(item: QueuedMessage): void
  onMove(item: QueuedMessage, delta: -1 | 1): void
  onRemove(item: QueuedMessage): void
}) {
  const run = (action: (item: QueuedMessage) => void) => () => { if (item) action(item); onClose() }
  const words = item && wordsBesideImages(withoutAttachedFiles(item.agentWords ?? item.content).text, item.images)
  return (
    <Sheet open={!!item} title="Queued message" onClose={onClose}>
      {item && (
        <div className="m-options" role="menu" aria-label="Queued message">
          {words && <p className="m-queue-preview">{words}</p>}
          {canSteer && <SheetOption leading={<ArrowTurnForward size={16} />} title={isUncertain(item) ? 'Send again' : 'Send now'} onClick={run(onSteer)} />}
          {canEdit && <SheetOption leading={<Pencil size={16} />} title="Edit" detail="Edits it in place; it keeps its place" onClick={run(onEdit)} />}
          {!isFirst && <SheetOption leading={<ArrowUp size={16} />} title="Move up" onClick={run((entry) => onMove(entry, -1))} />}
          {!isLast && <SheetOption leading={<ArrowDown size={16} />} title="Move down" onClick={run((entry) => onMove(entry, 1))} />}
          {words && <SheetOption leading={<Copy size={16} />} title="Copy text" onClick={run(() => { void navigator.clipboard?.writeText(words).catch(() => undefined) })} />}
          <SheetOption leading={<Trash2 size={16} />} title="Remove" onClick={run(onRemove)} />
        </div>
      )}
    </Sheet>
  )
}
