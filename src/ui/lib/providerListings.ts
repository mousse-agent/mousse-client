// A model picker's listings, as the desktop's (shared/providerInstances.ts `listingKey`, `listingServes`;
// renderer/lib/providerSnapshots.ts `instanceBadges`). Two accounts of one provider are two listings, told apart by
// their instance.
import type { LlmProviderOption } from '../../connection/types'
import { normalizeProviderId } from '../components/providerIcons'

type Listing = Pick<LlmProviderOption, 'id' | 'instanceId'>

/** A listing's key: its account (instance), else its provider. */
export const listingKey = (listing: Listing): string => listing.instanceId ?? listing.id

/** Whether a listing serves a selection: by account where both name one, else by provider. */
export function listingServes(listing: Listing, selection: { instanceId?: string; llmProvider?: string }): boolean {
  const instanceId = selection.instanceId?.trim()
  return instanceId && listing.instanceId ? listing.instanceId === instanceId : listing.id === selection.llmProvider
}

/**
 * The listing a selection runs on: the account it names, else the first listing of its provider (a selection that
 * names no account, or one no longer listed).
 */
export function listingFor<T extends Listing>(providers: readonly T[], providerId?: string, instanceId?: string): T | undefined {
  if (!providerId && !instanceId) return undefined
  // The account itself first: a listing of the provider that names no account, listed earlier, does not stand in for it.
  const instance = instanceId?.trim()
  return (instance ? providers.find((provider) => provider.instanceId === instance) : undefined)
    ?? providers.find((provider) => listingServes(provider, { instanceId, llmProvider: providerId }))
    ?? (providerId ? providers.find((provider) => provider.id === providerId) : undefined)
}

/** The models of the listing a selection runs on. */
export function listingModels(providers: readonly LlmProviderOption[], providerId?: string, instanceId?: string) {
  return listingFor(providers, providerId, instanceId)?.models ?? []
}

function initials(words: readonly string[]): string {
  if (words.length === 1 && /^\d+$/.test(words[0]!)) return words[0]!.slice(0, 2)
  // The first letter or digit of each word, so "(work)" is "W".
  return words
    .slice(0, 2)
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? '')
    .join('')
}

/**
 * Badges for listings that share a logo (two Claude Code accounts): every listing after the first gets a small badge
 * with what sets its name apart ("Claude Code 2" is "2"), or the initials of its name when the two names are the same.
 * Keyed by `listingKey`; a listing with a logo of its own gets none.
 */
export function instanceBadges(providers: readonly Pick<LlmProviderOption, 'id' | 'instanceId' | 'label'>[]): Map<string, string> {
  const badges = new Map<string, string>()
  const firstByIcon = new Map<string, string>()
  const seen = new Set<string>()
  for (const provider of providers) {
    const key = listingKey(provider)
    if (seen.has(key)) continue
    seen.add(key)
    const icon = normalizeProviderId(provider.id)
    const first = firstByIcon.get(icon)
    if (first === undefined) {
      firstByIcon.set(icon, provider.label)
      continue
    }
    const words = provider.label.trim().split(/\s+/u).filter(Boolean)
    const shared = new Set(first.trim().toLowerCase().split(/\s+/u))
    const distinct = words.filter((word) => !shared.has(word.toLowerCase()))
    const badge = initials(distinct.length > 0 ? distinct : words)
    if (badge) badges.set(key, badge)
  }
  return badges
}

/** Listings whose logo another listing shares: their rows name the account, since the logo alone does not. */
export function sharedLogos(providers: readonly Listing[]): Set<string> {
  const byIcon = new Map<string, Set<string>>()
  for (const provider of providers) {
    const icon = normalizeProviderId(provider.id)
    const keys = byIcon.get(icon) ?? new Set<string>()
    keys.add(listingKey(provider))
    byIcon.set(icon, keys)
  }
  return new Set([...byIcon.values()].filter((keys) => keys.size > 1).flatMap((keys) => [...keys]))
}

/**
 * A model family's favorite key, per account as on the desktop. Its `account:` prefix keeps it apart from the keys
 * favorites had before (`sharedFavoriteKey`), even where an account's instance id is its provider's id.
 */
export const favoriteKey = (listing: Listing, familyId: string): string => `account:${listingKey(listing)}:${familyId}`

/** The key favorites had before they were kept per account: one star for every account of the provider. */
export const sharedFavoriteKey = (listing: Listing, familyId: string): string => `${listing.id}:${familyId}`

export function isFavorite(favorites: ReadonlySet<string>, listing: Listing, familyId: string): boolean {
  return favorites.has(favoriteKey(listing, familyId)) || favorites.has(sharedFavoriteKey(listing, familyId))
}

/**
 * The keys to flip so a family's star changes on this account alone. A star kept from before favorites were per
 * account counts for every account of the provider: unstarring it on one account replaces it with a star on each of
 * the others.
 */
export function favoriteToggles(favorites: ReadonlySet<string>, listing: Listing, familyId: string, listings: readonly Listing[]): string[] {
  const own = favoriteKey(listing, familyId)
  const shared = sharedFavoriteKey(listing, familyId)
  if (!favorites.has(shared)) return [own]
  const others = new Set(listings.filter((entry) => entry.id === listing.id && listingKey(entry) !== listingKey(listing)).map((entry) => favoriteKey(entry, familyId)))
  return [shared, ...[...others].filter((key) => !favorites.has(key)), ...(favorites.has(own) ? [own] : [])]
}
