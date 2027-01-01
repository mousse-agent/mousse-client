// What a thread drew once stays drawn while it works: a reply being written draws its last block, not all of them, and the
// band over a working line is the compositor's to move.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { ChatItem, LlmModelOption } from '../../src/connection/types'
import { foldItems } from '../../src/connection/timelineItems'

// Every code block drawn, by its code; and a worker that answers when the test says.
const drawn = vi.hoisted(() => ({ code: [] as string[] }))
const worker = vi.hoisted(() => ({ asked: [] as Array<{ text: string; answer: (tokens: unknown) => void }>, on: false }))
vi.mock('../../src/ui/timeline/useHighlight', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/ui/timeline/useHighlight')>()),
  useHighlight: (code: string) => { drawn.code.push(code); return undefined },
  lexInWorker: (text: string) => (worker.on ? new Promise((answer) => worker.asked.push({ text, answer })) : undefined),
}))

const { keepWritten, Markdown, parseMarkdown } = await import('../../src/ui/timeline/Markdown')
const { threadImages } = await import('../../src/ui/timeline/format')
const { groupModelsByFamily } = await import('../../src/ui/lib/modelVariants')
const { Shimmer } = await import('../../src/ui/timeline/ToolCards')
const { useMessageSelection } = await import('../../src/ui/components/MessageSelection')

afterEach(() => { cleanup(); vi.unstubAllGlobals(); drawn.code.length = 0; worker.asked.length = 0; worker.on = false })

const lex = (text: string) => parseMarkdown(text, false)

describe('keepWritten', () => {
  const start = '# Title\n\nFirst words.\n\n- one\n- two'

  it('keeps every block before the one being written', () => {
    const last = lex(start)
    const next = lex(`${start} and more`)
    const kept = keepWritten(last, next)
    expect(kept).toEqual([...next])
    expect(kept.slice(0, -1).every((token, index) => token === last[index])).toBe(true)
    expect(kept.at(-1)).toBe(next.at(-1))
  })

  it('takes a block that turned into something else, and all after it, anew', () => {
    const last = lex('One\n\nTwo\n\nThree')
    const next = lex('One\n\nTwo\n===\n\nThree')
    const kept = keepWritten(last, next)
    expect(kept[0]).toBe(last[0])
    expect(kept.slice(2)).toEqual(next.slice(2))
    expect(kept[2]).toMatchObject({ type: 'heading' })
  })

  it('keeps nothing when a link is defined later that words before it use', () => {
    const last = lex('See [the notes][n].\n\nMore')
    const next = lex('See [the notes][n].\n\nMore\n\n[n]: https://example.com/notes')
    expect(last[0]!.raw).toBe(next[0]!.raw)
    expect(keepWritten(last, next)).toBe(next)
  })

  it('has nothing to keep at first, or of another text', () => {
    const next = lex('Words')
    expect(keepWritten(undefined, next)).toBe(next)
    expect(keepWritten(lex('Other'), next)).toBe(next)
  })
})

describe('a reply being written', () => {
  const code = (n: number) => `\`\`\`ts\nconst part${n} = ${n}\n\`\`\`\n\n`

  it('draws only the block that grows', () => {
    const text = `${code(1)}${code(2)}Now the`
    const { rerender, container } = render(<Markdown text={text} streaming />)
    expect(container.querySelectorAll('.m-code')).toHaveLength(2)
    drawn.code.length = 0
    for (const more of [' last', ' last words', ' last words come']) rerender(<Markdown text={text + more} streaming />)
    expect(container).toHaveTextContent('Now the last words come')
    expect(drawn.code).toEqual([])
  })

  it('reads the same as one drawn whole, at every step', () => {
    const whole = `# Plan\n\nSee [notes][n] and **this**.\n\n${code(1)}1. one\n2. two\n\n   more\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> said\n\n[n]: https://example.com/notes\n\nEnd`
    const growing = render(<Markdown text="#" streaming />)
    for (let end = 2; end <= whole.length; end += 3) {
      const text = whole.slice(0, end)
      growing.rerender(<Markdown text={text} streaming />)
      const fresh = render(<Markdown text={text} streaming />)
      expect(growing.container.innerHTML).toBe(fresh.container.innerHTML)
      fresh.unmount()
    }
  })

  it('draws what the worker read, and does not read the text again itself', async () => {
    vi.stubGlobal('Worker', class {})
    worker.on = true
    const { rerender, container } = render(<Markdown text="One" streaming />)
    rerender(<Markdown text="One two" streaming />)
    expect(worker.asked.map((ask) => ask.text)).toEqual(['One two'])
    // Tokens only the worker could have given.
    await act(async () => worker.asked[0]!.answer(lex('From the worker')))
    expect(container).toHaveTextContent('From the worker')
  })
})

describe('what is read once', () => {
  it('merges the same two thoughts into the same row', () => {
    const thought = (id: string, text: string): ChatItem => ({ id, role: 'assistant', kind: 'thinking', text, createdAt: 1, status: 'done' })
    const [a, b, c] = [thought('a', 'Looking'), thought('b', 'Still looking'), thought('c', 'Found it')]
    const first = foldItems([a, b, c])
    expect(first).toEqual([{ ...a, text: 'Looking\n\nStill looking\n\nFound it' }])
    expect(foldItems([a, b, c])[0]).toBe(first[0])
    // A thought that grew is a new one.
    expect(foldItems([a, b, { ...c, text: 'Found it all', status: 'streaming' }])[0]).toMatchObject({ text: 'Looking\n\nStill looking\n\nFound it all', status: 'streaming' })
  })

  it("reads a message's pictures once, and again when the message changes", () => {
    const read = vi.fn((href: string) => href)
    const item: ChatItem = { id: 'a', role: 'assistant', kind: 'message', text: '![one](https://example.com/1.png)', createdAt: 1 }
    const again = { ...item, id: 'b' }
    expect(threadImages([item, again], read)).toEqual([{ src: 'https://example.com/1.png', name: 'one' }])
    expect(threadImages([item, again], read)).toHaveLength(1)
    expect(read).toHaveBeenCalledTimes(2)
    expect(threadImages([{ ...item, text: '![two](https://example.com/2.png)' }, again], read).map((image) => image.name)).toEqual(['two', 'one'])
  })

  it('groups a list of models once for each provider', () => {
    const models = [{ id: 'alpha-2', label: 'Alpha 2', efforts: [] }, { id: 'alpha-1', label: 'Alpha 1', efforts: [] }] satisfies LlmModelOption[]
    expect(groupModelsByFamily('p', models)).toBe(groupModelsByFamily('p', models))
    expect(groupModelsByFamily('q', models)).not.toBe(groupModelsByFamily('p', models))
    expect(groupModelsByFamily('p', [...models])).toEqual(groupModelsByFamily('p', models))
  })
})

describe('the band over a working line', () => {
  it('is a copy only the eye gets, there only while the line works', () => {
    const { container, rerender } = render(<Shimmer active words="Running tests" />)
    const band = container.querySelector('.m-shine')!
    expect(band).toHaveAttribute('data-words', 'Running tests')
    expect(band).toHaveAttribute('aria-hidden', 'true')
    expect(container.textContent).toBe('Running tests')
    rerender(<Shimmer active={false} words="Running tests" />)
    expect(container.querySelector('.m-shine')).toBeNull()
  })

  it('moves by transform alone, so the page does nothing for it', () => {
    const css = ['src/ui/components/shine.css', 'src/ui/bots/bots.css'].map((file) => readFileSync(file, 'utf8')).join('\n')
    const frames = [...css.matchAll(/@keyframes (?:m|bot)-shine[\w-]* \{(.*)\}$/gm)].map((match) => match[1]!)
    expect(frames).toHaveLength(4)
    for (const frame of frames) expect(frame.replace(/(?:from|to) \{ transform: translateX\([^)]*\); \}/g, '').trim()).toBe('')
  })
})

describe('the first touch', () => {
  function Host() { useMessageSelection(undefined, new Set()); return null }
  const pointer = (coarse: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: coarse && query.includes('coarse'), addEventListener() {}, removeEventListener() {} }))

  it('finds a phone already marked as touched, and a computer not', () => {
    delete document.documentElement.dataset.input
    pointer(false)
    render(<Host />).unmount()
    expect(document.documentElement.dataset.input).toBeUndefined()
    pointer(true)
    render(<Host />)
    expect(document.documentElement.dataset.input).toBe('touch')
  })
})
