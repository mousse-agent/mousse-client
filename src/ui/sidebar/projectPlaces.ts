// Where each project stands in the Projects view, after the desktop's projectPlaces.ts: those with the most threads on top
// and the empty ones last, under the pinned ones. No place changes under a finger because a thread started, a thread was
// archived or a computer answered late: the list is sorted again only when the app starts or is left, and by new counts
// only once a day.
import { useEffect, useMemo, useState } from 'react'
import type { ComputerLists, ListProject } from '../../connection/types'
import { sidebarModel, splitKey, type SidebarModel } from './model'

const PLACES_KEY = 'mousse.sidebar.projectPlaces'
const COUNT_EVERY_MS = 24 * 60 * 60_000
/** Projects of computers that are not listed keep their place, up to this many in all. */
const MAX_KEPT = 1000

export interface ProjectPlaces {
  /** Every project top first, with how many threads it had when it was last counted; `due` when it is to be counted again once its computer lists it. */
  rows: ReadonlyArray<{ id: string; threads: number; due?: true }>
  /** When the threads were last counted; 0 to count them now. */
  countedAt: number
  /** Some were counted since and are to be sorted in once nobody looks; new ones stand at the end until then. */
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
  const kept = places.rows
    .filter(({ id }) => listed.has(id) || (!computers.has(computerOf(id)) && room-- > 0))
    .map((row) => (listed.has(row.id) && (row.due || !places.countedAt) ? { id: row.id, threads: threadsIn(row.id) } : row))
  const known = new Set(kept.map(({ id }) => id))
  const added = asListed(projects).filter((project) => !known.has(project.id)).map(({ id }) => ({ id, threads: threadsIn(id) }))
  if (!places.countedAt) return { rows: byThreads([...kept, ...added]), countedAt: now }
  if (!added.length && kept.length === places.rows.length && kept.every((row, index) => row === places.rows[index])) return places
  // Counted after the others, as its computer answered after them: it keeps its place until nobody looks.
  const late = places.late || added.some(({ threads }) => threads) || kept.some((row) => places.rows.some(({ id, threads, due }) => id === row.id && due && threads !== row.threads))
  return { rows: [...kept, ...added], countedAt: places.countedAt, ...(late ? { late: true } : {}) }
}

/** `places` once nobody looks: the late ones sorted in, and all to be counted again when a day has passed (or the clock was set back). */
export function unwatched(places: ProjectPlaces, now = Date.now()): ProjectPlaces {
  if (places.countedAt && Math.abs(now - places.countedAt) >= COUNT_EVERY_MS) return { rows: places.rows.map(({ id, threads }) => ({ id, threads, due: true })), countedAt: 0 }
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

/** The projects of `lists` in their places, by how many threads each lists without a search or a filter. */
export function useProjectPlaces(lists: ComputerLists): ListProject[] {
  const [places, setPlaces] = useState(() => unwatched(readPlaces()))
  const next = useMemo(() => {
    // Read only when one needs a place. The threads alone move nothing.
    let threads: SidebarModel['byProject'] | undefined
    return withProjects(places, lists.projects, (id) => (threads ??= sidebarModel(lists).byProject).get(id)?.length ?? 0)
  }, [lists.projects, places])
  useEffect(() => {
    if (next === places) return
    savePlaces(next)
    setPlaces(next)
  }, [next, places])
  useEffect(() => {
    const left = () => { if (document.visibilityState === 'hidden') setPlaces((now) => unwatched(now)) }
    document.addEventListener('visibilitychange', left)
    return () => document.removeEventListener('visibilitychange', left)
  }, [])
  return useMemo(() => inPlaces(lists.projects, next), [lists.projects, next])
}
