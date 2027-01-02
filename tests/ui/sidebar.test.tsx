import { beforeEach, describe, expect, it, afterEach, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within, act } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { chatPreview, hiddenLabel, matchesThreadShow, mergedKey, mergeLists, projectHue, projectInitials, saveGroupByStatus, sidebarModel, splitKey, threadAge } from '../../src/ui/sidebar/model'
import { botGroupTime } from '../../src/ui/bots/messageGroups'
import { ARCHIVED_REFRESH_MS, Sidebar } from '../../src/ui/sidebar/Sidebar'
import type { ComputerLists } from '../../src/connection/types'

const pullRequest = (number: number, state: 'open' | 'merged', checkCounts?: { passed: number; failed: number; pending: number; waiting: number; total: number }) => ({ number, url: `https://github.com/acme/notes/pull/${number}`, nameWithOwner: 'acme/notes', state, ...(checkCounts ? { checkCounts } : {}) })

describe('sidebar', () => {
  beforeEach(() => installMatchMedia())

  const computer = [{ name: 'home' as const }]

  describe('thread list', () => {
    it('has Threads (as a list or by project), Bots and Groups tabs that all work', async () => {
      renderApp({ signedIn: true, routes: computer })
      const tabs = await screen.findByRole('tablist', { name: 'Home' })
      const threadsTab = within(tabs).getByRole('tab', { name: 'Threads' })
      expect(threadsTab).toHaveAttribute('aria-selected', 'true')
      // The tabs are icons: their names are read, not shown.
      expect(threadsTab).toHaveTextContent('')

      // Threads: flat cards with the desktop's statuses; settled threads are folded away.
      await screen.findByText('Relay reconnect backoff')
      // A working thread is in the Working section, which starts closed.
      fireEvent.click(screen.getByRole('button', { name: /^Working · / }))
      const working = screen.getByText('Phone app redesign').closest('button')!
      expect(within(working).getByLabelText(/^Working/)).toBeInTheDocument()
      expect(within(screen.getByText('Relay reconnect backoff').closest('button')!).getByLabelText('Done')).toBeInTheDocument()
      // An open secret request wins over a plain Waiting, in words on the card.
      const secret = screen.getByText('Fetch extra Kokoro voices on first use').closest('button')!
      expect(within(secret).getByLabelText('Waiting for your secret')).toBeInTheDocument()
      expect(within(secret).getByText('Waiting for your secret')).toBeInTheDocument()
      expect(screen.queryByText('Swap lucide for Hugeicons')).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: /Archived/ }))
      expect(screen.getByText('Swap lucide for Hugeicons')).toBeInTheDocument()

      // Projects: the search row's swap button groups the threads by project; tap a project to see its threads.
      fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
      expect(threadsTab).toHaveAttribute('aria-selected', 'true')
      const project = screen.getByRole('button', { name: /^mousse Studio Mac( \d+)?$/ })
      expect(project).toHaveAttribute('aria-expanded', 'false')
      fireEvent.click(project)
      expect(project).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByText('Relay reconnect backoff')).toBeInTheDocument()

      // Groups: also the group chats of the computers.
      fireEvent.click(within(tabs).getByRole('tab', { name: 'Groups' }))
      expect(screen.getByText('Release crew')).toBeInTheDocument()
      expect(screen.getByText('Space conversation')).toBeInTheDocument()
      fireEvent.click(screen.getByText('Team space'))
      // A note that comes and goes: a toast over the dock, not a line under the search.
      const note = await screen.findByText(/is a Space conversation/)
      expect(screen.getByRole('region', { name: 'Notifications' })).toContainElement(note)
      // Bots: bots and direct chats; a chat opens in the thread view.
      fireEvent.click(within(tabs).getByRole('tab', { name: 'Bots' }))
      expect(screen.queryByText('Release crew')).toBeNull()
      expect(screen.queryByRole('region', { name: 'Groups' })).toBeNull()
      fireEvent.click(screen.getByText('Reviewer'))
      expect(await screen.findByRole('heading', { name: 'Reviewer' })).toBeInTheDocument()
      expect(screen.getByText('Chat · Studio Mac')).toBeInTheDocument()
    })

    it('goes back to the lists without reconnecting or reloading', async () => {
      renderApp({ signedIn: true, routes: computer, latencyMs: 30 })
      fireEvent.click(await screen.findByText('Landing page copy'))
      expect(await screen.findByRole('heading', { name: 'Landing page copy' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
      // Drawn straight from the store: no spinner, no "Connecting".
      expect(screen.getByText('Landing page copy')).toBeInTheDocument()
      expect(screen.queryByText(/Connecting to/)).not.toBeInTheDocument()
      expect(screen.queryByRole('status', { name: /Loading/ })).not.toBeInTheDocument()
    })

    it('updates a thread status live when a reply runs and finishes', async () => {
      renderApp({ signedIn: true, routes: computer })
      fireEvent.click(await screen.findByText('Landing page copy'))
      const field = await screen.findByLabelText('Message')
      await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
      fireEvent.change(field, { target: { value: 'Tighten the hero copy' } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await screen.findByText('Tighten the hero copy')
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
      // At work, it folds into the Working section; once done, it is back among the others.
      fireEvent.click(await screen.findByRole('button', { name: /^Working · / }))
      const card = () => screen.getByText('Landing page copy').closest('button')!
      await waitFor(() => expect(within(card()).getByLabelText(/^Working/)).toBeInTheDocument())
      expect(card().closest('.m-sb-section')).not.toBeNull()
      await waitFor(() => expect(within(card()).getByLabelText('Done')).toBeInTheDocument(), { timeout: 4000 })
      expect(card().closest('.m-sb-section')).toBeNull()
    })
  })

  describe('sidebar model', () => {
    const lists: ComputerLists = {
      projects: [{ id: 'p', name: 'mousse-client', order: 0, pinned: false }],
      threads: [
        { id: 'b', title: 'Second', projectId: 'p', createdAt: 0, updatedAt: 0, order: 2, pinned: false, settled: false, started: true },
        { id: 'a', title: 'First', projectId: 'p', createdAt: 0, updatedAt: 0, order: 1, pinned: false, settled: false, started: true },
        { id: 'draft', title: 'New thread', createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: false },
        { id: 'chat', title: 'Reviewer', createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true },
        { id: 'loose', title: 'Loose', createdAt: 0, updatedAt: 0, order: 3, pinned: false, settled: false, started: true },
      ],
      chats: [{ id: 'c', kind: 'direct', name: 'Reviewer', threadId: 'chat', network: false, agents: ['Reviewer'], updatedAt: 0 }],
      bots: [],
      status: {},
      receivedAt: 0,
    }

    it('orders threads like the desktop and hides drafts and chat threads', () => {
      const model = sidebarModel(lists)
      expect(model.threads.map((thread) => thread.id)).toEqual(['a', 'b', 'loose'])
      expect(model.byProject.get('p')!.map((thread) => thread.id)).toEqual(['a', 'b'])
      expect(model.standalone.map((thread) => thread.id)).toEqual(['loose'])
      expect(sidebarModel(lists, 'sec').threads.map((thread) => thread.id)).toEqual(['b'])
    })

    it('leaves out subagents under a listed parent and side chats, like the desktop', () => {
      const thread = { createdAt: 0, updatedAt: 0, pinned: false, settled: false, started: true }
      const model = sidebarModel({
        ...lists,
        threads: [
          ...lists.threads,
          { ...thread, id: 'sub', title: 'API reviewer', projectId: 'p', order: 4, parentId: 'a' },
          { ...thread, id: 'orphan', title: 'Orphan', order: 5, parentId: 'gone' },
          { ...thread, id: 'side', title: 'Side chat', order: 6, sideChat: true },
        ],
      })
      expect(model.threads.map((entry) => entry.id)).toEqual(['a', 'b', 'loose', 'orphan'])
      expect(model.byProject.get('p')!.map((entry) => entry.id)).toEqual(['a', 'b'])
    })

    it('formats like the desktop', () => {
      const now = 10 * 86_400_000
      expect(threadAge(now - 10_000, now)).toBe('now')
      expect(threadAge(now - 5 * 60_000, now)).toBe('5m')
      expect(threadAge(now - 30 * 3_600_000, now)).toBe('30h')
      expect(threadAge(now - 3 * 86_400_000, now)).toBe('3d')
      expect(projectInitials('mousse-client')).toBe('MC')
      expect(projectInitials('mousse')).toBe('MO')
      expect(chatPreview({ ...lists.chats[0], run: { id: 'r', state: 'running', startedAt: 0 } })).toBe('Working…')
      expect(chatPreview({ ...lists.chats[0], network: true })).toBe('Space conversation')
      expect(chatPreview(lists.chats[0])).toBe('1 agent')
    })

    it("names the computer on a thread's row by the rule of every row: with one computer paired, none does", () => {
      const one: ComputerLists = {
        projects: [{ id: 'p', name: 'notes', order: 0, pinned: false }],
        threads: [{ id: 't', title: 'Only thread', projectId: 'p', createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: false, started: true, pullRequests: [pullRequest(1, 'merged'), pullRequest(2, 'open', { passed: 3, failed: 1, pending: 0, waiting: 0, total: 4 })] }],
        chats: [{ id: 'c', kind: 'direct', name: 'Reviewer', threadId: 'ct', network: false, agents: ['Reviewer'], updatedAt: 0 }],
        bots: [],
        status: {},
        receivedAt: 0,
      }
      const where = () => ({ name: 'animatrix-k', offline: false })
      const { unmount } = render(<Sidebar lists={one} tab="threads" order="recent" threadComputerOf={where} onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={() => {}} />)
      expect(screen.queryByText(/animatrix-k/)).not.toBeInTheDocument()
      const row = screen.getByText('Only thread').closest('button')!
      // The open one, whose checks failed, is what the mark is of.
      const mark = within(row).getByRole('img', { name: '2 pull requests, 1 open, 1 merged, 1 check failed' })
      expect(mark).toHaveTextContent('2')
      expect([...mark.children].map((icon) => (icon as HTMLElement | SVGElement).dataset)).toEqual([{ checks: 'failing' }, { tone: 'passing' }].map((data) => expect.objectContaining(data)))
      unmount()
      const named = render(<Sidebar lists={one} tab="threads" order="recent" computerOf={where} threadComputerOf={where} onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={() => {}} />)
      expect(within(screen.getByText('Only thread').closest('button')!).getByTitle('Runs on animatrix-k')).toHaveTextContent('animatrix-k')
      named.unmount()
      render(<Sidebar lists={one} tab="chats" threadComputerOf={where} onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={() => {}} />)
      expect(screen.queryByText(/animatrix-k/)).not.toBeInTheDocument()
    })

    it("writes a thread's row as a bot's: title, project, then computer, with the clock today and the day before that", () => {
      vi.useFakeTimers({ now: new Date(2026, 5, 10, 15, 0) })
      try {
        const at = (day: number, hour: number) => new Date(2026, 5, day, hour, 4).getTime()
        const thread = (id: string, updatedAt: number, title: string) => ({ id, title, projectId: 'p', createdAt: 0, updatedAt, order: 0, pinned: false, settled: false, started: true })
        const bot = (id: string, when: number, name: string) => ({ id, name, description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, last: { text: 'Done.', at: new Date(when).toISOString(), author: 'bot' } }) as unknown as ComputerLists['bots'][number]
        const times = [at(10, 13), at(9, 13), at(3, 13)]
        const lists: ComputerLists = {
          projects: [{ id: 'p', name: 'notes', order: 0, pinned: false }],
          threads: [...times.map((when, index) => thread(`t${index}`, when, `Thread ${index}`)), thread('busy', at(10, 14), 'Busy thread'), thread('undated', 0, 'Undated thread')],
          chats: [],
          bots: times.map((when, index) => bot(`b${index}`, when, `Bot ${index}`)),
          status: { busy: { state: 'processing', since: at(10, 12) }, undated: { state: 'processing' } },
          receivedAt: 0,
        }
        saveGroupByStatus(false)
        const where = () => ({ name: 'Office PC', system: 'windows' as const })
        const show = (tab: 'threads' | 'chats') => render(<Sidebar lists={lists} tab={tab} order="recent" computerOf={where} onOpenThread={() => {}} onOpenChat={() => {}} onOpenBot={() => {}} />)
        const time = (row: HTMLElement) => row.querySelector('.bot-row-time')!.textContent
        const list = show('threads')
        const row = (title: string) => screen.getByText(title).closest('button')!
        const threadTimes = [0, 1, 2].map((index) => time(row(`Thread ${index}`)))
        expect(row('Thread 1')).toHaveTextContent(/^NOThread 1YesterdaynotesOffice PC$/)
        // A working thread's time is that of its last message, as in the other rows; how long it works is in words.
        expect(time(row('Busy thread'))).toBe(botGroupTime(new Date(at(10, 14)).toISOString()))
        expect(within(row('Busy thread')).getByLabelText('Working 3h')).toBeInTheDocument()
        expect(row('Busy thread').querySelector('.m-sb-card__working')).toHaveTextContent('Working 3h')
        expect(row('Thread 0').querySelector('.m-sb-card__working')).toBeNull()
        // Without a time it still says that it works, and shows none.
        expect(within(row('Undated thread')).getByLabelText('Working')).toBeInTheDocument()
        expect(row('Undated thread').querySelector('.bot-row-time')).toBeNull()
        list.unmount()
        show('chats')
        expect(threadTimes).toEqual([0, 1, 2].map((index) => time(screen.getByRole('button', { name: `Message Bot ${index}` }))))
        expect(threadTimes[0]).toBe(botGroupTime(new Date(times[0]!).toISOString()))
        expect(threadTimes[1]).toBe('Yesterday')
      } finally {
        saveGroupByStatus(true)
        vi.useRealTimers()
      }
    })

    it('merges several computers into one list ordered by recent activity, pinned first', () => {
      const other: ComputerLists = {
        projects: [{ id: 'p', name: 'notes', order: 0, pinned: false }],
        threads: [
          { id: 'a', title: 'Newest', projectId: 'p', createdAt: 0, updatedAt: 50, order: 9, pinned: false, settled: false, started: true },
        ],
        chats: [],
        bots: [],
        status: { a: { state: 'processing' } },
        receivedAt: 7,
      }
      const dated = { ...lists, threads: lists.threads.map((thread, index) => ({ ...thread, updatedAt: index * 10, pinned: thread.id === 'loose' })) }
      const merged = mergeLists([{ nodeId: 'n1', lists: dated }, { nodeId: 'n2', lists: other }])
      // The same thread id on two computers stays two threads.
      expect(merged.threads.filter((thread) => splitKey(thread.id)?.id === 'a')).toHaveLength(2)
      expect(merged.status[mergedKey('n2', 'a')]).toEqual({ state: 'processing' })
      expect(merged.status[mergedKey('n1', 'a')]).toBeUndefined()
      expect(merged.chats[0].threadId).toBe(mergedKey('n1', 'chat'))
      expect(projectHue(mergedKey('n1', 'p'))).toBe(projectHue('p'))
      const model = sidebarModel(merged, '', 'recent')
      expect(model.threads.map((thread) => thread.id)).toEqual([mergedKey('n1', 'loose'), mergedKey('n2', 'a'), mergedKey('n1', 'a'), mergedKey('n1', 'b')])
      // Each computer's project keeps its own threads in the desktop order.
      expect(model.byProject.get(mergedKey('n1', 'p'))!.map((thread) => splitKey(thread.id)?.id)).toEqual(['a', 'b'])
      expect(merged.projects.map((project) => project.name)).toEqual(['mousse-client', 'notes'])
    })
  })
})

describe('sidebarPaging', () => {
  // Only the observers the test fires report an element on screen.
  const observers: { callback: IntersectionObserverCallback; nodes: Element[] }[] = []
  class FakeObserver {
    nodes: Element[] = []
    constructor(public callback: IntersectionObserverCallback) { observers.push(this) }
    observe(node: Element) { this.nodes.push(node) }
    disconnect() { this.nodes = [] }
    unobserve() {}
    takeRecords() { return [] }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    observers.length = 0
  })

  describe('Chats tab', () => {
    it('draws Recent 30 rows at a time, adding more as the reader nears the end', () => {
      vi.stubGlobal('IntersectionObserver', FakeObserver)
      const lists: ComputerLists = {
        projects: [],
        threads: [],
        chats: Array.from({ length: 70 }, (_, index) => ({ id: `c${index}`, kind: 'direct' as const, name: `Chat ${index}`, threadId: `t${index}`, network: false, agents: ['A'], updatedAt: 1000 - index })),
        bots: [],
        status: {},
        receivedAt: 0,
      }
      render(<Sidebar lists={lists} tab="chats" onOpenThread={() => {}} onOpenChat={() => {}} onNewThread={() => {}} />)
      expect(screen.getAllByText(/^Chat \d+$/)).toHaveLength(30)
      const more = () => {
        const sentinel = document.querySelector('.m-sb-more')!
        const observer = observers.find((entry) => entry.nodes.includes(sentinel))!
        act(() => observer.callback([{ isIntersecting: true, target: sentinel } as IntersectionObserverEntry], observer as unknown as IntersectionObserver))
      }
      more()
      expect(screen.getAllByText(/^Chat \d+$/)).toHaveLength(60)
      more()
      expect(screen.getAllByText(/^Chat \d+$/)).toHaveLength(70)
      expect(document.querySelector('.m-sb-more')).toBeNull()
    })
  })
})

describe('bot threads', () => {
  const row = { createdAt: 0, updatedAt: 0, pinned: false, settled: false, started: true }
  const bot = (id: string, name: string) => ({ id, name, description: '', look: {}, state: 'idle', stateText: 'Idle', unread: 0, createdAt: '' }) as unknown as ComputerLists['bots'][number]
  const one: ComputerLists = {
    projects: [{ id: 'p', name: 'proj', order: 0, pinned: false }],
    threads: [
      { id: 'mine', title: 'Mine thread', projectId: 'p', order: 0, ...row },
      { id: 'vb', title: 'Bot thread', projectId: 'p', order: 1, startedByBot: { botId: 'b1', name: 'Scout' }, ...row },
      { id: 'am', title: 'Manager thread', projectId: 'p', order: 2, automationManager: true, ...row },
      { id: 'as', title: 'Answered thread', order: 3, answeredAs: { botId: 'b2', name: 'Helper' }, ...row },
    ],
    chats: [],
    bots: [bot('b1', 'Scout'), bot('b2', 'Helper')],
    status: {},
    receivedAt: 0,
  }
  const titles = ['Mine thread', 'Bot thread', 'Manager thread', 'Answered thread']
  const shown = () => titles.filter((title) => screen.queryByText(title))
  const pick = (section: string, name: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^Filter threads/ }))
    fireEvent.click(within(screen.getByRole('menu', { name: section })).getByRole('menuitemradio', { name: new RegExp(`^${name}`) }))
  }

  it('matches the desktop filter rules', () => {
    expect(one.threads.map((thread) => matchesThreadShow(thread))).toEqual([true, true, true, true])
    expect(one.threads.map((thread) => matchesThreadShow(thread, 'bots'))).toEqual([false, true, false, false])
    expect(one.threads.map((thread) => matchesThreadShow(thread, 'mine', 'b2'))).toEqual([false, false, false, true])
  })

  it('leaves the Automation manager thread out, and picks bot threads or one bot', () => {
    render(<Sidebar lists={one} tab="threads" onOpenThread={() => {}} onOpenChat={() => {}} />)
    expect(shown()).toEqual(['Mine thread', 'Bot thread', 'Answered thread'])

    pick('Show', 'Bot threads')
    expect(shown()).toEqual(['Bot thread'])
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter: Bot threads' }))
    expect(shown()).toEqual(['Mine thread', 'Bot thread', 'Answered thread'])

    pick('Bot', 'Helper')
    expect(shown()).toEqual(['Answered thread'])
    expect(screen.getByRole('button', { name: 'Clear filter: Helper' })).toBeInTheDocument()
  })

  it('matches a picked bot across merged computers', () => {
    const merged = mergeLists([{ nodeId: 'n1', lists: one }, { nodeId: 'n2', lists: { ...one, projects: [], threads: [{ id: 'x', title: 'Other computer thread', order: 0, startedByBot: { botId: 'b1', name: 'Scout' }, ...row }], bots: [] } }])
    expect(merged.threads.find((thread) => thread.id === mergedKey('n1', 'vb'))!.startedByBot!.botId).toBe(mergedKey('n1', 'b1'))
    render(<Sidebar lists={merged} tab="threads" onOpenThread={() => {}} onOpenChat={() => {}} />)
    pick('Bot', 'Scout')
    expect(shown()).toEqual(['Bot thread'])
    expect(screen.queryByText('Other computer thread')).not.toBeInTheDocument()
  })
})

describe('threads archived long ago', () => {
  it('are read again while Archived or a search shows them, so one deleted on its computer goes', () => {
    vi.useFakeTimers()
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    try {
      const lists: ComputerLists = { projects: [], threads: [], chats: [], bots: [], status: {}, receivedAt: 0 }
      const read = vi.fn()
      render(<Sidebar lists={lists} tab="threads" onOpenThread={() => {}} onOpenChat={() => {}} onArchived={read} />)
      const wait = () => act(() => vi.advanceTimersByTime(ARCHIVED_REFRESH_MS))
      wait()
      expect(read).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: /Archived/ }))
      expect(read).toHaveBeenCalledTimes(1)
      wait()
      expect(read).toHaveBeenCalledTimes(2)
      // Not while the app is in the background.
      visible.mockReturnValue('hidden')
      wait()
      expect(read).toHaveBeenCalledTimes(2)
      visible.mockReturnValue('visible')
      fireEvent.click(screen.getByRole('button', { name: /Archived/ }))
      wait()
      expect(read).toHaveBeenCalledTimes(2)
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'relay' } })
      wait()
      expect(read).toHaveBeenCalledTimes(4)
    } finally {
      visible.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('user-muted and user-hidden threads', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z')
  const base = { createdAt: now, updatedAt: now, pinned: false, settled: false, started: true }
  const lists: ComputerLists = {
    projects: [{ id: 'p', name: 'proj', order: 0, pinned: false }],
    threads: [
      { id: 'normal', title: 'Normal thread', projectId: 'p', order: 0, ...base },
      { id: 'muted', title: 'Muted thread', projectId: 'p', order: 1, muted: true, ...base },
      { id: 'h-until', title: 'Snoozed thread', projectId: 'p', order: 2, hide: { mode: 'until', until: '2026-12-20T15:00:00.000Z' }, ...base },
      { id: 'h-expired', title: 'Returned thread', projectId: 'p', order: 3, hide: { mode: 'until', until: '2026-12-20T11:00:00.000Z' }, ...base },
      { id: 'h-reply', title: 'Reply hidden thread', projectId: 'p', order: 4, hide: { mode: 'until_reply' }, ...base },
      { id: 'h-forever', title: 'Forever hidden thread', projectId: 'p', order: 5, hide: { mode: 'forever' }, ...base },
    ],
    chats: [],
    bots: [],
    status: {},
    receivedAt: now,
  }

  it('excludes user-hidden threads from default Threads and Projects lists while expired hides reappear', () => {
    const model = sidebarModel(lists, '', 'desktop', now)
    expect(model.threads.map((thread) => thread.id)).toEqual(['normal', 'muted', 'h-expired'])
    expect(model.byProject.get('p')!.map((thread) => thread.id)).toEqual(['normal', 'muted', 'h-expired'])
    expect(model.hidden.map((thread) => thread.id)).toEqual(['h-until', 'h-reply', 'h-forever'])
    expect(hiddenLabel({ hide: { mode: 'until', until: '2026-12-20T15:00:00.000Z' } }, 'short', now)).toBe('Hidden for 3h')
    expect(hiddenLabel({ hide: { mode: 'until', until: '2026-12-20T15:00:00.000Z' } }, 'long', now)).toBe('Hidden for 3 hours')
    expect(hiddenLabel({ hide: { mode: 'until_reply' } }, 'short', now)).toBe('Hidden until reply')
    expect(hiddenLabel({ hide: { mode: 'forever' } }, 'short', now)).toBe('Hidden')
  })

  it('shows muted icon, toggles Hidden section with labels, and finds hidden threads when searching', () => {
    vi.setSystemTime(now)
    try {
      render(<Sidebar lists={lists} tab="threads" onOpenThread={() => {}} onOpenChat={() => {}} />)
      // Muted row has BellOff icon.
      expect(within(screen.getByText('Muted thread').closest('button')!).getByLabelText('Muted')).toBeInTheDocument()
      // Hidden threads are not in the main list.
      expect(screen.queryByText('Snoozed thread')).not.toBeInTheDocument()
      expect(screen.queryByText('Reply hidden thread')).not.toBeInTheDocument()
      expect(screen.queryByText('Forever hidden thread')).not.toBeInTheDocument()

      // Expand Hidden toggle.
      fireEvent.click(screen.getByRole('button', { name: /^Hidden\s*3$/ }))
      expect(within(screen.getByText('Snoozed thread').closest('button')!).getByText('Hidden for 3h')).toBeInTheDocument()
      expect(within(screen.getByText('Reply hidden thread').closest('button')!).getByText('Hidden until reply')).toBeInTheDocument()
      expect(within(screen.getByText('Forever hidden thread').closest('button')!).getByText('Hidden')).toBeInTheDocument()

      // Collapse Hidden, then search reveals matching hidden thread.
      fireEvent.click(screen.getByRole('button', { name: /^Hidden\s*3$/ }))
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Snoozed' } })
      expect(screen.getByText('Snoozed thread')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
