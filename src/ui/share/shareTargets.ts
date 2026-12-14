import type { ComputerLists } from '../../connection/types'
import { botDraftKey, threadDraftKey } from '../lib/sharedItems'

/** A computer's lists as the picker reads them: saved ones before the link is up, then live ones. */
export interface ShareSource {
  nodeId: string
  name: string
  lists?: ComputerLists
  /**
   * Which of the lists are whole, so a thread or bot missing there is removed: both when live from the computer,
   * threads alone when polled (an older computer lists no bots). Saved lists are cut short, so neither.
   */
  complete?: { threads: boolean; bots: boolean }
}

export type ShareTargetRow =
  | { kind: 'thread'; key: string; title: string; computer: string; at: number; draftKey: string; route: { name: 'thread'; nodeId: string; threadId: string } }
  | { kind: 'bot'; key: string; title: string; computer: string; at: number; draftKey: string; route: { name: 'bot'; nodeId: string; botId: string }; bot: NonNullable<ComputerLists['bots']>[number] }

const RECENT_MAX = 60

/** Every thread and bot chat a share can go to on one computer, in list order. None while its lists are unknown. */
export function sourceTargets(source: ShareSource): ShareTargetRow[] {
  const lists = source.lists
  if (!lists) return []
  const rows: ShareTargetRow[] = []
  // A chat's backing thread opens as that chat, not here.
  const chatThreads = new Set(lists.chats.flatMap((chat) => (chat.threadId ? [chat.threadId] : [])))
  for (const thread of lists.threads) {
    if (!thread.started || thread.settled || thread.hidden || thread.automationManager || thread.sideChat || chatThreads.has(thread.id)) continue
    rows.push({ kind: 'thread', key: `t:${source.nodeId}:${thread.id}`, title: thread.title || 'New thread', computer: source.name, at: thread.updatedAt, draftKey: threadDraftKey(source.nodeId, thread.id), route: { name: 'thread', nodeId: source.nodeId, threadId: thread.id } })
  }
  for (const bot of lists.bots) {
    const at = Date.parse(bot.last?.at ?? bot.createdAt) || 0
    rows.push({ kind: 'bot', key: `b:${source.nodeId}:${bot.id}`, title: bot.name, computer: source.name, at, draftKey: botDraftKey(bot.id), route: { name: 'bot', nodeId: source.nodeId, botId: bot.id }, bot })
  }
  return rows
}

/** Recent threads and bot chats across the computers, newest first, filtered by title, bot name or computer name. */
export function shareTargets(sources: readonly ShareSource[], query = ''): ShareTargetRow[] {
  const rows = sources.flatMap(sourceTargets)
  const words = query.trim().toLowerCase()
  const shown = words ? rows.filter((row) => row.title.toLowerCase().includes(words) || row.computer.toLowerCase().includes(words)) : rows
  return shown.sort((a, b) => b.at - a.at).slice(0, RECENT_MAX)
}
