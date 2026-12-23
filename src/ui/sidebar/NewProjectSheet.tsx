// New project on the phone, after the desktop's: a folder on the computer, found by going through its folders or by
// typing its full path. Tapping a folder only goes into it; the button adds the folder the field names. The computer
// decides whether the folder can be a project; its refusal shows here and the sheet stays open for another try. A
// folder is opened, never created.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { FolderList } from '../../connection/folders'
import type { Project } from '../../connection/types'
import { FolderRows } from '../components/FolderRows'
import { Sheet } from '../components/Sheet'
import { Button, Field, Notice, Spinner } from '../components/primitives'
import { addProblem, folderName, insideFolder, isFolderPath, matchingFolders, useTypedFolders } from './typedFolders'

export interface NewProjectSheetProps {
  open: boolean
  computerName: string
  /** Opens the folder on the computer; missing while the computer is not connected. */
  openProject?(path: string): Promise<Project>
  /** The computer's folders; missing while the computer is not connected. A new one is asked again. */
  browse?(path?: string): Promise<FolderList>
  /** Says why the computer can't be reached, once that is so (`ConnectionNotice`). */
  connectionNotice?: ReactNode
  /** Paths of the projects the computer already has; the folders holding them are offered to start from. */
  projectPaths: readonly string[]
  onClose(): void
  onCreated(project: Project): void
}

/** An empty field: the places to start from. */
const START = { path: '', filled: true }

export function NewProjectSheet({ open, computerName, openProject, browse, connectionNotice, projectPaths, onClose, onCreated }: NewProjectSheetProps) {
  // `filled`: the path was tapped, not typed.
  const [typedPath, setPath] = useState(START)
  const { path, filled } = typedPath
  // After an add the sheet starts over when it next opens, not while it slides away.
  const [added, setAdded] = useState(false)
  if (open && added) { setAdded(false); setPath(START) }
  const field = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (open) setError(undefined)
  }, [open])
  const { listed, loading, blocked, note, fullPath } = useTypedFolders(open ? browse : undefined, computerName, typedPath)
  const typed = path.trim()
  const starts = typed ? [] : parentFolders(projectPaths)
  const ready = !!openProject && isFolderPath(typed) && !blocked && !busy
  const goTo = (folder: string) => { setPath({ path: insideFolder(folder), filled: true }); setError(undefined) }
  // The end of a long path says which folder this is.
  useLayoutEffect(() => {
    if (filled && field.current) field.current.scrollLeft = field.current.scrollWidth
  }, [path, filled])
  const submit = async () => {
    if (!ready || !openProject) return
    setBusy(true)
    setError(undefined)
    try {
      const project = await openProject(await fullPath(typed))
      setAdded(true)
      onCreated(project)
    } catch (failure) {
      setError(addProblem(failure, computerName))
    } finally {
      setBusy(false)
    }
  }
  const rowsOff = busy || !browse
  return (
    <Sheet
      open={open}
      title={`New project on ${computerName}`}
      onClose={onClose}
      dismissible={!busy}
      footer={
        <Button variant="primary" className="m-new-project__add" disabled={!ready} onClick={() => void submit()}>
          {busy ? <><Spinner size={14} /> Adding…</> : <span>{isFolderPath(typed) ? `Add ${folderName(typed)}` : 'Add folder'}</span>}
        </Button>
      }
    >
      <form className="m-form m-new-project" aria-busy={busy} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <Field label={`Folder on ${computerName}`} hint={<span role="status">{note ?? 'Open a folder, or type its full path.'}</span>}>
          <span className="m-new-project__field">
            <input
              ref={field}
              className="m-input"
              value={path}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              enterKeyHint="go"
              placeholder="/Users/you/code/app"
              onChange={(event) => { setPath({ path: event.target.value, filled: false }); setError(undefined) }}
            />
            {loading && <span className="m-new-project__reading"><Spinner size={16} label="Reading folders" /></span>}
          </span>
        </Field>
        {connectionNotice}
        {error && <Notice>{error}</Notice>}
        <div className="m-new-project__folders" data-overscroll="" key={listed?.folder}>
          {starts.length > 0 && (
            <section>
              <h3 className="m-field__label">Where your projects are</h3>
              <FolderRows label="Where your projects are" folders={starts.map((folder) => ({ name: folder, path: folder }))} disabled={rowsOff} onOpen={goTo} />
            </section>
          )}
          {listed && (
            <section>
              {!listed.folder && <h3 className="m-field__label">{`Folders on ${computerName}`}</h3>}
              <FolderRows
                label={`Folders on ${computerName}`}
                parent={listed.name ? null : listed.list.parent}
                folders={matchingFolders(listed.list.folders, listed.name)}
                disabled={rowsOff}
                onOpen={goTo}
              />
            </section>
          )}
        </div>
      </form>
    </Sheet>
  )
}

/** The folders that hold the given projects, each once and ending in a slash, the most used first (at most 4). */
export function parentFolders(paths: readonly string[]): string[] {
  const counts = new Map<string, number>()
  for (const path of paths) {
    const trimmed = path.replace(/[\\/]+$/, '')
    const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
    if (cut <= 0) continue
    const folder = trimmed.slice(0, cut + 1)
    counts.set(folder, (counts.get(folder) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([folder]) => folder)
}
