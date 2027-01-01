// The Projects view's order, and the filter's No project.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerLists, ListProject, ListThread } from '../../src/connection/types'
import { keptOrder, placeProjects } from '../../src/ui/sidebar/projectPlaces'
import { Sidebar } from '../../src/ui/sidebar/Sidebar'

const project = (id: string, order: number, over: Partial<ListProject> = {}): ListProject => ({ id, name: id, order, pinned: false, ...over })
const thread = (id: string, projectId?: string, over: Partial<ListThread> = {}): ListThread => ({ id, title: id, ...(projectId ? { projectId } : {}), createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true, ...over })
const ids = (projects: readonly ListProject[]) => projects.map(({ id }) => id).join(' ')

describe('the places of projects', () => {
  const projects = [project('a', 0), project('b', 1), project('c', 2), project('d', 3), project('p', 4, { pinned: true })]
  const counts = (of: Record<string, number>) => (id: string) => of[id] ?? 0

  it('are by threads the first time: the most on top, empty ones last, equal ones as listed, pinned ones first', () => {
    expect(ids(placeProjects(projects, counts({ b: 2, c: 5, d: 2 }), { order: [], sortedAt: 0 }))).toBe('p c b d a')
  })

  it('stay until the next sort, and a new one goes over the first with fewer threads', () => {
    expect(ids(placeProjects(projects, counts({ a: 9 }), { order: ['c', 'b', 'a', 'd'], sortedAt: 1 }))).toBe('p c b a d')
    expect(ids(placeProjects(projects, counts({ c: 5, b: 3, a: 1, d: 3 }), { order: ['c', 'b', 'a'], sortedAt: 1 }))).toBe('p c b d a')
    expect(ids(placeProjects(projects, counts({ c: 5 }), { order: ['c', 'b', 'a'], sortedAt: 1 }))).toBe('p c b a d')
  })

  it('are kept for a computer that is away', () => {
    expect(keptOrder([project('a', 0), project('c', 1), project('new', 2)], ['x', 'a', 'b', 'c'])).toEqual(['x', 'a', 'b', 'c', 'new'])
  })
})

describe('the Projects view', () => {
  const lists = (threads: ListThread[], projects = [project('quiet', 0), project('busy', 1), project('empty', 2)]): ComputerLists => ({ projects, threads, chats: [], bots: [], status: {}, receivedAt: 0 })
  const sidebar = (given: ComputerLists, tab: 'projects' | 'threads' = 'projects') => <Sidebar lists={given} tab={tab} onOpenThread={() => {}} onOpenChat={() => {}} />
  const shown = () => screen.getAllByRole('button', { expanded: false }).map((row) => row.querySelector('.m-sb-project__name')?.textContent).filter(Boolean).join(' ')
  const quiet = thread('q1', 'quiet')
  const busy = [thread('b1', 'busy'), thread('b2', 'busy')]
  const hide = (state: DocumentVisibilityState) => act(() => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state); document.dispatchEvent(new Event('visibilitychange')) })

  beforeEach(() => { cleanup(); localStorage.clear() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('has the busiest project on top, and moves it only once the app was left a day later', () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-02T10:00:00Z'), toFake: ['Date'] })
    const { rerender, unmount } = render(sidebar(lists([quiet, ...busy])))
    expect(shown()).toBe('busy quiet empty')
    const turned = lists([quiet, thread('q2', 'quiet'), thread('q3', 'quiet'), ...busy])
    rerender(sidebar(turned))
    hide('hidden'); hide('visible')
    expect(shown()).toBe('busy quiet empty')
    // Nor does a new start of the app, until the day is over.
    unmount()
    const { rerender: again } = render(sidebar(turned))
    expect(shown()).toBe('busy quiet empty')
    vi.setSystemTime(Date.parse('2027-01-03T10:00:01Z'))
    again(sidebar(lists(turned.threads)))
    expect(shown()).toBe('busy quiet empty')
    hide('hidden'); hide('visible')
    expect(shown()).toBe('quiet busy empty')
  })

  it('counts what a project lists: no archived, hidden or not yet started thread', () => {
    render(sidebar(lists([quiet, thread('a', 'busy', { settled: true }), thread('b', 'busy', { hide: { mode: 'forever' } }), thread('c', 'busy', { started: false })])))
    expect(shown()).toBe('quiet busy empty')
  })

  it('filters to the threads in no project or a removed one, in both views', () => {
    const given = lists([quiet, thread('loose'), thread('left', 'removed')])
    const { rerender } = render(sidebar(given))
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: /^Filter threads/ }))
      fireEvent.click(within(screen.getByRole('menu', { name: 'Project' })).getByRole('menuitemradio', { name }))
    }
    pick('No project')
    expect(screen.queryByText('quiet')).not.toBeInTheDocument()
    expect(screen.getByText('loose')).toBeInTheDocument()
    expect(screen.getByText('left')).toBeInTheDocument()
    rerender(sidebar(given, 'threads'))
    expect(screen.getByText('loose')).toBeInTheDocument()
    expect(screen.queryByText('q1')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter: No project' }))
    expect(screen.getByText('q1')).toBeInTheDocument()
  })

  it('offers No project only where a thread has none', () => {
    render(sidebar(lists([quiet])))
    fireEvent.click(screen.getByRole('button', { name: 'Filter threads' }))
    expect(screen.queryByRole('menuitemradio', { name: 'No project' })).not.toBeInTheDocument()
  })
})
