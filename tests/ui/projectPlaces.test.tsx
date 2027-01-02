// The Projects view's order, and the filter's No project.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerLists, ListProject, ListThread } from '../../src/connection/types'
import { mergedKey, mergeLists } from '../../src/ui/sidebar/model'
import { inPlaces, unwatched, withProjects, type ProjectPlaces } from '../../src/ui/sidebar/projectPlaces'
import { Sidebar } from '../../src/ui/sidebar/Sidebar'

const project = (id: string, order: number, over: Partial<ListProject> = {}): ListProject => ({ id, name: id, order, pinned: false, ...over })
const thread = (id: string, projectId?: string, over: Partial<ListThread> = {}): ListThread => ({ id, title: id, ...(projectId ? { projectId } : {}), createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true, ...over })
const ids = (projects: readonly ListProject[]) => projects.map(({ id }) => id).join(' ')

describe('the places of projects', () => {
  const projects = [project('a', 0), project('b', 1), project('c', 2), project('d', 3), project('p', 4, { pinned: true })]
  const counts = (of: Record<string, number>) => (id: string) => of[id] ?? 0
  const NONE: ProjectPlaces = { rows: [], sortedAt: 0 }
  const DAY = 24 * 60 * 60_000
  const order = (places: ProjectPlaces) => places.rows.map(({ id }) => id.replace('\u001f', '/')).join(' ')
  const of = (computer: string, ...names: string[]) => names.map((name, index) => project(mergedKey(computer, name), index))

  it('are by threads the first time: the most on top, empty ones last, equal ones as listed, pinned ones first', () => {
    expect(ids(inPlaces(projects, withProjects(NONE, projects, counts({ b: 2, c: 5, d: 2 }))))).toBe('p c b d a')
  })

  it('stay while somebody looks, and are sorted once a day when nobody does, a new one before that', () => {
    const three = projects.slice(0, 3)
    const first = withProjects(NONE, three, counts({ a: 1, b: 3, c: 5 }), 1_000)
    expect(withProjects(first, three, counts({ a: 9 }))).toBe(first)
    // The first order was made of what was known at the start: it is made again once.
    const then = counts({ a: 1, b: 6, c: 5 })
    const second = unwatched(first, three, then, 2_000)
    expect(order(second)).toBe('b c a')
    // From then on by the day.
    const now = counts({ a: 9, b: 6, d: 7 })
    const counted = unwatched(second, three, now, 3_000)
    expect(order(counted)).toBe('b c a')
    expect(unwatched(counted, three, now, 3_000)).toBe(counted)
    expect(order(unwatched(counted, three, now, 2_000 + DAY))).toBe('a b c')
    // A new one goes last, until the list is left.
    const more = withProjects(counted, projects, now)
    expect(ids(inPlaces(projects, more))).toBe('p b c a d')
    expect(ids(inPlaces(projects, unwatched(more, projects, now, 4_000)))).toBe('p a d b c')
  })

  it('go by the last count of a computer that has not answered when the day is over', () => {
    const [a, b] = [of('first', 'a'), of('second', 'b')]
    const had = counts({ [mergedKey('first', 'a')]: 2, [mergedKey('second', 'b')]: 5 })
    const has = counts({ [mergedKey('first', 'a')]: 2 })
    let places = unwatched(withProjects(NONE, [...a, ...b], had, 1_000), [...a, ...b], had, 1_000)
    // Its threads were archived. The next day a thread is opened before it answers, and one after.
    places = unwatched(withProjects(places, a, has), a, has, 1_000 + DAY)
    places = unwatched(withProjects(places, [...a, ...b], has), [...a, ...b], has, 2_000 + DAY)
    expect(order(places)).toBe('second/b first/a')
    // The day after, again before it answers.
    expect(order(unwatched(withProjects(places, a, has), a, has, 1_000 + 2 * DAY))).toBe('first/a second/b')
  })

  it('are kept for a computer that is away, among the others by what it had, and not for a removed project', () => {
    const both = withProjects(NONE, [...of('home', 'busy', 'quiet'), ...of('work', 'some', 'empty')], counts({ [mergedKey('home', 'busy')]: 9, [mergedKey('home', 'quiet')]: 1, [mergedKey('work', 'some')]: 4 }), 1_000)
    expect(order(both)).toBe('home/busy work/some home/quiet work/empty')
    const now = of('work', 'some', 'empty')
    const sorted = unwatched(both, now, counts({ [mergedKey('work', 'empty')]: 2 }), 1_000 + DAY)
    expect(order(sorted)).toBe('home/busy work/empty home/quiet work/some')
    expect(withProjects(sorted, now, counts({}))).toBe(sorted)
    expect(order(withProjects(sorted, of('home', 'quiet'), counts({})))).toBe('work/empty home/quiet work/some')
  })

  it('never grow past what is kept, nor lose a listed one to it', () => {
    const away = withProjects(NONE, of('away', ...Array.from({ length: 1000 }, (_, index) => `p${index}`)), () => 1, 1_000)
    const now = withProjects(away, of('home', 'a', 'b'), () => 0)
    expect(now.rows).toHaveLength(1000)
    expect(order(now)).toMatch(/home\/a home\/b$/)
    expect(withProjects(now, of('home', 'a', 'b'), () => 0)).toBe(now)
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
    const given = lists([quiet, ...busy])
    const { rerender, unmount } = render(sidebar(given))
    expect(shown()).toBe('busy quiet empty')
    hide('hidden'); hide('visible')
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

  it('is sorted when a thread opens over it too, by what the computers answered since it started', () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-02T10:00:00Z'), toFake: ['Date'] })
    render(sidebar(lists([quiet, ...busy]))).unmount()
    vi.setSystemTime(Date.parse('2027-01-03T10:00:01Z'))
    // The app starts with the list saved a day ago. Then the computer answers: the busy ones were archived.
    const { rerender, unmount } = render(sidebar(lists([quiet, ...busy])))
    const answered = lists([quiet])
    rerender(sidebar(answered))
    expect(shown()).toBe('busy quiet empty')
    unmount()
    render(sidebar(answered))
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
    // Its section opened by itself, and still closes.
    fireEvent.click(screen.getByRole('button', { name: /Recent chats/ }))
    expect(screen.getByRole('button', { name: /Recent chats/ })).toHaveAttribute('aria-expanded', 'false')
    // Another choice beside it leaves it closed.
    fireEvent.click(screen.getByRole('button', { name: /^Filter threads/ }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Show' })).getByRole('menuitemradio', { name: 'My threads' }))
    expect(screen.getByRole('button', { name: /Recent chats/ })).toHaveAttribute('aria-expanded', 'false')
    rerender(sidebar(given, 'threads'))
    expect(screen.getByText('loose')).toBeInTheDocument()
    expect(screen.queryByText('q1')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter: No project' }))
    expect(screen.getByText('q1')).toBeInTheDocument()
  })

  it('offers No project only where a thread has none, an archived one too', () => {
    const { rerender } = render(sidebar(lists([quiet])))
    fireEvent.click(screen.getByRole('button', { name: 'Filter threads' }))
    expect(screen.queryByRole('menuitemradio', { name: 'No project' })).not.toBeInTheDocument()
    rerender(sidebar(lists([quiet, thread('old', 'removed', { settled: true })])))
    expect(screen.getByRole('menuitemradio', { name: 'No project' })).toBeInTheDocument()
  })

  it('a search that finds only threads in no project does not say there are none', () => {
    render(sidebar(lists([thread('loose')], [])))
    fireEvent.change(screen.getByPlaceholderText('Search threads'), { target: { value: 'loo' } })
    expect(screen.getByText('loose')).toBeInTheDocument()
    expect(screen.queryByText(/No threads match/)).not.toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('Search threads'), { target: { value: 'zzz' } })
    expect(screen.getByText('No threads match “zzz”.')).toBeInTheDocument()
  })

  it('a project with no threads says so in its row, and a tap on it starts one', () => {
    const onNewThread = vi.fn()
    const row = (name: string) => screen.getByText(name).closest('button')!
    const { rerender } = render(<Sidebar lists={lists([quiet])} tab="projects" onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={onNewThread} />)
    expect(row('empty')).toHaveAccessibleName(/No threads/)
    expect(row('empty')).not.toHaveAttribute('aria-expanded')
    expect(row('quiet')).not.toHaveAccessibleName(/No threads/)
    fireEvent.click(row('empty'))
    expect(onNewThread).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'empty' }))
    expect(screen.queryByText('No threads yet.')).not.toBeInTheDocument()
    fireEvent.click(row('quiet'))
    expect(row('quiet')).toHaveAttribute('aria-expanded', 'true')
    expect(onNewThread).toHaveBeenCalledOnce()
    // Once it has one it opens again.
    rerender(<Sidebar lists={lists([quiet, thread('e1', 'empty')])} tab="projects" onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={onNewThread} />)
    expect(row('empty')).toHaveAttribute('aria-expanded', 'false')
  })

  it('a project this phone cannot start threads in says so and still opens', () => {
    render(sidebar(lists([quiet])))
    const row = screen.getByText('empty').closest('button')!
    expect(row).toHaveAccessibleName(/No threads/)
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('No threads yet.')).toBeInTheDocument()
  })

  it('a project of lists saved without some threads is not called empty, beside one of a computer that is', () => {
    const onNewThread = vi.fn()
    const merged = mergeLists([
      { nodeId: 'away', lists: { ...lists([], [project('older work', 0)]), cut: true } },
      { nodeId: 'here', lists: lists([], [project('new', 0)]) },
    ])
    render(<Sidebar lists={merged} tab="projects" onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={onNewThread} />)
    const row = (name: string) => screen.getByText(name).closest('button')!
    expect(row('older work')).not.toHaveAccessibleName(/No threads/)
    fireEvent.click(row('older work'))
    expect(row('older work')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('No threads saved on this phone.')).toBeInTheDocument()
    expect(screen.queryByText('No threads yet.')).not.toBeInTheDocument()
    expect(onNewThread).not.toHaveBeenCalled()
    expect(row('new')).toHaveAccessibleName(/No threads/)
  })

  it('a project whose threads only the filter leaves out is not called empty', () => {
    render(<Sidebar lists={lists([quiet])} tab="projects" onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Filter threads/ }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Show' })).getByRole('menuitemradio', { name: /^Bot threads/ }))
    const row = screen.getByText('quiet').closest('button')!
    expect(row).not.toHaveAccessibleName(/No threads/)
    expect(row).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(row)
    expect(screen.getByText('No threads match the filter.')).toBeInTheDocument()
  })

  it('a computer that answers late moves nothing until the app was left', () => {
    const late = project('late', 1_000_000)
    const { rerender } = render(sidebar(lists([quiet, ...busy])))
    rerender(sidebar(lists([quiet, ...busy, ...['l1', 'l2', 'l3'].map((id) => thread(id, 'late'))], [project('quiet', 0), project('busy', 1), project('empty', 2), late])))
    expect(shown()).toBe('busy quiet empty late')
    hide('hidden'); hide('visible')
    expect(shown()).toBe('late busy quiet empty')
  })
})
