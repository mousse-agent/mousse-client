// How the Files panel shows a file, chosen in its bottom bar and kept on the phone for each kind of file (by its
// extension): a Markdown file or an SVG as itself or as its source, long lines wrapped, line numbers.
import { useCallback, useState } from 'react'

export interface FileViewPrefs {
  /** A Markdown file rendered or an SVG drawn (`shown`), or its source. */
  mode: 'shown' | 'source'
  /** Long lines wrap; on a phone by default. */
  wrap: boolean
  numbers: boolean
}

export const DEFAULT_FILE_VIEW: FileViewPrefs = { mode: 'shown', wrap: true, numbers: true }
const KEY = 'mousse.files.view'

const extensionOf = (path: string) => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

function readAll(): Record<string, Partial<FileViewPrefs>> {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '{}') as unknown
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, Partial<FileViewPrefs>>) : {}
  } catch {
    return {}
  }
}

/** The choices kept for files like `path`. */
export function fileViewPrefs(path: string): FileViewPrefs {
  const saved = readAll()[extensionOf(path)] ?? {}
  return {
    mode: saved.mode === 'source' ? 'source' : 'shown',
    wrap: typeof saved.wrap === 'boolean' ? saved.wrap : DEFAULT_FILE_VIEW.wrap,
    numbers: typeof saved.numbers === 'boolean' ? saved.numbers : DEFAULT_FILE_VIEW.numbers,
  }
}

function save(path: string, prefs: FileViewPrefs): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify({ ...readAll(), [extensionOf(path)]: prefs }))
  } catch {
    // Not kept: it still applies now.
  }
}

/** The choices for files like `path`, and a change that is kept for the next file of its kind. */
export function useFileViewPrefs(path: string): [FileViewPrefs, (change: Partial<FileViewPrefs>) => void] {
  const [state, setState] = useState(() => ({ path, prefs: fileViewPrefs(path) }))
  const prefs = state.path === path ? state.prefs : fileViewPrefs(path)
  const change = useCallback((next: Partial<FileViewPrefs>) => {
    const merged = { ...fileViewPrefs(path), ...next }
    save(path, merged)
    setState({ path, prefs: merged })
  }, [path])
  return [prefs, change]
}
