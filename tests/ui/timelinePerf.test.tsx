import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { useContext } from 'react'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'

// Count settled-turn renders through the Worked line each settled TurnView draws.
const workedFor = vi.hoisted(() => ({ calls: [] as number[] }))
vi.mock('../../src/ui/timeline/format', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/timeline/format')>()
  return {
    ...actual,
    formatWorkedFor: (ms: number) => {
      workedFor.calls.push(ms)
      return actual.formatWorkedFor(ms)
    },
  }
})

// Record the context values every message row reads.
const seen = vi.hoisted(() => ({ selection: [] as unknown[], gallery: [] as unknown[] }))
vi.mock('../../src/ui/components/MessageSelection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/components/MessageSelection')>()
  const { ImageGalleryContext } = await import('../../src/ui/timeline/ImageLightbox')
  return {
    ...actual,
    useMessageRow: (id: string) => {
      seen.selection.push(useContext(actual.MessageSelectionContext))
      seen.gallery.push(useContext(ImageGalleryContext))
      return actual.useMessageRow(id)
    },
  }
})

const { Timeline } = await import('../../src/ui/timeline/Timeline')
const { CodeBlock, Markdown } = await import('../../src/ui/timeline/Markdown')

afterEach(() => cleanup())
beforeAll(() => import('../../src/ui/timeline/highlight'))

const at = Date.parse('2026-10-21T10:00:00Z')
const idle: ThreadDisplayState = { questions: [] }
const settled: ChatItem[] = [
  { id: 'u1', role: 'user', kind: 'message', text: 'First', createdAt: at, status: 'done' },
  { id: 'a1', role: 'assistant', kind: 'message', text: 'First answer ![pic](https://example.com/a.png)', createdAt: at + 11_000, status: 'done' },
  { id: 'u2', role: 'user', kind: 'message', text: 'Second', createdAt: at + 20_000, status: 'done' },
  { id: 'a2', role: 'assistant', kind: 'message', text: 'Second answer', createdAt: at + 42_000, status: 'done' },
  { id: 'u3', role: 'user', kind: 'message', text: 'Third', createdAt: at + 60_000, status: 'done' },
]
const withTail = (text: string): ChatItem[] => [...settled, { id: 'a3', role: 'assistant', kind: 'message', text, createdAt: at + 61_000, status: 'streaming' }]
const display: ThreadDisplayState = { questions: [], phase: 'streaming', turnStartedAt: at + 60_000 }

describe('timeline streaming', () => {
  it('re-renders only the live tail, with stable contexts, while a reply streams', () => {
    const { rerender, getByText } = render(<Timeline items={withTail('Hel')} display={display} active />)
    expect(workedFor.calls.filter((ms) => ms === 11_000 || ms === 22_000).length).toBeGreaterThan(0)
    workedFor.calls.length = 0
    const selection = seen.selection[seen.selection.length - 1]
    const gallery = seen.gallery[seen.gallery.length - 1]
    seen.selection.length = 0
    seen.gallery.length = 0
    for (const text of ['Hello', 'Hello the', 'Hello there, friend']) rerender(<Timeline items={withTail(text)} display={display} active />)
    expect(getByText('Hello there, friend')).toBeInTheDocument()
    // Settled turns drew nothing again.
    expect(workedFor.calls).toEqual([])
    // The live row re-rendered and saw the same context values.
    expect(seen.selection.length).toBeGreaterThan(0)
    expect(seen.selection.every((value) => value === selection)).toBe(true)
    expect(seen.gallery.every((value) => value === gallery)).toBe(true)
  })

  it('windows long transcripts to the newest turns', () => {
    const many: ChatItem[] = Array.from({ length: 80 }, (_, i) => [
      { id: `u${i}`, role: 'user', kind: 'message', text: `Question ${i}`, createdAt: at + i * 10, status: 'done' } as ChatItem,
      { id: `a${i}`, role: 'assistant', kind: 'message', text: `Answer ${i}`, createdAt: at + i * 10 + 5, status: 'done' } as ChatItem,
    ]).flat()
    const { queryByText, getByTestId } = render(<Timeline items={many} display={idle} active={false} />)
    expect(queryByText('Question 0')).toBeNull()
    expect(queryByText('Question 79')).toBeInTheDocument()
    getByTestId('show-earlier-turns').click()
    return waitFor(() => expect(queryByText('Question 0')).toBeInTheDocument())
  })
})

describe('code highlighting', () => {
  const highlighted = (container: HTMLElement) => container.querySelector('.m-code__body.hljs')

  it('highlights a normal block', async () => {
    const { container } = render(<CodeBlock code={'const a = 1'} language="ts" />)
    await waitFor(() => expect(highlighted(container)).not.toBeNull())
  })

  it('keeps blocks over 20,000 characters or 500 lines plain', async () => {
    const long = render(<CodeBlock code={`const a = "${'x'.repeat(20_001)}"`} language="ts" />)
    const tall = render(<CodeBlock code={Array.from({ length: 501 }, (_, i) => `const a${i} = ${i}`).join('\n')} language="ts" />)
    const control = render(<CodeBlock code={'const b = 2'} language="ts" />)
    await waitFor(() => expect(highlighted(control.container)).not.toBeNull())
    expect(highlighted(long.container)).toBeNull()
    expect(highlighted(tall.container)).toBeNull()
  })

  it('defers highlighting a code block while its reply streams', async () => {
    const text = 'Here:\n\n```ts\nconst streaming = 1\n'
    const { container, rerender } = render(<Markdown text={text} streaming />)
    const control = render(<CodeBlock code={'const c = 3'} language="ts" />)
    await waitFor(() => expect(highlighted(control.container)).not.toBeNull())
    expect(highlighted(container)).toBeNull()
    rerender(<Markdown text={`${text}\`\`\`\n`} />)
    await waitFor(() => expect(highlighted(container)).not.toBeNull())
  })
})
