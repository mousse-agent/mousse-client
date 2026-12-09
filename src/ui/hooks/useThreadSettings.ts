import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComposerOptions, ComputerSession, ContextUsage, ModelSelection, PermissionMode } from '../../connection/types'
import { errorMessage } from './useAsync'
import { loadFavorites, loadThreadSettings, saveFavorites, saveThreadSettings } from '../lib/composerPrefs'
import { shownPermission, type PermissionView } from '../components/ComposerSheets'

const USAGE_POLL_MS = 5_000
export const ACCESS_ORDER: readonly PermissionMode[] = ['ask', 'accept_edits', 'auto', 'full']

/** Options are per computer; reuse them across threads of one session. */
const optionsCache = new WeakMap<ComputerSession, Promise<ComposerOptions>>()

function composerOptions(session: ComputerSession, threadId: string, fresh = false): Promise<ComposerOptions> {
  let pending = fresh ? undefined : optionsCache.get(session)
  if (!pending) {
    pending = session.composerOptions(threadId)
    optionsCache.set(session, pending)
    pending.catch(() => { if (optionsCache.get(session) === pending) optionsCache.delete(session) })
  }
  return pending
}

/**
 * The selection a pick makes: the account of the row it was picked from, exactly. A row that names no account makes a
 * selection that names none; no account is chosen in its place.
 */
export function modelSelection(providerId: string, modelId: string, instanceId?: string): ModelSelection {
  return { ...(instanceId ? { instanceId } : {}), llmProvider: providerId, model: modelId }
}

/** A thread's model, effort and permission mode, as the title bar's model button and the composer read them. */
export interface ThreadSettings {
  /** The computer's composer options (models, skills, commands); absent until read, or on an older Mousse. */
  options?: ComposerOptions
  projectId?: string
  /** The thread's model, or the computer's default: the provider the menus group by, and the model id. */
  providerId?: string
  /** The account (provider instance) the model runs on, where the selection names one. */
  instanceId?: string
  modelId?: string
  permission?: PermissionView
  /** Whether the latest settings read has finished; picks wait for it. */
  ready: boolean
  /** The context in use, read only while `trackUsage` is on. */
  usage?: ContextUsage
  favorites: Set<string>
  toggleFavorite(key: string): void
  /** Saves a picked model on the thread, on the account (`instanceId`) of the row it was picked from. */
  selectModel(providerId: string, modelId: string, instanceId?: string): void
  /** The access modes this phone may pick, up to the computer's limit; empty where it cannot change access. */
  accessChoices: PermissionMode[]
  selectAccess(mode: PermissionMode): void
  /** Reads the models and the thread's settings again (another device may have changed them). */
  refresh(): void
  /** Why the last model change failed. */
  error?: string
}

/**
 * Reads the models and the thread's settings, and saves a picked model on the thread (so every device sees the same
 * choice). The last settings seen are kept on this phone per thread and shown at once when the thread opens again,
 * until the computer answers; a read that could not reach the computer is tried again when the connection is back.
 */
export function useThreadSettings(session: ComputerSession, threadId: string, computerName?: string, trackUsage = false, active = false): ThreadSettings {
  const cacheKey = `${session.nodeId}.${threadId}`
  const [options, setOptions] = useState<ComposerOptions>()
  const [model, setModel] = useState<ModelSelection | undefined>(() => loadThreadSettings(cacheKey).model)
  const [projectId, setProjectId] = useState<string>()
  const [permissionMode, setPermissionMode] = useState<PermissionMode | undefined>(() => loadThreadSettings(cacheKey).permissionMode)
  const [ready, setReady] = useState(false)
  const readyRef = useRef(false)
  /** Bumped when the hook moves to another thread or computer: older replies are then ignored. */
  const scope = useRef(0)
  /** Counts settings loads and model writes, so only the latest load ends the wait, and no read older than a write undoes it. */
  const loads = useRef(0)
  const writes = useRef(0)
  /**
   * Saves still in flight, per scope: a read that starts while one is in flight can answer from before it. Such a read,
   * and a failed save, leave the scope in `reread`: the thread is read again once its last save has settled.
   */
  const saving = useRef(new Map<number, number>())
  const reread = useRef(new Set<number>())
  /** The newest load whose model list, and whose thread read, are on screen: an older answer that ends later is dropped. */
  const shownOptions = useRef(0)
  const shownDetails = useRef(0)
  /** Whether the thread's own settings have been read since the hook opened this thread. */
  const detailsRead = useRef(false)
  const [favorites, setFavorites] = useState(() => loadFavorites(session.nodeId))
  const [usage, setUsage] = useState<ContextUsage>()
  const [error, setError] = useState<string>()
  const alive = useRef(true)

  const markReady = useCallback((value: boolean) => {
    readyRef.current = value
    setReady(value)
  }, [])

  /**
   * Reads the models and the thread's settings. Each read that succeeds is kept, whatever the other did; a failed one
   * keeps what was shown. Only the latest load ends the wait, and only for the thread it read.
   */
  const loadSettings = useCallback((fresh: boolean) => {
    const load = ++loads.current
    const at = scope.current
    const writesAt = writes.current
    const savingAt = saving.current.has(at)
    const current = () => alive.current && scope.current === at
    markReady(false)
    const read = composerOptions(session, threadId, fresh).then((value) => {
      if (!current() || load < shownOptions.current) return
      shownOptions.current = load
      setOptions(value)
    })
    const details = session.getThread(threadId).then((value) => {
      if (!current() || value.id !== threadId || load < shownDetails.current) return
      shownDetails.current = load
      detailsRead.current = true
      setProjectId(value.projectId)
      // A model picked since this read started is newer than its answer.
      if (writes.current !== writesAt) return
      // One still being saved when it started may not be in it yet: it is read again once the saves have settled.
      if (savingAt) {
        if (saving.current.has(at)) reread.current.add(at)
        else loadSettings(true)
        return
      }
      setModel(value.model)
      setPermissionMode(value.permissionMode)
      saveThreadSettings(cacheKey, { ...(value.model ? { model: value.model } : {}), ...(value.permissionMode ? { permissionMode: value.permissionMode } : {}) })
    })
    void Promise.allSettled([read, details]).then(() => { if (current() && loads.current === load) markReady(true) })
  }, [session, threadId, cacheKey, markReady])

  const startSave = useCallback((at: number) => { saving.current.set(at, (saving.current.get(at) ?? 0) + 1) }, [])
  const endSave = useCallback((at: number) => {
    const left = (saving.current.get(at) ?? 1) - 1
    if (left > 0) { saving.current.set(at, left); return }
    saving.current.delete(at)
    if (!reread.current.delete(at)) return
    if (alive.current && scope.current === at) loadSettings(true)
  }, [loadSettings])

  useEffect(() => {
    alive.current = true
    scope.current += 1
    detailsRead.current = false
    const known = loadThreadSettings(cacheKey)
    setModel(known.model)
    setPermissionMode(known.permissionMode)
    setProjectId(undefined)
    setUsage(undefined)
    setError(undefined)
    setFavorites(loadFavorites(session.nodeId))
    loadSettings(false)
    // A read made while the computer was out of reach (the app just came back) is made again once it is back.
    const off = session.onStateChange((state) => { if (state === 'open' && !detailsRead.current) loadSettings(true) })
    return () => {
      alive.current = false
      off()
    }
  }, [loadSettings, cacheKey, session])

  const refresh = useCallback(() => loadSettings(true), [loadSettings])

  const refreshUsage = useCallback(() => {
    const at = scope.current
    session.contextUsage(threadId).then((value) => {
      if (!alive.current || scope.current !== at || !value) return
      // A poll that reads the same usage changes nothing, so the thread does not render again while a turn runs.
      setUsage((current) => current && JSON.stringify(current) === JSON.stringify(value) ? current : value)
    }, () => undefined)
  }, [session, threadId])

  // The context grows as turns run: read it on open, when a turn starts or ends, and regularly while one runs (as the
  // desktop polls its context ring). Only while something shows it.
  useEffect(() => {
    if (!options || !trackUsage) return undefined
    refreshUsage()
    if (!active) return undefined
    const timer = setInterval(refreshUsage, USAGE_POLL_MS)
    return () => clearInterval(timer)
  }, [options, active, trackUsage, refreshUsage])

  const selection = model ?? options?.defaultModel
  const providerId = useMemo(() => {
    if (!selection || !options) return selection?.llmProvider
    // A stored selection names the instance; the menus group by provider id.
    return options.providers.find((provider) => selection.instanceId && provider.instanceId === selection.instanceId)?.id ?? selection.llmProvider
  }, [selection, options])

  const selectModel = useCallback((nextProvider: string, modelId: string, instanceId?: string) => {
    // Checked again at the tap: the sheet may still be reading this thread's settings.
    if (!readyRef.current) return
    const next = modelSelection(nextProvider, modelId, instanceId)
    const previous = model
    const at = scope.current
    const write = ++writes.current
    setModel(next)
    setError(undefined)
    startSave(at)
    session.setThreadModel(threadId, next).then(() => {
      endSave(at)
      if (scope.current !== at) return
      saveThreadSettings(cacheKey, { model: next, ...(permissionMode ? { permissionMode } : {}) })
      if (trackUsage) refreshUsage()
    }, (cause) => {
      // Unless a later pick already replaced this one on screen, the one before is shown again; it may not have been
      // saved either, so the thread is read again once every save has settled.
      const shown = alive.current && scope.current === at
      if (shown && writes.current === write) {
        setModel(previous)
        reread.current.add(at)
      }
      endSave(at)
      if (shown) setError(errorMessage(cause))
    })
  }, [model, permissionMode, session, threadId, cacheKey, trackUsage, refreshUsage, startSave, endSave])

  const selectAccess = useCallback((mode: PermissionMode) => {
    if (!readyRef.current || !session.setThreadPermissionMode) return
    const previous = permissionMode
    const at = scope.current
    const write = ++writes.current
    setPermissionMode(mode)
    setError(undefined)
    startSave(at)
    session.setThreadPermissionMode(threadId, mode).then(() => {
      endSave(at)
      if (scope.current === at) saveThreadSettings(cacheKey, { ...(model ? { model } : {}), permissionMode: mode })
    }, (cause) => {
      endSave(at)
      if (!alive.current || scope.current !== at) return
      if (writes.current === write) setPermissionMode(previous)
      setError(errorMessage(cause))
    })
  }, [model, permissionMode, session, threadId, cacheKey, startSave, endSave])

  const limit = options?.permission?.limit
  const accessChoices = useMemo(() => session.setThreadPermissionMode && options?.permission
    ? ACCESS_ORDER.slice(0, limit ? ACCESS_ORDER.indexOf(limit) + 1 : ACCESS_ORDER.length)
    : [], [session, options?.permission, limit])

  const toggleFavorite = useCallback((key: string) => setFavorites((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    saveFavorites(session.nodeId, next)
    return next
  }), [session])

  return {
    ...(options ? { options } : {}),
    ...(projectId ? { projectId } : {}),
    ...(providerId ? { providerId } : {}),
    ...(selection?.instanceId ? { instanceId: selection.instanceId } : {}),
    ...(selection?.model ? { modelId: selection.model } : {}),
    ...(options ? { permission: shownPermission(options.permission, permissionMode, computerName) } : {}),
    ready,
    ...(usage ? { usage } : {}),
    favorites,
    toggleFavorite,
    selectModel,
    accessChoices,
    selectAccess,
    refresh,
    ...(error ? { error } : {}),
  }
}
