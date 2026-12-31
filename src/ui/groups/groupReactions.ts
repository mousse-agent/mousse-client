// The reactions of the channels on screen, by message. The server keeps them: they are read for the messages looked at,
// and again for a message when its Group says they changed, or for all of them when changes may have been missed. Kept in
// memory only, for as long as the messages may be read.
import { showToast } from '../toast/toastStore'
import { REACTION_IDS, type Changed, type Reactions, type Request } from './contract'
import { codeOf, isRefusal } from './problems'

export type MessageReactions = Reactions['reactions']
/** `wanted`: what this person picked, until the server has it. */
type Entry = Reactions & { wanted?: { emoji: string | null } }
/** `offered`: the server keeps reactions here. Until it said so none can be given. */
export type ReactionsShown = { offered: boolean; entries: ReadonlyMap<string, Entry> }

/** Channels whose reactions are kept, so one opened again shows them at once. */
const KEPT_CHANNELS = 20
/** Read once a message without them is this many rows from the screen. */
const NEAR = 12
/** What a client or server without reactions says. Anything else but a refusal passes. */
const NONE = new Set(['update_required', 'unsupported', 'unknown_operation', 'not_available', 'invalid_request'])

/** What a message shows: what the server said, with this person's own pick where the server does not have it yet. */
export function shownReactions({ reactions, wanted }: Entry, me: string): MessageReactions {
  if (!wanted) return reactions
  const { emoji: picked } = wanted
  const next = reactions.map(reaction => {
    const others = reaction.memberIds.filter(id => id !== me)
    if (reaction.emoji !== picked) return { ...reaction, memberIds: others }
    return reaction.memberIds.includes(me) ? reaction : { ...reaction, memberIds: [...others, me] }
  })
  if (picked !== null && !reactions.some(reaction => reaction.emoji === picked)) next.push({ emoji: picked, memberIds: [me] })
  return next.filter(reaction => reaction.memberIds.length)
}

function channelReactions(groupId: string, channelId: string) {
  const listeners = new Set<() => void>()
  let entries = new Map<string, Entry>()
  let shown: ReactionsShown = { offered: false, entries: new Map() }
  let request: Request | undefined
  /** The messages of the chat, oldest first, and which of them are in view. */
  let ids: readonly string[] = [], view = { first: 0, last: -1 }
  /** Their reactions are known, or on their way. */
  let read = new Set<string>()
  /** Those on their way now, one read at a time. */
  let reading: ReadonlySet<string> | undefined
  /** Messages with a pick on its way: a newer one waits for it, so they arrive in order. */
  let sending = new Set<string>()
  let offered = false
  /** Its server keeps none, or refused: nothing more is asked until the channel is opened again. */
  let refused = false
  /** The last read failed for now: the next answer or word of the channel asks again, never a timer or a scroll. */
  let failed = false
  /** Another one once access was lost: what was asked for before it is dropped. */
  let turn = {}

  function publish() {
    shown = { offered: offered && !refused, entries: new Map(entries) }
    for (const listener of [...listeners]) listener()
  }
  /** An answer older than what is known changes nothing. */
  function take({ messageId, version, reactions }: Reactions) {
    const before = entries.get(messageId)
    if (before && BigInt(version) < BigInt(before.version)) return
    entries.set(messageId, { messageId, version, reactions, ...(before?.wanted ? { wanted: before.wanted } : {}) })
  }
  const waiting = (from: number, to: number) => ids.slice(Math.max(0, from), to).filter(id => !read.has(id))
  const resting = () => !request || !!reading || refused || failed
  async function readNear(): Promise<void> {
    if (resting() || document.visibilityState !== 'visible') return
    const below = view.last + 1 + NEAR
    if (!waiting(view.first - NEAR, below).length) return
    // The latest messages first, as they are what is looked at.
    const messageIds = waiting(0, below).slice(-REACTION_IDS), mine = turn
    // One that changes while it is being read is read again.
    for (const id of messageIds) read.add(id)
    reading = new Set(messageIds)
    try {
      const { messages } = await request!('groups.reactions', { groupId, channelId, messageIds })
      if (mine !== turn) return
      const named = new Set(messages.map(message => message.messageId))
      for (const id of messageIds) if (!named.has(id)) entries.delete(id)
      messages.forEach(take)
      offered = true
    } catch (reason) {
      if (mine !== turn) return
      const code = codeOf(reason)
      for (const id of messageIds) read.delete(id)
      // The channel's own read and its watch say what became of the access.
      if (NONE.has(code) || isRefusal(code)) {
        refused = true
        entries.clear()
      } else failed = true
    }
    reading = undefined
    publish()
    return readNear()
  }
  /**
   * Nobody told what happened to these meanwhile. A server restored from a backup counts from a lower version again, so
   * what it says next is taken whatever its version. What is known stays on screen until then.
   */
  function doubt() {
    read = new Set(reading)
    failed = false
    for (const [id, entry] of entries) entries.set(id, { ...entry, version: '0' })
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    shown: () => shown,
    watched: () => listeners.size > 0,
    /** A chat of the channel opens: what is kept shows at once, and is read anew once the chat has its messages. */
    open() {
      request = undefined
      refused = false
      doubt()
    },
    /** Whether messages have reactions still to be read. */
    waits: () => !resting() && waiting(0, ids.length).length > 0,
    /** The chat shows these messages, as its server gave them, and has these in view. `answered`: it gave them just now. */
    look(by: Request, messageIds: readonly string[], inView: { first: number; last: number }, answered = false) {
      request = by
      view = inView
      if (answered) failed = false
      if (ids !== messageIds) {
        ids = messageIds
        const left = new Set(ids)
        for (const id of [...read]) if (!left.has(id)) read.delete(id)
        for (const id of [...entries.keys()]) if (!left.has(id) && !sending.has(id)) entries.delete(id)
      }
      void readNear()
    },
    /** Its Group says that reactions changed: to one message, or maybe to any while it could not say so. */
    changed({ messageId, version }: Changed) {
      if (messageId === undefined) doubt()
      else {
        // This phone's own pick, mostly: its answer had it already.
        const known = entries.get(messageId)
        if (known && version !== undefined && /^\d+$/.test(version) && BigInt(version) <= BigInt(known.version)) return
        read.delete(messageId)
        failed = false
      }
      void readNear()
    },
    /** Sets this person's reaction: shown at once. When it fails, what the server has shows again, and it is said. */
    async react(by: Request, messageId: string, emoji: string | null) {
      const mine = turn
      const want = (wanted?: Entry['wanted']) => {
        const { wanted: _, ...entry } = entries.get(messageId) ?? { messageId, version: '0', reactions: [] }
        entries.set(messageId, wanted ? { ...entry, wanted } : entry)
        publish()
      }
      want({ emoji })
      if (sending.has(messageId)) return
      sending.add(messageId)
      try {
        for (;;) {
          const asked = entries.get(messageId)?.wanted
          if (!asked) return
          const answer = await by('groups.react', { groupId, channelId, messageId, emoji: asked.emoji })
          if (mine !== turn) return
          take(answer)
          // Another pick came meanwhile: that one goes out now.
          if (entries.get(messageId)?.wanted === asked) return want()
        }
      } catch {
        if (mine !== turn) return
        // Without an answer it may have arrived all the same: only the server says. It is never sent again by itself.
        want()
        read.delete(messageId)
        failed = false
        void readNear()
        showToast({ key: 'groups.react', tone: 'error', message: 'Your reaction could not be changed. Try again in a moment.' })
      } finally {
        if (mine === turn) sending.delete(messageId)
      }
    },
    /** Access was lost, or somebody else may be here: nothing of it stays, nor comes with a late answer. */
    clear() {
      turn = {}
      entries = new Map()
      read = new Set()
      sending = new Set()
      request = reading = undefined
      offered = refused = failed = false
      publish()
    },
  }
}
export type ChannelReactions = ReturnType<typeof channelReactions>

const kept = new Map<string, ChannelReactions>()

export function reactionsOf(groupId: string, channelId: string): ChannelReactions {
  const slot = `${groupId}/${channelId}`, channel = kept.get(slot) ?? channelReactions(groupId, channelId)
  kept.delete(slot)
  kept.set(slot, channel)
  for (const [old, { watched }] of [...kept].slice(0, -KEPT_CHANNELS)) if (!watched()) kept.delete(old)
  return channel
}

/** Access to these channels (`groupId/channelId`) was lost, or the person signed out: nobody sees their reactions now. */
export function dropReactions(gone: (slot: string) => boolean = () => true) {
  for (const [slot, channel] of kept) if (gone(slot)) channel.clear()
}
