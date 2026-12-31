// This phone's Mousse Plus status, shared by the first screen (sign-in) and Settings (the account card). It is read
// from the engine's cache at start and again whenever the engine says something changed.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import type { PlusProfile, PlusStatus } from '../../net/engine/contract'
import { plusLinked } from '../../net/engine/contract'
import { probePlus, profileOf, type PlusApi } from '../../plus/plusApi'
import { withSafePicture } from '../../plus/profile'
import { forgetGroups } from '../../connection/groupsCache'
import { askMousseId } from '../groups/ownPicture'
import { forgetUnsent } from '../groups/unsentStore'

/**
 * Whether Plus refuses this phone's link though it still holds one: the account says `signed_out` because Plus refused
 * it (`why: refused`, a 401, as after an unlink in the dashboard), not only for a moment while a new link settles. The
 * phone then signs out here too.
 */
export async function refusedByPlus(api: PlusApi, status: PlusStatus | null): Promise<boolean> {
  if (!plusLinked(status) || !api.accountStatus) return false
  try {
    const account = await api.accountStatus()
    return account.state === 'signed_out' && account.why === 'refused'
  } catch {
    return false
  }
}

export interface PlusState {
  /** The Plus calls; absent where this app has none (iOS for now, the web). */
  api?: PlusApi
  /**
   * The status: undefined while it is first read, null when this build answers no Plus calls (the page then offers
   * pairing alone).
   */
  status?: PlusStatus | null
  /** Read the status again. */
  refresh(): Promise<void>
  /**
   * The Mousse ID profile of the linked account: undefined while it is read (or signed out), null where there are no
   * profiles (an engine without the calls).
   */
  profile?: PlusProfile | null
  /**
   * Read the profile again (after a change), and answer it: undefined when it couldn't be read, or when the link
   * changed or a newer read started meanwhile (that answer isn't this link's).
   */
  refreshProfile(): Promise<PlusProfile | null | undefined>
  /**
   * Whether the first profile read for the current link has ended, read or failed: until then `profile` is undefined
   * because it is still on its way, so the account shows neither its email nor its Mousse ID yet.
   */
  profileSettled?: boolean
  /**
   * A profile Plus answered to a save made for `link`: shown at once, with no read needed, if that is still the link
   * held (a save that lands after a switch to another link shows nothing) and it is no older than the one shown (a
   * lower revision is dropped).
   */
  acceptProfile(profile: PlusProfile, link: string | undefined): void
  /** The link (Plus URL and account) the shown status is for; undefined when signed out. */
  link?: string
  /** The link of the status read last, ahead of the render that shows it. */
  currentLink(): string | undefined
}

const PlusContext = createContext<PlusState>({
  refresh: async () => undefined,
  refreshProfile: async () => undefined,
  acceptProfile: () => undefined,
  currentLink: () => undefined,
})

/** The link a profile belongs to: the Plus URL and the account on it. The same email on two Plus URLs is two links. */
function linkOf(status: PlusStatus | null | undefined): string | undefined {
  return plusLinked(status) ? JSON.stringify([status?.url ?? '', status?.linkedAccount ?? '']) : undefined
}

/** The Plus URL of a link (`linkOf`). */
function urlOf(link: string): string | undefined {
  const [url] = JSON.parse(link) as [string, string]
  return url || undefined
}

export function PlusProvider({ api, children }: { api?: PlusApi; children: ReactNode }) {
  const [status, setStatus] = useState<PlusStatus | null | undefined>(api ? undefined : null)
  // The link of the status last read, set ahead of the render that shows it: a profile read right after `refresh()`
  // (Continue after a sign-in) is for the new link, not the one the last render had.
  const statusLink = useRef<string | undefined>(undefined)
  // Reads can finish out of order (each native call runs on its own): only the newest one counts, so a read started
  // before a sign-out can't bring the old account back after it.
  const generation = useRef(0)

  // A sign-out after Plus refused the link, once at a time.
  const signingOut = useRef(false)

  const refresh = useCallback(async () => {
    if (!api) return
    const mine = ++generation.current
    let next: PlusStatus | null
    try {
      next = (await probePlus(api)) ?? null
      // Unlinked in the dashboard: sign out here too (the engine forgets the link even though Plus refuses the
      // unlink), so the account and its plan stop showing and the first screen comes back.
      const refused = !signingOut.current && (await refusedByPlus(api, next))
      // Still the newest read, and no sign-out started meanwhile: a stale read never signs out a newer link.
      if (refused && mine === generation.current && !signingOut.current) {
        signingOut.current = true
        try {
          await api.unlink(next?.url)
          next = (await probePlus(api)) ?? null
        } catch {
          /* Shown as it was; the next change or return to the app tries again. */
        } finally {
          signingOut.current = false
        }
      }
    } catch {
      // The engine's cache could not be read now: keep what is shown; the next change reads it again.
      if (mine === generation.current) setStatus((current) => current ?? null)
      return
    }
    if (mine === generation.current) {
      const link = linkOf(next)
      // Signed out, or signed in to another account: the Groups saved from Plus go, also with no Groups screen open.
      if (link === undefined || (statusLink.current !== undefined && link !== statusLink.current)) {
        void forgetGroups('groups:hosted')
        // What was written and not sent too. Not while Plus only can't be opened, which names no URL.
        if (next?.url) forgetUnsent('groups:hosted')
      }
      statusLink.current = link
      setStatus(next)
    }
  }, [api])

  useEffect(() => {
    if (!api) {
      statusLink.current = undefined
      setStatus(null)
      return
    }
    void refresh()
    const off = api.onChanged(() => void refresh())
    const offAccount = api.onAccountChanged?.(() => void refresh())
    // Back on screen: the status is read again (an unlink in the dashboard meanwhile shows now).
    let gone = false
    let handle: { remove(): Promise<void> } | undefined
    void Promise.resolve()
      .then(() => CapacitorApp.addListener('appStateChange', ({ isActive }) => { if (isActive) void refresh() }))
      .then((h) => { if (gone) void h.remove(); else handle = h }, () => undefined)
    return () => {
      gone = true
      off()
      offAccount?.()
      void handle?.remove()
      generation.current++
    }
  }, [api, refresh])

  // The profile follows the link: read for each new link (Plus URL and account), and again on the next status read
  // after a read that failed (back in the app, a Plus event); gone when signed out. It shows only for the link it was
  // read for.
  const [profile, setShownProfile] = useState<{ link: string; value: PlusProfile | null } | undefined>(undefined)
  // The profile held, ahead of the render that shows it: a save is compared with it.
  const held = useRef<{ link: string; value: PlusProfile | null } | undefined>(undefined)
  const setProfile = useCallback((next: { link: string; value: PlusProfile | null } | undefined) => {
    // Its picture is kept only when the app may load it (from the link's Plus address).
    const safe = next?.value ? { link: next.link, value: withSafePicture(next.value, urlOf(next.link)) } : next
    // The person's Groups show the same picture.
    if (safe?.value && held.current?.link === safe.link && held.current.value?.avatarUrl !== safe.value.avatarUrl) askMousseId()
    held.current = safe
    setShownProfile(safe)
  }, [])
  const profileRead = useRef(0)
  // The link whose last profile read failed: its read has ended too, with nothing to show.
  const [settledFor, setSettledFor] = useState<string | undefined>(undefined)
  const profileFailed = useRef(false)
  const link = linkOf(status)
  const refreshProfile = useCallback(async (): Promise<PlusProfile | null | undefined> => {
    const mine = ++profileRead.current
    const reading = statusLink.current
    if (!api || !reading) {
      setProfile(undefined)
      return undefined
    }
    let next: PlusProfile | null
    try {
      // Named for the link's Plus URL, as the writes are: a read meant for one no longer open fails, changing nothing.
      next = await profileOf(api, urlOf(reading))
    } catch {
      // Not read now: read again on the next status read.
      if (mine === profileRead.current) {
        profileFailed.current = true
        setSettledFor(reading)
      }
      return undefined
    }
    // Another link meanwhile: this answer is not the current link's.
    if (reading !== statusLink.current) return undefined
    // A newer read of the same link sets what shows; this answer still goes to its caller (Continue after a sign-in).
    if (mine === profileRead.current) {
      profileFailed.current = false
      setProfile({ link: reading, value: next })
    }
    return next && withSafePicture(next, urlOf(reading))
  }, [api, setProfile])
  const acceptProfile = useCallback((saved: PlusProfile, savedFor: string | undefined) => {
    // Saved for another link than the one held now: the current link's profile (or its read) stays.
    if (!savedFor || savedFor !== statusLink.current) return
    // Older than the one shown (a newer read landed first, or the editor's stand-in after its read failed): no rollback.
    const shown = held.current?.link === savedFor ? held.current.value : undefined
    if (shown && saved.revision < shown.revision) return
    // A read started before the save can't bring the old profile back.
    profileRead.current++
    profileFailed.current = false
    setProfile({ link: savedFor, value: saved })
  }, [setProfile])
  const currentLink = useCallback(() => statusLink.current, [])
  useEffect(() => {
    if (!link) {
      if (profile) setProfile(undefined)
      return
    }
    if (profile?.link !== link || profileFailed.current) void refreshProfile()
  }, [status, link, profile, refreshProfile, setProfile])

  const shownProfile = link && profile?.link === link ? profile.value : undefined
  const profileSettled = !!link && (profile?.link === link || settledFor === link)
  const value = useMemo<PlusState>(
    () => ({ ...(api ? { api } : {}), status, refresh, profile: shownProfile, refreshProfile, profileSettled, acceptProfile, ...(link ? { link } : {}), currentLink }),
    [api, status, refresh, shownProfile, refreshProfile, profileSettled, acceptProfile, link, currentLink],
  )
  return <PlusContext.Provider value={value}>{children}</PlusContext.Provider>
}

export function usePlus(): PlusState {
  return useContext(PlusContext)
}
