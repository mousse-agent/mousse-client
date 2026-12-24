import type { ChatAgentOrigin } from '../../connection/mousseNotices'
import type { ChatImage, ChatItem, QueuedMessage, SteerWait, TurnPhase } from '../../connection/types'
import { shownContent } from '../../connection/timelineItems'

/**
 * A steer sent from this phone that the thread does not show yet (the desktop's `steersOnTheWay.ts`). It is drawn at
 * the end of the running reply from the moment it is sent, so the message never leaves the screen between the composer
 * (or the queue) and the copy the computer writes into the turn, and never shows in the queue on the way.
 */
export interface SteerOnTheWay {
  key: string
  /** The words as the thread shows the computer's copy (trimmed, without the markers a message may carry). */
  text: string
  /** Its pictures and other files, as the thread shows them. A picture without its bytes is read by `itemId`. */
  images?: ChatImage[]
  files?: ChatItem['files']
  /** The queued message it is, when known: the computer's copy names it (`steerItemId`). */
  itemId?: string
  /** Another thread's agent (or a bot) sent it, not the person. */
  agent?: ChatAgentOrigin
  /** When it was sent, ms. */
  at: number
  /**
   * Where the thread stood when it was sent: its newest row (and that row's time, should the row go), and the person's
   * messages with these words then. Its copy comes after that row and is none of them; an older page loaded since is
   * neither.
   */
  after?: string
  since: number
  known: readonly string[]
  /** The messages waiting in the queue when it was sent: a steer typed in the composer never stands for one of them. */
  queuedBefore?: readonly string[]
  /** Those of them that were on their way into the reply by then: they come before it. */
  ahead?: readonly string[]
  /** How many reads of the queue had started when the computer took it; not set while its send is on its way. */
  taken?: number
  /** The queue read since has it no more: the reply read it, and its copy is on its way here. */
  left?: boolean
}

/** A row drawn for a steer on its way. `pending:` rows are not selectable (Timeline.tsx `selectableItem`). */
export const STEER_ROW_PREFIX = 'pending:steer:'

/** The key of a steer that is the queued message `itemId`. */
export const steerKeyOf = (itemId: string): string => `item:${itemId}`

const ITEM_ROW = `${STEER_ROW_PREFIX}${steerKeyOf('')}`

/**
 * What a row stays the same row by. The computer writes a steer's copy under the queued message's own id, so the copy
 * takes the drawn row's place without drawing it, or its pictures, anew.
 */
export const steerRowKey = (id: string): string => (id.startsWith(ITEM_ROW) ? id.slice(ITEM_ROW.length) : id)

/**
 * How long a steer that left the queue stays drawn when its copy does not arrive (the desktop's `SENT_NOW_HIDE_MS`): a
 * reply run by another process, or a copy lost.
 */
export const STEER_SETTLE_MS = 15_000

/** Phases in which the running turn takes a steer now: not while it is still set up, nor once its provider finished. */
const TAKES_STEER: ReadonlySet<TurnPhase> = new Set(['thinking', 'streaming', 'tool_running', 'awaiting_input'])

/**
 * Whether a steer sent now joins the turn the thread shows last, so it can be drawn there (the desktop's
 * `turnTakesSteer`). An older computer that reports no phase is taken at its word that a turn runs.
 */
export function replyTakesSteer(active: boolean, phase: TurnPhase | undefined): boolean {
  return active && (phase === undefined || TAKES_STEER.has(phase))
}

/** A message of the person's the computer wrote (not one drawn here). */
const isCopy = (item: ChatItem): boolean => item.role === 'user' && !item.id.startsWith(STEER_ROW_PREFIX)

/** A message as the thread shows its copy: its words (trimmed, without the markers it may carry), pictures and files. */
function shownMessage(content: string, images?: ChatImage[]): Pick<SteerOnTheWay, 'text' | 'images' | 'files'> {
  const { text, files } = shownContent(content, images)
  return { text: text.trim(), ...(images?.length ? { images } : {}), ...(files.length ? { files } : {}) }
}

/** Whether a copy says the same as a message, when no id tells: the same words, with as many pictures. */
const saysTheSame = (item: ChatItem, message: Pick<SteerOnTheWay, 'text' | 'images'>): boolean =>
  item.text.trim() === message.text && (item.images?.length ?? 0) === (message.images?.length ?? 0)

/** The queued message a copy says it is of: the one a turn started from, or (an older computer) a steer taken. */
const copiedItem = (item: ChatItem): string | undefined => item.queueItemId ?? item.steerItemId

/** Whether a copy says it is of the queued message `id`: it has that message's id, or names it. */
const isCopyOf = (item: ChatItem, id: string): boolean => item.id === id || copiedItem(item) === id

/**
 * Whether a message the computer lists in the queue is on its way into the running reply: a steer waiting for the reply
 * to take it (`steering`), or one the reply has and has not read yet (`claimed`). A claimed message that is no steer
 * starts a turn of its own.
 */
export function movesIntoReply(item: QueuedMessage): boolean {
  return item.state === 'steering' || (item.intent === 'steer' && item.state === 'claimed')
}

/**
 * The listed messages on their way into the reply whose copy the thread does not have yet. The computer writes the copy
 * under the message's own id once the reply reads it. An older one writes it as it takes the message, under another id,
 * and may not say which message it is of: a steered message with the same words, written since, is then taken for it.
 */
function unreadSteers(listed: readonly QueuedMessage[], rows: readonly ChatItem[]): QueuedMessage[] {
  const moving = listed.filter(movesIntoReply)
  if (!moving.length) return moving
  const copies = rows.filter(isCopy)
  const taken = new Set(copies.filter((copy) => copiedItem(copy) || moving.some((item) => item.id === copy.id)).map((copy) => copy.id))
  return moving.filter((item) => {
    if (copies.some((copy) => isCopyOf(copy, item.id))) return false
    if (item.state !== 'steering') return true
    const message = listedMessage(item)
    const copy = copies.find((entry) => entry.steered && !taken.has(entry.id) && entry.createdAt >= item.enqueuedAt && saysTheSame(entry, message))
    if (copy) taken.add(copy.id)
    return !copy
  })
}

/** What shows of a listed message: an agent's without the header Mousse wrote around its words. */
const listedMessage = (item: QueuedMessage) => shownMessage(item.agentWords ?? item.content, item.images)

/** Whether there is anything to draw of a message. */
export const hasContent = ({ text, images, files }: Pick<SteerOnTheWay, 'text' | 'images' | 'files'>): boolean => !!(text || images?.length || files?.length)

/** A steer the computer lists as unread (`unreadSteers`), to draw in the reply. Undefined when there is nothing to draw. */
function listedSteer(item: QueuedMessage, rows: readonly ChatItem[]): SteerOnTheWay | undefined {
  const message = listedMessage(item)
  // None of the thread's messages is its copy.
  return hasContent(message) ? { key: steerKeyOf(item.id), ...message, itemId: item.id, ...(item.agent ? { agent: item.agent } : {}), at: item.enqueuedAt, since: item.enqueuedAt, known: rows.filter(isCopy).map((row) => row.id) } : undefined
}

/**
 * `itemId`: the queued message it is (Send now), with its pictures and the agent that sent it. `queued`: the queue as it
 * is when it is sent.
 */
export function steerOnTheWay(key: string, content: string, items: readonly ChatItem[], extra: { itemId?: string; images?: ChatImage[]; agent?: ChatAgentOrigin; queued?: readonly QueuedMessage[] } = {}): SteerOnTheWay {
  const message = shownMessage(content, extra.images)
  const rows = items.filter((item) => !item.id.startsWith(STEER_ROW_PREFIX))
  const last = rows.at(-1)
  return {
    key,
    ...message,
    ...(extra.itemId ? { itemId: extra.itemId } : {}),
    ...(extra.agent ? { agent: extra.agent } : {}),
    at: Date.now(),
    ...(last ? { after: last.id } : {}),
    since: rows.reduce((latest, item) => Math.max(latest, item.createdAt), 0),
    // Copies already in the thread when it was sent are never its own: by its words, or (sent now again after an earlier
    // try came back to the queue) by its queue item.
    known: rows.filter((item) => isCopy(item) && (saysTheSame(item, message) || (!!extra.itemId && isCopyOf(item, extra.itemId)))).map((item) => item.id),
    ...(extra.queued ? { queuedBefore: extra.queued.map((item) => item.id), ahead: extra.queued.filter(movesIntoReply).map((item) => item.id) } : {}),
  }
}

/**
 * The steers whose copy is in the thread, by key. A copy that names its queue item settles that steer only. Otherwise a
 * new message with a steer's words settles it, each message one steer, in the order they were sent; a message naming
 * the queue item of another steer drawn here is that one's.
 */
export function landedSteers(steers: readonly SteerOnTheWay[], items: readonly ChatItem[]): Set<string> {
  return new Set(landedSteerCopies(steers, items).keys())
}

/** `landedSteers`, with the id of the copy that settled each steer. */
export function landedSteerCopies(steers: readonly SteerOnTheWay[], items: readonly ChatItem[]): Map<string, string> {
  const landed = new Map<string, string>()
  if (!steers.length) return landed
  const taken = new Set<string>()
  const named = new Set(steers.flatMap((steer) => (steer.itemId ? [steer.itemId] : [])))
  const copies = items.flatMap((item, index) => (isCopy(item) ? [{ item, index }] : []))
  const settle = (steer: SteerOnTheWay, found: { item: ChatItem } | undefined) => {
    if (!found) return
    landed.set(steer.key, found.item.id)
    taken.add(found.item.id)
  }
  for (const steer of steers) if (steer.itemId) settle(steer, copies.find(({ item }) => isCopyOf(item, steer.itemId!) && !steer.known.includes(item.id) && !taken.has(item.id)))
  for (const steer of steers) {
    if (landed.has(steer.key)) continue
    const start = steer.after ? items.findIndex((item) => item.id === steer.after) : -1
    settle(steer, copies.find(({ item, index }) =>
      !taken.has(item.id) &&
      saysTheSame(item, steer) &&
      !steer.known.includes(item.id) &&
      (start >= 0 ? index > start : item.createdAt >= steer.since) &&
      (!copiedItem(item) || copiedItem(item) === steer.itemId || (!steer.itemId && !named.has(copiedItem(item)!)))))
  }
  return landed
}

/** What a steer waits for, in the desktop's words (`steerWaitWords`), with what a single call runs. */
export function steerWaitWords({ kind, tools }: SteerWait): string {
  switch (kind) {
    case 'approval':
      return 'Waiting for your answer'
    case 'compaction':
      return 'Waiting for compaction'
    case 'turn_end':
      return 'Waiting for turn to end'
    case 'tool':
      if (tools.length > 1) return `Waiting for ${tools.length} tools`
      return `Waiting for ${tools[0]?.name || 'a tool'}${tools[0]?.detail ? `: ${tools[0].detail}` : ''}`
  }
}

/** What the computer says of the running turn's steers (`ThreadDisplayState`). */
export interface TurnSteers {
  steerWait?: SteerWait
  steersTaken?: readonly string[]
}

/**
 * The thread with the steers on their way drawn last, as the steered messages they will be: they join the running
 * reply, after everything in it, as the computer writes them. One the agent has already is that message now, not
 * `steering`, and comes before those that still wait, which say what for. The same array when there is nothing to draw.
 */
export function withSteersOnTheWay(items: ChatItem[], steers: readonly SteerOnTheWay[], { steerWait, steersTaken }: TurnSteers = {}): ChatItem[] {
  const landed = landedSteers(steers, items)
  const drawn = steers.filter((steer) => !landed.has(steer.key))
  if (!drawn.length) return items
  const hasIt = (steer: SteerOnTheWay): boolean => !!steer.itemId && !!steersTaken?.includes(steer.itemId)
  const shown = [...drawn.filter(hasIt), ...drawn.filter((steer) => !hasIt(steer))]
  const waitOf = (steer: SteerOnTheWay) => (steerWait && steer.itemId && steerWait.messageIds.includes(steer.itemId) ? { steerWait } : {})
  let last = items.reduce((latest, item) => Math.max(latest, item.createdAt), 0)
  return [
    ...items,
    ...shown.map((steer): ChatItem => {
      last = Math.max(last + 1, steer.at)
      return { id: `${STEER_ROW_PREFIX}${steer.key}`, role: 'user', kind: 'message', text: steer.text, ...(steer.images ? { images: steer.images } : {}), ...(steer.files ? { files: steer.files } : {}), ...(steer.itemId ? { queueItemId: steer.itemId } : {}), createdAt: last, status: 'done', steered: true, ...(hasIt(steer) ? {} : { steering: true, ...waitOf(steer) }), ...(steer.agent ? { agent: steer.agent } : {}) }
    }),
  ]
}

/**
 * The listed message each steer sent from here is, by the steer's key: the one it names, else the newest with its words
 * that was not listed yet when it was sent, the last one sent first. So of two with the same words each has its own.
 */
function listedItems(sent: readonly SteerOnTheWay[], listed: readonly QueuedMessage[]): Map<string, QueuedMessage> {
  const found = new Map<string, QueuedMessage>()
  const taken = new Set(sent.flatMap((steer) => steer.itemId ?? []))
  for (const steer of [...sent].reverse()) {
    const item = steer.itemId
      ? listed.find((entry) => entry.id === steer.itemId)
      : listed.filter((entry) => !taken.has(entry.id) && !steer.queuedBefore?.includes(entry.id) && listedMessage(entry).text === steer.text).at(-1)
    if (!item) continue
    found.set(steer.key, item)
    taken.add(item.id)
  }
  return found
}

/**
 * The steers sent from here after a read of the queue, the `read`th started. One the computer took before that read is
 * where the read says: on its way into the reply, gone from the queue with its copy to come (`left`), or waiting in the
 * queue (put back, or its delivery uncertain), and then it is drawn no more. One still being sent stays as it is.
 */
export function steersAfterRead(sent: SteerOnTheWay[], listed: readonly QueuedMessage[], read: number): SteerOnTheWay[] {
  if (!sent.some((steer) => steer.taken !== undefined && steer.taken < read)) return sent
  const found = listedItems(sent, listed)
  let changed = false
  const next = sent.flatMap((steer) => {
    if (steer.taken === undefined || steer.taken >= read) return [steer]
    const item = found.get(steer.key)
    if (item && !movesIntoReply(item)) { changed = true; return [] }
    const itemId = item?.id ?? steer.itemId
    if (steer.itemId === itemId && !!steer.left === !item) return [steer]
    changed = true
    return [{ ...steer, ...(itemId ? { itemId } : {}), left: !item }]
  })
  return changed ? next : sent
}

/**
 * Where each message shows, once: in the thread when it is there already, at the end of the running reply while it is on
 * its way into it, else in the queue. `sent`: the steers sent from here, drawn whatever an older list says of them.
 * `hidden`: the messages an action here is taking out of the queue. The reply's are in the order they were sent, which
 * the list alone does not say: a message sent now keeps the place it had in the queue.
 */
export function placeMessages({ listed, sent, hidden, rows, takesSteer }: {
  listed: readonly QueuedMessage[]
  sent: readonly SteerOnTheWay[]
  hidden: ReadonlyMap<string, unknown>
  rows: readonly ChatItem[]
  /** The running reply takes a steer now (`replyTakesSteer`). */
  takesSteer: boolean
}): { queue: QueuedMessage[]; reply: SteerOnTheWay[] } {
  const found = listedItems(sent, listed)
  const drawn = new Set([...found.values()].map((item) => item.id))
  const unread = new Set(unreadSteers(listed, rows))
  // The thread has the message itself. A steer's early copy (`steerItemId`) says less: the reply may never read it.
  const inThread = new Set(listed.length ? rows.flatMap((row) => (isCopy(row) ? [row.id, row.queueItemId ?? row.id] : [])) : [])
  const queue: QueuedMessage[] = []
  // Those on their way that were not sent from here (or no longer known to be), as listed.
  const others: Array<{ item: QueuedMessage; steer: SteerOnTheWay }> = []
  for (const item of listed) {
    if (drawn.has(item.id) || hidden.has(item.id) || inThread.has(item.id) || (movesIntoReply(item) && !unread.has(item))) continue
    const steer = takesSteer && movesIntoReply(item) ? listedSteer(item, rows) : undefined
    if (steer) others.push({ item, steer })
    else queue.push(item)
  }
  const before = (other: QueuedMessage, steer: SteerOnTheWay): boolean => {
    if (steer.queuedBefore?.includes(other.id)) return !!steer.ahead?.includes(other.id)
    const item = found.get(steer.key)
    return item ? listed.indexOf(other) < listed.indexOf(item) : !steer.left
  }
  const reply: SteerOnTheWay[] = []
  for (const steer of sent) {
    const last = others.reduce((at, { item }, index) => (before(item, steer) ? index : at), -1)
    reply.push(...others.splice(0, last + 1).map((other) => other.steer), found.has(steer.key) ? { ...steer, itemId: found.get(steer.key)!.id } : steer)
  }
  return { queue, reply: [...reply, ...others.map((other) => other.steer)] }
}
