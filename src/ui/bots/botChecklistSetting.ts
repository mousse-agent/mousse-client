// Per-bot checklist pill visibility ("Show checklist" / "Hide checklist"). The pill above a bot chat's composer
// starts hidden: the checklist opens from the bot's menu, and "Show checklist" there keeps the pill up for that bot.
// The choice is remembered per bot on this phone.
import { useSyncExternalStore } from 'react'

/** The bots whose checklist pill the owner chose to show. An older key listed the hidden ones; hidden is now the default. */
const KEY = 'mousse.bots.checklistShown'
const listeners = new Set<() => void>()

function read(): Set<string> {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

let cached: Set<string> | undefined

function current(): Set<string> {
  if (!cached) cached = read()
  return cached
}

export function setBotChecklistHidden(botId: string, hidden: boolean): void {
  const next = new Set(current())
  if (hidden) next.delete(botId)
  else next.add(botId)
  cached = next
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]))
  } catch {
    // Ignore storage errors.
  }
  for (const listener of listeners) listener()
}

/** Whether the bot's checklist pill stays hidden: true until the owner chooses "Show checklist". */
export function useBotChecklistHidden(botId: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    () => !current().has(botId),
    () => true,
  )
}

/** Forgets the cached choice so the next read comes from storage (tests). */
export function resetBotChecklistSettingForTests(): void {
  cached = undefined
}
