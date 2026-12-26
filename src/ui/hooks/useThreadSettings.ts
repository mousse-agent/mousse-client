import { useCallback, useEffect, useRef, useState } from 'react'
import { isLinkDown, type ComposerOptions, type ComputerSession, type ModelChoice, type PermissionMode, type ThreadDetails } from '../../connection/types'
import { failedOnItsWay } from '../../connection/outbox'
import { errorMessage } from './useAsync'
import { loadFavorites, loadThreadSettings, saveFavorites, saveThreadSettings } from '../lib/composerPrefs'
import { nearestStricter, sameChoice } from '../lib/modelChoice'
import { accountOf } from '../lib/providerListings'

/**
 * The catalog in each thread's scope (the computer checks a pick in the thread's project), kept per session so a thread
 * opened again shows its models at once.
 */
const catalogs = new WeakMap<ComputerSession, Map<string, Promise<ComposerOptions>>>()

function catalogOf(session: ComputerSession, threadId: string, fresh: boolean): Promise<ComposerOptions> {
  let byThread = catalogs.get(session)
  if (!byThread) catalogs.set(session, (byThread = new Map()))
  const threads = byThread
  let pending = fresh ? undefined : threads.get(threadId)
  if (!pending) {
    pending = session.composerOptions({ threadId })
    threads.set(threadId, pending)
    pending.catch(() => { if (threads.get(threadId) === pending) threads.delete(threadId) })
  }
  return pending
}

/** A thread's model choice, as every surface reads and changes it, and its access (DESIGN.md). */
export interface ThreadSettings {
  /** The computer's catalog; absent until read. */
  options?: ComposerOptions
  projectId?: string
  /** The choice shown: a pick on its way, else the thread's own, else the computer's default. */
  choice?: ModelChoice
  access?: PermissionMode
  /** A fork without a message of its own: `access` is still a choice, which its first message carries. */
  accessOpen: boolean
  selectAccess(mode: PermissionMode): void
  /** The computer took the first message, with this access: it stays. */
  started(access: PermissionMode): void
  /** Whether the latest read has finished; picks wait for it. */
  ready: boolean
  favorites: Set<string>
  toggleFavorite(key: string): void
  selectModel(choice: ModelChoice): void
  /** Reads the catalog and the thread again (another device may have changed them). */
  refresh(): void
  /** Why the last change failed. */
  error?: string
  /** The model just refused lacks the thread's access: the way there is a fork onto it, in the nearest stricter mode it has. */
  forkOnto?: ForkOnto
}

/** `clientRequestId` stays the same for every try, so a second tap after a lost answer opens the same fork. */
export interface ForkOnto { model: ModelChoice; permissionMode: PermissionMode; clientRequestId: string }

interface Values {
  model?: ModelChoice
  access?: PermissionMode
  accessOpen?: boolean
}

const NOT_CONFIRMED = 'The computer couldn’t confirm this. Try again.'

function stored(key: string): Values {
  const known = loadThreadSettings(key)
  return { ...(known.model ? { model: known.model } : {}), ...(known.permissionMode ? { access: known.permissionMode } : {}), ...(known.firstSendPending ? { accessOpen: true } : {}) }
}

/** A failure that leaves open whether the change happened: the thread is read to find out. */
function unconfirmed(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code
  return failedOnItsWay(error) || isLinkDown(error) || code === 'cancelled' || code === 'internal'
}

/**
 * Reads the catalog and the thread's settings, and saves a model picked for the thread (`selectModel`). What was last
 * confirmed is kept on this phone per thread and shows at once when the thread opens again, until the computer answers.
 */
export function useThreadSettings(session: ComputerSession, threadId: string): ThreadSettings {
  const cacheKey = `${session.nodeId}.${threadId}`
  const [options, setOptions] = useState<ComposerOptions>()
  const [projectId, setProjectId] = useState<string>()
  const [confirmed, setConfirmed] = useState<Values>(() => stored(cacheKey))
  const [pending, setPending] = useState<ModelChoice>()
  const [accessPick, setAccessPick] = useState<PermissionMode>()
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()
  const [forkOnto, setForkOnto] = useState<ForkOnto>()
  const [favorites, setFavorites] = useState(() => loadFavorites(session.nodeId))
  const confirmedRef = useRef(confirmed)
  const readyRef = useRef(false)
  /** Bumped when the hook moves to another thread or goes: answers for an older scope are dropped. */
  const scope = useRef(0)
  /** Loads started, and the newest whose answer shows: an older answer that ends later is dropped. */
  const loads = useRef(0)
  const shown = useRef({ catalog: 0, thread: 0 })
  /** Saves started, and those still on their way (this scope's). */
  const saves = useRef(0)
  const inFlight = useRef({ count: 0 })
  /** The thread was read since it opened; until then a reconnect reads it again. */
  const threadRead = useRef(false)

  const commit = useCallback((next: Values) => {
    confirmedRef.current = next
    setConfirmed(next)
    saveThreadSettings(cacheKey, { ...(next.model ? { model: next.model } : {}), ...(next.access ? { permissionMode: next.access } : {}), ...(next.accessOpen ? { firstSendPending: true } : {}) })
  }, [cacheKey])

  /**
   * Reads the catalog and the thread. The model is taken from the answer unless a save started since the read did, or
   * was on its way when it did (the answer may be from before that save). Only the latest load ends the wait.
   */
  const load = useCallback((fresh: boolean): Promise<ThreadDetails | undefined> => {
    const at = scope.current
    const id = ++loads.current
    const started = saves.current
    const busy = inFlight.current.count > 0
    const live = () => scope.current === at
    readyRef.current = false
    setReady(false)
    const catalog = catalogOf(session, threadId, fresh).then((value) => {
      if (!live() || id < shown.current.catalog) return
      shown.current.catalog = id
      setOptions(value)
    })
    const thread = session.getThread(threadId).then((value) => {
      if (!live() || value.id !== threadId) return undefined
      threadRead.current = true
      if (id < shown.current.thread) return value
      shown.current.thread = id
      setProjectId(value.projectId)
      const model = saves.current === started && !busy ? value.model : confirmedRef.current.model
      const access = value.permissionMode
      commit({ ...(model ? { model } : {}), ...(access ? { access } : {}), ...(value.firstSendPending ? { accessOpen: true } : {}) })
      return value
    }, () => {
      if (live()) threadRead.current = false
      return undefined
    })
    void Promise.allSettled([catalog, thread]).then(() => {
      if (!live() || loads.current !== id) return
      readyRef.current = true
      setReady(true)
    })
    return thread
  }, [session, threadId, commit])

  useEffect(() => {
    scope.current += 1
    inFlight.current = { count: 0 }
    threadRead.current = false
    const known = stored(cacheKey)
    confirmedRef.current = known
    setConfirmed(known)
    setPending(undefined)
    setAccessPick(undefined)
    setProjectId(undefined)
    setError(undefined)
    setForkOnto(undefined)
    setFavorites(loadFavorites(session.nodeId))
    void load(false)
    // A read made while the computer was out of reach runs again once it is back.
    const off = session.onStateChange((state) => { if (state === 'open' && !threadRead.current) void load(true) })
    return () => {
      scope.current += 1
      off()
    }
  }, [load, cacheKey, session])

  const refresh = useCallback(() => { void load(true) }, [load])

  /**
   * The model shows at once, then goes to the computer. Saved, it is confirmed and kept here. Refused, the computer's
   * words show. Not confirmed, the thread is read again and says whether it holds the pick. A newer pick replaces this one.
   */
  const selectModel = useCallback((choice: ModelChoice) => {
    if (!readyRef.current) return
    const at = scope.current
    const n = ++saves.current
    const flight = inFlight.current
    flight.count += 1
    setPending(choice)
    setError(undefined)
    setForkOnto(undefined)
    const newest = () => scope.current === at && saves.current === n
    session.setThreadModel(threadId, choice).then(() => {
      flight.count -= 1
      if (!newest()) return
      commit({ ...confirmedRef.current, model: choice })
      setPending(undefined)
    }, (cause: unknown) => {
      flight.count -= 1
      if (!newest()) return
      setPending(undefined)
      if (!unconfirmed(cause)) {
        const { access } = confirmedRef.current
        const lacksMode = (cause as { code?: unknown } | undefined)?.code === 'permission_mode_unenforceable'
        const permissionMode = lacksMode && access ? nearestStricter(access, accountOf(options?.providers ?? [], choice.instanceId)?.modes ?? []) : undefined
        if (permissionMode) setForkOnto({ model: choice, permissionMode, clientRequestId: crypto.randomUUID() })
        // With the fork offered, the first sentence is enough: the button says the rest.
        setError(permissionMode ? errorMessage(cause).split(/(?<=\.) /)[0] : errorMessage(cause))
        return
      }
      void load(true).then((thread) => {
        if (newest() && !sameChoice(thread?.model, choice)) setError(NOT_CONFIRMED)
      })
    })
  }, [session, threadId, commit, load, options])

  const started = useCallback((access: PermissionMode) => {
    const { model } = confirmedRef.current
    commit({ ...(model ? { model } : {}), access })
  }, [commit])

  const toggleFavorite = useCallback((key: string) => setFavorites((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    saveFavorites(session.nodeId, next)
    return next
  }), [session])

  const choice = pending ?? confirmed.model ?? options?.defaultModel
  const accessOpen = !!confirmed.accessOpen
  const access = (accessOpen ? accessPick : undefined) ?? confirmed.access

  return {
    ...(options ? { options } : {}),
    ...(projectId ? { projectId } : {}),
    ...(choice ? { choice } : {}),
    ...(access ? { access } : {}),
    accessOpen,
    selectAccess: setAccessPick,
    started,
    ready,
    favorites,
    toggleFavorite,
    selectModel,
    refresh,
    ...(error ? { error } : {}),
    ...(forkOnto ? { forkOnto } : {}),
  }
}
