// Project icons for the home rows, read from each project's computer (`projects.icon`) once per session, like the
// desktop's lib/projectIcons.ts. A project with no icon, or a computer that does not answer, shows its initials.
import { useEffect, useMemo, useState } from 'react'
import type { ComputerSession, ListProject } from '../../connection/types'
import { mergedKey, splitKey } from './model'

/** Read icons, by `<node>:<project>`: a data URL, or null for none. A project being read is absent. */
const icons = new Map<string, string | null>()
/** Which session read each icon, so a new session (the computer restarted, or the phone reconnected) reads it again. */
const readBy = new Map<string, ComputerSession>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

function read(session: ComputerSession, key: string, projectId: string): void {
  if (readBy.get(key) === session || !session.projectIcon) return
  readBy.set(key, session)
  void session.projectIcon(projectId).then((url) => {
    if (readBy.get(key) !== session) return
    if (icons.get(key) === url) return
    icons.set(key, url)
    notify()
  })
}

/**
 * The icon of each listed project (merged id → data URL), read through its computer's open session. Projects whose
 * computer is not connected keep the icon read last time, if any.
 */
export function useProjectIcons(projects: readonly ListProject[] | undefined, sessionOf: (nodeId: string) => ComputerSession | undefined): ReadonlyMap<string, string> {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const listener = () => setVersion((value) => value + 1)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])
  useEffect(() => {
    for (const project of projects ?? []) {
      const key = splitKey(project.id)
      const session = key ? sessionOf(key.nodeId) : undefined
      if (key && session) read(session, mergedKey(key.nodeId, key.id), key.id)
    }
  })
  return useMemo(() => {
    const found = new Map<string, string>()
    for (const project of projects ?? []) {
      const url = icons.get(project.id)
      if (url) found.set(project.id, url)
    }
    return found
    // `version` changes when an icon arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, version])
}

/** Tests: forget every icon read. */
export function resetProjectIconsForTests(): void {
  icons.clear()
  readBy.clear()
}
