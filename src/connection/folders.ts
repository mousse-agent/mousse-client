// A computer's folders, by name, as it lists them to its other devices (`routed.folders.browse`): never files. The
// computer decides what it leaves out, and says no to a device it lets only view.
import { NetError } from '../net/errors'
import { routedCall } from './terminals'

export interface FolderList {
  /** The folder listed; null for the starting places (the home folder and the drives). */
  path: string | null
  /** The folder above it, or null at the top. */
  parent: string | null
  folders: Array<{ name: string; path: string }>
  /** Only the first ones: the computer lists up to 500. */
  truncated?: true
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

/** `folders.browse`'s answer; undefined when it is not one. Only folders cross: a name and a full path each. */
export function parseFolderList(value: unknown): FolderList | undefined {
  if (!isObject(value) || !Array.isArray(value.folders)) return undefined
  if (value.path !== null && value.path !== undefined && !str(value.path)) return undefined
  return {
    path: str(value.path) ?? null,
    parent: str(value.parent) ?? null,
    folders: value.folders.flatMap((entry) => {
      const name = isObject(entry) ? str(entry.name) : undefined
      const path = isObject(entry) ? str(entry.path) : undefined
      return name && path ? [{ name, path }] : []
    }),
    ...(value.truncated === true ? { truncated: true as const } : {}),
  }
}

/** The folders in `path` on the computer, or its starting places without one. */
export async function browseFolders(link: Parameters<typeof routedCall>[0], path?: string): Promise<FolderList> {
  const list = parseFolderList(await routedCall(link, 'folders.browse', path ? { path } : {}))
  if (!list) throw new NetError('bad_request', 'The computer sent an unexpected answer to folders.browse.')
  return list
}
