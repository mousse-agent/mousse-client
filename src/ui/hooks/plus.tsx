// This phone's Mousse Plus status, shared by the first screen (sign-in) and Settings (the account card). It is read
// from the engine's cache at start and again whenever the engine says something changed.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import type { PlusProfile, PlusStatus } from '../../net/engine/contract'
import { probePlus, profileOf, type PlusApi } from '../../plus/plusApi'

/**
 * Whether Plus refuses this phone's link though it still holds one: the account says `signed_out` because Plus refused
 * it (`why: refused`, a 401, as after an unlink in the dashboard), not only for a moment while a new link settles. The
 * phone then signs out here too.
 */
export async function refusedByPlus(api: PlusApi, status: PlusStatus | null): Promise<boolean> {
  if (!status?.linked || !api.accountStatus) return false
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
  /** Read the profile again (after a change), and answer it. */
  refreshProfile(): Promise<PlusProfile | null | undefined>
}

const PlusContext = createContext<PlusState>({ refresh: async () => undefined, refreshProfile: async () => undefined })

export function PlusProvider({ api, children }: { api?: PlusApi; children: ReactNode }) {
  const [status, setStatus] = useState<PlusStatus | null | undefined>(api ? undefined : null)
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
    if (mine === generation.current) setStatus(next)
  }, [api])

  useEffect(() => {
    if (!api) {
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

  // The profile follows the link: read when linked (and again on each change of the account), gone when not.
  const [profile, setProfile] = useState<PlusProfile | null | undefined>(undefined)
  const profileRead = useRef(0)
  const linked = status?.linked === true
  const refreshProfile = useCallback(async (): Promise<PlusProfile | null | undefined> => {
    const mine = ++profileRead.current
    if (!api || !linked) {
      setProfile(undefined)
      return undefined
    }
    let next: PlusProfile | null | undefined
    try {
      next = await profileOf(api)
    } catch {
      // Not read now: what is shown stays until the next change.
      return undefined
    }
    if (mine === profileRead.current) setProfile(next)
    return next
  }, [api, linked])
  useEffect(() => {
    void refreshProfile()
  }, [refreshProfile, status?.linkedAccount])

  const value = useMemo<PlusState>(
    () => ({ ...(api ? { api } : {}), status, refresh, profile: linked ? profile : undefined, refreshProfile }),
    [api, status, refresh, linked, profile, refreshProfile],
  )
  return <PlusContext.Provider value={value}>{children}</PlusContext.Provider>
}

export function usePlus(): PlusState {
  return useContext(PlusContext)
}
