// Where a thread or bot link leads on this phone, from the lists its computers last sent. Nothing here asks a
// computer: a link to a thread or bot the lists don't hold says it can't open here instead of guessing.
import { shownStatus } from '../../connection/lists'
import type { ComputerLists, ListThread, ThreadStatus } from '../../connection/types'
import type { BotLaunchedThreadStatus, BotLook } from '../../connection/bots'
import type { MousseLink } from './mousseLinks'

/** One of the account's computers this phone can open, with the lists it last sent. */
export interface LinkSource {
  nodeId: string
  name: string
  offline: boolean
  lists?: ComputerLists
  /** The lists came from the computer just now, not from this phone's saved copy. */
  current?: boolean
  /** The computer id it proved in its hello, or said when it proves none (`ComputerPins.knownAs`), once it has. */
  computer?: string
}

export type LinkTone = 'neutral' | 'working' | 'waiting' | 'done' | 'failed'

export interface LinkNotice {
  title: string
  text: string
}

export interface LinkTarget {
  /** What the chip says: the link's words, else the thread's title or the bot's name. */
  label: string
  /** A short word after the label: Working, Offline, Can't open here… */
  status?: string
  tone: LinkTone
  /** Shown dimmed: the link doesn't open a screen here. */
  quiet?: boolean
  icon: 'thread' | 'bot' | 'lock' | 'computer'
  /** A bot this phone knows: the chip shows its face, in its colour, as the desktop's tag does. */
  look?: BotLook
  /** The screen it opens, else why it can't. */
  open: { route: { name: 'thread'; nodeId: string; threadId: string } | { name: 'bot'; nodeId: string; botId: string } } | { notice: LinkNotice }
}

/** A launched thread's status from its bot's list, as the chip's words. */
function launchedWords(status: BotLaunchedThreadStatus | undefined): { status?: string; tone: LinkTone } {
  switch (status) {
    case 'running': case 'subagents': case 'queued': return { status: 'Working', tone: 'working' }
    case 'needs_input': return { status: 'Waiting', tone: 'waiting' }
    case 'done': return { status: 'Done', tone: 'done' }
    case 'failed': return { status: 'Failed', tone: 'failed' }
    default: return { tone: 'neutral' }
  }
}

/** A thread's status while a secret request is still open on it. */
export const SECRET_WAIT = 'Waiting for your secret'

function statusWords(status: ThreadStatus | undefined): { status?: string; tone: LinkTone } {
  switch (status?.state) {
    case 'processing': return { status: 'Working', tone: 'working' }
    case 'awaiting_input': return { status: status.secret ? SECRET_WAIT : 'Waiting', tone: 'waiting' }
    case 'completed': return { status: 'Done', tone: 'done' }
    case 'failed': return { status: 'Failed', tone: 'failed' }
    case 'waiting': return { status: 'Working', tone: 'working' }
    case 'paused': return { status: 'Paused', tone: 'neutral' }
    default: return { tone: 'neutral' }
  }
}

/**
 * The computer a link's node id (`nod_…`, Mousse's own id for a computer) stands for, by the computer this phone knows
 * it as. Computers write links to their own threads with their node id (`mousse://thread/<node>:<id>`), which is not
 * the id the phone pairs with, so the phone learns it from the first such link whose thread or bot a computer lists.
 */
const nodeAliases = new Map<string, string>()

/**
 * The same for a computer id (`cmp_…`) of a computer whose id this phone doesn't know: one reached through the Mousse
 * account proves none, and only says it from a Mousse version that does.
 */
const computerAliases = new Map<string, string>()

/** The computer with no proven id that `computer` stands for: the one learned, else the only one that lists the target. */
function unprovenHolder(computer: string, sources: readonly LinkSource[], holds: (source: LinkSource) => boolean): LinkSource | undefined {
  // One that proved an id has another one than this.
  const unproven = sources.filter((entry) => !entry.computer)
  const learned = unproven.find((entry) => entry.nodeId === computerAliases.get(computer))
  if (learned) return learned
  const holders = unproven.filter(holds)
  if (holders.length !== 1) return undefined
  computerAliases.set(computer, holders[0]!.nodeId)
  return holders[0]
}

/**
 * The computers a link may be on: the one it names, else the one whose text holds it, else any. A link that names a
 * computer by an id this phone can't place is on the computer that lists its thread or bot (their ids are unique). When
 * none does it is on another computer (`elsewhere`), or this phone can't tell (`unsure`): one of its computers has not
 * proved its id and may be the one named.
 */
function candidates(link: MousseLink, from: string | undefined, sources: readonly LinkSource[], holds: (source: LinkSource) => boolean): LinkSource[] | 'elsewhere' | 'unsure' {
  const unplaced = link.computer && sources.some((entry) => !entry.computer) ? 'unsure' : 'elsewhere'
  if (link.computer) {
    // Two pairings proving one id (a copied profile) name neither: the link is not opened on a guess.
    const proven = sources.filter((entry) => entry.computer === link.computer)
    if (proven.length === 1) return proven
    if (proven.length) return 'elsewhere'
    const holder = unprovenHolder(link.computer, sources, holds)
    if (holder) return [holder]
    // An agent's thread is named by a node id too (`threadLink`), for a pairing that has not proved its id yet.
    if (!link.node) return unplaced
  }
  const node = link.node ?? from
  if (!node) return [...sources]
  const source = sources.find((entry) => entry.nodeId === (link.node ? (nodeAliases.get(link.node) ?? link.node) : node))
  if (source) return [source]
  if (!link.node) return [...sources]
  const holder = sources.find(holds)
  if (!holder) return unplaced
  nodeAliases.set(link.node, holder.nodeId)
  return [holder]
}

/** A thread in a computer's lists, one kept out of the sidebar included: it opens all the same. */
const listedThread = (lists: ComputerLists | undefined, id: string): ListThread | undefined =>
  lists?.threads.find((thread) => thread.id === id) ?? lists?.unlisted?.find((thread) => thread.id === id)

const holdsThread = (id: string) => (source: LinkSource): boolean =>
  !!source.lists && (!!listedThread(source.lists, id) || source.lists.bots.some((bot) => bot.threads?.some((thread) => thread.threadId === id)))

const holdsBot = (id: string) => (source: LinkSource): boolean => !!source.lists?.bots.some((bot) => bot.id === id)

const ELSEWHERE_THREAD: LinkNotice = {
  title: 'A thread on another computer',
  text: "It's on one of your computers this phone isn't paired with. Open it in Mousse on that computer, or pair this phone with it.",
}

const UNSURE_THREAD: LinkNotice = {
  title: "Can't open this thread here",
  text: "This phone can't find it. It may be archived, private or deleted, or on a computer this phone isn't connected to. Open it in Mousse on your computer.",
}

/**
 * Where a thread on a computer the caller names opens, when its lists can't say: a subagent's thread on another
 * computer, which the lists keep apart (`ComputerLists.unlisted`). It opens on that computer, and the thread screen
 * reads it by its id, only when this phone can tell which of its computers that is: the one that proved the computer id
 * it names (`computer`), else the one it knows by that node id (or has learned the id stands for, from a link), else the
 * one whose lists hold the thread. A name is not enough, as two computers may share one. Otherwise, or when that
 * computer is offline, a note says why it can't open here.
 */
export function threadOnComputer(computer: { node: string; name: string; computer?: string }, threadId: string, sources: readonly LinkSource[]): LinkTarget['open'] {
  const node = nodeAliases.get(computer.node) ?? computer.node
  // Two pairings proving one id (a copied profile) name neither, as for a link (`candidates`).
  const proven = computer.computer ? sources.filter((entry) => entry.computer === computer.computer) : []
  const known = proven.length === 1 ? proven[0] : sources.find((entry) => entry.nodeId === node)
  const holder = known ? undefined : sources.find(holdsThread(threadId))
  if (holder) nodeAliases.set(computer.node, holder.nodeId)
  const source = known ?? holder
  if (!source) return { notice: { title: "Can't open this thread here", text: `This phone can't tell which of your computers is ${computer.name}. Open the thread in Mousse on ${computer.name}.` } }
  if (source.offline) return { notice: { title: "Can't open this thread now", text: `${source.name} is offline. Its thread opens here once it's back, or open it in Mousse on that computer.` } }
  return { route: { name: 'thread', nodeId: source.nodeId, threadId } }
}

/** The title of the thread `link` names, when one of this phone's computers lists it. */
export function linkedThreadTitle(link: MousseLink, from: string | undefined, sources: readonly LinkSource[]): string | undefined {
  const where = candidates(link, from, sources, holdsThread(link.id))
  if (typeof where === 'string') return undefined
  for (const { lists } of where) {
    const title = listedThread(lists, link.id)?.title || lists?.bots.flatMap((bot) => bot.threads ?? []).find((thread) => thread.threadId === link.id)?.title
    if (title) return title
  }
  return undefined
}

export function linkTarget(link: MousseLink, label: string | undefined, from: string | undefined, sources: readonly LinkSource[]): LinkTarget {
  return link.kind === 'thread' ? threadTarget(link, label, from, sources) : botTarget(link, label, from, sources)
}

function threadTarget(link: MousseLink, label: string | undefined, from: string | undefined, sources: readonly LinkSource[]): LinkTarget {
  const fallback = label ?? (link.node ? 'A thread on another computer' : 'A thread')
  const where = candidates(link, from, sources, holdsThread(link.id))
  if (where === 'elsewhere') return { label: fallback, status: 'Other computer', tone: 'neutral', quiet: true, icon: 'computer', open: { notice: ELSEWHERE_THREAD } }
  if (where === 'unsure') return { label: label ?? 'A thread', status: "Can't open here", tone: 'neutral', quiet: true, icon: 'lock', open: { notice: UNSURE_THREAD } }
  for (const source of where) {
    const listed = listedThread(source.lists, link.id)
    // A thread a bot started may be missing from the sidebar's list; the bot's own list names it.
    const launched = listed ? undefined : source.lists?.bots.flatMap((bot) => bot.threads ?? []).find((thread) => thread.threadId === link.id)
    if (!listed && !launched) continue
    const route = { name: 'thread' as const, nodeId: source.nodeId, threadId: link.id }
    const title = label ?? (listed?.title || launched?.title || 'Thread')
    if (source.offline) return { label: title, status: 'Offline', tone: 'neutral', icon: 'thread', open: { route } }
    const status = shownStatus(listed, source.lists?.status[link.id])
    return { label: title, ...(status || !launched ? statusWords(status) : launchedWords(launched.status)), icon: 'thread', open: { route } }
  }
  // Lists not read yet from the one computer it can be on: open it and let the thread screen connect.
  const single = where.length === 1 ? where[0] : undefined
  if (single && !single.lists) return { label: fallback, tone: 'neutral', icon: 'thread', open: { route: { name: 'thread', nodeId: single.nodeId, threadId: link.id } } }
  if (!where.length) return { label: fallback, status: "Can't open here", tone: 'neutral', quiet: true, icon: 'lock', open: { notice: { title: "Can't open this thread here", text: 'No computer paired with this phone has it. Open it in Mousse on your computer.' } } }
  // Its saved lists leave out what the sidebar does not show, so they can't say that the thread is gone.
  if (single?.offline) return { label: fallback, status: 'Offline', tone: 'neutral', quiet: true, icon: 'thread', open: { notice: { title: "Can't open this thread now", text: `${single.name} is offline, so this phone can't look the thread up. Try again when it's back.` } } }
  const name = single?.name
  return {
    label: fallback,
    status: "Can't open here",
    tone: 'neutral',
    quiet: true,
    icon: 'lock',
    open: {
      notice: {
        title: "Can't open this thread here",
        text: `${name ?? 'None of your computers'} ${name ? "doesn't" : "don't"} share it with this phone. It may be archived, private, part of a bot's own work, or deleted. Open it in Mousse on your computer.`,
      },
    },
  }
}

function botTarget(link: MousseLink, label: string | undefined, from: string | undefined, sources: readonly LinkSource[]): LinkTarget {
  const fallback = label ?? 'A bot'
  const notShared: LinkNotice = {
    title: label ? `@${label}` : 'A bot',
    text: "This bot isn't shared with this phone. Open it in Mousse on your computer, or share it with this phone there.",
  }
  const where = candidates(link, from, sources, holdsBot(link.id))
  if (where === 'elsewhere') return { label: fallback, status: 'Other computer', tone: 'neutral', quiet: true, icon: 'computer', open: { notice: notShared } }
  if (where === 'unsure') return { label: fallback, status: "Can't open here", tone: 'neutral', quiet: true, icon: 'lock', open: { notice: notShared } }
  for (const source of where) {
    const bot = source.lists?.bots.find((entry) => entry.id === link.id)
    if (!bot) continue
    const name = label ?? bot.name
    if (source.offline) {
      return { label: name, status: 'Offline', tone: 'neutral', quiet: true, icon: 'bot', look: bot.look, open: { notice: { title: bot.name, text: `${source.name} is offline, so ${bot.name}'s chat can't open now.` } } }
    }
    const busy = bot.chat ? { status: 'Working', tone: 'working' as const } : { tone: 'neutral' as const }
    return { label: name, ...busy, icon: 'bot', look: bot.look, open: { route: { name: 'bot', nodeId: source.nodeId, botId: bot.id } } }
  }
  const single = where.length === 1 ? where[0] : undefined
  if (single && !single.lists && single.offline) {
    return { label: fallback, status: 'Offline', tone: 'neutral', quiet: true, icon: 'bot', open: { notice: { title: label ? `@${label}` : 'A bot', text: `${single.name} is offline, so this bot's chat can't open now.` } } }
  }
  if (single && !single.lists) return { label: fallback, tone: 'neutral', icon: 'bot', open: { route: { name: 'bot', nodeId: single.nodeId, botId: link.id } } }
  return { label: fallback, status: "Can't open here", tone: 'neutral', quiet: true, icon: 'lock', open: { notice: notShared } }
}

/**
 * Whether a link opened from outside the app can be decided now: it already leads somewhere, or every online
 * computer it may be on has sent its lists since the app started. A saved list that lacks the target is not final.
 */
export function launchReady(link: MousseLink, sources: readonly LinkSource[], computersKnown: boolean, pinsKnown = true): boolean {
  if (!computersKnown) return false
  // A reference is placed by the computer ids pairings proved: not before they are read.
  if (link.computer && !pinsKnown) return false
  if ('route' in linkTarget(link, undefined, undefined, sources).open) return true
  const relevant = link.node ? sources.filter((source) => source.nodeId === link.node) : sources
  return relevant.every((source) => source.offline || source.current)
}
