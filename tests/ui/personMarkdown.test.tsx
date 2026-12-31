import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatItem, QueuedMessage, ThreadDisplayState } from '../../src/connection/types'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { escapeCasualMarkdown } from '../../src/ui/timeline/PersonText'
import { LinksContext, type LinksValue } from '../../src/ui/links/MousseLinks'
import { registerQuote, resetQuoteRegistry } from '../../src/ui/lib/composerQuotes'
import { QueuedMessages } from '../../src/ui/components/QueuedMessages'
import type { ThreadQueue } from '../../src/ui/hooks/useThreadQueue'

afterEach(() => {
  cleanup()
  resetQuoteRegistry()
})

const at = Date.parse('2026-12-11T10:00:00Z')
const idle: ThreadDisplayState = { questions: [] }
const person = (text: string, fields: Partial<ChatItem> = {}): ChatItem => ({ id: 'u1', role: 'user', kind: 'message', text, createdAt: at, status: 'done', ...fields })

function renderPerson(item: ChatItem) {
  const opened: string[] = []
  const links: LinksValue = {
    target: (link, label) => ({ label: label ?? link.id, tone: 'neutral', icon: link.kind === 'bot' ? 'bot' : 'thread', open: { notice: { title: '', text: '' } } }),
    open: (link) => { opened.push(link.href) },
    threadTitle: () => undefined,
    openOn: (_computer, _threadId, href) => { opened.push(href) },
  }
  const utils = render(<LinksContext.Provider value={links}><Timeline items={[item]} display={idle} active={false} /></LinksContext.Provider>)
  const text = () => utils.container.querySelector<HTMLElement>('[data-role="user"] .m-tl-user__text')!
  return { ...utils, opened, text }
}

describe('escapeCasualMarkdown', () => {
  it('escapes a line that is only a list marker', () => {
    expect(escapeCasualMarkdown('Steps:\n1.\n1)\n*\n-\n+')).toBe('Steps:\n1\\.\n1\\)\n\\*\n\\-\n\\+')
    expect(escapeCasualMarkdown('  12.  ')).toBe('  12\\.')
  })

  it('escapes a --- or === line right under text, and leaves a rule after a blank line', () => {
    expect(escapeCasualMarkdown('Totals\n---\nmore')).toBe('Totals\n\\---\nmore')
    expect(escapeCasualMarkdown('Totals\n===')).toBe('Totals\n\\===')
    expect(escapeCasualMarkdown('Above\n\n---\n\nBelow')).toBe('Above\n\n---\n\nBelow')
  })

  it('leaves real lists, list items with words and code fences as written', () => {
    const text = '1. one\n2. two\n- a\n  - nested\n\n```\n-\n1.\ntext\n---\n```\n~~~\n*\n~~~'
    expect(escapeCasualMarkdown(text)).toBe(text)
  })

  it('escapes a marker in a list item continued after a blank line, which is not code', () => {
    expect(escapeCasualMarkdown('- item\n\n    continuation\n    -')).toBe('- item\n\n    continuation\n    \\-')
    expect(escapeCasualMarkdown('- item\n\nDone.\n\n    code\n    -')).toBe('- item\n\nDone.\n\n    code\n    -')
    // A bare marker does not start a list, and a fence after a list ends it: the indented code after either stays code.
    expect(escapeCasualMarkdown('-\n\n    echo hello\n    -')).toBe('\\-\n\n    echo hello\n    -')
    expect(escapeCasualMarkdown('- item\n\n```\nx\n```\n\n    code\n    -')).toBe('- item\n\n```\nx\n```\n\n    code\n    -')
    expect(escapeCasualMarkdown('- item\n\n ```\nx\n ```\n\n    code\n    -')).toBe('- item\n\n ```\nx\n ```\n\n    code\n    -')
    // A fence inside the item keeps the list going; so does a nested item's outer text.
    expect(escapeCasualMarkdown('- item\n\n  ```\n  x\n  ```\n\n    continuation\n    -')).toBe('- item\n\n  ```\n  x\n  ```\n\n    continuation\n    \\-')
    expect(escapeCasualMarkdown('- a\n  - b\n\n  more a\n\n    -')).toBe('- a\n  - b\n\n  more a\n\n    \\-')
    // Code indented four past a list item's words is code.
    expect(escapeCasualMarkdown('- item\n\n      code\n      -')).toBe('- item\n\n      code\n      -')
  })

  it('applies the same guards inside a quote, and leaves a fence there as written', () => {
    expect(escapeCasualMarkdown('> quote\n> ---\n> -')).toBe('> quote\n> \\---\n> \\-')
    expect(escapeCasualMarkdown('> ```\n> -\n> ```\n> text\n> ===')).toBe('> ```\n> -\n> ```\n> text\n> \\===')
  })

  it('reads code the way Markdown does: over-indented fences, quoted fences and raw HTML keep their lines', () => {
    for (const text of ['```\n    ```\n-\n```', '> ````\n> ```\n> -\n> ````', '<div>\n-\n</div>', '- item\n\n ```\nx\n ```\n\n    code\n    -']) {
      expect(escapeCasualMarkdown(text)).toBe(text)
    }
    expect(escapeCasualMarkdown('> ```\n> x\n\n-')).toBe('> ```\n> x\n\n\\-')
    expect(escapeCasualMarkdown('> ```\n> x\n\n> -')).toBe('> ```\n> x\n\n> \\-')
    expect(escapeCasualMarkdown('> - item\n>\n>     continuation\n>     -')).toBe('> - item\n>\n>     continuation\n>     \\-')
    // A code span over several lines keeps its marker; a rule after a closing fence stays a rule.
    expect(escapeCasualMarkdown('`\n*\n`')).toBe('`\n*\n`')
    expect(escapeCasualMarkdown('```\nx\n```\n---')).toBe('```\nx\n```\n---')
    expect(escapeCasualMarkdown('```\nx\n```\n---\n---\n---\n---')).toBe('```\nx\n```\n---\n---\n---\n---')
    // Text that already holds tag-like characters still ends.
    expect(escapeCasualMarkdown('```\n\uE000999\uE001\n-\n```')).toBe('```\n\uE000999\uE001\n-\n```')
    // A code span that only the escape made does not undo it: the line stays words, not a heading.
    expect(escapeCasualMarkdown('Use `code\n---\nhere`')).toBe('Use `code\n\\---\nhere`')
    // The same escaped words in code and in text: only the code keeps them as typed.
    expect(escapeCasualMarkdown('Plain\n-\nmore\n\n    code\n    -')).toBe('Plain\n\\-\nmore\n\n    code\n    -')
  })

  it('leaves an indented code block as written, and escapes again after it', () => {
    expect(escapeCasualMarkdown('Example:\n\n    echo hello\n    -\n\n    1.\nafter\n-')).toBe('Example:\n\n    echo hello\n    -\n\n    1.\nafter\n\\-')
  })
})

describe('a person message in the timeline', () => {
  it('renders bold, italic, nested lists, code, headings and tables like a reply, and a quote paragraph as a reply quote', () => {
    const { text } = renderPerson(person([
      '# Plan',
      '',
      'Make it **bold** and *calm* with `npm test`.',
      '',
      '1. First',
      '   - nested',
      '2. Second',
      '',
      '> quoted',
      '',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '```ts',
      'const x = 1',
      '```',
    ].join('\n')))
    const box = text()
    expect(box.querySelector('.m-md.m-md--person')).not.toBeNull()
    expect(box.querySelector('h1.m-md-h1')).toHaveTextContent('Plan')
    expect(box.querySelector('strong.m-md-strong')).toHaveTextContent('bold')
    expect(box.querySelector('em')).toHaveTextContent('calm')
    expect(box.querySelector('code.m-md-code')).toHaveTextContent('npm test')
    expect(box.querySelector('ol.m-md-ol > li > ul.m-md-ul > li')).toHaveTextContent('nested')
    // A paragraph of `>` lines is what the desktop and the phone send a reply's quote as: a quote pill, as on the desktop.
    expect(box.querySelector('blockquote')).toBeNull()
    expect(box.querySelector('.m-sent-quote')).toHaveTextContent('quoted')
    expect(box.querySelector('table.m-md-table td')).toHaveTextContent('1')
    expect(box.querySelector('.m-code')).toHaveTextContent('const x = 1')
    expect(box.textContent).not.toContain('**')
  })

  it('shows typed HTML as text, never as HTML', () => {
    const { text } = renderPerson(person('Use <b>this</b> here,<br>not <br/> a break\n\n<div onclick="x()">box</div>\n\n<script>alert(1)</script>\n\n- item<br>one\n\n| a |\n|---|\n| cell<br>two |'))
    const box = text()
    expect(box.querySelector('b, br, div[onclick], script')).toBeNull()
    expect(box.textContent).toContain('<b>this</b> here,<br>not <br/> a break')
    expect(box.textContent).toContain('<div onclick="x()">box</div>')
    expect(box.textContent).toContain('<script>alert(1)</script>')
    expect(box.querySelector('li')).toHaveTextContent('item<br>one')
    expect(box.querySelector('td')).toHaveTextContent('cell<br>two')
  })

  it('shows a dash under a list item continuation as typed, not as a heading', () => {
    const { text } = renderPerson(person('- item\n\n    continuation\n    -'))
    expect(text().querySelector('h1, h2')).toBeNull()
    expect(text().querySelector('li')!.textContent).toMatch(/continuation\n\s*-$/)
  })

  it('shows a bare list marker and a --- under a line as typed', () => {
    const { text } = renderPerson(person('Shopping\n---\nmilk\n1.\n-'))
    const box = text()
    expect(box.querySelector('h1, h2, li, hr')).toBeNull()
    expect(box.textContent).toBe('Shopping\n---\nmilk\n1.\n-')
  })

  it('keeps single line breaks and the bubble keeps them on screen', () => {
    const { text } = renderPerson(person('line one\nline two\nline three'))
    expect(text().querySelector('p.m-md-p')!.textContent).toBe('line one\nline two\nline three')
    const css = readFileSync(resolve(process.cwd(), 'src/ui/theme/timeline.css'), 'utf8')
    expect(css).toMatch(/\.m-tl-user__bubble \{[^}]*white-space: pre-wrap;/)
  })

  it('keeps thread links as chips and web links as links', () => {
    const { text, opened } = renderPerson(person('See mousse://thread/abc-1 and [the docs](https://example.com)'))
    fireEvent.click(within(text()).getByRole('button', { name: 'Thread: abc-1' }))
    expect(opened).toEqual(['mousse://thread/abc-1'])
    expect(within(text()).getByRole('link', { name: 'the docs' })).toHaveAttribute('href', 'https://example.com/')
  })

  it('shows the quote a message opens with as a reply chip over its words, and copies the original Markdown', async () => {
    registerQuote({ text: 'the old reply', sourceId: 'a1' })
    const message = '"the old reply"\n\nPlease **retry**'
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { text, container } = renderPerson(person(message))
    expect(within(container.querySelector<HTMLElement>('[data-role="user"]')!).getByText('the old reply')).toHaveClass('m-reply-chip__text')
    expect(text()).toHaveTextContent(/^Please retry$/)
    expect(text().querySelector('strong')).toHaveTextContent('retry')
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(message))
  })

  it("draws an agent's message the same way once its line is open", () => {
    const { container } = renderPerson(person('Status: **green**', { agent: { threadId: 't9', title: 'Release' } }))
    fireEvent.click(screen.getByRole('button', { name: /Agent “Release”/ }))
    expect(container.querySelector('.m-notice__words strong')).toHaveTextContent('green')
  })
})

describe('a queued message', () => {
  const noop = () => undefined
  const queueOf = (items: QueuedMessage[], extra: Partial<ThreadQueue> = {}) => ({
    items,
    busyIds: new Set<string>(), hold: null, clearError: noop, refresh: noop, enqueue: async () => true, has: () => false, steer: noop, remove: noop, move: noop,
    steersOnTheWay: [], beginSteer: () => false, endSteer: noop, sendSteersNow: async () => false,
    startEdit: noop, updateEdit: noop, closeEdit: noop, saveEdit: noop,
    ...extra,
  } satisfies ThreadQueue)
  const waiting = (id: string, content: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, content, enqueuedAt: at, intent: 'queue', state: 'pending', ...extra })

  it("keeps other agents' messages apart, behind one line above yours, with their own actions", () => {
    const steer = vi.fn()
    const remove = vi.fn()
    const from = (id: string, words: string, title: string) => waiting(id, `[header]\n\n${words}`, { agent: { threadId: `t-${title}`, title }, agentWords: words })
    const { container } = render(<QueuedMessages queue={queueOf([from('a1', 'Use the new port.', 'Release'), waiting('q1', 'Mine'), from('a2', 'Rename it too.', 'Release')], { steer, remove })} />)
    expect([...container.querySelectorAll('.m-queued__message')].map((bubble) => bubble.textContent)).toEqual(['Mine'])
    expect(screen.queryByText('Use the new port.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '2 messages from Agent “Release”' }))
    const rows = screen.getAllByRole('note', { name: 'Message from an agent' })
    expect(rows.map((row) => row.textContent)).toEqual(['Agent “Release” Use the new port.', 'Agent “Release” Rename it too.'])
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Send now' }))
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Remove queued message' }))
    expect(steer).toHaveBeenCalledWith('a2')
    expect(remove).toHaveBeenCalledWith('a1')
    expect(within(rows[0]!).queryByRole('button', { name: /edit/i })).toBeNull()
  })

  it('shows its words as Markdown, with the same guard', () => {
    const { container } = render(<QueuedMessages queue={queueOf([waiting('q1', 'Then **ship** it\n---\nsoon')])} />)
    const bubble = container.querySelector('.m-queued__message')!
    expect(bubble.querySelector('strong')).toHaveTextContent('ship')
    expect(bubble.querySelector('h1, h2, hr')).toBeNull()
    expect(bubble.textContent).toBe('Then ship it\n---\nsoon')
  })
})
