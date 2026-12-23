import { useLayoutEffect, useRef, useState } from 'react'
import { Check } from '../components/icons'
import { ListRow, SearchField } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { matchingGroups, type ProjectGroup, type ProjectPlace } from '../lib/newThread'
import { ProjectAvatar } from '../sidebar/Sidebar'
import { mergedKey } from '../sidebar/model'

/** From this many projects on, the sheet can be searched: fewer are read at a glance. */
const SEARCH_FROM = 8

/**
 * Where a new thread goes: No project, or one of every computer's projects. It opens at the project chosen now. A long
 * list has its search at the bottom, by the thumb and over the keyboard, which only comes up once the field is tapped.
 */
export function ProjectSheet({ open, groups, current, noProjectDetail, nameOf, online, pathOf, icons, onPick, onClose }: {
  open: boolean
  groups: readonly ProjectGroup[]
  /** The key of the project chosen now, '' for No project. */
  current?: string
  noProjectDetail?: string
  nameOf(nodeId: string): string
  /** The computers that can be reached now; a row names the others as offline. */
  online: ReadonlySet<string>
  /** With one computer there is nothing to tell projects apart by but their folder, which the rows then show. */
  pathOf?(place: ProjectPlace): string | undefined
  icons: ReadonlyMap<string, string>
  /** None for No project. */
  onPick(group: ProjectGroup | undefined): void
  onClose(): void
}) {
  const [query, setQuery] = useState('')
  // The list's full height, kept while it is searched: fewer rows must not make the sheet jump.
  const [height, setHeight] = useState<number>()
  const list = useRef<HTMLDivElement>(null)
  // A search ends with the sheet, once it opens again rather than while it slides away.
  const [opened, setOpened] = useState(open)
  if (open !== opened) { setOpened(open); if (open) setQuery('') }

  const typed = query.trim()
  const shown = matchingGroups(groups, typed, pathOf ? () => undefined : nameOf)
  const noProject = 'no project'.includes(typed.toLowerCase())

  // The project chosen now is in view when the sheet opens and when a search is cleared; what a search finds shows from the top.
  useLayoutEffect(() => {
    const box = list.current
    if (!open || !box) return
    const row = typed ? null : box.querySelector('[data-current]')?.getBoundingClientRect()
    box.scrollTop = row ? box.scrollTop + row.top + row.height / 2 - box.getBoundingClientRect().top - box.clientHeight / 2 : 0
  }, [open, typed])

  return (
    <Sheet
      open={open}
      title="Project"
      onClose={onClose}
      footer={groups.length >= SEARCH_FROM ? (
        <SearchField
          value={query}
          onChange={(value) => { if (!typed) setHeight(list.current?.scrollHeight); setQuery(value) }}
          placeholder="Search projects"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      ) : undefined}
    >
      <div ref={list} className="m-list m-project-list" data-overscroll="" style={typed && height ? { height } : undefined}>
        {noProject && (
          <ListRow
            leading={<ProjectAvatar />}
            title="No project"
            detail={noProjectDetail}
            trailing={current === '' ? <Check size={18} /> : undefined}
            data-current={current === '' ? '' : undefined}
            onClick={() => onPick(undefined)}
          />
        )}
        {shown.map((group) => {
          const place = group.places[0]!
          const id = mergedKey(place.nodeId, place.projectId)
          const chosen = current === group.key
          // Where it can start now: an offline computer is named so.
          const where = group.places.map(({ nodeId }) => `${nameOf(nodeId)}${online.has(nodeId) ? '' : ' (offline)'}`).join(', ')
          return (
            <ListRow
              key={group.key}
              leading={<ProjectAvatar projectId={id} name={group.name} icon={icons.get(id)} />}
              title={group.name}
              detail={(group.places.length === 1 ? pathOf?.(place) : undefined) ?? where}
              trailing={chosen ? <Check size={18} /> : undefined}
              data-current={chosen ? '' : undefined}
              onClick={() => onPick(group)}
            />
          )
        })}
        {!groups.length && <p className="m-sb-empty">Projects show here once your computers list them.</p>}
        {typed && !noProject && !shown.length && <p className="m-sb-empty" role="status">{`No project matches “${typed}”.`}</p>}
      </div>
    </Sheet>
  )
}
