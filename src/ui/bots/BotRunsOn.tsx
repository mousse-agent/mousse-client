// Runs on, on the bot page's Models tab: the model and reasoning level of each of the bot's rows, picked from the
// entries its computer offers (`bots.model.get`) and saved with `bots.model.setSlots` (desktop BotAboutPanel's
// RunsOn and BotModelRows). Talk is every chat turn; Work is everything it works on, on Talk's model until another is
// picked. Each row is a Thread sheet row (ThreadTitleBar's SettingRow) opening a model list, then its levels.
import { useEffect, useRef, useState } from 'react'
import {
  isBotsUnsupported,
  SAME_AS_TALK,
  type BotModelChoices,
  type BotModelEntry,
  type BotModelOption,
  type BotModelPick,
  type BotModelRows,
  type BotModelsRead,
  type BotModelSlotKey,
  type ComputerBots,
  type ListBot,
} from '../../connection/bots'
import { SheetOption, reasoningLevelLabel } from '../components/ComposerSheets'
import { Cpu, Sparkles } from '../components/icons'
import { ProviderIcon } from '../components/providerIcons'
import { Sheet } from '../components/Sheet'
import { EffortIcon, SettingRow } from '../components/ThreadTitleBar'
import { PageSection } from './BotAboutSections'

/** A row of Runs on; `label` is its name in the rows `bots.model.get` reads too (`parseModels`). */
export interface RunsOnRow { key: BotModelSlotKey; label: string }
export const RUNS_ON_ROWS: readonly RunsOnRow[] = [{ key: 'talk', label: 'Talk' }, { key: 'work', label: 'Work' }]

function optionOf(entries: readonly BotModelEntry[], pick: BotModelPick | null): { entry?: BotModelEntry; model?: BotModelOption } {
  if (!pick) return {}
  const entry = entries.find((item) => (!pick.instanceId || item.instanceId === pick.instanceId) && item.models.some((model) => model.id === pick.model))
  return { entry, model: entry?.models.find((model) => model.id === pick.model) }
}

/** A pick in words: "Opus 5.5 · High", the model's id when its entry no longer offers it, or "Mousse chooses". */
export function pickText(entries: readonly BotModelEntry[], pick: BotModelPick | null): string {
  if (!pick) return 'Mousse chooses'
  const { model } = optionOf(entries, pick)
  return [model?.label ?? pick.model, pick.effort ? reasoningLevelLabel(pick.effort) : ''].filter(Boolean).join(' · ')
}

/** Picking for a row: first the model, then (when it has them) its reasoning level. */
type Picking = { row: RunsOnRow; step: 'model' } | { row: RunsOnRow; step: 'effort'; entry: BotModelEntry; model: BotModelOption }

export function BotRunsOn({ bot, bots, read, onSaved }: {
  bot: ListBot
  bots: ComputerBots
  read?: BotModelsRead
  /** A pick was saved: read the rows again, as the computer has them now. */
  onSaved?(): void
}) {
  const choicesRead = read && !('needsFull' in read) ? read.choices : undefined
  const [choices, setChoices] = useState(choicesRead)
  const [picking, setPicking] = useState<Picking>()
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(0)
  const [error, setError] = useState<string>()
  // A new read replaces what is shown, unless a save is on its way (the read after it is newer).
  useEffect(() => { if (!savingRef.current) setChoices(choicesRead) }, [choicesRead])

  if (!read) return null
  if ('needsFull' in read) {
    return (
      <PageSection icon={Cpu} title="Runs on" summary="Full control">
        <p className="bot-about__empty">Give this phone Full control on the computer to see and change its models.</p>
      </PageSection>
    )
  }
  const images = read.images
  const imageRow = images && (
    <div className="bot-about-stat-row">
      <span><strong>Pictures today</strong><small>{images.perDay} a day at most</small></span>
      <span className="bot-about-stat">{images.today} of {images.perDay}</span>
    </div>
  )

  // An older computer, or one with no entry offered: the rows as it names them, to change on the computer.
  if (!choices || !bots.setModelSlots) {
    if (!read.rows.length && !images) return null
    return (
      <PageSection icon={Cpu} title="Runs on" summary={read.rows[0]?.model}>
        <div className="bot-about-surface">
          {read.rows.map((row) => (
            <div key={row.level} className="bot-about-stat-row" data-testid="bot-about-model">
              <span><strong>{row.level}</strong>{row.detail && <small>{row.detail}</small>}</span>
              <span className="bot-about-stat">{row.model ?? 'Same model'}</span>
            </div>
          ))}
          {imageRow}
        </div>
        <p className="bot-about__empty">Change its models on the computer.</p>
      </PageSection>
    )
  }

  const entries = choices.entries
  const save = async (change: Partial<BotModelRows>) => {
    setPicking(undefined)
    const before = choices
    setChoices({ ...choices, slots: { ...choices.slots, ...change } })
    setSaving(true)
    savingRef.current += 1
    setError(undefined)
    let saved = false
    try {
      await bots.setModelSlots!(bot.id, change)
      saved = true
    } catch (failure) {
      setChoices(before)
      setError(isBotsUnsupported(failure) ? 'Update Mousse on the computer to change models from your phone.' : failure instanceof Error ? failure.message : 'Something went wrong.')
    } finally {
      savingRef.current -= 1
      setSaving(false)
    }
    if (saved) onSaved?.()
  }
  const current = picking ? choices.slots[picking.row.key] : null
  const pickModel = (row: RunsOnRow, entry: BotModelEntry, model: BotModelOption) => {
    if (!model.efforts.length) { void save({ [row.key]: { instanceId: entry.instanceId, model: model.id } }); return }
    setPicking({ row, step: 'effort', entry, model })
  }

  return (
    <PageSection icon={Cpu} title="Runs on" summary={pickText(entries, choices.slots.talk)}>
      <div className="m-thread-settings bot-runs-on" aria-busy={saving || undefined}>
        {RUNS_ON_ROWS.map((row) => {
          const pick = choices.slots[row.key]
          const { entry } = optionOf(entries, pick)
          // Work not picked runs on Talk's model; for Talk Mousse chooses, or runs one by name, as the computer says.
          const unpicked = row.key === 'work' ? SAME_AS_TALK : read.rows.find((shown) => shown.level === row.label)?.detail
          return (
            <SettingRow
              key={row.key}
              label={row.label}
              value={pick ? pickText(entries, pick) : unpicked ?? 'Mousse chooses'}
              icon={entry?.providerId ? <ProviderIcon providerId={entry.providerId} size={24} /> : <Sparkles size={24} />}
              onClick={() => { setError(undefined); setPicking({ row, step: 'model' }) }}
            />
          )
        })}
      </div>
      {imageRow && <div className="bot-about-surface">{imageRow}</div>}
      {error && <p className="m-settings__note m-settings__note--error" role="alert">{error}</p>}

      {/* One sheet for both steps, as the desktop's picker stays put: the levels fade in where the models were
          (ModelFamilyMenu's `model-picker-list.is-switched`). */}
      <Sheet open={!!picking} title={picking?.step === 'effort' ? 'Effort' : picking ? `${picking.row.label} model` : 'Model'} onClose={() => setPicking(undefined)}>
        {picking?.step === 'model' && (
          <BotModelOptions key="model" label={`${picking.row.label} model`} entries={entries} current={current}
            onSame={picking.row.key === 'work' ? () => void save({ work: null }) : undefined} onPick={(entry, model) => pickModel(picking.row, entry, model)} />
        )}
        {picking?.step === 'effort' && (
          <BotEffortOptions key="effort" entry={picking.entry} model={picking.model} current={current}
            onPick={(level) => void save({ [picking.row.key]: { instanceId: picking.entry.instanceId, model: picking.model.id, effort: level } })} />
        )}
      </Sheet>
    </PageSection>
  )
}

/** The models a row can run on, by entry (headed when there are several): the Runs on picker's first step. */
export function BotModelOptions({ label, entries, current, onSame, onPick }: {
  label: string
  entries: readonly BotModelEntry[]
  current: BotModelPick | null
  /** Work's row: puts it on Talk's model. */
  onSame?(): void
  onPick(entry: BotModelEntry, model: BotModelOption): void
}) {
  return (
    <div className="m-options bot-runs-on__models bot-runs-on__step" role="menu" aria-label={label}>
      {onSame && <SheetOption selected={!current} leading={<Sparkles size={20} />} title={SAME_AS_TALK} onClick={onSame} />}
      {entries.map((entry) => (
        <div key={entry.instanceId} role="group" aria-label={entry.label}>
          {entries.length > 1 && (
            <h4 className="m-model-heading">
              <span className="m-model-heading__mark" aria-hidden="true">{entry.providerId ? <ProviderIcon providerId={entry.providerId} size={18} /> : <Sparkles size={18} />}</span>
              {entry.label}
            </h4>
          )}
          {entry.models.map((model) => (
            <SheetOption
              key={model.id}
              selected={current?.model === model.id && (!current.instanceId || current.instanceId === entry.instanceId)}
              leading={entry.providerId ? <ProviderIcon providerId={entry.providerId} size={20} /> : <Sparkles size={20} />}
              title={model.label}
              detail={model.efforts.length ? `${model.efforts.length} effort levels` : undefined}
              onClick={() => onPick(entry, model)}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

/** A model's reasoning levels, its default marked: the Runs on picker's second step, fading in where the models were. */
export function BotEffortOptions({ entry, model, current, onPick }: {
  entry: BotModelEntry
  model: BotModelOption
  current: BotModelPick | null
  onPick(level: string): void
}) {
  const chosen = current?.model === model.id && current.instanceId === entry.instanceId ? current.effort ?? model.defaultEffort : model.defaultEffort
  return (
    <div className="m-options bot-runs-on__step is-switched" role="menu" aria-label="Effort">
      {model.efforts.map((level) => (
        <SheetOption
          key={level}
          selected={chosen === level}
          leading={<EffortIcon level={level} />}
          title={reasoningLevelLabel(level)}
          {...(level === model.defaultEffort ? { detail: 'Default' } : {})}
          onClick={() => onPick(level)}
        />
      ))}
    </div>
  )
}
