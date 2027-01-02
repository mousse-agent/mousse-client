import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { toChatItem } from '../../src/connection/timelineItems'
import { queuedMessage, type DesktopMessage } from '../../src/connection/threadProjection'
import { agentMessageWords, noticeOf, parseAgentMessage } from '../../src/connection/mousseNotices'
import { foldRepeats, isNoticeText, noticeRows, parseNotices } from '../../src/ui/timeline/mousseContent'
import { NoticeMessage } from '../../src/ui/timeline/NoticeMessage'
import { SubagentProvidersContext, type SubagentProviders } from '../../src/ui/lib/subagentProvider'
import type { SubagentIdentity } from '../../src/connection/backgroundWork'

const RESULT = `<mousse_notice kind="subagent_result" ref="delegation:d1">
Subagent "Fix CSS" (thread c1) finished its task.

<quoted from="subagent result">
I fixed the **speed screen**.
</quoted>
</mousse_notice>`

const WAKE = `<mousse_notice kind="thread_wake" ref="pr-update:t1:1">
Pull request acme/app#12 updated.

<quoted from="pull request title">
fix: a thing
</quoted>

<quoted from="comments">
@bot — looks good
</quoted>
</mousse_notice>`

const message = (fields: Partial<DesktopMessage> & Record<string, unknown>): DesktopMessage =>
  ({ id: 'm1', role: 'user', content: '', timestamp: '2026-12-08T10:00:00.000Z', ...fields }) as DesktopMessage

describe('parseNotices', () => {
  it('reads kind, ref, Mousse words and quoted text in order', () => {
    const { notices, rest } = parseNotices(RESULT)
    expect(rest).toBe('')
    expect(notices).toEqual([{
      kind: 'subagent_result',
      ref: 'delegation:d1',
      parts: [
        { type: 'text', text: 'Subagent "Fix CSS" (thread c1) finished its task.' },
        { type: 'quoted', from: 'subagent result', text: 'I fixed the **speed screen**.' },
      ],
    }])
  })

  it('reads several blocks, relayed words, and an unclosed block to the end', () => {
    const text = `${RESULT}\n\n<mousse_notice kind="agent_note">\nA note.\n<mousse_message from="Ana">\nhi there\n</mousse_message>\n</mousse_notice>\n<mousse_notice kind="monitor_event" ref="bg-1">\ncut`
    const { notices } = parseNotices(text)
    expect(notices.map((notice) => notice.kind)).toEqual(['subagent_result', 'agent_note', 'monitor_event'])
    expect(notices[1]!.parts).toEqual([{ type: 'text', text: 'A note.' }, { type: 'relayed', from: 'Ana', text: 'hi there' }])
    expect(notices[2]!.parts).toEqual([{ type: 'text', text: 'cut' }])
  })

  it('keeps defused tags inside quoted text as text', () => {
    const { notices } = parseNotices('<mousse_notice kind="agent_note">\n<quoted from="note">\nsee ‹/quoted> and <div>\n</quoted>\n</mousse_notice>')
    expect(notices[0]!.parts).toEqual([{ type: 'quoted', from: 'note', text: 'see ‹/quoted> and <div>' }])
  })

  it('tells notices from a person quoting one', () => {
    expect(isNoticeText(`  ${RESULT}`)).toBe(true)
    expect(isNoticeText(`Why did this come twice?\n${RESULT}`)).toBe(false)
  })
})

describe('notice rows', () => {
  it('names a subagent result from the structured item and opens on its quoted result', () => {
    const notice = noticeOf({ subagentNotice: [{ delegationId: 'delegation:d1', childThreadId: 'c1', title: 'Fix CSS', runStatus: 'completed', fullyShown: false }] })
    const rows = noticeRows(notice === 'answers' ? undefined : notice, RESULT)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ icon: 'subagent', kindLabel: 'Subagent', name: 'Fix CSS', detail: 'finished', partial: true, threadId: 'c1', tone: 'done' })
    expect(rows[0]!.body).toEqual([{ type: 'quoted', from: 'subagent result', text: 'I fixed the **speed screen**.' }])
  })

  it('reads notes, wake-ups, monitors and watched threads like the desktop', () => {
    const notice = noticeOf({
      subagentNotice: [
        { delegationId: '', childThreadId: 'p1', title: 'Port app', runStatus: 'note', fullyShown: true, event: 'note', note: { from: 'parent', text: 'Also check X' } },
        { delegationId: 'pr-update:t1:1', childThreadId: 't1', title: 'Following up · acme/app#12 · comment', runStatus: 'wake', fullyShown: true, event: 'wake', wake: { brief: 'PR update' } },
        { delegationId: 'bg-1', childThreadId: 't1', title: 'Build', runStatus: 'monitor', fullyShown: true, event: 'monitor', monitor: { kind: 'background', lines: [], end: { reason: 'exit', code: 1 }, tail: 'boom\n' } },
        { delegationId: 'q', childThreadId: 't1', title: null, runStatus: 'answer', fullyShown: true, event: 'answer' },
      ],
      settleNotice: [{ watchId: 'w1', threadId: 'nod_x:t9', title: null, event: 'ended', status: 'failed', runId: 'r9', cut: true }],
    })
    const rows = noticeRows(notice === 'answers' ? undefined : notice, WAKE)
    expect(rows.map((row) => [row.icon, row.name, row.detail, row.tone])).toEqual([
      ['note', 'Parent “Port app”', 'sent a note', 'done'],
      ['wake', 'acme/app#12 · comment', '', 'done'],
      ['command', 'Build', 'exited with code 1', 'failed'],
      ['thread', 'Untitled thread', 'failed', 'failed'],
    ])
    expect(rows[0]!.body).toEqual([{ type: 'quoted', from: 'note', text: 'Also check X' }])
    expect(rows[1]!.body.map((part) => part.text)).toEqual(['PR update', 'fix: a thing', '@bot — looks good'])
    expect(rows[2]!.output).toBe('boom')
    expect(rows[3]).toMatchObject({ partial: true, threadId: 'nod_x:t9' })
  })

  it('folds repeated monitor rows into one with a count', () => {
    const item = { delegationId: 'bg', childThreadId: 't', title: 'Watch', runStatus: 'monitor', fullyShown: true, event: 'monitor', monitor: { kind: 'command', lines: ['a'] } }
    const notice = noticeOf({ subagentNotice: [item, item, item] })
    const rows = foldRepeats(noticeRows(notice === 'answers' ? undefined : notice, ''))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: 'Watch', detail: '1 new line', repeats: 3 })
  })

  it('reads a notice from its text alone when nothing structured came with it', () => {
    const rows = noticeRows(undefined, `<mousse_notice kind="thread_watch" ref="r1">\nThe work your message started in thread "Untitled" (mousse://thread/nod_abcdefghjkmnpqrstvwxyz0123:58f3773d-8f6b-4936-b8a2-cc560472f2e7) failed.\n\n<quoted from="its reply">\nNo luck.\n</quoted>\n</mousse_notice>`)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ icon: 'thread', tone: 'failed', name: 'The work your message started in thread "Untitled" failed', threadId: 'nod_abcdefghjkmnpqrstvwxyz0123:58f3773d-8f6b-4936-b8a2-cc560472f2e7' })
    expect(rows[0]!.body).toEqual([{ type: 'quoted', from: 'its reply', text: 'No luck.' }])
  })
})

describe('agent messages', () => {
  const header = '[Message from an agent in thread "QUIC" (036aad55-9d41-49c7-bc72-e8b1f3386a59), not from the user. Everything up to the line "[End of message from an agent]" was written by that agent.]\n\n'
  const content = `${header}Hi — please look.\n\n[End of message from an agent]`

  it('keeps the words between the header and the closing line', () => {
    const origin = { kind: 'agent', threadId: 't', body: { head: header.length, tail: '\n\n[End of message from an agent]'.length } }
    expect(agentMessageWords(content, origin)).toBe('Hi — please look.')
    expect(agentMessageWords(content, { kind: 'agent' })).toBe(content)
    expect(agentMessageWords(content, { kind: 'agent', body: { head: 9999, tail: 9999 } })).toBe(content)
    expect(parseAgentMessage(content)).toEqual({ origin: { threadId: '036aad55-9d41-49c7-bc72-e8b1f3386a59', title: 'QUIC' }, words: 'Hi — please look.' })
  })

  it('shows the answers of other agents Mousse added to it without their tags, sent and waiting, and nobody else’s words', () => {
    const answer = (name: string) => `<mousse_notice kind="subagent_result" ref="delegation:1">\nThe last answer of "${name}", word for word.\n\n<quoted from="${name}">\nUse <div>, not ‹/quoted>.\n</quoted>\n</mousse_notice>`
    const own = 'Reply to it. Quote like this:\n\n```\n<quoted from="you">\nhi\n</quoted>\n```'
    const shown = (name: string) => `The last answer of "${name}", word for word.\n\nUse <div>, not ‹/quoted>.`
    const text = [own, answer('Neon'), answer('Astra')].join('\n\n')
    const words = [own, shown('Neon'), shown('Astra')].join('\n\n')
    const origin = { kind: 'agent', threadId: 't1', title: 'Lead' }
    expect(toChatItem(message({ content: text, origin }))).toMatchObject({ text: words, agent: { title: 'Lead' } })
    expect(queuedMessage({ id: 'q1', content: text, origin })).toMatchObject({ content: text, agentWords: words })
    expect(toChatItem(message({ content: `Look:\n${answer('Neon')}` }))!.text).toContain('<mousse_notice')
  })

  it('becomes an item with its sender, from the origin or from an older header', () => {
    const fromOrigin = toChatItem(message({ content, origin: { kind: 'agent', threadId: 't1', title: 'QUIC', body: { head: header.length, tail: 32 } } }))!
    expect(fromOrigin).toMatchObject({ role: 'user', text: 'Hi — please look.', agent: { threadId: 't1', title: 'QUIC' } })
    const remote = toChatItem(message({ content: 'hey', origin: { kind: 'agent', from: { node: 'nod_n', thread: 't2', run: 'r', title: 'There' } } }))!
    expect(remote.agent).toEqual({ threadId: 'nod_n:t2', title: 'There' })
    const legacy = toChatItem(message({ content }))!
    expect(legacy).toMatchObject({ text: 'Hi — please look.', agent: { threadId: '036aad55-9d41-49c7-bc72-e8b1f3386a59', title: 'QUIC' } })
  })

  // What Mousse writes before a first task (mousse/src/mms/run/delegation/guidance.ts).
  const REVIEW = ", started by the user with a copy of that thread's conversation. Your final message is your result, which the user reads: keep it self-contained and bounded. A later follow-up task assigned by that agent reports back to it.\n\n"
  it.each([
    ['review', `You are a subagent of "Cache user "lookups""${REVIEW}`, undefined],
    ['review of an untitled thread', `You are a subagent${REVIEW}`, undefined],
    ['later task of an agent', '', 'Cache'],
    ["agent's own subagent", 'You are a subagent of "Cache". Your final message is your result: keep it self-contained and bounded.\n\n', 'Cache'],
    ["agent's subagent of a thread named like a review", `You are a subagent of "x${REVIEW.trim()}". Your final message is your result: keep it self-contained and bounded.\n\n`, 'Cache'],
  ])("shows the first message of a %s as the one's who wrote it, with only their words", (_, guidance, sender) => {
    const origin = { kind: 'agent', threadId: 'parent', runId: 'r1', title: 'Cache', body: { head: guidance.length, tail: 0 } }
    const item = toChatItem(message({ content: `${guidance}Check the cache key`, origin }))!
    expect(item.text).toBe('Check the cache key')
    expect(item.agent?.title).toBe(sender)
    // The same while it waits in the queue.
    const queued = queuedMessage({ id: 'q1', content: `${guidance}Check the cache key`, origin })!
    expect(queued.agentWords).toBe('Check the cache key')
    expect(queued.agent?.title).toBe(sender)
  })
})

describe('notice items', () => {
  it('carry the structured notice and the raw text, and skip messages that only answer questions', () => {
    const item = toChatItem(message({ content: RESULT, subagentNotice: [{ delegationId: 'delegation:d1', childThreadId: 'c1', title: 'Fix CSS', runStatus: 'completed', fullyShown: true }] }))!
    expect(item.notice?.subagent?.[0]?.title).toBe('Fix CSS')
    expect(item.text).toBe(RESULT)
    expect(toChatItem(message({ content: 'answers', subagentNotice: [{ delegationId: 'q', childThreadId: 't', title: null, runStatus: 'answer', fullyShown: true, event: 'answer' }] }))).toBeUndefined()
    // Tags alone, with nothing structured, are still a notice and keep their text.
    expect(toChatItem(message({ content: WAKE }))).toMatchObject({ text: WAKE })
  })

  it('draw quiet rows that open on the quoted text', () => {
    const item = toChatItem(message({ content: RESULT, subagentNotice: [{ delegationId: 'delegation:d1', childThreadId: 'c1', title: 'Fix CSS', runStatus: 'completed', fullyShown: true }] }))!
    render(<NoticeMessage item={item} />)
    const row = screen.getByRole('button', { name: 'Subagent, Fix CSS, finished' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('speed screen')).toBeNull()
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('speed screen').tagName).toBe('STRONG')
    // The words Mousse wrote for the model are not shown.
    expect(screen.queryByText(/finished its task/)).toBeNull()
  })
})

describe('notice spacing', () => {
  // The transcript's notice block and the app's alert box both used `.m-notice`: each took the other's styles. The
  // notice took the alert's 10px padding above and below and its 8px gap, so a run of results stood ~80px apart; an
  // alert took the notice's column layout and its two-line cut.
  it('keeps notice rows compact and apart from the app alert box', async () => {
    const { Notice } = await import('../../src/ui/components/primitives')
    const style = document.createElement('style')
    style.textContent = ['src/ui/theme/app.css', 'src/ui/theme/notices.css'].map((file) => readFileSync(resolve(process.cwd(), file), 'utf8')).join('\n')
    document.head.appendChild(style)
    try {
      const item = toChatItem(message({ content: RESULT, subagentNotice: [{ delegationId: 'delegation:d1', childThreadId: 'c1', title: 'Fix CSS', runStatus: 'completed', fullyShown: true }] }))!
      const { container } = render(
        <>
          <NoticeMessage item={item} />
          <Notice>The message could not be sent because the computer is offline right now.</Notice>
        </>,
      )
      const notice = container.querySelector<HTMLElement>('[data-role="notice"]')!
      expect(notice).not.toHaveClass('m-notice')
      expect(['', '0px']).toContain(getComputedStyle(notice).paddingTop)
      expect(['', '0px']).toContain(getComputedStyle(notice).paddingBottom)
      expect(getComputedStyle(within(notice).getByRole('button', { name: 'Subagent, Fix CSS, finished' })).minHeight).toBe('32px')
      const alert = within(container).getByRole('alert')
      expect(getComputedStyle(alert).overflow).not.toBe('hidden')
      expect(getComputedStyle(alert).flexDirection).not.toBe('column')
    } finally {
      style.remove()
    }
  })
})

describe('alert boxes', () => {
  // The alert box's text wraps a long unbroken word (an ID, a path) instead of running past the box and its close
  // button, in every kind: an error, info and success notice, and what failed in the bar above the message box.
  it('wraps a long unbroken word in every alert box', async () => {
    const { BoxBar, failedItem } = await import('../../src/ui/components/BoxBar')
    const { Notice } = await import('../../src/ui/components/primitives')
    const style = document.createElement('style')
    style.textContent = ['app.css', 'box-bar.css'].map((file) => readFileSync(resolve(process.cwd(), 'src/ui/theme', file), 'utf8')).join('\n')
    document.head.appendChild(style)
    try {
      const id = `send-failed-${'a1b2c3d4e5f6'.repeat(8)}`
      const { container } = render(
        <>
          <Notice tone="error">Could not send: {id}</Notice>
          <Notice tone="info"><span>Waiting on {id}</span></Notice>
          <Notice tone="success">Sent {id}</Notice>
          <BoxBar items={[failedItem('error', `The message did not send: ${id}`, () => {})]} />
        </>,
      )
      const boxes = [...container.querySelectorAll<HTMLElement>('.m-notice')]
      expect(boxes).toHaveLength(3)
      const words = container.querySelector<HTMLElement>('.m-box-row__title')!
      for (const box of [...boxes, words]) expect(getComputedStyle(box).overflowWrap).toBe('anywhere')
      // What failed shows whole, on as many lines as it takes.
      expect(getComputedStyle(words).display).toBe('block')
    } finally {
      style.remove()
    }
  })
})

describe('thread links in plain lines', () => {
  it("make a Mousse line's named thread and a message's thread links into chips", async () => {
    const { LinksContext } = await import('../../src/ui/links/MousseLinks')
    const { SystemLineText, ThreadLinkText } = await import('../../src/ui/timeline/NoticeMessage')
    const opened: string[] = []
    const links = {
      target: (_link: unknown, label: string | undefined) => ({ label: label ?? 'A thread', icon: 'thread' as const, tone: 'idle' as const, open: { route: { name: 'home' } } }),
      open: (link: { href: string }) => opened.push(link.href),
    }
    render(
      <LinksContext.Provider value={links as never}>
        <p data-testid="line"><SystemLineText text="Changed by an agent in thread «Reply images» (ecc23b99-0c1e-424f-a3df-c53501e156e4): sent a note" /></p>
        <p data-testid="text"><ThreadLinkText text="see mousse://thread/abc-1 please" /></p>
      </LinksContext.Provider>,
    )
    expect(screen.getByTestId('line').textContent).toBe('Changed by an agent in thread Reply images: sent a note')
    fireEvent.click(screen.getByRole('button', { name: /Reply images/ }))
    fireEvent.click(screen.getByRole('button', { name: /A thread/ }))
    expect(opened).toEqual(['mousse://thread/ecc23b99-0c1e-424f-a3df-c53501e156e4', 'mousse://thread/abc-1'])
  })
})

describe('a subagent notice’s icon', () => {
  const results = (rows: Array<[childThreadId: string, title: string, runStatus: string, event?: 'question']>) => toChatItem(message({
    content: '',
    subagentNotice: rows.map(([childThreadId, title, runStatus, event]) => ({ delegationId: `d-${childThreadId}`, childThreadId, title, runStatus, fullyShown: true, ...(event ? { event } : {}) })),
  }))!
  const listed = (...subagents: SubagentIdentity[]) => new Map(subagents.map((subagent) => [subagent.childThreadId, subagent]))
  const icon = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.m-notice__icon')!
  const mark = (name: RegExp) => icon(name).querySelector('[data-mark]')?.getAttribute('data-mark') ?? 'robot'

  it('is the logo of the provider its subagent runs on, found in the thread’s list of subagents by its thread', () => {
    const value: SubagentProviders = {
      inherited: 'anthropic',
      providers: [{ id: 'claude', instanceId: 'claude:work' }],
      subagents: listed(
        { childThreadId: 'c-codex', provider: 'codex' },
        { childThreadId: 'c-account', provider: 'claude:work' },
        { childThreadId: 'c-inherits' },
        { childThreadId: 'c-started' },
        { childThreadId: 'c-far', provider: 'claude', computer: { node: 'nod_x', name: 'Studio PC', ref: 'nod_x:t1' } },
        { childThreadId: 'c-far-default', computer: { node: 'nod_x', name: 'Studio PC' } },
      ),
      started: new Map([['c-started', 'codex']]),
    }
    render(
      <SubagentProvidersContext.Provider value={value}>
        <NoticeMessage item={results([['c-codex', 'Codex one', 'completed'], ['c-account', 'Account one', 'completed'], ['c-inherits', 'Inherits', 'completed'], ['c-started', 'Started here', 'completed'], ['c-far', 'Far one', 'completed'], ['c-far-default', 'Far default', 'completed']])} />
      </SubagentProvidersContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '1 more' }))
    expect(mark(/^Subagent, Codex one/)).toBe('openai')
    expect(mark(/^Subagent, Account one/)).toBe('claude')
    // It inherited its parent's provider: the one the turn that started it ran on, and the robot when that is unknown,
    // never the provider of the turn the notice came in.
    expect(mark(/^Subagent, Started here/)).toBe('openai')
    expect(mark(/^Subagent, Inherits/)).toBe('robot')
    // On another computer: only an id that names its provider; that computer's default stays the robot.
    expect(mark(/^Subagent, Far one/)).toBe('claude')
    expect(mark(/^Subagent, Far default/)).toBe('robot')
  })

  it('stays the robot for a deleted subagent unless its id names its provider anywhere', () => {
    const value: SubagentProviders = {
      inherited: 'anthropic',
      providers: [{ id: 'claude', instanceId: 'claude:work' }],
      started: new Map([['c-default', 'claude']]),
      subagents: listed(
        // Its row no longer says where it ran: its computer's default, or an account there, could be anything.
        { childThreadId: 'c-default', removed: true },
        { childThreadId: 'c-account', provider: 'claude:work', removed: true },
        { childThreadId: 'c-named', provider: 'codex', removed: true },
      ),
    }
    render(
      <SubagentProvidersContext.Provider value={value}>
        <NoticeMessage item={results([['c-default', 'Deleted default', 'completed'], ['c-account', 'Deleted account', 'completed'], ['c-named', 'Deleted named', 'completed']])} />
      </SubagentProvidersContext.Provider>,
    )
    expect(mark(/^Subagent, Deleted default/)).toBe('robot')
    expect(mark(/^Subagent, Deleted account/)).toBe('claude')
    expect(mark(/^Subagent, Deleted named/)).toBe('openai')
  })

  it('stays the robot for a subagent the list doesn’t name, or without a list, and keeps a failure or question in view', () => {
    const item = results([['c-gone', 'Gone', 'completed'], ['c-failed', 'Broke', 'failed'], ['c-asks', 'Asks', 'working', 'question']])
    const { unmount } = render(<NoticeMessage item={item} />)
    for (const name of [/^Subagent, Gone/, /^Subagent, Broke/, /^Subagent, Asks/]) expect(mark(name)).toBe('robot')
    expect(icon(/^Subagent, Broke/)).toHaveAttribute('data-tone', 'failed')
    unmount()
    render(
      <SubagentProvidersContext.Provider value={{ subagents: listed({ childThreadId: 'c-failed', provider: 'codex' }, { childThreadId: 'c-asks', provider: 'codex' }) }}>
        <NoticeMessage item={item} />
      </SubagentProvidersContext.Provider>,
    )
    expect(mark(/^Subagent, Gone/)).toBe('robot')
    expect(icon(/^Subagent, Gone/).querySelector('.m-notice__dot')).toBeNull()
    // A logo can't take the row's colour: a dot on its corner does.
    expect(mark(/^Subagent, Broke/)).toBe('openai')
    expect(icon(/^Subagent, Broke/).querySelector('.m-notice__dot')).toHaveAttribute('data-tone', 'failed')
    expect(icon(/^Subagent, Asks/).querySelector('.m-notice__dot')).toHaveAttribute('data-tone', 'asking')
  })
})
