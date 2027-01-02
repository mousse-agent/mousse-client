// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ChatItem, ChatToolCall } from '../../src/connection/types'
import {
  answerTitle,
  answerViews,
  describeTurnProgress,
  groupTurns,
  diffLines,
  diffStats,
  editDiff,
  foldTurnWork,
  formatWorkedFor,
  formatWorkingFor,
  groupLabel,
  hunks,
  mcpArgs,
  mcpTitle,
  plainResultText,
  progressWords,
  searchLabels,
  searchResults,
  segmentReplies,
  runningFrom,
  settleFinishedTurn,
  turnSections,
  workedMs,
  subagentReport,
  subagentStarted,
  subagentState,
  thoughtHeadline,
  toolFailed,
  toolState,
  turnEdits,
  workGroupHeading,
  workGroupIcon,
  workGroupTitle,
} from '../../src/ui/timeline/format'
import { mousseToolLabels, mousseToolOf, mousseToolSubject, webSearchSites } from '../../src/ui/timeline/mousseTools'

const tool = (name: string, extra: Partial<ChatToolCall> = {}): ChatToolCall => ({ name, title: name, summary: '', details: [], input: {}, ...extra })
const item = (id: string, extra: Partial<ChatItem>): ChatItem => ({ id, role: 'assistant', text: '', createdAt: 0, status: 'done', ...extra })

describe('timeline format', () => {
  it('diffs lines and keeps context around changes', () => {
    const lines = diffLines('a\nb\nc\nd', 'a\nB\nc\nd\ne')
    expect(lines).toEqual([
      { type: 'context', text: 'a' },
      { type: 'remove', text: 'b' },
      { type: 'add', text: 'B' },
      { type: 'context', text: 'c' },
      { type: 'context', text: 'd' },
      { type: 'add', text: 'e' },
    ])
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1 })
    const long = diffLines(Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n'), Array.from({ length: 20 }, (_, i) => (i === 10 ? 'X' : `l${i}`)).join('\n'))
    const shown = hunks(long, 2)
    expect(shown[0]).toBeNull()
    expect(shown.filter(Boolean)).toHaveLength(6)
  })

  it('reads edits from every provider shape', () => {
    expect(diffStats(editDiff(tool('Edit', { input: { file_path: 'a', old_string: 'x\ny', new_string: 'x\nz\nw' } })))).toEqual({ added: 2, removed: 1 })
    expect(diffStats(editDiff(tool('Edit', { input: { path: 'a', edits: [{ oldText: 'p', newText: 'q' }] } })))).toEqual({ added: 1, removed: 1 })
    expect(diffStats(editDiff(tool('Write', { input: { file_path: 'a', content: 'one\ntwo\n' } })))).toEqual({ added: 2, removed: 0 })
    expect(diffStats(editDiff(tool('Edit', { output: { structuredPatch: [{ lines: [' a', '-b', '+c', '+d'] }] } })))).toEqual({ added: 2, removed: 1 })
  })

  it('labels searches, MCP calls and thoughts like the desktop', () => {
    const grep = tool('Grep', { input: { pattern: 'TODO' }, output: 'a.ts\nb.ts' })
    expect(searchResults(grep).count).toBe(2)
    expect(searchLabels(grep, 2)).toEqual({ done: 'Found 2 results', detail: 'Grep “TODO”' })
    expect(searchLabels(tool('Glob'), 0).done).toBe('No matches')
    const mcp = tool('Mcp', { rawName: 'list_issues', input: { repo: 'r', query: 'bug', extra: 1 } })
    expect(mcpTitle(mcp, 'running')).toBe('Listing issues')
    expect(mcpTitle(mcp, 'done')).toBe('Listed issues')
    expect(mcpTitle(mcp, 'interrupted')).toBe('List issues interrupted')
    expect(mcpArgs(mcp.input)).toBe('query: bug  repo: r')
    expect(thoughtHeadline('## **Checking** the `relay`\nmore')).toBe('Checking the relay')
  })

  it('groups activity runs and counts the turn edits', () => {
    const replies = [
      item('t1', { kind: 'thinking', text: 'Looking around' }),
      item('r1', { kind: 'tool', role: 'tool', tool: tool('Read') }),
      item('m1', { kind: 'message', text: 'Found it' }),
      item('e1', { kind: 'tool', role: 'tool', tool: tool('Edit', { input: { file_path: '/w/src/a.ts', old_string: 'a', new_string: 'b' } }) }),
      item('q1', { kind: 'tool', role: 'tool', tool: tool('Question') }),
    ]
    const segments = segmentReplies(replies)
    expect(segments.map((segment) => (segment.kind === 'item' ? segment.item.id : segment.items.map((entry) => entry.id)))).toEqual([['t1', 'r1'], 'm1', 'e1', 'q1'])
    expect(groupLabel(replies.slice(0, 2))).toBe('Looking around')
    // While the turn runs, a running call folds into a group even alone.
    const running = item('e2', { kind: 'tool', role: 'tool', status: 'streaming', tool: tool('Bash', { input: { command: 'make' } }) })
    expect(segmentReplies([running], true)[0].kind).toBe('group')
    expect(segmentReplies([running], false)[0].kind).toBe('item')
    expect(turnEdits(replies)).toEqual({ files: [{ path: 'src/a.ts', added: 1, removed: 1 }], added: 1, removed: 1 })
  })

  it('formats work time and tool states', () => {
    expect(formatWorkingFor(65_000)).toBe('Working · 1m 5s')
    expect(formatWorkedFor(126_000)).toBe('Worked for 2m 6s')
    expect(formatWorkedFor(3_600_000)).toBe('Worked for 1h')
    expect(formatWorkedFor(3_725_000)).toBe('Worked for 1h 2m')
    expect(formatWorkedFor(400)).toBe('Worked for <1s')
    const running = item('x', { status: 'streaming', tool: tool('Bash') })
    expect(toolState(running, true)).toBe('running')
    expect(toolState(running, false)).toBe('interrupted')
    expect(toolState(item('y', { tool: tool('Bash', { output: { success: false } }) }), false)).toBe('error')
    // A call the runtime stopped part way is interrupted, live or not, and is no failure even with an exit code.
    const stopped = item('st', { kind: 'tool', tool: tool('Bash', { interrupted: true, output: { stdout: '', exitCode: 130 } }) })
    expect(toolState(stopped, true)).toBe('interrupted')
    expect(toolFailed(stopped)).toBe(false)
    // Stopped is stopped whatever the output says, as `toolFailed` reads it.
    const stoppedSearch = item('ss', { kind: 'tool', tool: tool('Grep', { interrupted: true, output: { success: false } }) })
    expect(toolState(stoppedSearch, false)).toBe('interrupted')
    expect(toolFailed(stoppedSearch)).toBe(false)
  })

  it('titles work groups by what they did and folds a finished turn', () => {
    const call = (id: string, name: string, input: Record<string, unknown> = {}) => item(id, { kind: 'tool', role: 'tool', tool: tool(name, { input }) })
    expect(workGroupTitle([item('t', { kind: 'thinking', text: 'Hmm' }), call('a', 'Read', { file_path: 'x' }), call('b', 'Read', { file_path: 'x' }), call('c', 'Bash')])).toBe(
      'Read 1 file and ran 1 command',
    )
    expect(workGroupTitle([call('a', 'Edit'), call('b', 'Bash'), call('c', 'Read'), call('d', 'Grep'), call('e', 'Grep')])).toBe(
      'Edited 1 file, ran 1 command and 3 other actions',
    )
    expect(workGroupTitle([call('a', 'Grep'), call('b', 'Glob'), call('c', 'WebSearch')])).toBe('Searched code twice and searched the web once')
    expect(workGroupTitle([item('t', { kind: 'thinking', text: '**Plan** it' })])).toBe('Plan it')
    expect(workGroupIcon([call('a', 'Bash'), call('b', 'Bash')])).toBe('Bash')
    expect(workGroupIcon([call('a', 'Bash'), call('b', 'Read')])).toBeUndefined()
    // A thought before the last call heads the group, with a tag of what the calls did.
    expect(workGroupHeading([item('t', { kind: 'thinking', text: '**Checking** the relay' }), call('a', 'Bash'), call('b', 'Bash')])).toEqual({
      title: 'Checking the relay',
      summary: 'Ran 2 commands',
      thought: true,
    })
    expect(workGroupHeading([item('t', { kind: 'thinking', text: 'Look' }), call('a', 'Bash'), call('b', 'Read')]).summary).toBe('2 actions')
    expect(workGroupHeading([call('a', 'Bash'), call('b', 'Bash')])).toEqual({ title: 'Ran 2 commands' })
    // Mousse's own tools take its logo.
    const mousse = (id: string, rawName: string) => item(id, { kind: 'tool', role: 'tool', tool: tool('Mcp', { rawName, server: 'mousse' }) })
    expect(workGroupIcon([mousse('a', 'thread_list'), mousse('b', 'thread_read')])).toBe('Mousse')
    // The answer and what must stay stay; the work and narration fold.
    expect(
      foldTurnWork([{ kind: 'message', text: true }, { kind: 'tools' }, { kind: 'tools', keep: true }, { kind: 'cards', running: true }, { kind: 'message', keep: true }, { kind: 'message', text: true }]),
    ).toEqual([true, true, false, false, false, false])
    // A turn cut off before its answer folds all its work.
    expect(foldTurnWork([{ kind: 'message', text: true }, { kind: 'message', toolsOnly: true }])).toEqual([true, true])
    // Settling moves work after the answer above it, unless the turn was cut off.
    const answer = item('ans', { kind: 'message', text: 'Done' })
    const after = call('z', 'Read')
    expect(settleFinishedTurn([answer, after]).map((entry) => entry.id)).toEqual(['z', 'ans'])
    expect(settleFinishedTurn([answer, after], new Set(['ans', 'z'])).map((entry) => entry.id)).toEqual(['ans', 'z'])
    // A compaction the agent made before that work goes with it; one after it, or a person's own, stays below the answer.
    const compaction = (id: string, more = {}) => item(id, { role: 'system', kind: 'compaction', ...more })
    expect(settleFinishedTurn([answer, compaction('c1'), compaction('mine', { compactionManual: true }), after, compaction('c2')]).map((entry) => entry.id)).toEqual(['c1', 'z', 'ans', 'mine', 'c2'])
  })

  describe('the sections of a turn a wake-up made go on', () => {
    const inRun = (turnId: string | undefined, id: string, more: Partial<ChatItem> = {}): ChatItem => ({ ...item(id, { kind: 'message', text: `Said ${id}`, ...more }), ...(turnId ? { turnId } : {}) })
    const work = (turnId: string | undefined, id: string) => inRun(turnId, id, { role: 'tool', kind: 'tool', text: '', tool: tool('Read') })
    /** One run per answer: a call, then what it said. */
    const runs = (count: number, more: (n: number) => Partial<ChatItem> = () => ({})) =>
      Array.from({ length: count }, (_, n) => [work(`run-${n}`, `w${n}`), inRun(`run-${n}`, `r${n}`, more(n))]).flat()
    const steer = item('s', { role: 'user', kind: 'message', text: 'Also this', steered: true })
    const read = (items: ChatItem[]) => turnSections(items).map((section) => section.items.map(({ id }) => id).join(' '))

    it.each<[string, ChatItem[], string[]]>([
      ['one run', runs(1), ['w0 r0']],
      ['one for each run that answered, however old', runs(6), ['w0 r0', 'w1 r1', 'w2 r2', 'w3 r3', 'w4 r4', 'w5 r5']],
      ['a run that said nothing before the first answer is part of it', [work('quiet', 'q'), ...runs(1)], ['q w0 r0']],
      ['a run that says nothing stays with the answer before it', [...runs(1), work('quiet', 'q'), inRun('last', 'l')], ['w0 r0 q', 'l']],
      ['a steered message and the run it starts stay where they are', [...runs(1), steer, inRun('next', 'n')], ['w0 r0 s n']],
      ['items without their run', [work(undefined, 'w'), inRun(undefined, 'a'), inRun(undefined, 'b')], ['w a b']],
      ['nothing said yet', [work('a', 'w'), work('b', 'x')], ['w x']],
    ])('%s', (_name, items, sections) => {
      expect(read(items)).toEqual(sections)
    })

    it('names a section by its answer, so one that is open stays open as the turn goes on', () => {
      expect(turnSections(runs(4)).map(({ id }) => id)).toEqual(['', 'w1', 'w2', 'w3'])
    })

    const long = 'One more thing that was found, and what was done about it.\n'.repeat(6)
    const picture = 'Ready:\n\n![Design](/tmp/a.png)'
    it.each<[string, Array<string | undefined>, string]>([
      ['the last answer in full, and a row for each before it', [long, long, long], 'row row full'],
      ['the oldest behind one line', [long, long, long, long, long, long], 'behind behind row row row full'],
      ['an old one that shows a picture stays a row', [picture, long, long, long, long, long], 'row behind row row row full'],
      ['a picture written as an example in code is only words', ['Write `![Design](/tmp/a.png)`.', long, long, long, long], 'behind row row row full'],
      ['after a short last answer, the newest longer one in full too', [long, long, 'The checks passed.'], 'row full full'],
      ['and what came after it', [long, long, 'The checks passed.', 'Nothing new.'], 'row full full full'],
      ['a picture is more than a short answer', [long, picture, 'The checks passed.'], 'row full full'],
      ['only short ones', ['One.', 'Two.', 'Three.'], 'row row full'],
      ['a longer one too old to be in view', [long, 'One.', 'Two.', 'Three.', 'Four.'], 'behind row row row full'],
      ['a part cut off before it said anything keeps its line', [long, undefined, long], 'row full full'],
      ['one answer', [long], 'full'],
    ])('shows %s', (_name, texts, views) => {
      expect(answerViews(texts.map((text, n) => (text === undefined ? [] : [inRun('a', `r${n}`, { text })]))).join(' ')).toBe(views)
    })

    it.each<[string, string, string]>([
      ['its first sentence', '**The total is fixed.** It stays above the button, also with the keyboard open.', 'The total is fixed'],
      ['a question as it is', 'Should a gift card pay the whole order?\n\nOr only a part?', 'Should a gift card pay the whole order?'],
      ['names with dots in them', 'I changed `config.ts` and v1.2 of the page, e.g. the header. Then more.', 'I changed config.ts and v1.2 of the page, e.g. the header'],
      ['the next sentence, when the first says too little', 'Got it. The total stays at the bottom. More.', 'Got it. The total stays at the bottom'],
      ['what a first line leads up to', 'Two updates:\n\n- **The export works in Safari now.** It failed.\n- The texts are half done.', 'Two updates: The export works in Safari now'],
      ['a heading with what is under it', '## Result\n\nAll 12 tests pass.', 'Result: All 12 tests pass'],
      ['a paragraph broken over lines', 'The review found two problems\nwith the second layout. One is serious.', 'The review found two problems with the second layout'],
      ['no code and no picture', '```sh\nnpm test\n```\n\n![Design](/tmp/a.png)\n\nThe three layouts are ready to compare.', 'The three layouts are ready to compare'],
      ['a link as its words', 'Merged [#12](https://example.com/12) and the page is live now.', 'Merged #12 and the page is live now'],
      ['the name of a picture without words', '![Checkout page](/tmp/a.png)', 'Checkout page'],
      ['a picture without a name', '![](/tmp/a.png)', 'Picture'],
      ['its first line of code, when it is all code', '```sh\nnpm test\nnpm run build\n```', 'npm test'],
    ])('names an answer by %s', (_name, text, title) => {
      expect(answerTitle(inRun('a', 'r', { text }))).toBe(title)
    })

    it('names an answer without words by its applet or file', () => {
      const applet = { appletId: 'a', revisionId: 'r', title: 'Budget', description: '' }
      expect(answerTitle(inRun('a', 'r', { text: '', parts: [{ type: 'applet', applet }] }))).toBe('Budget')
      expect(answerTitle(inRun('a', 'r', { text: '', handedFiles: [{ id: 'f', name: 'plan.pdf', size: 1, type: 'pdf' }] }))).toBe('plan.pdf')
    })

    it('leaves out the time between two runs, and a compaction a person started later', () => {
      const at = (turnId: string, from: number, to: number, more: Partial<ChatItem> = {}) => inRun(turnId, `i${from}`, { createdAt: from, endedAt: to, ...more })
      expect(workedMs([at('a', 1000, 5000), at('b', 60_000, 63_000), at('c', 900_000, 990_000, { compactionManual: true })], 500)).toBe(4500 + 3000)
      expect(workedMs([], 500)).toBeUndefined()
      expect(workedMs([at('a', 1000, 5000)], 0)).toBeUndefined()
    })

    it('finds where the run at work starts, also after a restart that no message names', () => {
      const at = (item: ChatItem, createdAt: number): ChatItem => ({ ...item, createdAt })
      const before = [at(inRun('a', 'one'), 10), at({ ...inRun('a', 'cut'), turnId: undefined }, 20)]
      expect(runningFrom([...before, at(inRun('b', 'woken'), 30), at({ ...inRun('b', 'now'), turnId: undefined }, 31)], 'a', 'b', 30)).toBe(2)
      expect(runningFrom([...before, at({ ...inRun('b', 'now'), turnId: undefined }, 31)], 'a', 'b', 30)).toBe(2)
      expect(runningFrom(before, 'a', 'b', 30)).toBe(2)
      expect(runningFrom(before, 'a', 'a', 5)).toBe(0)
    })

    it("keeps an earlier run's answer last when a later run was stopped before it said anything", () => {
      expect(settleFinishedTurn([inRun('a', 'ans'), work('b', 'w')], new Set(['w'])).map(({ id }) => id)).toEqual(['w', 'ans'])
    })
  })

  it('says what a running turn does now', () => {
    const bash = item('b', { kind: 'tool', role: 'tool', status: 'streaming', tool: tool('Bash', { input: { command: 'npm test\nmore' } }) })
    expect(describeTurnProgress([bash], 'tool_running', false)).toEqual({ kind: 'running-tool', label: 'Running Bash…', detail: 'npm test more', tool: 'Bash' })
    const empty = item('e', { kind: 'tool', role: 'tool', status: 'streaming', tool: tool('Read', { input: {} }) })
    expect(describeTurnProgress([empty], 'tool_running', false)?.label).toBe('Preparing Read…')
    const spawning = item('s', { kind: 'tool', role: 'tool', status: 'streaming', tool: tool('Task', { input: {} }) })
    expect(describeTurnProgress([spawning], 'tool_running', false)?.label).toBe('Starting subagent…')
    expect(describeTurnProgress([spawning, { ...spawning, id: 's2' }, bash], 'tool_running', false)?.label).toBe('Starting 2 subagents…')
    // A thought being written is part of the live row's run: the row says Thinking.
    expect(describeTurnProgress([item('t', { kind: 'thinking', status: 'streaming', text: 'x' })], 'thinking', false)).toEqual({ kind: 'thinking', label: 'Thinking…' })
    expect(describeTurnProgress([], 'queued', false)?.label).toBe('Starting…')
    // A turn not started yet says what the computer's setup does, as the desktop; a new thread's first turn reads
    // Starting until then, and the reply's own progress once it has any.
    expect(describeTurnProgress([], 'queued', false, { setup: 'worktree' })).toEqual({ kind: 'starting', label: 'Creating worktree…' })
    expect(describeTurnProgress([], 'queued', false, { setup: 'snapshot', starting: true })?.label).toBe('Taking snapshot…')
    expect(describeTurnProgress([], undefined, false, { starting: true })?.label).toBe('Starting…')
    expect(describeTurnProgress([], 'queued', false, { starting: true })?.label).toBe('Starting…')
    expect(describeTurnProgress([], 'thinking', false, { starting: true })?.label).toBe('Waiting…')
    expect(describeTurnProgress([bash], 'tool_running', false, { starting: true })?.label).toBe('Running Bash…')
    expect(describeTurnProgress([bash], 'tool_running', true)).toBeNull()
  })

  it('says what a call did until something new starts, and what runs beside one', () => {
    const call = (id: string, name: string, input: Record<string, unknown>, extra: Partial<ChatItem> = {}) => item(id, { kind: 'tool', role: 'tool', tool: tool(name, { input, output: 'ok' }), ...extra })
    const bash = call('b', 'Bash', { command: "bash -lc 'npm test'" })
    expect(describeTurnProgress([bash], 'thinking', false)).toEqual({ kind: 'ran-tool', label: 'Ran', detail: 'npm test', tool: 'Bash' })
    expect(describeTurnProgress([{ ...bash, status: 'error' }], 'thinking', false)).toMatchObject({ kind: 'failed-tool', label: 'Failed', detail: 'npm test' })
    expect(describeTurnProgress([call('r', 'Read', { file_path: '/home/me/garden/notes.md' })], 'thinking', false)).toMatchObject({ label: 'Read', detail: 'notes.md' })
    expect(describeTurnProgress([call('g', 'Generic', { q: 1 }, { tool: tool('Generic', { rawName: 'lookup', input: { q: 1 } }) })], 'thinking', false)?.label).toBe('Used lookup')
    expect(describeTurnProgress([call('m', 'Mcp', { query: 'lake' }, { tool: tool('Mcp', { rawName: 'web_search', server: 'mousse', input: { query: 'lake' }, output: 'ok' }) })], 'thinking', false)).toMatchObject({ label: 'Searched the web', detail: 'lake', tool: 'Mousse' })
    // One that was stopped part way did not do it.
    for (const name of ['Edit', 'Bash']) expect(describeTurnProgress([call('i', name, { command: 'make', file_path: 'a.ts' }, { tool: tool(name, { input: { command: 'make', file_path: 'a.ts' }, interrupted: true }) })], 'thinking', false)?.label).toBe('Thinking…')
    // Text after it, or a thought, is what the turn does now.
    expect(describeTurnProgress([], 'streaming', false)?.label).toBe('Writing…')
    // Words on screen say themselves that they are written, also while the turn wraps up under them.
    for (const phase of ['streaming', 'finalizing']) expect(describeTurnProgress([bash, item('a', { kind: 'message', text: 'All' , status: 'streaming' })], phase, false)).toBeNull()
    expect(describeTurnProgress([bash], 'finalizing', false, { step: { kind: 'waiting' } })?.kind).toBe('ran-tool')
    expect(describeTurnProgress([bash], 'thinking', false, { step: { kind: 'reasoning' } })?.label).toBe('Thinking…')
    const running = (id: string) => call(id, 'Bash', { command: `run ${id}` }, { status: 'streaming' })
    expect(describeTurnProgress([running('1'), running('2'), running('3')], 'tool_running', false)).toMatchObject({ label: 'Running Bash…', detail: 'run 3', more: 2 })
  })

  it('says what the turn waits for', () => {
    const now = 1_000_000
    const at = (step: Parameters<typeof describeTurnProgress>[3]) => describeTurnProgress([], 'thinking', false, step, now)
    expect(at({ step: { kind: 'starting' } })?.label).toBe('Starting…')
    expect(at({ step: { kind: 'waiting' } })?.label).toBe('Waiting…')
    expect(at({ step: { kind: 'command', command: "bash -lc 'npm run build'" } })).toEqual({ kind: 'command', label: 'Waiting for', detail: 'npm run build' })
    expect(at({ step: { kind: 'retrying', until: now + 11_200 } })).toEqual({ kind: 'retrying', label: 'Retrying in 12s…', until: now + 11_200 })
    expect([at({ step: { kind: 'retrying', until: now } }), at({ step: { kind: 'retrying' } })].map((progress) => progress?.label)).toEqual(['Retrying…', 'Retrying…'])
    // The answer to a steer it has read is waited for, not written yet.
    expect(describeTurnProgress([item('a', { kind: 'message', text: 'Hi' }), item('s', { role: 'user', kind: 'message', text: 'And now?', steered: true })], 'streaming', false)?.label).toBe('Waiting…')
    // A screen reader hears no countdown.
    expect([at({ step: { kind: 'retrying', until: now + 5000 } }), at({ step: { kind: 'waiting' } }), at({ step: { kind: 'command', command: 'make' } }), null].map(progressWords)).toEqual(['Retrying', 'Waiting', 'Waiting for make', ''])
  })

  it('puts a model switch stamped just before its prompt in that prompt’s turn', () => {
    const prompt = (id: string) => item(id, { role: 'user', kind: 'message', text: id, turnId: `run-${id}` })
    const change = (turnId: string, transfer?: 'fork') => item('sw', { role: 'system', kind: 'handoff', turnId, handoff: { status: 'Model changed', to: 'Opus', ...(transfer ? { transfer } : {}) } })
    const turns = (items: ChatItem[]) => groupTurns(items).map((turn) => [turn.user?.id, ...turn.replies.map(({ id }) => id)])
    expect(turns([prompt('a'), change('run-b'), prompt('b')])).toEqual([['a'], ['b', 'sw']])
    expect(turns([change('run-b'), prompt('b'), item('r', {})])).toEqual([['b', 'sw', 'r']])
    expect(turns([prompt('a'), change('run-a'), prompt('b')])).toEqual([['a', 'sw'], ['b']])
    expect(turns([prompt('a'), change('run-b', 'fork'), prompt('b')])).toEqual([['a', 'sw'], ['b']])
  })

  it('reads a subagent report with its line breaks and as one plain line', () => {
    const task = tool('Task', { input: { description: 'Survey' }, output: [{ type: 'text', text: '## Found\n\n- one\n- two' }, { type: 'text', text: 'agentId: ab12 (for resuming to continue)' }] })
    expect(subagentReport(task)).toBe('## Found\n\n- one\n- two')
    expect(plainResultText(subagentReport(task))).toBe('Found one two')
    const running = item('t', { kind: 'tool', role: 'tool', status: 'streaming', tool: task })
    expect(subagentState(running, true)).toBe('working')
    expect(subagentState(running, false)).toBe('interrupted')
    expect(subagentState({ ...running, tool: tool('Task', { input: { description: 'x', run_in_background: true } }) }, false)).toBe('working')
    expect(subagentStarted({ ...running, tool: tool('Task') })).toBe(false)
  })

  it("says what Mousse's own tools do, in words", () => {
    expect(mousseToolOf(tool('Mcp', { rawName: 'thread_create', server: 'mousse' }))).toBe('thread_create')
    expect(mousseToolOf(tool('Mcp', { rawName: 'mousse_task_list' }))).toBe('task_list')
    expect(mousseToolOf(tool('Mcp', { rawName: 'list_issues', server: 'github' }))).toBeNull()
    expect(mousseToolLabels('thread_create', { title: 'Docs' })).toEqual({
      running: 'Creating a thread in Mousse',
      done: 'Created a thread in Mousse',
      failed: "Couldn't create a thread in Mousse",
    })
    expect(mousseToolLabels('thread_create', { kind: 'subagent', title: 'API reviewer' }).done).toBe('Started a subagent in Mousse')
    expect(mousseToolLabels('secret_list').done).toBe('Listed saved secrets')
    expect(mousseToolLabels('secret_read', { name: 'RELAY_TOKEN' }).done).toBe('Read a saved secret')
    expect(mousseToolLabels('secret_read', { name: 'RELAY_TOKEN', shareWithThreadId: 't1' }).running).toBe('Giving a thread a saved secret')
    expect(mousseToolLabels('settings_set').failed).toBe("Couldn't change Mousse's settings")
    expect(mousseToolLabels('group_memory_save').done).toBe('Saved a Group note')
    // Names a tool had before, in older threads.
    expect(mousseToolLabels('ask_user').done).toBe('Asked you a question')
    expect(mousseToolLabels('thread_steer', { subagent: 'API reviewer' }).done).toBe('Messaged a subagent in Mousse')
    expect(mousseToolLabels('browser_click').running).toBe('Using the browser')
    expect(mousseToolLabels('brand_new').done).toBe('Ran brand new in Mousse')
    expect(mousseToolSubject('thread_create', { title: 'API reviewer', message: 'Review it' })).toBe('API reviewer')
    expect(mousseToolSubject('thread_read', { threadId: 'abc' })).toBeUndefined()
    expect(webSearchSites('Title: Mousse\nURL: https://www.mousse.work/docs\n').map((site) => site.host)).toEqual(['mousse.work'])
    const live = describeTurnProgress([item('m', { kind: 'tool', role: 'tool', status: 'streaming', tool: tool('Mcp', { rawName: 'web_search', server: 'mousse', input: { query: 'relay backoff' } }) })], 'tool_running', false)
    expect(live).toMatchObject({ label: 'Searching the web…', detail: 'relay backoff', tool: 'Mousse' })
  })
})
