import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ComputerStore, storageListsCache, type ComputerView, type ListsCache } from '../../connection/computerStore'
import { deviceNetworkSignals } from '../../connection/networkSignals'
import { RoutedSpeech, routeSpeech } from '../../connection/routedSpeech'
import type { ComputerSpeech } from '../../connection/speech'
import type { Computer, ComputerSession, MousseConnection } from '../../connection/types'
import { speechComputer, subscribeVoicePrefs } from '../lib/voicePrefs'
import { dropMedia, mediaNotIn, mediaOf } from '../lib/mediaCache'
import { handOverComposers, noteComputerBots, returnToComposer } from '../lib/composerPrefs'
import { handOverShares } from '../share/shareHandover'
import { dropKept } from '../github/drafts'
import { forgetOpenPullRequests } from '../github/useOpenPullRequests'
import { forgetPages } from '../github/usePage'
import { dropDraftAttachments } from '../lib/draftAttachments'
import { dropMediaThumbs } from '../lib/mediaThumbs'
import { dropReplyFiles } from '../lib/replyFiles'
import { dropAppletSources } from '../timeline/AppletCard'
import { dropAppletStates } from '../applets/appletStates'
import { errorMessage } from './useAsync'

export interface ComputersView {
  data?: Computer[]
  error?: string
  loading: boolean
}

/** The computers, kept between screens and read again in the background. */
class ComputersResource {
  private view: ComputersView = { loading: false }
  private readonly listeners = new Set<() => void>()
  private run = 0

  constructor(private readonly load: () => Promise<Computer[]>) {}

  get = (): ComputersView => this.view

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  reload = (): void => {
    const id = ++this.run
    this.set({ ...this.view, loading: true })
    Promise.resolve().then(this.load).then(
      (data) => { if (id === this.run) this.set({ data, loading: false }) },
      (cause) => { if (id === this.run) this.set({ ...this.view, error: errorMessage(cause), loading: false }) }
    )
  }

  private set(view: ComputersView): void {
    this.view = view
    for (const listener of this.listeners) listener()
  }
}

interface ConnectionContextValue {
  connection: MousseConnection
  /** One session per computer, opened lazily and shared between screens. */
  session(nodeId: string): Promise<ComputerSession>
  dropSession(nodeId: string): void
  /** One store per computer: link state, session and lists. */
  computer(nodeId: string): ComputerStore
  computers: ComputersResource
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null)

export interface ConnectionProviderProps {
  connection: MousseConnection
  listsCache?: ListsCache
  children: ReactNode
}

/** Whether a key (`picturesPrefix`, or a file's of the Files panel) names something read from a thread of the computer, beside those `shared`. */
const threadIn = (nodeId: string, shared?: ReadonlySet<string>) => (key: string): boolean => {
  const [node, thread] = key.replace(/^files\n/, '').split('\n', 2)
  return node === nodeId && !shared?.has(thread!)
}

export function ConnectionProvider({ connection, listsCache, children }: ConnectionProviderProps) {
  const sessions = useRef(new Map<string, Promise<ComputerSession>>())
  const stores = useRef(new Map<string, ComputerStore>())
  const cache = useMemo(() => listsCache ?? storageListsCache(), [listsCache])
  const computers = useMemo(() => new ComputersResource(() => connection.listComputers()), [connection])

  const closeAll = useCallback(() => {
    for (const store of stores.current.values()) store.dispose()
    stores.current.clear()
    for (const pending of sessions.current.values()) void pending.then((session) => session.close(), () => undefined)
    sessions.current.clear()
  }, [])

  useEffect(() => closeAll, [closeAll])
  useEffect(() => connection.onComputerAccessChange?.((nodeId, state, change) => {
    const store = stores.current.get(nodeId)
    // The phone changed hands: what the last person wrote here is not the next one's. Before the store ends, so a send it
    // cuts off finds its message box handed over; its bots are the ones this phone last read for it.
    // A share not yet put into a chat goes too: it can't say for which computer it was meant.
    if (change?.handedOver) handOverShares()
    if (change?.handedOver) dropKept(nodeId)
    if (change?.handedOver) void dropDraftAttachments(handOverComposers(nodeId, ((store?.view().lists ?? cache.read('', nodeId))?.bots ?? []).map((bot) => bot.id)))
    if (state === 'ended') {
      forgetPages(nodeId)
      forgetOpenPullRequests(nodeId)
      void dropMedia(mediaOf(nodeId))
      dropMediaThumbs(mediaOf(nodeId))
      dropAppletSources(threadIn(nodeId))
      dropAppletStates(threadIn(nodeId))
      dropReplyFiles(threadIn(nodeId))
      // A bot's files don't say whose they are; one still coming ends with its session.
      dropReplyFiles((key) => /^(bot|panels)\n/.test(key), false)
    }
    if (state === 'available') store?.paired()
    else if (store) store.endAccess(change)
    else {
      const pending = sessions.current.get(nodeId)
      sessions.current.delete(nodeId)
      void pending?.then((session) => session.close(), () => undefined)
    }
  }), [connection, cache])
  // A project the owner no longer shares takes what was read from its threads with it.
  useEffect(() => connection.onSharedThreads?.((nodeId, shared) => {
    const media = mediaNotIn(nodeId, shared)
    void dropMedia(media)
    dropMediaThumbs(media)
    dropAppletSources(threadIn(nodeId, shared))
    dropAppletStates(threadIn(nodeId, shared))
    dropReplyFiles(threadIn(nodeId, shared))
  }), [connection])
  // A new pairing with a computer that removed this phone is a new grant: its store connects again, without a restart.
  useEffect(() => connection.onComputerPaired?.((nodeId) => {
    for (const store of stores.current.values()) {
      if (store.view().nodeId !== nodeId || store.view().link !== 'removed') continue
      const pending = sessions.current.get(nodeId)
      sessions.current.delete(nodeId)
      void pending?.then((opened) => opened.close(), () => undefined)
      store.paired()
    }
  }), [connection])

  const value = useMemo<ConnectionContextValue>(() => {
    const session = (nodeId: string): Promise<ComputerSession> => {
      const cached = sessions.current.get(nodeId)
      if (cached) return cached
      const pending = connection.openComputer(nodeId)
      sessions.current.set(nodeId, pending)
      pending.then((opened) => {
        const forget = () => { if (sessions.current.get(nodeId) === pending) sessions.current.delete(nodeId) }
        // A session that closed before this listener was added would otherwise stay cached, and every retry would get it back.
        if (opened.state() === 'closed') return forget()
        opened.onStateChange((state) => { if (state === 'closed') forget() })
      }, () => { if (sessions.current.get(nodeId) === pending) sessions.current.delete(nodeId) })
      return pending
    }
    const dropSession = (nodeId: string): void => {
      const pending = sessions.current.get(nodeId)
      sessions.current.delete(nodeId)
      void pending?.then((opened) => opened.close(), () => undefined)
    }
    return {
      connection,
      session,
      dropSession,
      computers,
      computer(nodeId) {
        let store = stores.current.get(nodeId)
        if (!store) {
          // Coming back to the app or to a network reconnects a dropped computer at once instead of waiting for a retry.
          const made = new ComputerStore({ nodeId, accountId: '', cache, network: deviceNetworkSignals, open: () => session(nodeId), access: () => connection.accessTo?.(nodeId), drop: () => dropSession(nodeId), unsent: (threadId, text, maybeSent) => returnToComposer(`${nodeId}.${threadId}`, text, maybeSent) })
          // The bots it lists, saved from before or read since, stay known as its own after a removal or a forget takes
          // its lists, for a handover later.
          const noteBots = () => noteComputerBots(nodeId, (made.view().lists?.bots ?? []).map((bot) => bot.id))
          noteBots()
          made.watch(noteBots)
          store = made
          stores.current.set(nodeId, store)
        }
        return store
      }
    }
  }, [connection, cache, computers])

  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>
}

export function useConnectionContext(): ConnectionContextValue {
  const value = useContext(ConnectionContext)
  if (!value) throw new Error('useConnection must be used inside <ConnectionProvider>.')
  return value
}

/** The computers' stores, by node id; undefined outside a `ConnectionProvider` (a screen drawn alone in a test). */
export function useComputerStores(): ((nodeId: string) => ComputerStore) | undefined {
  return useContext(ConnectionContext)?.computer
}

export function useConnection(): MousseConnection {
  return useConnectionContext().connection
}

/** One computer's link, session and lists; connects on first use and stays connected. */
export function useComputer(nodeId: string): ComputerView & { store: ComputerStore } {
  const { computer } = useConnectionContext()
  const store = computer(nodeId)
  const view = useSyncExternalStore(useCallback((notify) => store.subscribe(notify), [store]), () => store.view())
  return useMemo(() => ({ ...view, store }), [view, store])
}

/**
 * Several computers at once, by node id. Computers marked `connect` connect and stay connected;
 * the others only show what their store has (the saved lists), so an offline computer is not
 * dialled again and again.
 */
export function useComputerViews(entries: ReadonlyArray<{ nodeId: string; connect: boolean }>): ReadonlyMap<string, ComputerView> {
  const { computer } = useConnectionContext()
  const key = entries.map((entry) => `${entry.nodeId}:${entry.connect ? 1 : 0}`).join(',')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const watched = useMemo(() => entries.map((entry) => ({ ...entry, store: computer(entry.nodeId) })), [key, computer])
  const last = useRef<{ views: ComputerView[]; map: ReadonlyMap<string, ComputerView> }>()
  const subscribe = useCallback((notify: () => void) => {
    const stops = watched.map((entry) => (entry.connect ? entry.store.subscribe(notify) : entry.store.watch(notify)))
    return () => { for (const stop of stops) stop() }
  }, [watched])
  const snapshot = useCallback(() => {
    const views = watched.map((entry) => entry.store.view())
    const held = last.current
    if (held && held.views.length === views.length && held.views.every((view, index) => view === views[index])) return held.map
    const map = new Map(views.map((view) => [view.nodeId, view]))
    last.current = { views, map }
    return map
  }, [watched])
  return useSyncExternalStore(subscribe, snapshot)
}

const noSubscribe = (): (() => void) => () => undefined

/** The account's computers: the last known list right away, refreshed when a screen mounts. */
export function useComputers(): ComputersView & { reload(): void } {
  const { computers } = useConnectionContext()
  const view = useSyncExternalStore(computers.subscribe, computers.get)
  useEffect(() => { computers.reload() }, [computers])
  return useMemo(() => ({ ...view, loading: view.loading && !view.data, reload: computers.reload }), [view, computers])
}

/**
 * The computer picked in Settings › Voice, while it is still one of the account's computers this
 * phone can open; null means the thread's computer. A removed computer counts as no choice.
 */
export function speechComputerIn(picked: string | null, computers: Computer[] | undefined): string | null {
  if (!picked || !computers) return picked
  return computers.some((device) => device.nodeId === picked && device.kind === 'computer' && device.enrolled) ? picked : null
}

/**
 * The speech for a thread on `nodeId`: the computer picked in Settings › Voice first, with the
 * thread's computer (`speech`) when the picked one cannot help. Both go on over the next session when a link comes
 * back (`ComputerStore.speech`); the picked one follows no thread.
 */
export function useSpeech(speech: ComputerSpeech | undefined, nodeId: string | undefined): ComputerSpeech | undefined {
  // Outside a ConnectionProvider (some tests and previews) there is no other computer to pick.
  const context = useContext(ConnectionContext)
  const picked = useSyncExternalStore(subscribeVoicePrefs, speechComputer, speechComputer)
  const list = useSyncExternalStore(context?.computers.subscribe ?? noSubscribe, () => context?.computers.get().data)
  const preferred = context ? speechComputerIn(picked, list) : null
  const computer = context?.computer
  const own = (nodeId && computer?.(nodeId).speech()) || speech
  return useMemo(
    () => (computer ? routeSpeech(own, nodeId, preferred, (id) => computer(id).whenOpen().then(() => computer(id).speech()), (id) => computer(id).holder()) : own),
    [own, nodeId, preferred, computer],
  )
}

/**
 * Speech for chats on no computer, by provider (its `computer`, new with each connection) and computer: shared by every
 * Group chat of one sign-in, and never reused by the next, whose stores and sessions are another person's.
 */
const offComputerSpeech = new WeakMap<(nodeId: string) => ComputerStore, Map<string, RoutedSpeech>>()

/**
 * The computer a chat on no computer (a Group channel) dictates on: the one picked in Settings › Voice, else the first of
 * the account's computers this phone can open. Null outside a ConnectionProvider, or with no computer.
 */
export function useSpeechComputerOffComputer(): string | null {
  const context = useContext(ConnectionContext)
  const picked = useSyncExternalStore(subscribeVoicePrefs, speechComputer, speechComputer)
  const list = useSyncExternalStore(context?.computers.subscribe ?? noSubscribe, () => context?.computers.get().data)
  return context
    ? speechComputerIn(picked, list) ?? list?.find((device) => device.kind === 'computer' && device.enrolled)?.nodeId ?? null
    : null
}

/**
 * Speech for a chat that is on no computer (a Group channel), through `useSpeechComputerOffComputer`'s computer.
 * Undefined outside a ConnectionProvider, or with no computer.
 */
export function useSpeechOffComputer(): ComputerSpeech | undefined {
  const context = useContext(ConnectionContext)
  const nodeId = useSpeechComputerOffComputer()
  const computer = context?.computer
  return useMemo(() => {
    if (!computer || !nodeId) return undefined
    let byNode = offComputerSpeech.get(computer)
    if (!byNode) offComputerSpeech.set(computer, (byNode = new Map()))
    let routed = byNode.get(nodeId)
    // Whose the phone is there as a recording begins (the store's holder, a removal and regrant counted too): one the
    // computer stops because the phone changed hands since is never sent again, as in a thread (useSpeech).
    if (!routed) {
      routed = new RoutedSpeech({ preferred: () => computer(nodeId).whenOpen().then(() => computer(nodeId).speech()), preferredHolder: () => computer(nodeId).holder() })
      byNode.set(nodeId, routed)
    }
    return routed
  }, [computer, nodeId])
}
