// Where each project stands in the Projects view, after the desktop's projectPlaces.ts: those with the most threads on top
// and the empty ones last, under the pinned ones. No place changes under a finger because a thread started, a thread was
// archived or a computer answered late: the list is sorted again only when it is left, and by new counts only once a day.
// Counted then, not at the start, by what the computers answered and not by the lists saved here.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ComputerLists, ListProject } from '../../connection/types'
import { sidebarModel, splitKey, type SidebarModel } from './model'

const PLACES_KEY = 'mousse.sidebar.projectPlaces'
const COUNT_EVERY_MS = 24 * 60 * 60_000
/** Projects of computers that are not listed keep their place, up to this many in all. */
const MAX_KEPT = 1000

export interface ProjectPlaces {
  /** Every project top first, with how many threads it had when it was last counted. */
  rows: ReadonlyArray<{ id: string; threads: number }>
  /** When the threads were last counted; 0 before the first time. */
  countedAt: number
  /** Some came since and stand at the end, to be sorted in once nobody looks. */
  late?: true
}

const byThreads = (rows: ProjectPlaces['rows']) => [...rows].sort((a, b) => b.threads - a.threads)
/** The projects as their computers order them: what they start from, and how equal ones stand. */
const asListed = (projects: readonly ListProject[]) => [...projects].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
const computerOf = (id: string) => splitKey(id)?.nodeId ?? ''

/** `places` with the projects there are now: itself when it has them all. A new one goes last. */
export function withProjects(places: ProjectPlaces, projects: readonly ListProject[], threadsIn: (id: string) => number, now = Date.now()): ProjectPlaces {
  if (!projects.length) return places
  const listed = new Set(projects.map((project) => project.id))
  const computers = new Set(projects.map((project) => computerOf(project.id)))
  // One that its computer no longer lists was removed.
  let room = MAX_KEPT - listed.size
  const kept = places.rows.filter(({ id }) => listed.has(id) || (!computers.has(computerOf(id)) && room-- > 0))
  const known = new Set(kept.map(({ id }) => id))
  const added = asListed(projects).filter((project) => !known.has(project.id)).map(({ id }) => ({ id, threads: threadsIn(id) }))
  if (!places.countedAt) return { rows: byThreads([...kept, ...added]), countedAt: now }
  if (!added.length && kept.length === places.rows.length) return places
  return { rows: [...kept, ...added], countedAt: places.countedAt, ...(places.late || added.some(({ threads }) => threads) ? { late: true } : {}) }
}

/** `places` once nobody looks: the late ones sorted in, and all that are listed counted again when a day has passed (or the clock was set back). */
export function unwatched(places: ProjectPlaces, projects: readonly ListProject[], threadsIn: (id: string) => number, now = Date.now()): ProjectPlaces {
  if (places.countedAt && projects.length && Math.abs(now - places.countedAt) >= COUNT_EVERY_MS) {
    const listed = new Set(projects.map((project) => project.id))
    return { rows: byThreads(places.rows.map((row) => (listed.has(row.id) ? { id: row.id, threads: threadsIn(row.id) } : row))), countedAt: now }
  }
  return places.late ? { rows: byThreads(places.rows), countedAt: places.countedAt } : places
}

/** The projects as they show: pinned ones first, in their computers' order, then each in its place. */
export function inPlaces(projects: readonly ListProject[], { rows }: ProjectPlaces): ListProject[] {
  const places = new Map(rows.map(({ id }, index) => [id, index]))
  return asListed(projects).sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.pinned ? 0 : (places.get(a.id) ?? rows.length) - (places.get(b.id) ?? rows.length)))
}

function readPlaces(): ProjectPlaces {
  try {
    const { rows, countedAt, late } = JSON.parse(localStorage.getItem(PLACES_KEY) ?? '{}') as Record<string, unknown>
    if (Array.isArray(rows) && typeof countedAt === 'number')
      return { rows: rows.filter((row): row is ProjectPlaces['rows'][number] => typeof row?.id === 'string' && Number.isFinite(row.threads)), countedAt, ...(late === true ? { late } : {}) }
  } catch {
    // Counted anew below.
  }
  return { rows: [], countedAt: 0 }
}

function savePlaces(places: ProjectPlaces): void {
  try {
    localStorage.setItem(PLACES_KEY, JSON.stringify(places))
  } catch {
    // Counted again at the next start.
  }
}

/** How many threads each project of `lists` shows without a search or a filter, read once one is asked about. */
function counter(lists: ComputerLists): (id: string) => number {
  let threads: SidebarModel['byProject'] | undefined
  return (id) => (threads ??= sidebarModel(lists).byProject).get(id)?.length ?? 0
}

/** The projects of `lists` in their places, by how many threads each lists without a search or a filter. */
export function useProjectPlaces(lists: ComputerLists): ListProject[] {
  const [places, setPlaces] = useState(readPlaces)
  // The threads alone move nothing.
  const next = useMemo(() => withProjects(places, lists.projects, counter(lists)), [lists.projects, places])
  useEffect(() => {
    if (next === places) return
    savePlaces(next)
    setPlaces(next)
  }, [next, places])
  const latest = useRef({ lists, next })
  latest.current = { lists, next }
  useEffect(() => {
    // The app went to the background, or a thread opened over the list. Saved at once: the app may be closed next.
    const left = () => {
      const { lists, next } = latest.current
      const sorted = unwatched(next, lists.projects, counter(lists))
      if (sorted !== next) savePlaces(sorted)
      return sorted
    }
    const changed = () => { if (document.visibilityState === 'hidden') setPlaces(left()) }
    document.addEventListener('visibilitychange', changed)
    return () => {
      document.removeEventListener('visibilitychange', changed)
      left()
    }
  }, [])
  return useMemo(() => inPlaces(lists.projects, next), [lists.projects, next])
}
