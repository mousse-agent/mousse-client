import { describe, expect, it } from 'vitest'
import type { ComputerLists, ListProject, ListThread, RunState } from '../../src/connection/types'
import { rolledUp } from '../../src/connection/lists'
import { limiter, serializer } from '../../src/connection/turns'
import { archivePlan, batchTargets, outcomeText, pinPlan, unarchiveTargets, unreadTargets } from '../../src/ui/sidebar/batch'
import { mergeLists, threadsAtWork, triageCounts, triageMatches, TRIAGE_FILTERS, withoutUnknownWork, type TriageFilter } from '../../src/ui/sidebar/model'
import { matchingGroups, placeFor, projectGroups } from '../../src/ui/lib/newThread'

const thread = (id: string, extra: Partial<ListThread> = {}): ListThread => ({ id, title: id, createdAt: 1, updatedAt: 1, order: 0, pinned: false, settled: false, started: true, ...extra })
const project = (id: string, name: string, order = 0): ListProject => ({ id, name, order, pinned: false })

function lists(threads: ListThread[], status: ComputerLists['status'] = {}): ComputerLists {
  return { projects: [], threads, chats: [], bots: [], status, receivedAt: 1 }
}

describe('triage filters', () => {
  it('match unread (Done), needs input and working', () => {
    expect(triageMatches('completed', 'unread')).toBe(true)
    expect(triageMatches('failed', 'unread')).toBe(false)
    expect(triageMatches('awaiting_input', 'input')).toBe(true)
    expect(triageMatches('processing', 'working')).toBe(true)
    expect(triageMatches(undefined, 'working')).toBe(false)
    expect(triageMatches(undefined, 'all')).toBe(true)
    const all = [thread('a'), thread('b'), thread('c')]
    expect(triageCounts(all, { a: { state: 'completed' }, b: { state: 'processing' } })).toEqual({ all: 3, idle: 2, unread: 1, input: 0, working: 1, waiting: 0 })
  })
})

describe('threads of an offline computer', () => {
  it('are not at work any more, as far as the phone knows; what waits on the person and what ended stays', () => {
    const all = [thread('away'), thread('near'), thread('asks'), thread('done')]
    const given: ComputerLists = {
      ...lists(all, { away: { state: 'processing', since: 5 }, near: { state: 'processing' }, asks: { state: 'awaiting_input' }, done: { state: 'completed' } }),
      chats: [{ id: 'c', kind: 'direct', name: 'Reviewer', network: false, agents: [], updatedAt: 1, run: { id: 'r', state: 'running', startedAt: 1 } }],
    }
    const shown = withoutUnknownWork(given, (id) => id !== 'near')
    expect(shown.status).toEqual({ near: { state: 'processing' }, asks: { state: 'awaiting_input' }, done: { state: 'completed' } })
    expect([...threadsAtWork(shown)]).toEqual(['near'])
    expect(shown.chats[0]!.run).toBeUndefined()
    expect(withoutUnknownWork(given, () => false)).toBe(given)
  })
})

describe('each chip’s rule', () => {
  const states: (RunState | undefined)[] = [undefined, 'processing', 'waiting', 'awaiting_input', 'completed', 'failed', 'paused']
  const kept = (filter: TriageFilter) => states.filter((state) => triageMatches(state, filter))
  it('All keeps every thread', () => expect(kept('all')).toEqual(states))
  it('Idle keeps what is not Working, Waiting or Needs you: quiet, finished, failed and paused', () => expect(kept('idle')).toEqual([undefined, 'completed', 'failed', 'paused']))
  it('Unread keeps a finished thread not seen yet', () => expect(kept('unread')).toEqual(['completed']))
  it('Needs you keeps a question or an approval for the person', () => expect(kept('input')).toEqual(['awaiting_input']))
  it('Working keeps a running turn', () => expect(kept('working')).toEqual(['processing']))
  it('Waiting keeps a thread blocked on something that is not the person', () => expect(kept('waiting')).toEqual(['waiting']))
  it('lists the chips in the asked order', () => expect([...TRIAGE_FILTERS]).toEqual(['all', 'idle', 'unread', 'input', 'working', 'waiting']))
})

describe('subagents counted, as the desktop rolls them up', () => {
  const family = (own: RunState | undefined, below: (RunState | undefined)[]) => {
    const children = below.map((state, index) => thread(`c${index}`, { parentId: 'p' }))
    const status: ComputerLists['status'] = {}
    if (own) status.p = { state: own }
    below.forEach((state, index) => { if (state) status[`c${index}`] = { state } })
    return rolledUp([thread('p'), ...children], status).p?.state
  }
  it('puts Needs you first, its own or below', () => {
    expect(family('awaiting_input', ['processing'])).toBe('awaiting_input')
    expect(family('processing', ['awaiting_input'])).toBe('awaiting_input')
  })
  it('then Working, then Paused', () => {
    expect(family(undefined, ['processing', 'paused'])).toBe('processing')
    expect(family('completed', ['paused'])).toBe('paused')
  })
  it('turns a finished or quiet thread Waiting while a subagent waits, but not a failed one', () => {
    expect(family('completed', ['waiting'])).toBe('waiting')
    expect(family(undefined, ['waiting'])).toBe('waiting')
    expect(family('failed', ['waiting'])).toBe('failed')
  })
  it('leaves a thread alone when its subagents are done or quiet', () => {
    expect(family('completed', ['completed', undefined])).toBe('completed')
    expect(family(undefined, [undefined])).toBeUndefined()
  })
})

describe('threads at work (Group by status)', () => {
  it('counts a subagent’s work for its parent, unless something below waits for the person', () => {
    const family = [thread('idle'), thread('run'), thread('parent'), thread('child', { parentId: 'parent' }), thread('grandchild', { parentId: 'child' }), thread('asks'), thread('asking', { parentId: 'asks' }), thread('helper', { parentId: 'asks' })]
    const atWork = threadsAtWork(lists(family, rolledUp(family, {
      run: { state: 'processing' },
      grandchild: { state: 'processing' },
      asks: { state: 'processing', since: 5 },
      asking: { state: 'awaiting_input' },
      helper: { state: 'processing' },
    })))
    expect([...atWork].sort()).toEqual(['child', 'grandchild', 'helper', 'parent', 'run'])
  })

  it('counts Waiting as work, as the desktop folds it into Working', () => {
    expect([...threadsAtWork(lists([thread('w'), thread('q')], { w: { state: 'waiting' } }))]).toEqual(['w'])
  })

  it('survives a loop in the parent links', () => {
    const loop = [thread('a', { parentId: 'b' }), thread('b', { parentId: 'a' })]
    expect([...threadsAtWork(lists(loop, rolledUp(loop, { b: { state: 'processing' } })))].sort()).toEqual(['a', 'b'])
  })
})

describe('batch plans across computers', () => {
  const merged = mergeLists([
    { nodeId: 'mac', lists: lists([thread('t1', { pinned: true }), thread('t2'), thread('t3', { settled: true })], { t2: { state: 'processing' } }) },
    { nodeId: 'pc', lists: lists([thread('t1', { pinned: true })], { t1: { state: 'completed' } }) },
  ])
  const all = new Set(merged.threads.map((entry) => entry.id))
  const targets = batchTargets(all, merged)

  it('keeps each thread’s computer and own id, and drops keys that left the lists', () => {
    expect(targets.map((target) => `${target.nodeId}/${target.threadId}`)).toEqual(['mac/t1', 'mac/t2', 'mac/t3', 'pc/t1'])
    expect(batchTargets(new Set(['gone']), merged)).toEqual([])
  })

  it('pins the unpinned ones, or unpins when all are pinned, leaving archived threads out', () => {
    expect(pinPlan(targets)).toMatchObject({ pinned: true, targets: [{ threadId: 't2' }] })
    const pinnedOnly = targets.filter((target) => target.threadId === 't1')
    expect(pinPlan(pinnedOnly).pinned).toBe(false)
    expect(pinPlan(pinnedOnly).targets).toHaveLength(2)
  })

  it('holds working threads apart from the archive and skips archived ones', () => {
    const plan = archivePlan(targets)
    expect(plan.idle.map((target) => `${target.nodeId}/${target.threadId}`)).toEqual(['mac/t1', 'pc/t1'])
    expect(plan.working.map((target) => target.threadId)).toEqual(['t2'])
  })

  it('unarchives only when every picked thread is archived', () => {
    expect(unarchiveTargets(targets)).toEqual([])
    const archived = targets.filter((target) => target.thread.settled)
    expect(unarchiveTargets(archived).map((target) => target.threadId)).toEqual(['t3'])
    expect(unarchiveTargets([])).toEqual([])
  })

  it('marks read only Done threads on computers that offer it', () => {
    expect(unreadTargets(targets, () => true).map((target) => target.nodeId)).toEqual(['pc'])
    expect(unreadTargets(targets, (nodeId) => nodeId === 'mac')).toEqual([])
  })
})

describe('project-first placement', () => {
  const groups = projectGroups([
    { nodeId: 'mac', projects: [project('m1', 'mousse', 1), project('m2', 'Website', 0)] },
    { nodeId: 'pc', projects: [project('p1', 'Mousse '), project('p2', 'notes', 1)] },
  ])

  it('groups projects of the same name case-insensitively, in computer then project order', () => {
    expect(groups.map((group) => [group.name, group.places.map((place) => `${place.nodeId}/${place.projectId}`)])).toEqual([
      ['Website', ['mac/m2']],
      ['mousse', ['mac/m1', 'pc/p1']],
      ['notes', ['pc/p2']],
    ])
  })

  it('keeps two projects of one name on the same computer as separate choices', () => {
    const twice = projectGroups([{ nodeId: 'mac', projects: [project('a1', 'app', 0), project('a2', 'App', 1)] }, { nodeId: 'pc', projects: [project('b1', 'app')] }])
    expect(twice.map((group) => group.places.map((place) => `${place.nodeId}/${place.projectId}`))).toEqual([['mac/a1', 'pc/b1'], ['mac/a2']])
    expect(new Set(twice.map((group) => group.key)).size).toBe(2)
  })

  it('finds projects by name, and by computer only where the rows name one', () => {
    const found = (typed: string, computer: (nodeId: string) => string | undefined) => matchingGroups(groups, typed, computer).map((group) => group.name)
    const named = (nodeId: string) => ({ mac: 'Studio Mac', pc: 'Office PC' })[nodeId]
    expect(found(' WEB', named)).toEqual(['Website'])
    expect(found('office', named)).toEqual(['mousse', 'notes'])
    expect(found('mac', () => undefined)).toEqual([])
    expect(found('  ', named)).toEqual(['Website', 'mousse', 'notes'])
  })

  it('prefers an online computer: the one last used for the project, then the current one, then any; offline ones only when none is online', () => {
    const mousse = groups[1]!
    const online = new Set(['mac', 'pc'])
    expect(placeFor(mousse, { lastUsed: 'pc', current: 'mac', online })).toEqual({ nodeId: 'pc', projectId: 'p1' })
    expect(placeFor(mousse, { current: 'pc', online })).toEqual({ nodeId: 'pc', projectId: 'p1' })
    expect(placeFor(mousse, { lastUsed: 'pc', current: 'pc', online: new Set(['mac']) })).toEqual({ nodeId: 'mac', projectId: 'm1' })
    expect(placeFor(mousse, { lastUsed: 'pc', online: new Set() })).toEqual({ nodeId: 'pc', projectId: 'p1' })
    expect(placeFor(mousse, { online: new Set() })).toEqual({ nodeId: 'mac', projectId: 'm1' })
  })
})

describe('running a batch', () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('keeps at most the limit in flight on one computer', async () => {
    const limit = limiter(2)
    let active = 0
    let most = 0
    const releases: Array<() => void> = []
    const jobs = Array.from({ length: 5 }, () => limit(async () => {
      active += 1
      most = Math.max(most, active)
      await new Promise<void>((resolve) => releases.push(resolve))
      active -= 1
    }))
    for (let round = 0; round < 5; round += 1) { await tick(); releases.shift()?.() }
    await tick()
    while (releases.length) { releases.shift()!(); await tick() }
    await Promise.all(jobs)
    expect(most).toBe(2)
  })

  it('hands a finished job’s slot to the next waiter, never to a newcomer as well', async () => {
    const limit = limiter(1)
    let active = 0
    let most = 0
    const job = () => limit(async () => {
      active += 1
      most = Math.max(most, active)
      await tick()
      active -= 1
    })
    const first = job()
    const waiter = job()
    await first
    // Arrives just as the waiter is woken: it must wait too.
    const newcomer = job()
    await Promise.all([waiter, newcomer])
    expect(most).toBe(1)
  })

  it('runs one thread’s changes in the order asked, even after a failure', async () => {
    const inTurn = serializer()
    const order: string[] = []
    let release!: () => void
    const first = inTurn('t', () => new Promise<void>((resolve) => { release = resolve }).then(() => { order.push('archive'); throw new Error('no') }))
    const second = inTurn('t', async () => { order.push('unarchive') })
    const other = inTurn('u', async () => { order.push('other') })
    await other
    expect(order).toEqual(['other'])
    release()
    await expect(first).rejects.toThrow('no')
    await second
    expect(order).toEqual(['other', 'archive', 'unarchive'])
  })

  it('groups refusals by reason with their counts', () => {
    expect(outcomeText('Archived', 2, ['Offline.', 'Offline.', 'Disk full'])).toBe('Archived: 2 threads. 2 threads didn’t change: Offline. 1 thread didn’t change: Disk full.')
    expect(outcomeText('Pinned', 0, ['Offline.'])).toBe('1 thread didn’t change: Offline.')
  })
})
