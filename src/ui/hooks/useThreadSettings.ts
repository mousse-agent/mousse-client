import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isLinkDown, type ComposerOptions, type ComputerSession, type ModelChoice, type PermissionMode, type ThreadDetails } from '../../connection/types'
import { failedOnItsWay } from '../../connection/outbox'
import { errorMessage } from './useAsync'
import { loadFavorites, loadThreadSettings, saveFavorites, saveThreadSettings } from '../lib/composerPrefs'
import { shownPermission, type PermissionView } from '../components/ComposerSheets'
import { sameChoice } from '../lib/modelChoice'

export const ACCESS_ORDER: readonly PermissionMode[] = ['ask', 'accept_edits', 'auto', 'full']

/** The access modes a phone may pick: up to the computer's limit, none where the computer doesn't say. */
export function accessChoicesOf(permission: ComposerOptions['permission']): PermissionMode[] {
  if (!permission) return []
  return ACCESS_ORDER.slice(0, permission.limit ? ACCESS_ORDER.indexOf(permission.limit) + 1 : ACCESS_ORDER.length)
}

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

/** A thread's model choice and access, as every surface reads and changes them (DESIGN.md). */
export interface ThreadSettings {
  /** The computer's catalog; absent until read. */
  options?: ComposerOptions
  projectId?: string
  /** The choice shown: a pick on its way, else the thread's own, else the computer's default. */
  choice?: ModelChoice
  permission?: PermissionView
  /** Whether the latest read has finished; picks wait for it. */
  ready: boolean
  favorites: Set<string>
  toggleFavorite(key: string): void
  selectModel(choice: ModelChoice): void
  /** The access modes this phone may pick, up to the computer's limit. */
  accessChoices: PermissionMode[]
  selectAccess(mode: PermissionMode): void
  /** Reads the catalog and the thread again (another device may have changed them). */
  refresh(): void
  /** Why the last change failed. */
  error?: string
}

type Setting = 'model' | 'access'
interface Values {
  model?: ModelChoice
  access?: PermissionMode
}

const NOT_CONFIRMED = 'The computer couldn’t confirm this. Try again.'

function stored(key: string): Values {
  const known = loadThreadSettings(key)
  return { ...(known.model ? { model: known.model } : {}), ...(known.permissionMode ? { access: known.permissionMode } : {}) }
}

/** A failure that leaves open whether the change happened: the thread is read to find out. */
function unconfirmed(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code
  return failedOnItsWay(error) || isLinkDown(error) || code === 'cancelled' || code === 'internal'
}

function without(values: Values, setting: Setting): Values {
  const next = { ...values }
  delete next[setting]
  return next
}

/**
 * Reads the catalog and the thread's settings, and saves a pick on the thread through one path (`save`). What was last
 * confirmed is kept on this phone per thread and shows at once when the thread opens again, until the computer answers.
 */
export function useThreadSettings(session: ComputerSession, threadId: string, computerName?: string): ThreadSettings {
  const cacheKey = `${session.nodeId}.${threadId}`
  const [options, setOptions] = useState<ComposerOptions>()
  const [projectId, setProjectId] = useState<string>()
  const [confirmed, setConfirmed] = useState<Values>(() => stored(cacheKey))
  const [pending, setPending] = useState<Values>({})
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string>()
  const [favorites, setFavorites] = useState(() => loadFavorites(session.nodeId))
  const confirmedRef = useRef(confirmed)
  const readyRef = useRef(false)
  /** Bumped when the hook moves to another thread or goes: answers for an older scope are dropped. */
  const scope = useRef(0)
  /** Loads started, and the newest whose answer shows: an older answer that ends later is dropped. */
  const loads = useRef(0)
  const shown = useRef({ catalog: 0, thread: 0 })
  /** Saves started per setting, and those still on their way (this scope's). */
  const saves = useRef<Record<Setting, number>>({ model: 0, access: 0 })
  const inFlight = useRef<Record<Setting, number>>({ model: 0, access: 0 })
  /** The thread was read since it opened; until then a reconnect reads it again. */
  const threadRead = useRef(false)

  const commit = useCallback((next: Values) => {
    confirmedRef.current = next
    setConfirmed(next)
    saveThreadSettings(cacheKey, { ...(next.model ? { model: next.model } : {}), ...(next.access ? { permissionMode: next.access } : {}) })
  }, [cacheKey])

  /**
   * Reads the catalog and the thread. A setting is taken from the answer unless a save of it started since the read
   * did, or was on its way when it did (the answer may be from before that save). Only the latest load ends the wait.
   */
  const load = useCallback((fresh: boolean): Promise<ThreadDetails | undefined> => {
    const at = scope.current
    const id = ++loads.current
    const started = { ...saves.current }
    const busy = { model: inFlight.current.model > 0, access: inFlight.current.access > 0 }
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
      const takes = (setting: Setting) => saves.current[setting] === started[setting] && !busy[setting]
      const current = confirmedRef.current
      const model = takes('model') ? value.model : current.model
      const access = takes('access') ? value.permissionMode : current.access
      commit({ ...(model ? { model } : {}), ...(access ? { access } : {}) })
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
    inFlight.current = { model: 0, access: 0 }
    threadRead.current = false
    const known = stored(cacheKey)
    confirmedRef.current = known
    setConfirmed(known)
    setPending({})
    setProjectId(undefined)
    setError(undefined)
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
   * The one way a setting changes: it shows at once, then goes to the computer. Saved, it is confirmed and kept here.
   * Refused, the computer's words show. Not confirmed, the thread is read again and says whether it holds the pick.
   * A newer pick of the same setting replaces this one.
   */
  const save = useCallback((setting: Setting, value: ModelChoice | PermissionMode) => {
    if (!readyRef.current) return
    const at = scope.current
    const n = ++saves.current[setting]
    const counts = inFlight.current
    counts[setting] += 1
    setPending((current) => ({ ...current, [setting]: value }))
    setError(undefined)
    const call = setting === 'model'
      ? session.setThreadModel(threadId, value as ModelChoice)
      : session.setThreadPermissionMode(threadId, value as PermissionMode)
    const newest = () => scope.current === at && saves.current[setting] === n
    call.then(() => {
      counts[setting] -= 1
      if (!newest()) return
      commit({ ...confirmedRef.current, [setting]: value })
      setPending((current) => without(current, setting))
    }, (cause: unknown) => {
      counts[setting] -= 1
      if (!newest()) return
      setPending((current) => without(current, setting))
      if (!unconfirmed(cause)) {
        setError(errorMessage(cause))
        return
      }
      void load(true).then((thread) => {
        if (!newest()) return
        const held = setting === 'model' ? sameChoice(thread?.model, value as ModelChoice) : !!thread && thread.permissionMode === value
        if (!held) setError(NOT_CONFIRMED)
      })
    })
  }, [session, threadId, commit, load])

  const selectModel = useCallback((choice: ModelChoice) => save('model', choice), [save])
  const selectAccess = useCallback((mode: PermissionMode) => save('access', mode), [save])

  const toggleFavorite = useCallback((key: string) => setFavorites((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    saveFavorites(session.nodeId, next)
    return next
  }), [session])

  const choice = pending.model ?? confirmed.model ?? options?.defaultModel
  const access = pending.access ?? confirmed.access
  const accessChoices = useMemo(() => accessChoicesOf(options?.permission), [options?.permission])

  return {
    ...(options ? { options } : {}),
    ...(projectId ? { projectId } : {}),
    ...(choice ? { choice } : {}),
    ...(options ? { permission: shownPermission(options.permission, access, computerName) } : {}),
    ready,
    favorites,
    toggleFavorite,
    selectModel,
    accessChoices,
    selectAccess,
    refresh,
    ...(error ? { error } : {}),
  }
}
