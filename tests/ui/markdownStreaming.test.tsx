// A reply drawn while it streams, where Markdown is lexed in a worker (as on a phone): each text it is given shows as
// soon as the worker has read it, even when more came meanwhile, and never goes back to an older one.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { WorkerRequest, WorkerResponse } from '../../src/ui/timeline/markdownWorker'
import { lexMarkdown } from '../../src/ui/timeline/markdownLexer'

/** A worker that answers only when the test says so. */
class HeldWorker {
  static last: HeldWorker | undefined
  onmessage: ((event: { data: WorkerResponse }) => void) | null = null
  onerror: (() => void) | null = null
  readonly asked: Array<Extract<WorkerRequest, { kind: 'lex' }>> = []
  constructor() {
    HeldWorker.last = this
  }
  postMessage(request: WorkerRequest): void {
    if (request.kind === 'lex') this.asked.push(request)
  }
  terminate(): void {}
  /** Answers the lex of `text`, or fails it. */
  answer(text: string, fail = false): void {
    const request = this.asked.find((entry) => entry.text === text)
    if (!request) throw new Error(`not asked: ${text}`)
    this.onmessage?.({ data: fail ? { id: request.id, error: true } : { id: request.id, tokens: lexMarkdown(text) } })
  }
}

let Markdown: typeof import('../../src/ui/timeline/Markdown').Markdown
let parseMarkdown: typeof import('../../src/ui/timeline/Markdown').parseMarkdown

beforeEach(async () => {
  vi.stubGlobal('Worker', HeldWorker)
  // The page's one worker is made on first use: each test gets its own.
  vi.resetModules()
  ;({ Markdown, parseMarkdown } = await import('../../src/ui/timeline/Markdown'))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const shown = (container: HTMLElement) => container.textContent?.trim()
const settle = () => act(async () => { await Promise.resolve() })

it('shows each text the worker read while newer text waits, so a long paragraph grows word by word', async () => {
  const { container, rerender } = render(<Markdown text="One" streaming />)
  expect(shown(container)).toBe('One')
  rerender(<Markdown text="One two" streaming />)
  rerender(<Markdown text="One two three" streaming />)
  rerender(<Markdown text="One two three four" streaming />)
  const worker = HeldWorker.last!
  // One lex at a time: the text that came meanwhile waits for it, and only the newest of those is asked for next.
  expect(worker.asked.map((entry) => entry.text)).toEqual(['One two'])
  await act(async () => worker.answer('One two'))
  expect(shown(container)).toBe('One two')
  expect(worker.asked.map((entry) => entry.text)).toEqual(['One two', 'One two three four'])
  await act(async () => worker.answer('One two three four'))
  expect(shown(container)).toBe('One two three four')
})

it('never goes back to an older text read late', async () => {
  const { container, rerender } = render(<Markdown text="Alpha" streaming />)
  rerender(<Markdown text="Alpha beta" streaming />)
  const worker = HeldWorker.last!
  // The reply ends with a text already read (it is drawn elsewhere too): it shows at once, while the worker still
  // reads an older one.
  parseMarkdown('Alpha beta gamma')
  rerender(<Markdown text="Alpha beta gamma" />)
  expect(shown(container)).toBe('Alpha beta gamma')
  await act(async () => worker.answer('Alpha beta'))
  await settle()
  expect(shown(container)).toBe('Alpha beta gamma')
})

it('lexes in place a text the worker could not read, and goes on', async () => {
  const { container, rerender } = render(<Markdown text="Red" streaming />)
  rerender(<Markdown text="Red green" streaming />)
  rerender(<Markdown text="Red green blue" streaming />)
  const worker = HeldWorker.last!
  await act(async () => worker.answer('Red green', true))
  expect(shown(container)).toBe('Red green')
  await act(async () => worker.answer('Red green blue'))
  expect(shown(container)).toBe('Red green blue')
})

it('changes nothing once it is gone', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const { rerender, unmount } = render(<Markdown text="Up" streaming />)
  rerender(<Markdown text="Up down" streaming />)
  rerender(<Markdown text="Up down left" streaming />)
  const worker = HeldWorker.last!
  unmount()
  await act(async () => worker.answer('Up down'))
  // Nothing more is asked for a reply no longer drawn.
  expect(worker.asked.map((entry) => entry.text)).toEqual(['Up down'])
  expect(errors).not.toHaveBeenCalled()
  errors.mockRestore()
})
