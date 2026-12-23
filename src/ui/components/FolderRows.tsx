// The folders in one folder of a computer, as rows that open them, with the folder above first.
import type { FolderList } from '../../connection/folders'
import { ArrowUp, Folder } from './icons'
import { ListRow } from './primitives'

export function FolderRows({ label, parent, folders, disabled, onOpen }: {
  label: string
  parent?: string | null
  folders: FolderList['folders']
  disabled: boolean
  onOpen(path: string): void
}) {
  return (
    <div className="m-list" role="list" aria-label={label}>
      {parent && <div role="listitem"><ListRow leading={<ArrowUp size={18} />} title=".." detail={parent} disabled={disabled} onClick={() => onOpen(parent)} /></div>}
      {folders.map((folder) => (
        <div role="listitem" key={folder.path}>
          <ListRow leading={<Folder size={18} />} title={folder.name} disabled={disabled} onClick={() => onOpen(folder.path)} />
        </div>
      ))}
    </div>
  )
}
