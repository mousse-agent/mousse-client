// The folders of a computer for the path in New project, after the desktop's (typedFolders.ts and newProjectLogic.ts).
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FolderList } from '../../connection/folders'
import { isUnreachable } from '../../connection/types'
import { NetError } from '../../net/errors'

/** How long typing pauses before the computer is asked about the path typed. */
const TYPING_PAUSE_MS = 300

/** A full folder path: from the root, a drive, a network share, or "~" (the home folder). */
export function isFolderPath(text: string): boolean {
  return /^(?:\/|~(?:$|[\\/])|\\\\|[A-Za-z]:[\\/])/.test(text.trim())
}

/** Where the separators of a path end: on macOS and Linux a "\" can be part of a name. */
const lastSeparator = (path: string) => Math.max(path.lastIndexOf('/'), path.startsWith('/') ? -1 : path.lastIndexOf('\\'))

/** A folder's path without its last separator; the root and a drive keep theirs. */
const withoutSeparator = (path: string) => path.replace(/([^\\/:])[\\/]+$/, '$1')

/** The path of a folder to go on from, with its separator. */
export function insideFolder(path: string): string {
  if (lastSeparator(path) === path.length - 1) return path
  return `${path}${path.startsWith('/') || !path.includes('\\') ? '/' : '\\'}`
}

/** What a folder is called: the last part of its path. */
export function folderName(path: string): string {
  const folder = withoutSeparator(path.trim())
  return folder.slice(lastSeparator(folder) + 1) || folder
}

/** The folder a typed path is in and the name typed after it. `''` is the starting places: for no path, and a network share. */
export function typedFolder(text: string): { folder: string; name: string } {
  const typed = text.trim()
  if (!isFolderPath(typed) || /^[\\/]{2}/.test(typed)) return { folder: '', name: '' }
  if (typed === '~') return { folder: '~/', name: '' }
  const cut = lastSeparator(typed) + 1
  return { folder: typed.slice(0, cut), name: typed.slice(cut) }
}

/** The folders whose name starts with what is typed, then those that contain it; hidden ones last unless one is typed. */
export function matchingFolders(folders: FolderList['folders'], typedName: string): FolderList['folders'] {
  const typed = typedName.toLowerCase()
  const rank = ({ name }: { name: string }) => (name.toLowerCase().startsWith(typed) ? 0 : 2) + (/^[.$]/.test(name) && !/^[.$]/.test(typed) ? 1 : 0)
  return folders.filter(({ name }) => name.toLowerCase().includes(typed)).sort((a, b) => rank(a) - rank(b))
}

const viewsOnly = (error: unknown): boolean => error instanceof NetError && error.reason === 'work_off'

/** What stops this phone there altogether, whatever it asked. */
function stopped(error: unknown, computer: string): string | undefined {
  if (viewsOnly(error)) return `${computer} lets this phone view threads only.`
  return isUnreachable(error) ? `${computer} didn’t answer.` : undefined
}

function listProblem(error: unknown, computer: string): string {
  const code = error instanceof NetError ? error.code : undefined
  return stopped(error, computer)
    ?? (code === 'forbidden' ? 'That folder can’t be browsed from this phone.'
      : code === 'invalid_params' ? `Not a full folder path on ${computer}.`
      : 'That folder can’t be listed.')
}

/** Why the computer did not add a folder: in its own words when it gave any, and never as a bare code. */
export function addProblem(error: unknown, computer: string): string {
  const said = error instanceof Error && error.message && !(error instanceof NetError && error.unsaid) ? error.message : 'The folder was not added.'
  return stopped(error, computer) ?? said
}

/** What the computer says of the path in the field. */
export interface TypedFolders {
  /** The folder the path is in, with the name typed after it; the last one listed while the next is read. */
  listed?: { folder: string; name: string; list: FolderList }
  /** The computer is being asked, and has not said anything of this folder yet. */
  loading: boolean
  /** The computer said that the folder typed is not there, or that this phone may add none; `note` says which. */
  blocked: boolean
  /** One line on why its folders do not show, or not all of them. */
  note?: string
  /** A typed path as the computer takes it: with "~" as its home folder. */
  fullPath(path: string): Promise<string>
}

/**
 * The computer's folders for the path typed. Each folder is read once while the sheet is open, and what is typed after
 * it is matched here. A name that is not in the list once typing pauses is asked about itself: links and the folders a
 * computer keeps to itself are left out of the list, so it alone never says that a folder is not there. `filled` marks
 * a path that was tapped rather than typed, which is asked about at once, and again when it is tapped after it failed. Without `browse` (the sheet is closed, or the
 * computer is out of reach) nothing is asked; a new one asks again.
 */
export function useTypedFolders(browse: ((path?: string) => Promise<FolderList>) | undefined, computer: string, field: { path: string; filled: boolean }): TypedFolders {
  const asked = useRef(new Map<string, Promise<FolderList>>())
  const [answers, setAnswers] = useState<Record<string, { list?: FolderList; error?: unknown }>>({})
  const typed = useMemo(() => typedFolder(field.path), [field.path])

  const ask = (path: string): Promise<FolderList> => {
    const key = withoutSeparator(path)
    const known = asked.current.get(key)
    if (known) return known
    if (!browse) return Promise.reject(new NetError('peer_offline'))
    const answer = path ? fullPath(path).then(browse) : browse()
    asked.current.set(key, answer)
    const current = () => asked.current.get(key) === answer
    answer.then(
      (list) => { if (current()) setAnswers((all) => ({ ...all, [key]: { list } })) },
      (error: unknown) => {
        // What failed is asked again the next time it is typed.
        if (current()) { asked.current.delete(key); setAnswers((all) => ({ ...all, [key]: { error } })) }
      },
    )
    return answer
  }
  const fullPath = async (path: string): Promise<string> => {
    if (!/^~(?:$|[\\/])/.test(path)) return path
    const home = (await ask('')).folders.find((place) => place.name === 'Home')?.path
    return home ? `${home.replace(/[\\/]+$/, '')}${path.slice(1)}` : path
  }

  useEffect(() => {
    asked.current = new Map()
    setAnswers({})
  }, [browse])

  useEffect(() => {
    if (!browse) return undefined
    let live = true
    const timer = setTimeout(() => {
      ask(typed.folder).then((list) => {
        if (live && typed.name && !list.folders.some((folder) => folder.name === typed.name)) return ask(typed.folder + typed.name)
        return list
      }).catch(() => undefined) // Kept in `answers`.
    }, field.filled ? 0 : TYPING_PAUSE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `ask` follows `browse`, and `typed` follows `field`.
  }, [field, browse])

  const folder = answers[withoutSeparator(typed.folder)]
  const list = folder?.list
  const current = useMemo(() => (list ? { ...typed, list } : undefined), [typed, list])
  const [last, setLast] = useState(current)
  // The last list stays while the next one loads and while the computer is out of reach; it goes when it refuses.
  if (current ? current !== last : last && folder?.error && !isUnreachable(folder.error)) setLast(current)

  const isListed = Boolean(typed.name && list?.folders.some((entry) => entry.name === typed.name))
  const error = folder?.error ?? (typed.name && !isListed ? answers[withoutSeparator(typed.folder + typed.name)]?.error : undefined)
  const missing = error instanceof NetError && error.code === 'not_found'
  const listed = current ?? last
  const note = missing ? `No folder ${field.path.trim()}`
    : error ? listProblem(error, computer)
    : list?.truncated ? `Only the first ${list.folders.length} folders are listed.`
    : list && list.folders.length === 0 && !typed.name ? 'No folders here.'
    : undefined
  return { ...(listed ? { listed } : {}), loading: Boolean(browse) && !folder, blocked: missing || viewsOnly(error), ...(note ? { note } : {}), fullPath }
}
