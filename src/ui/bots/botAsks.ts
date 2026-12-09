// Words and places of a bot's folder, server and held-chain cards, as the desktop says them
// (mousse/src/shared/bots/personal/fileAccess.ts, localServers.ts, renderer/components/bots/BotChainHoldNotice.tsx).
import type { BotAskCard, BotChainHold, BotFileAccessLevel, BotFileAskScope } from '../../connection/bots'

export type FolderPlatform = 'win32' | 'posix'

/** Where folders sit on the bot's computer, from a folder's path: a drive letter is Windows. */
export const platformOf = (folder: string): FolderPlatform => (/^[A-Za-z]:/.test(folder) ? 'win32' : 'posix')

/** The drive or root `path` is on: `F:\` on Windows, `/Volumes/<name>`, `/media/<user>/<name>` or `/mnt/<x>` where they are, else `/`. */
export function driveOf(path: string, platform: FolderPlatform): string {
  if (platform === 'win32') {
    const letter = /^([A-Za-z]):/.exec(path)?.[1]
    return letter ? `${letter.toUpperCase()}:\\` : path
  }
  const parts = path.split('/').filter(Boolean)
  if (parts[0] === 'Volumes' && parts[1]) return `/Volumes/${parts[1]}`
  if (parts[0] === 'media' && parts[1] && parts[2]) return `/media/${parts[1]}/${parts[2]}`
  if (parts[0] === 'mnt' && parts[1]) return `/mnt/${parts[1]}`
  return '/'
}

/** `path` as the card shows it: a bare drive letter gets its `\`. */
export function displayFolder(path: string, platform: FolderPlatform): string {
  return platform === 'win32' && /^[A-Za-z]:$/.test(path) ? `${path.toUpperCase()}\\` : path
}

/** The place an Allow of `scope` covers for a folder ask of `folder`. */
export function askScopePath(folder: string, scope: BotFileAskScope, platform: FolderPlatform): string {
  if (scope === 'drive') return driveOf(folder, platform)
  if (scope === 'wholeComputer') return platform === 'win32' ? 'this computer' : '/'
  return displayFolder(folder, platform)
}

/** How far a folder ask may be allowed: the folder, its drive when that is more and not `/`, and the whole computer. */
export function fileAskScopes(folder: string): Array<{ value: BotFileAskScope; label: string }> {
  const platform = platformOf(folder)
  const shown = askScopePath(folder, 'folder', platform)
  const drive = driveOf(folder, platform)
  return [
    { value: 'folder', label: shown },
    ...(drive !== shown && drive !== '/' ? [{ value: 'drive' as const, label: `All of ${drive}` }] : []),
    { value: 'wholeComputer', label: 'Whole computer' },
  ]
}

/** "Read F:\ on Desktop?" or "Read and change F:\ on Desktop?": a folder ask's line. */
export function fileAskTitle(ask: Pick<BotAskCard, 'title' | 'files'>, computer?: string): string {
  if (!ask.files) {
    const title = ask.title.trim()
    return `${title.charAt(0).toUpperCase()}${title.slice(1)}${title.endsWith('?') ? '' : '?'}`
  }
  const verb = ask.files.access === 'readWrite' ? 'Read and change' : 'Read'
  return `${verb} ${displayFolder(ask.files.folder, platformOf(ask.files.folder))}${computer ? ` on ${computer}` : ''}?`
}

/** "Read only" / "Read and write": a folder's access in the owner's words. */
export const fileAccessWords = (access: BotFileAccessLevel): string => (access === 'readWrite' ? 'Read and write' : 'Read only')

/** A server ask's buttons, and the port "Open on port N" opens: the one it asked for, else the same as inside (never below 1024). */
export const BOT_SERVER_OPEN_BROWSER = 'Open in browser'
export const botServerOpenOnPort = (port: number): string => `Open on port ${port}`
export function serverAskHostPort(server: { port: number; hostPort?: number }): number {
  return server.hostPort ?? (server.port >= 1024 ? server.port : server.port + 8000)
}

/** What a held chain holds: "a message to Scout", "2 messages to Scout and Ledger and a wake-up". */
export function chainHoldWhat(hold: BotChainHold): string {
  const messages = hold.held - hold.wakes
  const parts: string[] = []
  if (messages > 0) {
    const names = hold.to.length <= 2 ? hold.to.join(' and ') : `${hold.to.slice(0, 2).join(', ')} and ${hold.to.length - 2} more`
    parts.push(`${messages === 1 ? 'a message' : `${messages} messages`}${names ? ` to ${names}` : ''}`)
  }
  if (hold.wakes > 0) parts.push(hold.wakes === 1 ? 'a wake-up' : `${hold.wakes} wake-ups`)
  return parts.join(' and ')
}

/** The kept command card's buttons (desktop `BOT_SANDBOX_ALLOW_ONCE`, `BOT_SANDBOX_KEEP_ALLOWING`). */
export const BOT_SANDBOX_ALLOW_ONCE = 'Allow once'
export const BOT_SANDBOX_KEEP_ALLOWING = 'Keep allowing'
