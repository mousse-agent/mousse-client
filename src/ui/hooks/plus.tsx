// This phone's Mousse Plus status, shared by the first screen (sign-in) and Settings (the account card). It is read
// from the engine's cache at start and again whenever the engine says something changed.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { PlusStatus } from '../../net/engine/contract'
import { probePlus, type PlusApi } from '../../plus/plusApi'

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
}

const PlusContext = createContext<PlusState>({ refresh: async () => undefined })

export function PlusProvider({ api, children }: { api?: PlusApi; children: ReactNode }) {
  const [status, setStatus] = useState<PlusStatus | null | undefined>(api ? undefined : null)

  const refresh = useCallback(async () => {
    if (!api) return
    try {
      setStatus((await probePlus(api)) ?? null)
    } catch {
      // The engine's cache could not be read now: keep what is shown; the next change reads it again.
      setStatus((current) => current ?? null)
    }
  }, [api])

  useEffect(() => {
    if (!api) {
      setStatus(null)
      return
    }
    void refresh()
    return api.onChanged(() => void refresh())
  }, [api, refresh])

  const value = useMemo<PlusState>(() => ({ ...(api ? { api } : {}), status, refresh }), [api, status, refresh])
  return <PlusContext.Provider value={value}>{children}</PlusContext.Provider>
}

export function usePlus(): PlusState {
  return useContext(PlusContext)
}
