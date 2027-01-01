// Groups a computer's listed models into families for the model picker, as the desktop's composer shows them
// (mousse/src/shared/modelVariants.ts). Display only: a family's variants are listed ids that differ by context (`@1m`)
// or speed (`:fast`), and grouping never makes up an id. The reasoning level is never part of an id: it is the
// choice's `effort` (connection/types.ts ModelChoice).
import type { LlmModelOption } from '../../connection/types'

export interface ParsedModelVariant {
  /** The listed id. */
  id: string
  label: string
  familyLabel: string
  context?: string
  speed: string
  alias?: string
}

export interface ModelFamily {
  familyId: string
  familyLabel: string
  variants: ParsedModelVariant[]
  contexts: string[]
  speeds: string[]
  /** Inferred model brand (e.g. anthropic, openai) for naming the maker in multi-vendor catalogs. */
  brandId: string
  brandLabel: string
}

const SPEED_SUFFIXES = new Set(['fast', 'slow'])

export function extractFamilyLabel(label: string): string {
  let text = label.trim()
  text = text.replace(/\s+\((fast|slow)\)\s*$/i, '')
  const parenIdx = text.indexOf(' (')
  if (parenIdx !== -1) {
    text = text.slice(0, parenIdx)
  }
  const atIdx = text.indexOf(' @ ')
  if (atIdx !== -1) {
    text = text.slice(0, atIdx)
  }
  return text.trim()
}

function parseAliasFromLabel(label: string): string | undefined {
  const match = /\(([^)]+)\)/.exec(label)
  if (!match) return undefined
  const value = match[1]?.trim()
  if (!value || SPEED_SUFFIXES.has(value.toLowerCase())) return undefined
  return value
}

function parseContextFromLabel(label: string): string | undefined {
  const normalized = label.replace(/\s+\((fast|slow)\)\s*$/i, '')
  const match = /\s@\s(.+)$/.exec(normalized)
  return match?.[1]?.trim()
}

/** A listed id's context (`@1m`) and speed (`:fast`) suffixes. */
function parseIdSuffixes(id: string): { baseId: string; context?: string; speed?: string } {
  let remaining = id
  let speed: string | undefined
  const colonIdx = remaining.lastIndexOf(':')
  if (colonIdx !== -1 && SPEED_SUFFIXES.has(remaining.slice(colonIdx + 1))) {
    speed = remaining.slice(colonIdx + 1)
    remaining = remaining.slice(0, colonIdx)
  }
  const atIdx = remaining.indexOf('@')
  const baseId = atIdx === -1 ? remaining : remaining.slice(0, atIdx)
  const context = atIdx === -1 ? undefined : remaining.slice(atIdx + 1)
  return { baseId, context, speed }
}

export function parseModelVariant(model: LlmModelOption): ParsedModelVariant {
  const parsedId = parseIdSuffixes(model.id)
  const context = parseContextFromLabel(model.label) ?? parsedId.context
  const alias = parseAliasFromLabel(model.label)
  const speed =
    model.speed ?? parsedId.speed ??
    (/\(fast\)/i.test(model.label) ? 'fast' : /\((slow)\)/i.test(model.label) ? 'slow' : 'standard')
  return { id: model.id, label: model.label, familyLabel: extractFamilyLabel(model.label), context, speed, alias }
}

function uniqueSorted(values: Array<string | undefined>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  )
}

const BRAND_LABELS: Record<string, string> = {
  opencode: 'OpenCode Zen',
  'opencode-go': 'OpenCode Go',
  cursor: 'Cursor',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  xai: 'xAI',
  deepseek: 'DeepSeek',
  mistral: 'Mistral',
  meta: 'Meta',
  moonshot: 'Moonshot',
  zhipu: 'Zhipu',
  cohere: 'Cohere',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  other: 'Other'
}

/**
 * Infer the model brand for section headers. Used when a single API provider
 * (Cursor, OpenRouter, …) hosts models from many vendors.
 */
export function inferModelBrand(
  modelId: string,
  label?: string,
  fallbackProviderId = 'other'
): { brandId: string; brandLabel: string } {
  const haystack = `${modelId} ${label ?? ''}`.toLowerCase()

  // OpenCode Zen / OpenCode Go host a curated cross-vendor catalog; keep their
  // models grouped under the OpenCode brand instead of scattering into vendor monograms.
  if (fallbackProviderId === 'opencode' || fallbackProviderId === 'opencode-go') {
    return {
      brandId: fallbackProviderId,
      brandLabel: BRAND_LABELS[fallbackProviderId] ?? fallbackProviderId
    }
  }

  // OpenRouter-style `vendor/model` paths take precedence.
  const pathMatch = /(?:^|\/)(anthropic|openai|google|google-ai-studio|vertex|xai|deepseek|mistral|meta|meta-llama|cohere|groq|moonshot|zhipu)(?:\/|$)/i.exec(
    modelId
  )
  if (pathMatch) {
    const raw = pathMatch[1].toLowerCase()
    const brandId =
      raw === 'google-ai-studio' || raw === 'vertex'
        ? 'google'
        : raw === 'meta-llama'
          ? 'meta'
          : raw
    return { brandId, brandLabel: BRAND_LABELS[brandId] ?? brandId }
  }

  if (
    /\b(composer|cursor|cyber)\b/.test(haystack) ||
    /^(composer|cursor|cyber|default)([/_:-]|$)/.test(haystack)
  ) {
    return { brandId: 'cursor', brandLabel: BRAND_LABELS.cursor }
  }
  if (
    /\b(claude|anthropic|haiku|sonnet|opus|fable)\b/.test(haystack) ||
    /^(claude|anthropic|haiku|sonnet|opus|fable)([/_:-]|$)/.test(haystack)
  ) {
    return { brandId: 'anthropic', brandLabel: BRAND_LABELS.anthropic }
  }
  if (
    /\b(gpt|openai|chatgpt|o1|o3|o4)\b/.test(haystack) ||
    /^(gpt|o1|o3|o4|chatgpt)([/_:-]|$)/.test(haystack)
  ) {
    return { brandId: 'openai', brandLabel: BRAND_LABELS.openai }
  }
  if (/\b(gemini|google)\b/.test(haystack) || /^(gemini|google)([/_:-]|$)/.test(haystack)) {
    return { brandId: 'google', brandLabel: BRAND_LABELS.google }
  }
  if (/\b(grok|xai)\b/.test(haystack) || /^(grok|xai)([/_:-]|$)/.test(haystack)) {
    return { brandId: 'xai', brandLabel: BRAND_LABELS.xai }
  }
  if (/\bdeepseek\b/.test(haystack) || /^deepseek([/_:-]|$)/.test(haystack)) {
    return { brandId: 'deepseek', brandLabel: BRAND_LABELS.deepseek }
  }
  if (/\b(mistral|codestral|mixtral)\b/.test(haystack) || /^(mistral|codestral|mixtral)([/_:-]|$)/.test(haystack)) {
    return { brandId: 'mistral', brandLabel: BRAND_LABELS.mistral }
  }
  if (/\b(llama|meta)\b/.test(haystack) || /^(llama|meta)([/_:-]|$)/.test(haystack)) {
    return { brandId: 'meta', brandLabel: BRAND_LABELS.meta }
  }
  if (/\b(kimi|moonshot)\b/.test(haystack) || /^(kimi|moonshot)([/_:-]|$)/.test(haystack)) {
    return { brandId: 'moonshot', brandLabel: BRAND_LABELS.moonshot }
  }
  if (/\b(glm|zhipu)\b/.test(haystack) || /^(glm|zhipu)([/_:-]|$)/.test(haystack)) {
    return { brandId: 'zhipu', brandLabel: BRAND_LABELS.zhipu }
  }
  if (/\bcohere\b/.test(haystack) || /^command([/_:-]|$)/.test(haystack)) {
    return { brandId: 'cohere', brandLabel: BRAND_LABELS.cohere }
  }
  if (/\bgroq\b/.test(haystack)) {
    return { brandId: 'groq', brandLabel: BRAND_LABELS.groq }
  }

  const fallback = fallbackProviderId.toLowerCase()
  if (BRAND_LABELS[fallback]) {
    return { brandId: fallback, brandLabel: BRAND_LABELS[fallback] }
  }
  return {
    brandId: fallback || 'other',
    brandLabel: BRAND_LABELS[fallback] ?? (fallbackProviderId || BRAND_LABELS.other)
  }
}

/**
 * Rough “how new is this model?” score from digits in the name.
 * "GPT 5.6" → 5 + 6/1000 = 5.006, "Opus 4.8" → 4.008, higher = newer.
 */
export function modelNewnessScore(text: string): number {
  const nums = [...text.matchAll(/\d+/g)].map((match) => Number(match[0]))
  if (nums.length === 0) return 0
  return nums.reduce((score, n, index) => score + n / 1000 ** index, 0)
}

/** Newest first by digit score (GPT 5.6 above GPT 5.5 / Opus 4.x). */
export function compareModelsNewestFirst(a: string, b: string): number {
  const byScore = modelNewnessScore(b) - modelNewnessScore(a)
  if (byScore !== 0) return byScore
  return b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' })
}

/** A list's families, by provider. The title bar and the closed model sheet read them on every draw of a thread. */
const grouped = new WeakMap<LlmModelOption[], Map<string, readonly ModelFamily[]>>()

export function groupModelsByFamily(providerId: string, models: LlmModelOption[]): readonly ModelFamily[] {
  const known = grouped.get(models) ?? new Map<string, readonly ModelFamily[]>()
  let families = known.get(providerId)
  if (!families) {
    families = familiesOf(providerId, models)
    grouped.set(models, known.set(providerId, families))
  }
  return families
}

function familiesOf(providerId: string, models: LlmModelOption[]): ModelFamily[] {
  const byFamily = new Map<string, ParsedModelVariant[]>()
  for (const model of models) {
    const parsed = parseModelVariant(model)
    const bucket = byFamily.get(parsed.familyLabel) ?? []
    bucket.push(parsed)
    byFamily.set(parsed.familyLabel, bucket)
  }
  return [...byFamily.entries()]
    .map(([familyLabel, variants]) => {
      // Brand from the first non-alias-looking variant id (prefer canonical ids).
      const brandSource = variants.find((variant) => !variant.alias) ?? variants[0]
      const brand = inferModelBrand(brandSource?.id ?? familyLabel, familyLabel, providerId)
      return {
        familyId: `${providerId}:${familyLabel}`,
        familyLabel,
        variants,
        contexts: uniqueSorted(variants.map((variant) => variant.context)),
        speeds: uniqueSorted(variants.map((variant) => variant.speed)),
        brandId: brand.brandId,
        brandLabel: brand.brandLabel
      } satisfies ModelFamily
    })
    // Newest published/versioned models first (catalog order is often oldest-first).
    .sort((a, b) => compareModelsNewestFirst(`${a.familyLabel} ${a.variants[0]?.id ?? ''}`, `${b.familyLabel} ${b.variants[0]?.id ?? ''}`))
}

/** The family a listed model belongs to. */
export function familyOf(providerId: string, models: LlmModelOption[], modelId: string): ModelFamily | undefined {
  const model = models.find((entry) => entry.id === modelId)
  if (!model) return undefined
  const familyLabel = extractFamilyLabel(model.label)
  return groupModelsByFamily(providerId, models).find((family) => family.familyLabel === familyLabel)
}

/** The family's listed variant closest to a context and speed: an exact match, else the best by score. */
export function resolveModelVariant(family: ModelFamily, options: { context?: string; speed?: string } = {}): ParsedModelVariant | undefined {
  const { context, speed } = options
  const exact = family.variants.find(
    (variant) => (context === undefined || variant.context === context) && (speed === undefined || variant.speed === speed)
  )
  if (exact) return exact
  return family.variants
    .map((variant) => {
      let score = 0
      if (context !== undefined) score += variant.context === context ? 4 : -4
      if (speed !== undefined) score += variant.speed === speed ? 2 : -1
      if (!variant.alias) score += 1
      return { variant, score }
    })
    .sort((a, b) => b.score - a.score)[0]?.variant
}

/**
 * The Fast or Standard toggle of a listed model: only where its family lists both speeds at its context. `target` is the
 * listed id at the other speed.
 */
export function fastToggle(providerId: string, models: LlmModelOption[], modelId: string): { active: boolean; target: string } | undefined {
  const model = models.find((entry) => entry.id === modelId)
  const family = familyOf(providerId, models, modelId)
  if (!model || !family) return undefined
  const current = parseModelVariant(model)
  const variants = family.variants.filter((variant) => variant.context === current.context)
  if (!variants.some((variant) => variant.speed === 'fast') || !variants.some((variant) => variant.speed !== 'fast')) return undefined
  const active = current.speed === 'fast'
  const candidates = variants.filter((variant) => (variant.speed === 'fast') !== active)
  // Prefer the same model over a provider alias for this family.
  const currentBase = parseIdSuffixes(model.id).baseId
  const target = candidates.find((variant) => parseIdSuffixes(variant.id).baseId === currentBase) ?? candidates[0]
  return target ? { active, target: target.id } : undefined
}

export function formatEffortLabel(effort: string): string {
  if (!effort) return effort
  if (effort === 'xhigh') return 'XHigh'
  return effort.charAt(0).toUpperCase() + effort.slice(1)
}

/**
 * A name where the maker's logo already shows beside it, as the desktop's composer button names it
 * (mousse/src/shared/modelNames.ts): "Claude Opus 5.5" → "Opus 5.5". "GPT-6.1 Sol" stays whole.
 */
export function shortModelName(name: string): string {
  return name.replace(/^Claude\s+(?=(?:opus|sonnet|haiku|fable)\b)/i, '')
}
