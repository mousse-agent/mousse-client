// A model picker's accounts, as the desktop's (renderer/lib/providerSnapshots.ts `instanceBadges`). An account is a
// provider instance, known by its `instanceId` alone: two accounts of one provider are two rows.
import type { LlmProviderOption } from '../../connection/types'
import { normalizeProviderId } from '../components/providerIcons'

/** The account a choice runs on; undefined when the computer no longer lists it. */
export function accountOf<T extends Pick<LlmProviderOption, 'instanceId'>>(providers: readonly T[], instanceId?: string): T | undefined {
  return instanceId ? providers.find((provider) => provider.instanceId === instanceId) : undefined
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
 * Badges under one logo never repeat: one already taken gives way to the listing's place under that logo ("3").
 * Keyed by `instanceId`; an account with a logo of its own gets none.
 */
export function instanceBadges(providers: readonly Pick<LlmProviderOption, 'id' | 'instanceId' | 'label'>[]): Map<string, string> {
  const badges = new Map<string, string>()
  const firstByIcon = new Map<string, string>()
  const usedByIcon = new Map<string, Set<string>>()
  const seen = new Set<string>()
  for (const provider of providers) {
    const key = provider.instanceId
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
    const used = usedByIcon.get(icon) ?? new Set<string>()
    usedByIcon.set(icon, used)
    let badge = initials(distinct.length > 0 ? distinct : words)
    // The first listing under the logo is 1, so the second is 2 at the least.
    for (let place = used.size + 2; !badge || used.has(badge); place += 1) badge = String(place)
    used.add(badge)
    badges.set(key, badge)
  }
  return badges
}

/** Listings whose logo another listing shares: their rows name the account, since the logo alone does not. */
export function sharedLogos(providers: readonly Pick<LlmProviderOption, 'id' | 'instanceId'>[]): Set<string> {
  const byIcon = new Map<string, Set<string>>()
  for (const provider of providers) {
    const icon = normalizeProviderId(provider.id)
    const keys = byIcon.get(icon) ?? new Set<string>()
    keys.add(provider.instanceId)
    byIcon.set(icon, keys)
  }
  return new Set([...byIcon.values()].filter((keys) => keys.size > 1).flatMap((keys) => [...keys]))
}

/** A model family's star, per account as on the desktop. */
export const favoriteKey = (instanceId: string, familyId: string): string => `account:${instanceId}:${familyId}`
