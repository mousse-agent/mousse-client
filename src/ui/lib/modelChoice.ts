// A thread's model choice (connection/types.ts ModelChoice) as the phone shows and changes it (DESIGN.md). Every
// surface reads a choice through `describeChoice`, and every pick makes the next choice with `pickVariant`, `pickEffort`
// or `pickSpeed`. A choice's model is always a listed id; its reasoning level is `effort`, never part of the id.
import { PERMISSION_MODES, type LlmModelOption, type LlmProviderOption, type ModelChoice, type PermissionMode } from '../../connection/types'
import { accountOf } from './providerListings'
import { extractFamilyLabel, familyOf, fastToggle, parseModelVariant, resolveModelVariant, shortModelName, type ModelFamily } from './modelVariants'

/** A model's reasoning levels as the picker offers them: Off first unless thinking can't be turned off. */
export function levelsOf(model: LlmModelOption | undefined): string[] {
  if (!model?.efforts.length) return []
  return [...(model.thinkingOff === false ? [] : ['off']), ...model.efforts]
}

/** The nearest mode stricter than `wanted` among `modes`, those a model has. */
export const nearestStricter = (wanted: PermissionMode, modes: readonly PermissionMode[]): PermissionMode | undefined =>
  PERMISSION_MODES.slice(0, PERMISSION_MODES.indexOf(wanted)).filter((mode) => modes.includes(mode)).at(-1)

/** What every surface shows of a choice. */
export interface ChoiceView {
  /** The account it runs on, while the computer lists it. */
  account?: LlmProviderOption
  /** The listed model. */
  model?: LlmModelOption
  /** The model's name as the model button shows it ("Opus 4.8"), or its id when it isn't listed. */
  title?: string
  /** The context variant ("1M"). */
  context?: string
  /** Fast is on, and the toggle to the other speed where the family lists both. */
  fast: boolean
  speedToggle?: { active: boolean; target: string }
  /** The levels the model takes (Off first), empty when it has none. */
  levels: string[]
  /** The level it runs at: the choice's own, else the model's default. Only where it has levels. */
  level?: string
}

export function describeChoice(providers: readonly LlmProviderOption[], choice: ModelChoice | undefined): ChoiceView {
  if (!choice) return { fast: false, levels: [] }
  const account = accountOf(providers, choice.instanceId)
  const models = account?.models ?? []
  const model = models.find((entry) => entry.id === choice.model)
  if (!account || !model) return { ...(account ? { account } : {}), title: choice.model, fast: false, levels: [] }
  const variant = parseModelVariant(model)
  const toggle = fastToggle(account.id, models, model.id)
  const levels = levelsOf(model)
  // A stored level the model no longer takes reads as the model's default, as it runs.
  const level = levels.length ? (choice.effort && levels.includes(choice.effort) ? choice.effort : model.defaultEffort) : undefined
  return {
    account,
    model,
    title: shortModelName(extractFamilyLabel(model.label)),
    ...(variant.context ? { context: variant.context } : {}),
    fast: variant.speed === 'fast',
    ...(toggle ? { speedToggle: toggle } : {}),
    levels,
    ...(level ? { level } : {}),
  }
}

/** The level a choice keeps on another model: only one that model takes. */
function keptEffort(effort: string | undefined, model: LlmModelOption | undefined): string | undefined {
  return effort && levelsOf(model).includes(effort) ? effort : undefined
}

function choice(instanceId: string, model: LlmModelOption | undefined, id: string, effort: string | undefined): ModelChoice {
  const kept = keptEffort(effort, model)
  return { instanceId, model: id, ...(kept ? { effort: kept } : {}) }
}

/**
 * Picking a family row (or one of its context chips): the listed variant to run. Re-picking the choice's own family
 * keeps its context and speed; another family starts on its first standard-speed variant. The level stays where the
 * new model takes it.
 */
export function pickVariant(account: LlmProviderOption, family: ModelFamily, current: ModelChoice | undefined, context?: string): ModelChoice | undefined {
  const own = current?.instanceId === account.instanceId ? family.variants.find((variant) => variant.id === current.model) : undefined
  const variant = own || context !== undefined
    ? resolveModelVariant(family, { context: context ?? own?.context, speed: own?.speed ?? 'standard' })
    : family.variants.find((entry) => entry.speed !== 'fast' && !entry.alias) ?? family.variants.find((entry) => entry.speed !== 'fast') ?? family.variants[0]
  if (!variant) return undefined
  return choice(account.instanceId, account.models.find((entry) => entry.id === variant.id), variant.id, current?.effort)
}

/** Picking a reasoning level: the same model at that level. */
export function pickEffort(current: ModelChoice, level: string): ModelChoice {
  return { ...current, effort: level }
}

/** Picking Fast or Standard: the listed variant at that speed, keeping the level where it takes it. */
export function pickSpeed(providers: readonly LlmProviderOption[], current: ModelChoice, target: string): ModelChoice {
  const model = accountOf(providers, current.instanceId)?.models.find((entry) => entry.id === target)
  return choice(current.instanceId, model, target, current.effort)
}

/**
 * A remembered choice as the catalog takes it now: undefined when the account no longer lists the model, and without a
 * level the model no longer takes.
 */
export function listedChoice(providers: readonly LlmProviderOption[], value: ModelChoice): ModelChoice | undefined {
  const model = accountOf(providers, value.instanceId)?.models.find((entry) => entry.id === value.model)
  return model ? choice(value.instanceId, model, value.model, value.effort) : undefined
}

export function sameChoice(a: ModelChoice | undefined, b: ModelChoice | undefined): boolean {
  return a === b || (!!a && !!b && a.instanceId === b.instanceId && a.model === b.model && a.effort === b.effort)
}

/** A stored choice, as this phone writes it. Anything else is not a choice. */
export function isModelChoice(value: unknown): value is ModelChoice {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return typeof entry.instanceId === 'string' && !!entry.instanceId && typeof entry.model === 'string' && !!entry.model
    && (entry.effort === undefined || (typeof entry.effort === 'string' && !!entry.effort))
}

/** The family of a choice's model in its account, for the picker's selected row. */
export function familyOfChoice(providers: readonly LlmProviderOption[], value: ModelChoice | undefined): ModelFamily | undefined {
  const account = value ? accountOf(providers, value.instanceId) : undefined
  return account && value ? familyOf(account.id, account.models, value.model) : undefined
}
