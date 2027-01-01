// Where each project stands in the Projects view, after the desktop's projectPlaces.ts: those with the most threads on top
// and the empty ones last. A project keeps its place for a day, and the list is sorted again only when the app starts or is
// left, so no row moves under a finger because a thread started or was archived.
import { useEffect, useMemo, useState } from 'react'
import type { ComputerLists, ListProject } from '../../connection/types'
import { sidebarModel, type SidebarModel } from './model'

const PLACES_KEY = 'mousse.sidebar.projectPlaces'
const SORT_EVERY_MS = 24 * 60 * 60_000
/** Projects of computers that are away keep their place; this many are kept. */
const MAX_KEPT = 1000

export interface ProjectPlaces {
  /** Project ids, top first, as they were last sorted. */
  order: readonly string[]
  /** When they were; 0 to sort them now. */
  sortedAt: number
}

/** The projects as their computers order them: what they start from, and how equal ones stay. */
const asListed = (a: ListProject, b: ListProject) => a.order - b.order || a.name.localeCompare(b.name)

/**
 * The projects in their places: pinned ones first, in their computers' order, then the rest. Sorted by threads when it is
 * time (`sortedAt` 0); otherwise only one with no place yet gets one, over the first with fewer threads.
 */
export function placeProjects(projects: readonly ListProject[], threadsIn: (id: string) => number, { order, sortedAt }: ProjectPlaces): ListProject[] {
  const listed = [...projects].sort(asListed)
  const rest = listed.filter((project) => !project.pinned)
  const pinned = listed.filter((project) => project.pinned)
  if (!sortedAt) return [...pinned, ...rest.sort((a, b) => threadsIn(b.id) - threadsIn(a.id))]
  const places = new Map(order.map((id, index) => [id, index]))
  const placed = rest.filter((project) => places.has(project.id)).sort((a, b) => places.get(a.id)! - places.get(b.id)!)
  for (const project of rest) {
    if (places.has(project.id)) continue
    const at = placed.findIndex((other) => threadsIn(other.id) < threadsIn(project.id))
    placed.splice(at < 0 ? placed.length : at, 0, project)
  }
  return [...pinned, ...placed]
}

/** The order to keep once `placed` shows: with the ids that are not listed now still beside the one they stood under. */
export function keptOrder(placed: readonly ListProject[], before: readonly string[]): string[] {
  const order = placed.map((project) => project.id)
  const shown = new Set(order)
  before.forEach((id, index) => {
    if (shown.has(id)) return
    const above = index ? order.indexOf(before[index - 1]!) : -1
    order.splice(above + 1, 0, id)
  })
  return order.slice(0, MAX_KEPT)
}

function readPlaces(): ProjectPlaces {
  try {
    const { order, sortedAt } = JSON.parse(localStorage.getItem(PLACES_KEY) ?? '{}') as Record<string, unknown>
    return { order: Array.isArray(order) ? order.filter((id): id is string => typeof id === 'string') : [], sortedAt: typeof sortedAt === 'number' ? sortedAt : 0 }
  } catch {
    return { order: [], sortedAt: 0 }
  }
}

function savePlaces(places: ProjectPlaces): void {
  try {
    localStorage.setItem(PLACES_KEY, JSON.stringify(places))
  } catch {
    // Sorted again at the next start.
  }
}

/** With its day over, ready to be sorted; a clock set back does not hold it up. */
const whenDue = (places: ProjectPlaces, now = Date.now()): ProjectPlaces =>
  places.sortedAt && Math.abs(now - places.sortedAt) >= SORT_EVERY_MS ? { ...places, sortedAt: 0 } : places

/** The projects of `lists` in their places, by what each lists without a search or a filter. */
export function useProjectPlaces(lists: ComputerLists): ListProject[] {
  const [places, setPlaces] = useState(() => whenDue(readPlaces()))
  const placed = useMemo(() => {
    // Counted only when one needs a place.
    let threads: SidebarModel['byProject'] | undefined
    return placeProjects(lists.projects, (id) => (threads ??= sidebarModel(lists).byProject).get(id)?.length ?? 0, places)
    // The threads alone move nothing.
  }, [lists.projects, places])
  useEffect(() => {
    if (!placed.length) return
    const order = keptOrder(placed.filter((project) => !project.pinned), places.sortedAt ? places.order : places.order.filter((id) => !placed.some((project) => project.id === id)))
    if (places.sortedAt && order.length === places.order.length && order.every((id, index) => id === places.order[index])) return
    const next = { order, sortedAt: places.sortedAt || Date.now() }
    savePlaces(next)
    setPlaces(next)
  }, [placed, places])
  useEffect(() => {
    const left = () => { if (document.visibilityState === 'hidden') setPlaces((now) => whenDue(now)) }
    document.addEventListener('visibilitychange', left)
    return () => document.removeEventListener('visibilitychange', left)
  }, [])
  return placed
}
