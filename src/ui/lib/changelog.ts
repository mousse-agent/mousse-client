import { Preferences } from '@capacitor/preferences'
import { groupsPreview } from '../groups/preview'

/** One version's changes, as the build bundles them from CHANGELOG.md (scripts/changelog.mjs). */
export interface ChangelogRelease {
  version: string
  /** The day it was released, `yyyy-mm-dd`. */
  date?: string
  /** One short line per change. */
  items: string[]
}

/** What "What's new" shows at startup: the changes after `since`, up to and including `current`. */
export interface WhatsNewState {
  since: string
  current: string
}

/** The changes this build shows: none about Groups while they are hidden, nor a version with nothing else. */
export function shownChanges(changelog: readonly ChangelogRelease[]): readonly ChangelogRelease[] {
  if (groupsPreview()) return changelog
  return changelog
    .map((release) => ({ ...release, items: release.items.filter((item) => !/\bGroups?\b(?! by )/.test(item)) }))
    .filter((release) => release.items.length)
}

/** Every version's changes this build knows, newest first; empty where the build bundled none (tests). */
export const BUNDLED_CHANGELOG: readonly ChangelogRelease[] = shownChanges(typeof __MOUSSE_CHANGELOG__ !== 'undefined' && Array.isArray(__MOUSSE_CHANGELOG__) ? __MOUSSE_CHANGELOG__ : [])

/** How many lines of each version "What's new" shows; the rest are in the full list. */
export const WHATS_NEW_HIGHLIGHTS = 8

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/** -1, 0 or 1 by SemVer precedence (a pre-release sorts before its release); undefined when either is not a version. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | undefined {
  const left = VERSION.exec(a)
  const right = VERSION.exec(b)
  if (!left || !right) return undefined
  for (let index = 1; index <= 3; index++) {
    const diff = Number(left[index]) - Number(right[index])
    if (diff) return diff < 0 ? -1 : 1
  }
  const lp = left[4]?.split('.') ?? []
  const rp = right[4]?.split('.') ?? []
  if (!lp.length || !rp.length) return lp.length === rp.length ? 0 : lp.length ? -1 : 1
  for (let index = 0; index < Math.max(lp.length, rp.length); index++) {
    const l = lp[index]
    const r = rp[index]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    const ln = /^\d+$/.test(l)
    const rn = /^\d+$/.test(r)
    if (ln && rn) return Number(l) < Number(r) ? -1 : 1
    if (ln !== rn) return ln ? -1 : 1
    return l < r ? -1 : 1
  }
  return 0
}

const isVersion = (value: string | undefined): value is string => !!value && compareVersions(value, value) === 0

/** The releases after `since`, up to and including `current`, newest first. */
export function releasesSince(changelog: readonly ChangelogRelease[], since: string, current: string): ChangelogRelease[] {
  return changelog.filter((release) => compareVersions(release.version, since) === 1 && (compareVersions(release.version, current) ?? 1) <= 0)
}

/**
 * The newest stable release in the changelog older than `current`'s own stable version: what someone updating into the
 * first version with "What's new" most likely ran before (`0.4.9-rc.3` and `0.4.9` both give `0.4.8`).
 */
export function lastStableBefore(changelog: readonly ChangelogRelease[], current: string): string | undefined {
  const stable = current.replace(/-.*$/, '')
  return changelog.find((release) => !release.version.includes('-') && compareVersions(release.version, stable) === -1)?.version
}

/**
 * Whether this launch shows "What's new", and what to remember. `seen` is the version whose changes were last shown
 * (or the first version run here). With no record, `usedBefore` says the app kept data from an earlier version, so this
 * is an update into the first version with "What's new" and it shows what changed since `previous`. A fresh install,
 * the same version again or a downgrade shows nothing.
 */
export function decideWhatsNew(input: { seen?: string; usedBefore?: boolean; previous?: string; current: string }): { show?: WhatsNewState; remember?: string } {
  const { current } = input
  if (!isVersion(current) || /^0\.0\.0(?:$|[-+])/.test(current)) return {}
  const seen = isVersion(input.seen) ? input.seen : undefined
  if (seen) return compareVersions(current, seen) === 1 ? { show: { since: seen, current } } : {}
  if (input.usedBefore && isVersion(input.previous) && compareVersions(current, input.previous) === 1) {
    return { show: { since: input.previous, current }, remember: input.previous }
  }
  return { remember: current }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-12-13` as `13 Dec 2026`; the calendar day as written, with no time zone shift. */
export function formatReleaseDate(date: string | undefined): string | undefined {
  const match = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null
  if (!match) return undefined
  const month = MONTHS[Number(match[2]) - 1]
  return month ? `${Number(match[3])} ${month} ${match[1]}` : undefined
}

/** Capacitor Preferences (Android's SharedPreferences, iOS UserDefaults): kept across app updates. */
export const WHATS_NEW_KEY = 'mousse.whatsNew.seen.v1'

/** Where the last seen version lives; tests pass their own. */
export interface WhatsNewStore {
  read(): Promise<string | undefined>
  write(seen: string): Promise<void>
  /**
   * Whether an earlier version left anything behind: any saved setting, or anything in the web view's storage. Looks
   * at once when called; the answer may come later.
   */
  usedBefore(): Promise<boolean>
}

export const preferencesWhatsNewStore: WhatsNewStore = {
  async read() {
    const { value } = await Preferences.get({ key: WHATS_NEW_KEY })
    return value ?? undefined
  },
  async write(seen) {
    await Preferences.set({ key: WHATS_NEW_KEY, value: seen })
  },
  usedBefore() {
    let local = false
    try {
      // On the web, Preferences keeps this record in the same storage: it alone does not count.
      const storage = window.localStorage
      for (let index = 0; index < storage.length && !local; index++) local = !storage.key(index)?.endsWith(WHATS_NEW_KEY)
    } catch {
      // No web storage: only the saved settings count.
    }
    return Preferences.keys().then(({ keys }) => local || keys.some((key) => key !== WHATS_NEW_KEY))
  }
}

/**
 * Decides once per launch whether "What's new" shows. The store is read before anything else this launch saves, so
 * a fresh install is told apart from an update (startWhatsNew in main.tsx). A failed read shows nothing; a failed write
 * is ignored, so the old record stays and the changes show again next launch.
 */
export class WhatsNew {
  private pending: Promise<WhatsNewState | null>
  private shown: WhatsNewState | null = null

  constructor(private readonly options: { store: WhatsNewStore; current: string; changelog: readonly ChangelogRelease[] }) {
    this.pending = this.decide().catch(() => null)
  }

  private async decide(): Promise<WhatsNewState | null> {
    const { store, current, changelog } = this.options
    // Both asked at once, as the app starts, before anything else this launch saves.
    const [seen, usedBefore] = await Promise.all([store.read(), store.usedBefore().catch(() => false)])
    const decision = decideWhatsNew({ seen, usedBefore, previous: lastStableBefore(changelog, current), current })
    if (decision.remember) await this.save(decision.remember)
    if (!decision.show) return null
    // Nothing to list between the two versions: remember this one at once, without showing.
    if (!releasesSince(changelog, decision.show.since, current).length) {
      await this.save(current)
      return null
    }
    this.shown = decision.show
    return decision.show
  }

  /** What to show this launch, or null. */
  get(): Promise<WhatsNewState | null> {
    return this.pending
  }

  /** Closed: remembers this version, so it never shows again for it. */
  async dismiss(): Promise<void> {
    if (!this.shown) return
    this.shown = null
    this.pending = Promise.resolve(null)
    await this.save(this.options.current)
  }

  private async save(seen: string): Promise<void> {
    try {
      await this.options.store.write(seen)
    } catch {
      // The old record stays: the changes show again next launch.
    }
  }
}

let started: WhatsNew | null = null

/**
 * Starts "What's new" for this launch. Call first thing at startup, before anything saves a setting. Off in a
 * development build (it reports package.json's version), unless VITE_WHATS_NEW_IN_DEV=1 turns it on to check it.
 */
export function startWhatsNew(options: { store?: WhatsNewStore; current?: string; changelog?: readonly ChangelogRelease[] } = {}): WhatsNew | null {
  if (import.meta.env.DEV && import.meta.env.VITE_WHATS_NEW_IN_DEV !== '1') return null
  started = new WhatsNew({ store: options.store ?? preferencesWhatsNewStore, current: options.current ?? __APP_VERSION__, changelog: options.changelog ?? BUNDLED_CHANGELOG })
  return started
}

/** This launch's "What's new", or null when it is off. */
export function whatsNew(): WhatsNew | null {
  return started
}

/** Tests: forget this launch's "What's new". */
export function resetWhatsNew(): void {
  started = null
}
