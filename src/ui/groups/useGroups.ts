import { App as CapacitorApp } from '@capacitor/app'
import { useEffect, useRef, useState } from 'react'
import { isMessagesEvent, mayTakeAccess, type Availability, type Changed, type GroupSummary, type GroupsSource, type Input, type Method, type Reply, type Session } from './contract'
import { bindGroupsScope, cachedGroups, forgetSavedChannel, toldGroupAnswered, forgetGroups, forgetWhenOpen, GROUPS_LIST_KEY, isOfGroup, keptEntries, openGroupsScope, savedList, takeDeferred, type GroupsCacheScope } from '../../connection/groupsCache'
import { forgetUnconfirmedSends, loseChannel, outbox, writtenBy } from './ChannelChat'
import { changes } from './messageChanges'
import { nativeGroups } from './native'
import { isConfirming, onConfirmed } from './consent'
import { deviceNetworkSignals, onBack } from '../../connection/networkSignals'
import { isPermissionMethod } from './permissionCalls'
import { picturesFor, picturesIn } from './myPicture'
import { leaveThrough } from './privateDraftSync'
import { codeOf, isRefusal, needsUpdate, UNSEEN } from './problems'
import { restoreUnsent, sendWaiting } from './sendWaiting'

/** A Group of the account this phone has not opened yet. What native lists as its name is made of its ID. */
export const UNNAMED = 'Unnamed Group'

/** By sign-in (profile and session): the Groups of the account opened by themselves for their names, or refused
 * (`done`), and those asked for now (`asking`: true once opened, false once refused). It outlives the screen, so a
 * return to the app or to Groups asks none of them again, nor one still on its way. The last few sign-ins only. */
type Naming = { done: Map<string, boolean>; asking: Map<string, Promise<boolean>> }
const namedBySignIn = new Map<string, Naming>()
function namedFor({ profileId, sessionId }: Session) {
  const key = JSON.stringify([profileId, sessionId])
  let named = namedBySignIn.get(key)
  if (!named) {
    namedBySignIn.set(key, named = { done: new Map(), asking: new Map() })
    for (const old of [...namedBySignIn.keys()].slice(0, -4)) namedBySignIn.delete(old)
  }
  return named
}

const MANAGED = new Set<string>(['groups.pending.decide', 'groups.leave', 'groups.delete', 'groups.commands.status', 'groups.devices'])

export type Counts = ReadonlyMap<string, number>
/** One more for this Group. */
const counted = (counts: Counts, groupId: string): Counts => new Map(counts).set(groupId, (counts.get(groupId) ?? 0) + 1)

export type Directory = {
  session: Session
  sessionVersion: number
  /** Changes with each sign-in check that answers, also the same sign-in's: what was read before one only reads. */
  signInCheck?: number
  version: number
  readVersion?: number
  groups: GroupSummary[]
  /** A watch changed while we still have an older list. No readers are current until the list catches up. */
  permissionsPending?: ReadonlySet<string>
  /** Counts each word that something may wait for this person's yes, also while they are elsewhere: it marks nothing as read. */
  approvalsHeard?: number
  /** By Group, counts each time its live watch came up. What changed just before is told by nobody, and more may be offered since. */
  watchesBegun?: Counts
  /** By Group, counts each word that may have taken access away there (`mayTakeAccess`): nothing read before it shows. */
  accessHeard?: Counts
  /** Groups whose server, or this app, needs an update first (a code), as their live watch said. */
  behind?: ReadonlyMap<string, string>
  status: 'loading' | 'ready' | 'failed'
  /** Why it failed (a code). */
  problem?: string
  current(): boolean
  canWrite(): boolean
  /**
   * Passes on what happens to the messages of a channel on screen, and from where its live updates go on, each time they
   * begin. Returns how to stop.
   */
  hear?(groupId: string, channelId: string, heard: (event: Changed) => void): () => void
  refresh(): void
  /** Read the list again behind what is on screen, which stays. For a list that is ready. */
  reread?(): void
  revalidate(): Promise<Directory | undefined>
}

const channelSet = (groups: readonly GroupSummary[]) =>
  groups.map(group => `${group.groupId}:${group.unreachable ?? ''}:${group.channels.map(channel => channel.channelId).sort().join(',')}`).sort().join('|')

/** A failure of the connection, not of access: what was saved for the sign-in may show, read-only. */
function keepsSaved(problem?: string) {
  return !!problem && !isRefusal(problem) && problem !== 'signed_out' && problem !== 'closed'
}

function readable(group: GroupSummary) {
  return !!group.myMemberId
    && typeof group.revision === 'string' && /^\d+$/.test(group.revision)
    && ['owner', 'admin', 'member'].includes(group.role)
    && group.channels.filter(c => c.isGeneral).length === 1
    && new Set(group.channels.map(c => c.channelId)).size === group.channels.length
    && group.channels.every(c => c.channelId && Number.isSafeInteger(c.unread) && c.unread >= 0)
}

// Collect a complete authorized list before deciding that a saved selection disappeared.
// A Group that cannot be read is listed with the reason. It never fails the list.
async function list(session: Session, current: () => boolean, refused?: (groupId: string) => void) {
  const groups = new Map<string, GroupSummary>()
  const cursors = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await session.request('groups.list', cursor ? { cursor } : {})
    if (!current()) return []
    for (const group of page.groups) {
      if (!group.groupId || groups.has(group.groupId)) throw new Error()
      if (!group.discovered && !group.unreachable && readable(group)) {
        groups.set(group.groupId, group)
        continue
      }
      const unreachable = group.discovered ? undefined : group.unreachable ?? 'unreadable'
      if (unreachable && isRefusal(unreachable)) refused?.(group.groupId)
      if (unreachable) console.warn(`[groups] a Group is not reachable: ${codeOf({ code: unreachable })}`)
      groups.set(group.groupId, {
        ...group,
        unreachable,
        name: !group.discovered && group.name || UNNAMED,
        revision: '0',
        myMemberId: '',
        role: 'member',
        membersCanAddChannels: false,
        membersCanInvite: false,
        channels: [],
      })
    }
    cursor = page.next
    if (cursor && cursors.has(cursor)) throw new Error()
    if (cursor) cursors.add(cursor)
  } while (cursor)
  return [...groups.values()]
}

export function useGroups(enabled: boolean, source?: GroupsSource, linked = false) {
  return useDirectory(enabled, source, false, linked).directory
}

export function useGroupsEntry(enabled: boolean) {
  return useDirectory(enabled, undefined, true)
}

type Entry = { open(): void; close(): void }

function useDirectory(requested: boolean, supplied: GroupsSource | undefined, optIn: boolean, linked = false) {
  const [entry, setEntry] = useState<Entry>()
  const [directory, setDirectory] = useState<Directory>()
  const enabled = requested || (optIn && !!directory)
  const source = enabled ? supplied ?? nativeGroups(linked) : undefined
  // Only the phone's own Groups are saved (groupsCache.ts), apart for each source.
  // The source changes with `linked`, so the effect below reads this when it starts and needs no other trigger.
  const accountOf = useRef<string>()
  accountOf.current = source && !supplied ? (linked ? 'groups:hosted' : 'groups:private') : undefined
  const previous = useRef<{ provider: GroupsSource; session: Session }>()
  useEffect(() => {
    setDirectory(undefined)
    setEntry(undefined)
    if (!source) return
    const provider = source
    const cacheAccount = accountOf.current
    let live = true
    let started = 0
    // The read that holds the view. A quiet one takes it only once it has a list.
    let generation = 0
    let readGeneration = 0
    /** A quiet reload failed, and nobody saw it. It runs again when Plus can be reached, or with any later reload. */
    let owed = false
    /** The last list, or a Group on it, got no answer: it is read again once the network is back. */
    let unanswered = false
    /** What is still to be read quietly: the list, or only the counts of some Groups. Set while one read is under way. */
    let quiet: { list: boolean; groups: Set<string> } | undefined
    /** The last list that was read whole. */
    let listed: Directory | undefined
    const channels = new Map<string, (event: Changed) => void>()
    const channelKey = (groupId: string, channelId: string) => JSON.stringify([groupId, channelId])
    function hear(groupId: string, channelId: string, heard: (event: Changed) => void) {
      const key = channelKey(groupId, channelId)
      channels.set(key, heard)
      return () => { if (channels.get(key) === heard) channels.delete(key) }
    }
    let behind: ReadonlyMap<string, string> = new Map()
    /** Groups of the account whose try to open them for their names failed, by the list that was in view then. Tried
     * again only with a newer list. Those opened or refused are in `namedFor`. */
    const unnamed = new Map<string, number>()
    /** Groups opened for their names, maybe by a screen before this one, that a list still showed unopened: read once more. */
    const rechecked = new Set<string>()
    let naming: Session | undefined
    /** By Group: the last list that had begun when access was refused. That one, and those before it, may still have it. */
    const refused = new Map<string, number>()
    /** By Group: channels its live watch said are gone, the revision that took them, and the last list that had begun
     * then. That list, and those before it, may still have them. */
    const removed = new Map<string, { ids: Set<string>; revision?: string; at: number }>()
    const permissionsPending = new Map<string, number>()
    let accessHeard: Counts = new Map()
    // A list and an audience at the same revision may both be older than a change this sign-in already saw.
    const revisions = new Map<string, bigint>()
    let sessionVersion = 0
    let signInCheck = 0
    let watchesBegun: Counts = new Map()
    /** Counts each time what is on screen is about to be replaced, before React does it. */
    let screen = 0
    let stop: (() => void) | undefined
    let session: Session | undefined
    /** The saved Groups of the session's sign-in. */
    let cache: GroupsCacheScope | undefined
    /** Groups a list page refused, already taken away for this sign-in check. */
    const refusedOnPage = new Set<string>()
    /** The scope of the sign-in being checked again: the same person's saved Groups until it says otherwise. */
    let checking: GroupsCacheScope | undefined
    /** The Groups and channels of the last whole list whose saved chats were checked. */
    let retained: string | undefined
    function forget() {
      cache = undefined
      checking = undefined
      if (cacheAccount) void forgetGroups(cacheAccount)
      picturesFor()
    }
    let opened = !optIn
    function offer() {
      const ownerVersion = sessionVersion
      const owner = session
      setEntry(owner?.creation ? {
        open() {
          if (!live || opened || session?.creation !== owner.creation) return
          opened = true
          refresh()
        },
        close() {
          if (!live || !opened || sessionVersion !== ownerVersion) return
          opened = false
          quiet = undefined
          ++screen
          if (session) generation = ++started
          else setEntry(undefined)
          setDirectory(undefined)
        },
      } : undefined)
    }

    function refresh() {
      if (opened) void reload()
    }

    // A Group synced from another device shows its name only once this phone opened it, as a tap on it does. Opened
    // here by itself, one at a time and only on screen, so the list never shows a name made of its ID for long.
    async function nameDiscovered() {
      const owner = session
      // One run for each sign-in: one left from the sign-in before ends at its next step.
      if (!owner || naming === owner) return
      naming = owner
      const named = namedFor(owner)
      try {
        while (live && opened && session === owner && document.visibilityState === 'visible') {
          const view = listed
          // Opened, but this list began before that: the next one has the name. Once each, so it cannot go on.
          const late = view?.current() ? view.groups.filter(g => g.discovered && named.done.get(g.groupId) && !rechecked.has(g.groupId)) : []
          for (const group of late) rechecked.add(group.groupId)
          if (late.length) silentRefresh()
          const group = view?.current() && view.groups.find(g => g.discovered && !named.done.has(g.groupId)
            && (unnamed.get(g.groupId) ?? -1) < view.version)
          if (!view || !group) return
          const { groupId } = group
          let asked = named.asking.get(groupId)
          if (!asked) {
            const answer = owner.request('groups.info', { groupId }).then(() => true, reason => {
              if (isRefusal(codeOf(reason))) return false
              throw reason
            })
            asked = answer
            named.asking.set(groupId, answer)
            // Kept for the sign-in also when the screen that asked is gone.
            void answer.then(opened => { named.done.set(groupId, opened) }, () => {})
              .finally(() => { if (named.asking.get(groupId) === answer) named.asking.delete(groupId) })
          }
          try {
            const opened = await asked
            if (!live || session !== owner) return
            if (opened) {
              rechecked.add(groupId)
              silentRefresh()
            }
          } catch {
            if (!live || session !== owner) return
            unnamed.set(groupId, view.version)
          }
        }
      } finally {
        if (naming === owner) naming = undefined
      }
    }

    // Access to a Group was refused. What was read of it is taken away at once: the list that says more may fail.
    function refuse(groupId: string) {
      refused.set(groupId, started)
      loseChannel(groupId)
      setDirectory(shown => shown && { ...shown, groups: withoutRefused(shown.groups, 0) })
      // Nothing of it is saved any more, nor shown at the next start: at once, also while the sign-in is checked again
      // and if Groups closes before that ends. With no scope open yet, the next one for this source forgets it first.
      evict(scope => unsave(scope, groupId))
    }

    /** Takes what lost access took away out of what is saved: at once, or from the next scope of this source. */
    function evict(forget: (scope: GroupsCacheScope) => void) {
      const scope = cache ?? checking
      if (scope) forget(scope)
      else if (cacheAccount) forgetWhenOpen(cacheAccount, forget)
    }

    // Channels taken away from a Group: their saved messages go, and the saved list no longer has them.
    function unsaveChannels(scope: GroupsCacheScope, groupId: string, gone: readonly string[]) {
      // Screens showing a saved copy of them let go too, also of a Group out of reach that lists no channels.
      for (const channelId of gone) forgetSavedChannel(scope, groupId, channelId)
      const saved = cachedGroups(scope.peek(GROUPS_LIST_KEY))
      if (saved) scope.write(GROUPS_LIST_KEY, savedList(saved.map(group => group.groupId !== groupId ? group
        : { ...group, channels: group.channels.filter(channel => channel.isGeneral || !gone.includes(channel.channelId)) }), Date.now()))
      else scope.remove(GROUPS_LIST_KEY)
    }

    function unsave(scope: GroupsCacheScope, groupId: string) {
      void scope.retain(key => !isOfGroup(groupId, key))
      const saved = cachedGroups(scope.peek(GROUPS_LIST_KEY))
      // Before a saved list is read back after a restart, it goes whole: it may hold the Group.
      if (saved) scope.write(GROUPS_LIST_KEY, savedList(saved.filter(group => group.groupId !== groupId), Date.now()))
      else scope.remove(GROUPS_LIST_KEY)
    }

    function withoutRefused(groups: GroupSummary[], version: number): GroupSummary[] {
      return groups.map(group => (refused.get(group.groupId) ?? -1) < version || group.discovered ? withoutRemoved(group, version)
        : { ...group, unreachable: 'access_denied', channels: [], revision: '0', myMemberId: '', role: 'member' as const })
    }

    function withoutRemoved(group: GroupSummary, version: number): GroupSummary {
      const gone = removed.get(group.groupId)
      if (!gone || gone.at < version || group.unreachable) return group
      const newer = gone.revision && /^\d+$/.test(group.revision) && BigInt(gone.revision) > BigInt(group.revision)
      return {
        ...group,
        // What is opened instead is read at the revision that took them away.
        revision: newer ? gone.revision! : group.revision,
        channels: group.channels.filter(channel => channel.isGeneral || !gone.ids.has(channel.channelId)),
      }
    }

    // One quiet read at a time. Whatever comes during it is one more after it, or a busy channel would start them
    // faster than they end.
    function silentRefresh(groupId?: string) {
      if (!opened || document.visibilityState !== 'visible') return
      const run = quiet ?? { list: false, groups: new Set<string>() }
      // A list that failed before is read first: nothing else may come to pay for it.
      if (groupId && !owed) run.groups.add(groupId)
      else run.list = true
      if (!quiet) void runQuiet(quiet = run)
    }

    async function runQuiet(run: NonNullable<typeof quiet>) {
      while (live && opened && quiet === run && document.visibilityState === 'visible' && (run.list || run.groups.size)) {
        // Also when a list failed while this waited.
        if (run.list || owed) {
          run.list = false
          run.groups.clear()
          await reload(true)
          continue
        }
        const [groupId] = run.groups
        run.groups.delete(groupId)
        // Anything but new counts is for the list to say.
        if (!await recount(groupId)) run.list = true
      }
      if (quiet === run) quiet = undefined
    }

    /** Read the unread counts of one Group. False when the whole list has to be read instead. */
    async function recount(groupId: string): Promise<boolean> {
      const owner = session
      const view = listed
      const before = view?.groups.find(group => group.groupId === groupId)
      if (!owner || !view?.current() || !before || before.unreachable || before.discovered || refused.has(groupId)) return false
      const scope = cache, since = scope?.mark(GROUPS_LIST_KEY), under = scope?.begin()
      try {
        const now = await owner.request('groups.info', { groupId })
        // A list in view that began meanwhile has it.
        if (!live || !view.current()) return true
        const unread = new Map(now.channels.map(({ channelId, unread, unreadReplies }) => [channelId, { unread, unreadReplies }]))
        if (now.groupId !== groupId || now.revision !== before.revision || now.myMemberId !== before.myMemberId || !readable(now)
          || unread.size !== before.channels.length || !before.channels.every(channel => unread.has(channel.channelId))) return false
        const recounted = (groups: GroupSummary[]) => groups.map(group => group.groupId === groupId
          ? { ...group, channels: group.channels.map(channel => ({ ...channel, ...unread.get(channel.channelId) })) }
          : group)
        setDirectory(shown => shown?.current === view.current ? { ...shown, groups: recounted(shown.groups) } : shown)
        // Saved too: without a connection the saved list shows, and what was read elsewhere would count as unread again.
        const saved = cachedGroups(scope?.peek(GROUPS_LIST_KEY))
        if (saved) scope!.write(GROUPS_LIST_KEY, savedList(recounted(saved), Date.now()), since, under)
        return true
      } catch (reason) {
        if (live && view.current() && isRefusal(codeOf(reason))) refuse(groupId)
        return false
      }
    }

    function onChanged(event?: Changed) {
      if (!live) return
      if (event?.groupId && ['revision', 'permissions', 'ended', 'resumed'].includes(event.reason ?? '')) {
        // A quiet reload leaves the conversation on screen. Invalidate its readers immediately, even if the
        // reload fails or the answer to an older list is already on the way.
        const previous = revisions.get(event.groupId) ?? 0n
        const revision = event.revision && /^\d+$/.test(event.revision) ? BigInt(event.revision) : 0n
        if (revision > previous) revisions.set(event.groupId, revision)
        permissionsPending.set(event.groupId, started)
        const pending = new Set(permissionsPending.keys())
        const asks = event.reason === 'permissions' && event.what === 'approvals'
        if (mayTakeAccess(event)) accessHeard = counted(accessHeard, event.groupId)
        setDirectory(shown => shown && { ...shown, permissionsPending: pending, ...(asks ? { approvalsHeard: (shown.approvalsHeard ?? 0) + 1 } : {}), accessHeard })
      }
      if (event?.reason === 'ended' && isRefusal(event.error ?? '')) refuse(event.groupId)
      const begins = event?.reason === 'coverage' || event?.reason === 'resumed'
      if (event && (begins || needsUpdate(event.error)) && behind.get(event.groupId) !== event.error) {
        const next = new Map(behind)
        if (event.error) next.set(event.groupId, event.error)
        else next.delete(event.groupId)
        behind = next
        setDirectory(shown => shown && { ...shown, behind })
      }
      // Its server answers: what waits to be sent there goes now.
      if (begins) { outbox.wake(); changes.wake() }
      // The channel on screen hears of its own messages also while the person is elsewhere: it is told once.
      if (event && isMessagesEvent(event)) channels.get(channelKey(event.groupId, event.channelId!))?.(event)
      if (event && begins) for (const { channelId } of event.channels ?? []) channels.get(channelKey(event.groupId, channelId))?.(event)
      // Nothing is read while the person is elsewhere, or a message counts as read that nobody saw. The return to the
      // app reads everything anew.
      // A channel this device may no longer read goes at once, from the screen, from any list still being read, and from
      // what is saved, also while the person is elsewhere; only reading waits for their return.
      if (event?.reason === 'revision' && event.channelsRemoved?.length) {
        const { groupId, channelsRemoved: gone } = event
        // Nothing typed in a channel taken away stays for when it comes back.
        for (const channelId of gone) loseChannel(groupId, channelId)
        const before = removed.get(groupId)
        const revision = event.revision && /^\d+$/.test(event.revision) ? event.revision : undefined
        removed.set(groupId, { ids: new Set([...before?.ids ?? [], ...gone]), revision: revision ?? before?.revision, at: started })
        setDirectory(shown => shown && { ...shown, groups: shown.groups.map(group => withoutRemoved(group, 0)) })
        evict(scope => unsaveChannels(scope, groupId, gone))
      }
      if (event?.reason && event.reason !== 'coverage' && document.visibilityState !== 'visible') return
      if (event && isMessagesEvent(event)) {
        if (event.reason === 'read') ++readGeneration
        // The channel on screen marks what came as read, which is told in turn (`read`). Not replies: they can stay closed.
        if (event.reason === 'read' || !channels.has(channelKey(event.groupId, event.channelId)) || (event.reason === 'messages' && event.messages.some(({ replies }) => replies?.unread))) silentRefresh(event.groupId)
        return
      }
      // Quiet, or it would close what the person has open. `ended` and `resumed` are the live watch of a Group that
      // stopped, and why the list says so, or went on.
      if (event?.reason === 'resumed') toldGroupAnswered(event.groupId)
      // It only starts again, as each time the app leaves: `resumed`, or why it could not, comes next and has all of it read.
      if (event?.reason === 'ended' && event.error === 'restarting') return
      if (event?.reason && ['discovery', 'ended', 'resumed'].includes(event.reason)) return silentRefresh()
      if (event?.reason === 'connected') {
        if (listed?.current()) leaveThrough(listed.session)
        return owed ? silentRefresh() : undefined
      }
      // What the Group's server, or the owner's devices, take changed: each is asked at each send or save, and nothing
      // shown goes. What the devices take is known only a moment after a watch began: an open form is held to it then.
      if (event?.reason === 'capabilities') return
      if (event?.reason === 'uncapped') return setDirectory(shown => shown && { ...shown })
      if (event?.reason === 'watched') {
        watchesBegun = counted(watchesBegun, event.groupId)
        setDirectory(shown => shown && { ...shown, watchesBegun })
        return sendWaiting()
      }
      if (event?.reason === 'coverage') {
        // Told when a watch begins, and when it covers other channels. What came in one before that is told of by
        // nobody: the counts are read.
        silentRefresh(event.groupId)
        return
      }
      // The live watch of a Group says what changed (a bot or person added, a setting saved elsewhere): it is read behind what is on screen, so the open channel and what is being written stay. A channel
      // this device may no longer read goes at once; losing the Group itself ends the watch (`ended`).
      if (event?.reason === 'revision' || event?.reason === 'permissions') {
        return silentRefresh()
      }
      // A change that says nothing of what it was may have taken access away: what was read goes at once.
      refresh()
    }

    async function reload(silent = false): Promise<Directory | undefined> {
      if (!live || !session) return
      const version = ++started
      if (!silent) generation = version
      const readVersion = readGeneration
      const current = () => live && version === generation
      const wanted = () => live && version >= generation
      const sourceSession = session
      // What was saved shows at once, while the list is read; nothing can be changed until it is.
      const saved = cache
      const since = saved?.mark(GROUPS_LIST_KEY)
      const under = saved?.begin()
      if (!silent) ++screen
      const sourceScreen = screen
      const canWrite = () => current() && session?.writable === true
      // Bind even a captured request function to this list generation. Only a
      // completed list gets a writable session, never a loading or failed view.
      function scopedSession(groups?: GroupSummary[]): Session {
        const ready = !!groups
        /**
         * What works in a Group, for the screens that ask at once for this list: one ask, shared while it is on its way.
         * Not one from before the Group's live watch came up, which may offer less.
         */
        const asking = new Map<string, Promise<Reply<'groups.features'>>>()
        function features(input: Input<'groups.features'>) {
          const key = JSON.stringify([input.groupId, sourceSession.listsPrivate?.(input.groupId)])
          let answer = asking.get(key)
          if (!answer) asking.set(key, answer = sourceSession.request('groups.features', input).finally(() => asking.delete(key)))
          return answer
        }
        /**
         * Who may ask or read is decided by the client. Here only what is known to be out of date is held back: nothing
         * is asked of a Group whose change is not read yet, and an answer to an older list never shows. A change that
         * was made is made, whatever came meanwhile: its answer is given, unless somebody else signed in.
         */
        const permission = <M extends Method>(method: M, input: Input<M>): Promise<Reply<M>> => {
          const stale = { code: 'stale_revision' }
          const { groupId, channelId } = input as { groupId?: string; channelId?: string }
          const group = groupId === undefined ? undefined : groups?.find(item => item.groupId === groupId)
          const valid = () => ready && current() && (groupId === undefined || (!!group && !group.unreachable && !group.discovered
            && !refused.has(groupId) && !permissionsPending.has(groupId)))
          const writes = 'opId' in input || 'clientMessageId' in input
          if (!valid()) return Promise.reject(stale)
          // As for a channel: to read them marks them as read, so not while nobody sees them.
          if (method === 'groups.private.open' && (screen !== sourceScreen || document.visibilityState !== 'visible')) return Promise.reject({ code: UNSEEN })
          if (writes && !sourceSession.manage) return Promise.reject({ code: 'offline' })
          if (channelId !== undefined && !group?.channels.some(c => c.channelId === channelId)) return Promise.reject({ code: 'access_denied' })
          const sent = method === 'groups.features' ? features(input as Input<'groups.features'>) as Promise<Reply<M>> : sourceSession.request(method, input)
          return sent.then(answer => {
            if (writes) {
              if (!live || session?.sessionId !== sourceSession.sessionId) throw { code: 'closed' }
              return answer
            }
            // The readers of a channel belong to one revision of the Group; a private conversation counts its own.
            const ofChannel = method === 'groups.audience' && !('conversationId' in input) && !('proposed' in input)
            if (!valid() || (ofChannel && String((answer as { version?: number }).version) !== group?.revision)) throw stale
            return answer
          })
        }
        const scoped: Session = {
          ...sourceSession,
          writable: ready && canWrite(),
          request(method, input) {
            if (isPermissionMethod(method)) return permission(method, input)
            // Join requests, leave, delete, devices and their status run through manageV1, not the edit flag.
            const managed = sourceSession.manage === true && MANAGED.has(method)
            // What a person does with messages changes nothing of the Group: it goes as what they write does.
            if ('opId' in input && !method.startsWith('groups.messages.') && (!ready || !current() || (!managed && !canWrite()))) return Promise.reject({ code: 'offline' })
            // To read messages marks them as read. Not while nobody sees them, nor in a view that is about to close.
            if ((method === 'groups.open' || method === 'groups.messages.read') && (screen !== sourceScreen || document.visibilityState !== 'visible')) return Promise.reject({ code: UNSEEN })
            return sourceSession.request(method, input)
          },
        }
        if (saved) bindGroupsScope(scoped.request, saved)
        return scoped
      }
      const directory = {
        session: scopedSession(), sessionVersion, signInCheck, version, readVersion, groups: [], current, accessHeard,
        canWrite: () => false,
        hear, watchesBegun,
        refresh: () => { if (current()) refresh() },
        revalidate: async () => current() && !!sourceSession.creation ? reload() : undefined,
      }
      if (!silent) {
        // Every refusal and channel removal known so far applies: what was saved may be older than any of them.
        const seed = () => withoutRefused(cachedGroups(saved?.peek(GROUPS_LIST_KEY)) ?? [], 0)
        setDirectory({ ...directory, groups: seed(), status: 'loading' })
        // After a restart the saved list is on disk, not yet in memory.
        if (saved && !saved.peek(GROUPS_LIST_KEY)) void saved.read(GROUPS_LIST_KEY).then(() => {
          if (!current() || cache !== saved) return
          const groups = seed()
          // Also once the list failed for want of a connection before the disk answered (a cold start offline).
          if (groups.length) setDirectory(shown => shown?.version === version && !shown.groups.length
            && (shown.status === 'loading' || (shown.status === 'failed' && keepsSaved(shown.problem))) ? { ...shown, groups } : shown)
        }, () => {})
      }
      try {
        // A Group refused on its page is refused at once (on screen, its draft, what was saved), so a later page that
        // fails cannot keep or bring it back. Once for each sign-in check: a list read again says the same.
        const groups = withoutRefused(await list(sourceSession, wanted, groupId => {
          if (!live || session !== sourceSession || refusedOnPage.has(groupId)) return
          refusedOnPage.add(groupId)
          refuse(groupId)
        }), version)
        if (!wanted()) return
        generation = version
        const silentNow = ({ unreachable }: GroupSummary) => !!unreachable && !isRefusal(unreachable)
        unanswered = groups.some(silentNow)
        for (const [groupId, at] of refused) if (at < version) refused.delete(groupId)
        // Readable again: a later refusal of it counts anew.
        for (const group of groups) if (!group.unreachable) refusedOnPage.delete(group.groupId)
        for (const [groupId, gone] of removed) if (gone.at < version) removed.delete(groupId)
        const present = new Set(groups.map(group => group.groupId))
        for (const [id, at] of permissionsPending) if (at < version) permissionsPending.delete(id)
        for (const id of revisions.keys()) if (!present.has(id) && !permissionsPending.has(id)) revisions.delete(id)
        for (const group of groups) {
          if (group.unreachable || group.discovered) continue
          const revision = BigInt(group.revision)
          if (revision < (revisions.get(group.groupId) ?? 0n)) permissionsPending.set(group.groupId, version)
          else revisions.set(group.groupId, revision)
        }
        if (saved && saved === cache && under !== undefined && !saved.outdated(under)) {
          // A Group that gives no answer for now stays saved as it was last read. Without a connection the app would come
          // back to no Groups at all, and close the channel that is open.
          const save = () => {
            const before = cachedGroups(saved.peek(GROUPS_LIST_KEY))
            const list = groups.map(group => (silentNow(group) && before?.find(({ groupId }) => groupId === group.groupId)) || group)
            saved.write(GROUPS_LIST_KEY, savedList(list, Date.now()), since, under)
          }
          // After a restart that copy may still be on disk.
          if (saved.peek(GROUPS_LIST_KEY) || !groups.some(silentNow)) save()
          else void saved.read(GROUPS_LIST_KEY).then(() => {
            save()
            // The tree has the channels of such a Group from there.
            if (live) setDirectory(shown => shown && { ...shown })
          })
          // A Group or channel gone from the whole list takes its saved messages along. Checked when the set differs
          // from the last whole list, Groups that could not be reached included.
          const set = channelSet(groups)
          if (set !== retained) {
            retained = set
            void saved.retain(keptEntries(groups, isRefusal))
          }
        }
        // `reread`: what is on screen stays while the list is read again behind it, or an edit would close the open channel.
        const ready: Directory = {
          ...directory, session: scopedSession(groups), canWrite, groups, behind, status: 'ready',
          permissionsPending: new Set(permissionsPending.keys()), accessHeard,
          reread: () => { if (current()) silentRefresh() },
          watchesBegun,
        }
        // An older one that works after it does not pay for the newest.
        if (version === started) owed = permissionsPending.size > 0
        listed = ready
        setDirectory(ready)
        leaveThrough(ready.session)
        sendWaiting(ready)
        picturesIn(groups)
        void nameDiscovered()
        return ready
      } catch (error) {
        // Refused as a whole: nothing saved for this sign-in shows again, unless saved from a later answer, and what is on
        // screen goes too, also after a quiet read: it may not stay usable.
        const refusedList = isRefusal(codeOf(error))
        if (saved && under !== undefined && refusedList) void saved.refused(under)
        if (refusedList && live && session === sourceSession && version >= generation) generation = version
        if (live && version === started) unanswered = keepsSaved(codeOf(error))
        if (current()) return void setDirectory(failed(directory, error))
        // No timer tries it again: the next event, connection or return to the app does.
        if (silent && live && version === started) owed = true
      }
    }

    // Trying again starts over: the session itself may be what is gone.
    function failed(directory: Omit<Directory, 'status'>, error: unknown): Directory {
      const problem = codeOf(error)
      console.warn(`[groups] list failed: ${problem}`)
      if (problem === 'signed_out' || problem === 'closed') forget()
      // The connection failed, not access: the Groups saved for this sign-in stay on screen, read-only, with what is open
      // in them, until the list can be read again. A refusal or sign-out shows none of them.
      const saved = keepsSaved(problem) && !directory.groups.length ? cachedGroups(cache?.peek(GROUPS_LIST_KEY)) : undefined
      return {
        ...directory, ...(saved?.length ? { groups: withoutRefused(saved, 0) } : {}),
        status: 'failed', problem, refresh: () => { if (live) identify(true) },
      }
    }

    function identify(foreground = false) {
      const version = generation = ++started
      ++screen
      const prior = previous.current
      session = undefined
      owed = false
      // One of the session before holds up nothing.
      quiet = undefined
      refused.clear()
      // The saved Groups stay on screen while the sign-in is checked again, also when a second check overtakes the
      // first; another sign-in clears them below.
      const kept = withoutRefused(cachedGroups((cache ?? checking)?.peek(GROUPS_LIST_KEY)) ?? [], 0)
      checking = cache ?? checking
      cache = undefined
      removed.clear()
      unnamed.clear()
      refusedOnPage.clear()
      if (foreground && opened) {
        setDirectory(old => old && { ...old, status: 'loading', groups: kept, behind, canWrite: () => false })
      } else {
        setDirectory(undefined)
        if (optIn) setEntry(undefined)
      }
      void provider.session().then(next => {
        if (!live || version !== generation) return
        // Another person, a new sign-in of the same one, or no one: nothing typed or unconfirmed before stays.
        const signedIn = !!next && next.profileId === prior?.session.profileId && next.sessionId === prior.session.sessionId
        if (next) writtenBy(JSON.stringify([next.profileId, next.sessionId]))
        else forgetUnconfirmedSends()
        signInCheck = version
        // Still the same sign-in (a return to the app, a reconnect): what is open stays open, and reads everything anew
        // with the list below. Anything else opens nothing of the sign-in before.
        // The live watch of the same sign-in goes on and says nothing again; another sign-in's next watch says it.
        if (!signedIn || prior.provider !== provider || !sessionVersion) {
          sessionVersion = version
          behind = new Map()
          permissionsPending.clear()
          revisions.clear()
        }
        const same = prior?.provider === provider && next && next.profileId === prior.session.profileId
          && next.sessionId === prior.session.sessionId && next.creation?.port.kind === prior.session.creation?.port.kind
        session = next?.creation ? {
          ...next, creation: { ...next.creation, pending: next.creation.pending ?? (same ? prior.session.creation?.pending : undefined) },
        } : next
        previous.current = session ? { provider, session } : undefined
        if (session && cacheAccount) {
          cache = openGroupsScope(cacheAccount, session.profileId)
          checking = undefined
          retained = undefined
          for (const forget of takeDeferred(cacheAccount)) forget(cache)
          restoreUnsent(cacheAccount, session.profileId)
        }
        else if (!session) forget()
        if (session) picturesFor(session, cacheAccount, cache)
        if (optIn) offer()
        if (!session) setDirectory(undefined)
        else refresh()
      }, error => {
        if (!live || version !== generation) return
        previous.current = undefined
        forgetUnconfirmedSends()
        // No session opens without a sign-in: there are no Groups to show, unless the person just asked for them.
        const signedOut = codeOf(error) === 'closed'
        if (signedOut) forget()
        if (!opened || (signedOut && !foreground)) {
          setEntry(undefined)
          return setDirectory(undefined)
        }
        const reason = signedOut ? { code: 'signed_out' } : error
        unanswered = keepsSaved(codeOf(reason))
        const request = () => Promise.reject(reason)
        setDirectory(failed({
          session: { profileId: '', sessionId: '', writable: false, request }, sessionVersion: version, version, groups: [],
          current: () => live && version === generation, canWrite: () => false,
          refresh: () => {}, revalidate: async () => undefined,
        }, reason))
      })
    }

    function reset() {
      if (!live) return
      previous.current = undefined
      opened = !optIn
      identify()
    }

    function availability({ sessionId, writable }: Availability) {
      if (!live) return
      // Availability may arrive while a foreground identity check is in flight.
      // Re-read that identity without treating a reconnect as a sign-out.
      // Private Groups that are open stay on screen meanwhile, with their way back.
      if (!session) return identify(optIn && opened)
      if (sessionId !== session.sessionId || session.writable === writable) return
      session = { ...session, writable: writable === true }
      // Advance the generation in this callback, before React can render or
      // an old handler can dispatch against the restored connection.
      if (session.writable) return refresh()
      setDirectory(previous => previous?.current()
        ? { ...previous, session: { ...previous.session, writable: false } }
        : previous)
    }

    // The phone's own prompt before a change is not leaving the app. Somebody who really left meanwhile came back: that
    // is checked once the change is over.
    let cameBack = false
    function foreground() {
      if (document.visibilityState !== 'visible') return
      if (isConfirming()) cameBack = true
      else identify(true)
    }
    const unconfirm = onConfirmed(() => {
      if (!live || !cameBack) return
      cameBack = false
      identify(true)
    })
    // The return to the app has everything read anew. What nobody answered is asked again with the network, too.
    const unlisten = onBack(deviceNetworkSignals, returned => {
      if (returned || !unanswered) return
      if (listed?.current()) silentRefresh()
      else identify(true)
    })
    let appHandle: { remove(): Promise<void> } | undefined
    void source.listen(onChanged, reset, availability).then(remove => {
      if (!live) return remove()
      stop = remove
      document.addEventListener('visibilitychange', foreground)
      void Promise.resolve()
        .then(() => CapacitorApp.addListener('appStateChange', ({ isActive }) => {
          if (live && isActive && !isConfirming()) identify(true)
        }))
        .then(handle => {
          if (!live) void handle.remove()
          else appHandle = handle
        }, () => {})
      identify()
    }, () => { /* Do not show settings without access invalidation. */ })
    return () => {
      live = false
      unconfirm()
      unlisten()
      if (optIn) previous.current = undefined
      stop?.()
      void appHandle?.remove()
      document.removeEventListener('visibilitychange', foreground)
    }
  }, [source, optIn])
  return { directory: enabled ? directory : undefined, entry: enabled ? entry : undefined }
}
