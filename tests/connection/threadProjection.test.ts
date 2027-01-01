// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { chatItem, ThreadProjection } from '../../src/connection/threadProjection'
import { parseUserContent } from '../../src/connection/timelineItems'
import { message } from './helpers'

describe('chatItem', () => {
  it('maps text, tools, errors and hidden messages', () => {
    expect(chatItem(message('a', 'assistant', 'Hi', 5_000))).toEqual({ id: 'a', role: 'assistant', kind: 'message', text: 'Hi', createdAt: 5_000, status: 'done' })
    expect(chatItem(message('h', 'user', 'x', 0, { hidden: true }))).toBeUndefined()
    expect(chatItem(message('t', 'assistant', '', 0, { toolCall: { title: 'Read file', summary: 'a.ts', status: 'running', toolName: 'read' } }))).toMatchObject({
      role: 'tool',
      text: 'Read file\na.ts',
      status: 'streaming',
      toolName: 'Read',
    })
    expect(chatItem(message('e', 'assistant', '', 0, { error: 'Model failed' }))).toMatchObject({ error: { message: 'Model failed' }, status: 'error' })
    expect(chatItem(message('empty', 'assistant', '  '))).toBeUndefined()
  })
})

describe('ThreadProjection', () => {
  it('builds items from the whole thread and applies its changes', () => {
    const projection = new ThreadProjection('t1')
    projection.replace({ messages: [message('m1', 'user', 'Hi')], activeTurn: { active: true, running: true } })
    expect(projection.active).toBe(true)
    expect(projection.items().map((item) => item.text)).toEqual(['Hi'])

    expect(projection.change({ type: 'thread.message', data: { message: message('m2', 'assistant', 'Part', 2_000, { streaming: true }) } })).toBe(true)
    expect(projection.items().at(-1)).toMatchObject({ id: 'm2', text: 'Part', status: 'streaming' })
    projection.change({ type: 'thread.message-updated', data: { message: message('m2', 'assistant', 'Whole', 2_000) } })
    projection.change({ type: 'turn.completed', data: {} })
    expect(projection.items().map((item) => [item.text, item.status])).toEqual([['Hi', 'done'], ['Whole', 'done']])
    expect(projection.active).toBe(false)
    // A type this phone does not know, or a message it cannot read, changes nothing.
    expect(projection.change({ type: 'thread.sparkle', data: {} })).toBe(false)
    expect(projection.change({ type: 'thread.message', data: { message: { id: 1 } } })).toBe(false)
  })

  it('refuses a state it cannot read, keeping what it shows', () => {
    const projection = new ThreadProjection('t1')
    projection.replace({ messages: [message('m1', 'user', 'Hi')] })
    expect(() => projection.replace({ messages: 'none' })).toThrow()
    expect(() => projection.replace(null)).toThrow()
    expect(projection.items().map((item) => item.text)).toEqual(['Hi'])
  })

  it('shows the queue the computer says, and each change of it', () => {
    const projection = new ThreadProjection('t1')
    expect(projection.state().queue).toBeUndefined()
    projection.replace({ messages: [], queue: [{ id: 'q1', content: 'Next', enqueuedAt: '2026-01-01T00:00:00Z' }] })
    expect(projection.state().queue?.map((item) => item.content)).toEqual(['Next'])
    expect(projection.state().queue![0]).not.toHaveProperty('heldAfterStop')
    projection.change({ type: 'queue.updated', data: { items: [{ id: 'q1', content: 'Next', enqueuedAt: '2026-01-01T00:00:00Z', heldAfterStop: true }] } })
    expect(projection.state().queue).toMatchObject([{ id: 'q1', heldAfterStop: true }])
    projection.change({ type: 'queue.updated', data: { items: [] } })
    expect(projection.state().queue).toEqual([])
  })

  it('says how many older messages of a long thread are still on the computer, and keeps where to read them in the saved state', () => {
    const projection = new ThreadProjection('t1')
    projection.replace({ messages: [message('m9', 'assistant', 'Newest', 9_000)], earlier: { before: 'c', count: 412 } })
    expect(projection.items().map((item) => item.text)).toEqual(['412 earlier messages', 'Newest'])
    expect(projection.state().earlier).toEqual({ count: 412, loadable: true })
    expect(projection.saved()).toMatchObject({ earlier: 412, earlierBefore: 'c' })
    const restored = new ThreadProjection('t1')
    restored.restore(projection.saved())
    expect(restored.earlierBefore).toBe('c')
    expect(restored.items()[0]?.text).toBe('412 earlier messages')
    // A copy saved by an older phone has no cursor: the messages can only be read on the computer.
    const old = new ThreadProjection('t1')
    old.restore({ ...projection.saved(), earlierBefore: undefined })
    expect(old.items()[0]?.text).toBe('412 earlier messages are on the computer.')
    expect(old.state().earlier).toEqual({ count: 412, loadable: false })
    // A state with the whole thread clears it.
    projection.replace({ messages: [message('m1', 'user', 'Hi', 1_000)] })
    expect(projection.items().map((item) => item.text)).toEqual(['Hi'])
    expect(projection.state().earlier).toBeUndefined()
  })

  it('keeps the older pages it loaded when a new state continues them, and drops a page asked for an old start', () => {
    const projection = new ThreadProjection('t1')
    const all = Array.from({ length: 8 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n}`, 1_000 + n))
    projection.replace({ messages: all.slice(5, 7), earlier: { before: 'm5', count: 5 } })
    expect(projection.prependEarlier('m5', { messages: all.slice(2, 5), earlier: { before: 'm2', count: 2 } })).toBe(true)
    // The thread grew and the computer sent a new state that starts later (at m6): what the phone read stays.
    projection.replace({ messages: all.slice(6, 8), earlier: { before: 'm6', count: 6 } })
    expect(projection.items().map((item) => item.id)).toEqual(['local-earlier', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'])
    expect(projection.earlierBefore).toBe('m2')
    expect(projection.earlier).toBe(2)
    // A page asked for before the reader's previous start arrives late: it is not put in.
    expect(projection.prependEarlier('m5', { messages: all.slice(0, 5) })).toBe(false)
    expect(projection.prependEarlier('m2', { messages: all.slice(0, 2) })).toBe(true)
    expect(projection.items().map((item) => item.id)).toEqual(all.map((entry) => entry.id))
    // A whole thread that has none of what the phone shows replaces it.
    projection.replace({ messages: [message('x1', 'user', 'Other', 9_000)] })
    expect(projection.items().map((item) => item.id)).toEqual(['x1'])
  })

  it('keeps what it shows in front of a new state that starts after it, until the pages between join the two', () => {
    const all = Array.from({ length: 10 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n}`, 1_000 + n))
    const ids = (projection: ThreadProjection) => projection.items().map((item) => item.id).filter((id) => id !== 'local-earlier')
    const open = () => {
      const projection = new ThreadProjection('t1')
      projection.replace({ messages: all.slice(1, 4), earlier: { before: 'm1', count: 1 } })
      projection.replace({ messages: all.slice(8), earlier: { before: 'm8', count: 8 } })
      expect(ids(projection)).toEqual(['m1', 'm2', 'm3', 'm8', 'm9'])
      expect(projection.broken).toBe(true)
      return projection
    }
    const joined = open()
    expect(joined.prependEarlier('m8', { messages: all.slice(6, 8), earlier: { before: 'm6', count: 6 } })).toBe(true)
    expect(ids(joined)).toEqual(['m1', 'm2', 'm3', 'm6', 'm7', 'm8', 'm9'])
    // Only what the computer gave without a gap is saved.
    expect(joined.saved()).toMatchObject({ earlierBefore: 'm8' })
    // This page reaches what was held: one thread again, and older messages are read from where they were.
    expect(joined.prependEarlier('m6', { messages: all.slice(2, 6), earlier: { before: 'm2', count: 2 } })).toBe(true)
    expect(ids(joined)).toEqual(all.slice(1).map((entry) => entry.id))
    expect(joined.broken).toBe(false)
    expect([joined.earlierBefore, joined.earlier]).toEqual(['m1', 1])
    // The first page has none of what was held: those messages are gone from the thread.
    const gone = open()
    expect(gone.prependEarlier('m8', { messages: [message('n1', 'user', 'Edited', 500)] })).toBe(true)
    expect(ids(gone)).toEqual(['n1', 'm8', 'm9'])
    // Nothing brings the two together: what was held goes.
    const dropped = open()
    dropped.dropApart()
    expect(ids(dropped)).toEqual(['m8', 'm9'])
  })

  it('saves the newest page and what came since, and never what the thread does now', () => {
    const projection = new ThreadProjection('t1')
    const all = Array.from({ length: 5 }, (_, n) => message(`m${n}`, 'assistant', `reply ${n}`, 1_000 + n))
    projection.replace({ messages: all.slice(2, 4), earlier: { before: 'm2', count: 2 }, activeTurn: { active: true, running: true }, pendingQuestions: [{ requestId: 'q1', threadId: 't1', questions: [{ id: 'a', prompt: 'Go?', options: [] }] }] })
    projection.prependEarlier('m2', { messages: all.slice(0, 2) })
    projection.change({ type: 'thread.message', data: { message: { ...all[4]!, streaming: true } } })
    const saved = projection.saved()
    expect(saved).toEqual({ messages: [all[2], all[3], { ...all[4], streaming: true }], earlier: 2, earlierBefore: 'm2' })

    // Shown again, nothing of it runs: not the turn, and not the reply saved half written.
    const restored = new ThreadProjection('t1')
    expect(restored.restore(JSON.parse(JSON.stringify(saved)))).toBe(true)
    expect(restored.active).toBe(false)
    expect(restored.state()).toEqual({ earlier: { count: 2, loadable: true }, questions: [] })
    expect(restored.items().some((item) => item.status === 'streaming')).toBe(false)
  })

  it('keeps local items until the next whole state', () => {
    const projection = new ThreadProjection('t1')
    projection.replace({ messages: [message('m1', 'user', 'Hi', 1_000)] })
    projection.addLocal({ id: 'local', role: 'system', text: 'The reply failed', createdAt: 3_000, status: 'error' })
    expect(projection.items().map((item) => item.id)).toEqual(['m1', 'local'])
    projection.replace({ messages: [message('m1', 'user', 'Hi', 1_000)] })
    expect(projection.items().map((item) => item.id)).toEqual(['m1'])
  })
})

describe('timeline items', () => {
  it('maps every desktop row kind', () => {
    expect(chatItem(message('th', 'assistant', '', 1, { kind: 'thinking', thinking: { content: '**Plan** the work', status: 'processing' } }))).toMatchObject({
      kind: 'thinking',
      text: '**Plan** the work',
      status: 'streaming',
    })
    expect(chatItem(message('pl', 'assistant', '', 1, { kind: 'plan_card', planCard: { originalRequest: 'Add dark mode', planMarkdown: '# Steps\n1. Do it' } }))).toMatchObject({
      kind: 'plan',
      plan: { title: 'Add dark mode', markdown: '# Steps\n1. Do it' },
    })
    expect(
      chatItem(message('ed', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'Edit file', summary: 'ok', details: [], toolName: 'edit', status: 'complete', input: { file_path: '/r/src/a.ts', old_string: 'a', new_string: 'b' }, response: 'Edited' } })),
    ).toMatchObject({ kind: 'tool', toolName: 'Edit', status: 'done', tool: { name: 'Edit', input: { file_path: '/r/src/a.ts' }, output: 'Edited' } })
    // A running call's response is its arguments, not its output.
    expect(
      chatItem(message('b1', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'Run', summary: '', details: [], toolName: 'bash', status: 'processing', response: '{"command":"ls"}' } }))?.tool,
    ).toMatchObject({ name: 'Bash', input: { command: 'ls' } })
    expect(
      chatItem(message('b2', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'Run', summary: 'The tool returned an error.', details: ['Command: npm test'], toolName: 'bash', status: 'complete' } })),
    ).toMatchObject({ status: 'error', tool: { input: { command: 'npm test' } } })
    // A row with no arguments of its own reads them from its activity item, as the desktop does: a command (with its
    // output and exit code), a file change, a search and any other tool's arguments.
    const row = (id: string, toolName: string, activity: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      chatItem(message(id, 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: toolName, summary: '', details: [], toolName, status: 'complete', ...extra }, activity }))?.tool
    expect(row('b3', 'Bash', { kind: 'command', status: 'completed', command: 'git status', cwd: '/r', output: 'clean', exitCode: 1, durationMs: 40 }, { response: 'clean' })).toMatchObject({
      name: 'Bash',
      input: { command: 'git status', cwd: '/r' },
      output: { stdout: 'clean', exitCode: 1, durationMs: 40 },
    })
    expect(row('b4', 'Bash', { kind: 'command', status: 'running', command: 'npm test' }, { status: 'processing' })).toMatchObject({ input: { command: 'npm test' } })
    expect(row('b4', 'Bash', { kind: 'command', status: 'running', command: 'npm test' }, { status: 'processing' })?.output).toBeUndefined()
    expect(row('e1', 'Edit', { kind: 'file_change', status: 'completed', changes: [{ path: '/r/src/a.ts', change: 'update' }] })).toMatchObject({ input: { file_path: '/r/src/a.ts' } })
    expect(row('g1', 'Grep', { kind: 'search', status: 'completed', scope: 'code', query: 'routed', path: 'src' })).toMatchObject({ input: { pattern: 'routed', query: 'routed', path: 'src' } })
    expect(row('m1', 'mcp__mousse__browser_open', { kind: 'generic', status: 'completed', input: { url: 'https://example.com' } })).toMatchObject({ name: 'Mcp', input: { url: 'https://example.com' } })
    // A typed item names the card and the status, as on the desktop: Codex's `shell` is a command; a Stop part way
    // through says so; a failed item fails; a helper named only on its item shows its name and id.
    const shell = chatItem(message('x1', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'shell', summary: '', details: [], toolName: 'shell', status: 'complete' }, activity: { kind: 'command', status: 'completed', command: 'npm test', output: 'fail', exitCode: 1 } }))
    expect(shell).toMatchObject({ toolName: 'Bash', status: 'done', tool: { name: 'Bash', input: { command: 'npm test' }, output: { stdout: 'fail', exitCode: 1 } } })
    const stopped = chatItem(message('x2', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'Bash', summary: '', details: [], toolName: 'Bash', status: 'complete' }, activity: { kind: 'command', status: 'interrupted', command: 'npm test' } }))
    expect(stopped).toMatchObject({ status: 'done', tool: { name: 'Bash', interrupted: true } })
    expect(chatItem(message('x3', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'Edit', summary: '', details: [], toolName: 'Edit', status: 'complete' }, activity: { kind: 'file_change', status: 'failed', changes: [{ path: '/r/a.ts', change: 'update' }] } }))).toMatchObject({ status: 'error' })
    expect(chatItem(message('x4', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'Bash', summary: '', details: [], toolName: 'Bash', status: 'processing' }, activity: { kind: 'command', status: 'completed', command: 'ls' } }))).toMatchObject({ status: 'done' })
    expect(chatItem(message('x5', 'assistant', '', 1, { kind: 'tool_call', toolCall: { title: 'spawn_agent', summary: '', details: [], toolName: 'spawn_agent', status: 'processing' }, activity: { kind: 'subagent', status: 'running', toolName: 'spawn_agent', description: 'Check tests', nativeId: 'agent-7', agentType: 'worker', background: true } }))).toMatchObject({
      status: 'streaming',
      tool: { name: 'Agent', input: { description: 'Check tests', task_id: 'agent-7', subagent_type: 'worker', run_in_background: true } },
    })
    // The row's own arguments come first.
    expect(row('b5', 'Bash', { kind: 'command', status: 'completed', command: 'other' }, { input: { command: 'ls' } })).toMatchObject({ input: { command: 'ls' } })
    expect(
      chatItem(message('mc', 'assistant', '', 1, { kind: 'mcp_tool_call', toolCall: { title: 'list_issues', summary: '', details: ['Server: github', 'Tool: list_issues'], toolName: 'list_issues', status: 'complete', response: '[{"type":"text","text":"[]"}]' } }))?.tool,
    ).toMatchObject({ name: 'Mcp', server: 'github', rawName: 'list_issues' })
    expect(chatItem(message('ho', 'system', 'Switched', 1, { kind: 'context_handoff', contextHandoff: { from: { provider: 'openai', model: 'gpt' }, to: { provider: 'anthropic', model: 'claude' } } }))).toMatchObject({
      kind: 'handoff',
      handoff: { status: 'Model changed', from: 'Gpt', to: 'Claude' },
      modelProvider: 'anthropic',
      switchedFrom: 'openai',
    })
    // A user message names the provider its turn ran on, for that turn's subagent rows.
    expect(chatItem(message('u1', 'user', 'Go', 1, { modelSelection: { provider: 'claude', model: 'opus', name: 'Claude Opus 5.5' } }))).toMatchObject({ role: 'user', modelProvider: 'claude' })
    expect(chatItem(message('u2', 'user', 'Go', 1))!.modelProvider).toBeUndefined()
    expect(chatItem(message('cc', 'assistant', '', 1, { kind: 'context_compaction', streaming: true }))).toMatchObject({ kind: 'compaction', status: 'streaming' })
    // Only a compaction a person started holds the queue; the agent's own, inside its turn, says nothing of it.
    expect(chatItem(message('cc', 'assistant', '', 1, { kind: 'context_compaction', streaming: true }))!.compactionManual).toBeUndefined()
    expect(chatItem(message('cc', 'assistant', '', 1, { kind: 'context_compaction', streaming: true, compaction: { manual: true } }))).toMatchObject({ kind: 'compaction', compactionManual: true })
    expect(chatItem(message('wa', 'assistant', 'Careful', 1, { kind: 'warning' }))).toMatchObject({ kind: 'warning', role: 'system' })
    expect(chatItem(message('st', 'assistant', 'Done.\n\n(Stopped)', 1, { responseMetadata: { modelName: 'm', tokensUsed: 12, bogus: 1 } }))).toMatchObject({
      text: 'Done.',
      meta: { modelName: 'm', tokensUsed: 12 },
    })
    // An empty streaming placeholder shows nothing yet.
    expect(chatItem(message('ph', 'assistant', '', 1, { streaming: true }))).toBeUndefined()
  })

  it('lifts composer markers out of user text and keeps valid images', () => {
    const refs = encodeURIComponent(JSON.stringify([{ id: 'r', kind: 'file', title: 'a.ts', path: '/w/a.ts' }, { kind: 'evil', title: 'x' }]))
    const content = `Look at this\n[Mousse references data="${refs}"]\nfile a.ts\n[/Mousse references]\n[Attached files: shot.png, notes.pdf]`
    const item = chatItem(
      message('u', 'user', content, 1, {
        images: [
          { name: 'shot.png', mimeType: 'image/png', data: 'aGVsbG8=' },
          { name: 'x.svg', mimeType: 'image/svg+xml', data: 'PHN2Zz4=' },
        ],
      }),
    )
    expect(item).toMatchObject({ text: 'Look at this', files: [{ name: 'notes.pdf' }], references: [{ kind: 'file', title: 'a.ts', path: '/w/a.ts' }] })
    // SVG can carry script; only raster images are shown.
    expect(item?.images).toEqual([{ name: 'shot.png', mimeType: 'image/png', data: 'aGVsbG8=' }])
  })

  it('reads each sent file’s name and path from the marker, and leaves a marker in a code block as text', () => {
    const posix = parseUserContent(
      'Check these\n\n[Attached files: a clip.mp4 (/tmp/mousse-attachments/t1/1a-a clip.mp4), b, final (v2).pdf (/tmp/mousse-attachments/t1/2b-b, final (v2).pdf)]',
    )
    expect(posix).toEqual({
      text: 'Check these',
      files: [
        { name: 'a clip.mp4', path: '/tmp/mousse-attachments/t1/1a-a clip.mp4' },
        { name: 'b, final (v2).pdf', path: '/tmp/mousse-attachments/t1/2b-b, final (v2).pdf' },
      ],
      references: [],
    })
    expect(parseUserContent('[Attached files: report.pdf (C:\\Users\\Ada\\AppData\\Local\\Temp\\mousse-attachments\\t1\\3c-report.pdf)]').files).toEqual([
      { name: 'report.pdf', path: 'C:\\Users\\Ada\\AppData\\Local\\Temp\\mousse-attachments\\t1\\3c-report.pdf' },
    ])
    // An older message names the files only.
    expect(parseUserContent('Logs\n[Attached files: a.mp4, b.pdf]').files).toEqual([{ name: 'a.mp4' }, { name: 'b.pdf' }])
    // A path may hold `]` when the marker ends its line.
    expect(parseUserContent('[Attached files: x.zip (/tmp/mousse-attachments/t1/[old]-x.zip)]\nthen words').files).toEqual([
      { name: 'x.zip', path: '/tmp/mousse-attachments/t1/[old]-x.zip' },
    ])
    const fenced = 'This log quotes one:\n```\n[Attached files: a.mp4 (/tmp/a.mp4)]\n```\n[Attached files: real.pdf (/tmp/mousse-attachments/t1/r-real.pdf)]'
    const parsed = parseUserContent(fenced)
    expect(parsed.files).toEqual([{ name: 'real.pdf', path: '/tmp/mousse-attachments/t1/r-real.pdf' }])
    expect(parsed.text).toBe('This log quotes one:\n```\n[Attached files: a.mp4 (/tmp/a.mp4)]\n```')
  })

  it('drops a sent file named like one of the message’s pictures, with or without its path', () => {
    const item = chatItem(
      message('u', 'user', 'Two\n\n[Attached files: shot.png (/tmp/mousse-attachments/t1/s-shot.png), clip.mov (/tmp/mousse-attachments/t1/c-clip.mov)]', 1, {
        images: [{ name: 'shot.png', mimeType: 'image/png', data: 'aGVsbG8=' }],
      }),
    )
    expect(item?.files).toEqual([{ name: 'clip.mov', path: '/tmp/mousse-attachments/t1/c-clip.mov' }])
    expect(item?.text).toBe('Two')
  })

  it('merges consecutive thoughts and folds a repeated reply', () => {
    const projection = new ThreadProjection('t1')
    projection.replace({
      messages: [
        message('a', 'assistant', '', 1, { kind: 'thinking', thinking: { content: 'One', status: 'complete' } }),
        message('b', 'assistant', '', 2, { kind: 'thinking', thinking: { content: 'Two', status: 'processing' } }),
        message('c', 'assistant', 'Same', 3),
        message('d', 'assistant', 'Same', 4),
      ],
    })
    expect(projection.items().map((item) => [item.id, item.text, item.status])).toEqual([
      ['a', 'One\n\nTwo', 'streaming'],
      ['c', 'Same', 'done'],
    ])
  })
})

describe('thread display state', () => {
  it('reads what a running turn waits for, and counts a retry down from when the phone first saw it', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      const state = (data: object, projection = new ThreadProjection('t-steps')) => { projection.change({ type: 'turn.state', data: { turnId: 'run-1', ...data } }); return projection.state() }
      const projection = new ThreadProjection('t-steps')
      expect(state({ phase: 'thinking', step: { kind: 'waiting' } }, projection).step).toEqual({ kind: 'waiting' })
      expect(state({ phase: 'thinking', step: { kind: 'command', command: 'make' } }, projection).step).toEqual({ kind: 'command', command: 'make' })
      expect(state({ phase: 'queued', step: { kind: 'preparing', what: 'check' } }, projection)).not.toHaveProperty('step')
      expect(state({ phase: 'thinking', step: { kind: 'dreaming' } }, projection)).not.toHaveProperty('step')
      const retry = { phase: 'thinking', updatedAt: '2027-01-01T10:00:00.000Z', step: { kind: 'retrying', attempt: 2, maxAttempts: 10, delayMs: 12_000 } }
      expect(state(retry, projection).step).toEqual({ kind: 'retrying', until: 1_012_000 })
      vi.setSystemTime(1_005_000)
      // The same state read again, as when the thread is opened anew, goes on; the next retry starts over.
      expect(state(retry).step).toEqual({ kind: 'retrying', until: 1_012_000 })
      expect(state({ ...retry, updatedAt: '2027-01-01T10:00:05.000Z' }).step).toEqual({ kind: 'retrying', until: 1_017_000 })
      for (const delayMs of [undefined, 0, -5, '12000', Infinity, 1e300]) expect(state({ ...retry, step: { kind: 'retrying', attempt: 1, delayMs } }).step).toEqual({ kind: 'retrying' })
      // It ends with the turn.
      expect(state({ phase: 'completed', step: { kind: 'waiting' } }, projection)).not.toHaveProperty('step')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says what a turn not started yet is set up with, as the computer reports it, until the turn starts', () => {
    const projection = new ThreadProjection('t1')
    projection.replace({ messages: [], activeTurn: { active: true }, turnState: { phase: 'queued', turnId: 'run-1', step: { kind: 'preparing', what: 'check' } } })
    expect(projection.state().setup).toBe('check')
    projection.change({ type: 'turn.state', data: { phase: 'queued', turnId: 'run-1', opensTurn: true } })
    expect(projection.state().setup).toBeUndefined()
    projection.change({ type: 'turn.state', data: { phase: 'queued', turnId: 'run-1', step: { kind: 'preparing', what: 'worktree' } } })
    expect(projection.state()).toMatchObject({ phase: 'queued', setup: 'worktree', runId: 'run-1' })
    // An unknown step, or one on a turn that started, shows nothing of its own.
    projection.change({ type: 'turn.state', data: { phase: 'queued', turnId: 'run-1', step: { kind: 'preparing', what: 'teleport' } } })
    expect(projection.state().setup).toBeUndefined()
    projection.change({ type: 'turn.state', data: { phase: 'queued', turnId: 'run-1', step: { kind: 'preparing', what: 'snapshot' } } })
    projection.change({ type: 'turn.state', data: { phase: 'thinking', turnId: 'run-1', step: { kind: 'starting' } } })
    expect(projection.state().setup).toBeUndefined()
    projection.change({ type: 'turn.state', data: { phase: 'thinking', turnId: 'run-1', step: { kind: 'preparing', what: 'worktree' } } })
    expect(projection.state().setup).toBeUndefined()
  })

  it('reads which steers the agent has, and what the others wait for, only while the turn runs', () => {
    const projection = new ThreadProjection('t1')
    const wait = (kind: string, extra = {}) => ({ runId: 'run-1', waitRev: 1, messageIds: ['q2'], reason: { kind, interruptible: false, ...extra }, since: '2026-01-01T00:00:00.000Z' })
    projection.replace({ messages: [], activeTurn: { active: true }, turnState: { phase: 'thinking', turnId: 'run-1', steersTaken: ['q1'], steerWait: wait('compaction') } })
    expect(projection.state()).toMatchObject({ steersTaken: ['q1'], steerWait: { messageIds: ['q2'], kind: 'compaction', tools: [] } })
    projection.change({ type: 'turn.state', data: { phase: 'tool_running', steerWait: wait('tool', { calls: [{ callId: 'c1', name: 'Bash' }, { callId: 'c2', name: 7 }, null] }) } })
    const since = Date.parse('2026-01-01T00:00:00.000Z')
    expect(projection.state().steerWait).toEqual({ messageIds: ['q2'], kind: 'tool', tools: [{ name: 'Bash' }, { name: '' }, { name: '' }], since })
    // What it runs, its first line; and Send now, only for a wait the computer says it can cut short and can name.
    const bash = { calls: [{ callId: 'c1', name: 'Bash', detail: ' npm test\nnpm run build' }] }
    const steerWait = (value: unknown) => { projection.change({ type: 'turn.state', data: { phase: 'tool_running', steerWait: value } }); return projection.state().steerWait }
    expect(steerWait({ ...wait('tool', { ...bash, interruptible: true }), waitRev: 7 }))
      .toEqual({ messageIds: ['q2'], kind: 'tool', tools: [{ name: 'Bash', detail: 'npm test' }], since, sendNow: { runId: 'run-1', waitRev: 7 } })
    for (const extra of [{ waitRev: undefined }, { waitRev: '7' }, { runId: undefined }, { runId: '' }]) expect(steerWait({ ...wait('tool', { ...bash, interruptible: true }), ...extra })).not.toHaveProperty('sendNow')
    expect(steerWait({ ...wait('turn_end'), since: 'soon' })).toEqual({ messageIds: ['q2'], kind: 'turn_end', tools: [] })
    projection.change({ type: 'turn.state', data: { phase: 'thinking' } })
    expect(projection.state().steersTaken).toBeUndefined()

    // Anything else says nothing: a reason this app does not know, or fields of another shape.
    for (const steerWait of [wait('moon'), { ...wait('tool'), messageIds: 'q2' }, { messageIds: ['q2'] }, 'soon']) {
      projection.change({ type: 'turn.state', data: { phase: 'thinking', steerWait, steersTaken: [{}, 4, ''] } })
      expect(projection.state().steerWait).toBeUndefined()
      expect(projection.state().steersTaken).toBeUndefined()
    }
    for (const end of [{ type: 'turn.completed', data: {} }, { type: 'turn.interrupted', data: {} }, { type: 'turn.started', data: {} }, { type: 'turn.state', data: { phase: 'stopped', steersTaken: ['q1'], steerWait: wait('compaction') } }]) {
      projection.change({ type: 'turn.state', data: { phase: 'thinking', steersTaken: ['q1'], steerWait: wait('compaction') } })
      projection.change(end)
      expect(projection.state().steerWait).toBeUndefined()
      expect(projection.state().steersTaken).toBeUndefined()
    }
  })

  it('reads pending questions, turn phases and provider failures', () => {
    const projection = new ThreadProjection('t1')
    const pending = [{ requestId: 'q1', threadId: 't1', questions: [{ id: 'approval', prompt: 'Run it?', options: [{ id: 'approve', label: 'Approve' }] }] }]
    projection.replace({ messages: [], pendingQuestions: pending, activeTurn: { active: true, running: true } })
    expect(projection.state().questions).toEqual([{ requestId: 'q1', questions: [{ id: 'approval', prompt: 'Run it?', options: [{ id: 'approve', label: 'Approve' }] }] }])

    projection.change({ type: 'turn.state', data: { phase: 'tool_running', startedAt: '2026-01-01T00:00:00.000Z' } })
    expect(projection.state()).toMatchObject({ phase: 'tool_running', turnStartedAt: Date.parse('2026-01-01T00:00:00.000Z') })
    expect(projection.active).toBe(true)
    projection.change({ type: 'turn.state', data: { phase: 'failed', error: 'Rate limited' } })
    expect(projection.state()).toMatchObject({ phase: 'failed', turnError: 'Rate limited' })
    expect(projection.active).toBe(false)
    projection.change({ type: 'connection.failed', data: { error: { message: 'Provider unreachable.' } } })
    expect(projection.state().connectionFailed).toBe('Provider unreachable.')
    projection.change({ type: 'turn.started', data: {} })
    expect(projection.state().connectionFailed).toBeUndefined()
    projection.change({ type: 'turn.interrupted', data: {} })
    expect(projection.state().phase).toBe('stopped')
  })

  it('names the run that failed until another one starts, and reads the wait for the folder', () => {
    const projection = new ThreadProjection('t1')
    projection.replace({ messages: [], activeTurn: { active: false, running: false } })
    projection.change({ type: 'turn.state', data: { phase: 'queued', turnId: 'r1', step: { kind: 'preparing', what: 'folder' } } })
    expect(projection.state()).toMatchObject({ phase: 'queued', setup: 'folder' })
    projection.change({ type: 'turn.state', data: { phase: 'failed', error: 'The folder isn’t answering.', turnId: 'r1' } })
    expect(projection.state()).toMatchObject({ phase: 'failed', turnError: 'The folder isn’t answering.', failedRunId: 'r1' })
    projection.change({ type: 'turn.state', data: { phase: 'thinking', turnId: 'r2' } })
    expect(projection.state()).not.toHaveProperty('failedRunId')
  })

  it('reads a usage-limit pause from the whole thread and from turn states', () => {
    const until = '2026-12-09T15:40:00.000Z'
    const projection = new ThreadProjection('t1')
    projection.replace({
      messages: [],
      activeTurn: { active: false, running: false, paused: { runId: 'r1', until, estimated: false, autoResume: true, limitKind: 'five_hour' } },
      turnState: { threadId: 't1', phase: 'paused', pause: { runId: 'r1', until, estimated: false, autoResume: true, provider: 'claude', limitKind: 'five_hour' } },
    })
    expect(projection.state()).toMatchObject({ phase: 'paused', pause: { runId: 'r1', until: Date.parse(until), estimated: false, autoResume: true, provider: 'claude', limitKind: 'five_hour' } })
    expect(projection.active).toBe(false)

    projection.change({ type: 'turn.state', data: { phase: 'thinking' } })
    expect(projection.state().pause).toBeUndefined()
    projection.change({ type: 'turn.state', data: { phase: 'paused', pause: { runId: 'r3', until, estimated: false, autoResume: false, again: true } } })
    expect(projection.state()).toMatchObject({ phase: 'paused', pause: { runId: 'r3', again: true } })
    projection.replace({ messages: [], activeTurn: { active: false } })
    expect(projection.state().pause).toBeUndefined()
    expect(projection.state().phase).toBe('idle')
  })
})

describe('rows the phone does not hold', () => {
  const steer = (at: number, extra: object = {}) => message('s-old', 'user', 'specular on floating button?', at, { steered: true, ...extra })
  const newest = () => new ThreadProjection('t1')

  it("keeps a turn's rows where they belong, and leaves an older row it does not hold to the earlier pages", () => {
    const projection = newest()
    projection.replace({
      messages: [message('u1', 'user', 'Earlier ask', 10_000), message('a1', 'assistant', 'Earlier answer', 11_000), message('u2', 'user', 'Hmm', 20_000)],
      earlier: { before: 'c', count: 300 },
    })
    // The turn's end repeats the rows it changed: an old steer the turn touched (from a page the phone never read), the
    // prompt, and the answer it wrote.
    for (const row of [steer(1_000), message('u2', 'user', 'Hmm', 20_000), message('a2', 'assistant', 'Say go to start it', 21_000)])
      projection.change({ type: 'thread.message-updated', data: { message: row } })
    expect(projection.items().map((item) => item.id)).toEqual(['local-earlier', 'u1', 'a1', 'u2', 'a2'])
    // A lone update of that old row does not bring it in either.
    projection.change({ type: 'thread.message-updated', data: { message: steer(1_000, { content: 'edited' }) } })
    expect(projection.items().map((item) => item.id)).toEqual(['local-earlier', 'u1', 'a1', 'u2', 'a2'])
  })

  it('puts an older row in its place by time when the phone holds the whole thread', () => {
    const projection = newest()
    projection.replace({ messages: [message('u1', 'user', 'First', 1_000), message('u2', 'user', 'Hmm', 20_000), message('a2', 'assistant', 'Answer', 21_000)] })
    projection.change({ type: 'thread.message-updated', data: { message: steer(5_000) } })
    expect(projection.items().map((item) => item.id)).toEqual(['u1', 's-old', 'u2', 'a2'])
    // A steer the computer re-times to read after the rows written since moves there.
    projection.change({ type: 'thread.message-updated', data: { message: steer(22_000) } })
    expect(projection.items().map((item) => item.id)).toEqual(['u1', 'u2', 'a2', 's-old'])
    // New rows still go last.
    projection.change({ type: 'thread.message', data: { message: message('a3', 'assistant', 'More', 23_000) } })
    expect(projection.items().map((item) => item.id)).toEqual(['u1', 'u2', 'a2', 's-old', 'a3'])
  })
})
