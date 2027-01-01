// What a thread drew once stays drawn while it works: a reply being written draws its last block, not all of them, and the
// band over a working line is the compositor's to move.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { TokensList } from 'marked'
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

const { keepWritten, Markdown, markdownTokens, parseMarkdown } = await import('../../src/ui/timeline/Markdown')
const { threadImages } = await import('../../src/ui/timeline/format')
const { groupModelsByFamily } = await import('../../src/ui/lib/modelVariants')
const { Shimmer } = await import('../../src/ui/timeline/ToolCards')
const { useMessageSelection } = await import('../../src/ui/components/MessageSelection')

afterEach(() => { cleanup(); vi.unstubAllGlobals(); drawn.code.length = 0; worker.asked.length = 0; worker.on = false })

const lex = (text: string) => parseMarkdown(text, false) as TokensList

describe('keepWritten', () => {
  const start = '# Title\n\nFirst words.\n\n- one\n- two'

  it('keeps every block before the one being written', () => {
    const last = lex(start)
    const next = lex(`${start} and more`)
    const kept = keepWritten(last, next)
    expect(kept).toEqual(next)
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

  it('keeps nothing when a link stops being defined, however many texts later', () => {
    const start = 'See [docs][n].\n\n[n]: https://example.com/'
    const second = keepWritten(lex(start), lex(`${start} `))
    expect((second as { links?: unknown }).links).toEqual(lex(`${start} `).links)
    const third = lex(`${start} details`)
    expect(keepWritten(second, third)).toBe(third)
  })

  it('has nothing to keep at first, or of another text', () => {
    const next = lex('Words')
    expect(keepWritten(undefined, next)).toBe(next)
    expect(keepWritten(lex('Other'), next)).toBe(next)
  })
})

describe('a reply being written', () => {
  const code = (n: number) => `\`\`\`ts\nconst part${n} = ${n}\n\`\`\`\n\n`
  /** The next text of a reply, once the worker has read it. Its answer is a copy, as a message from a worker is. */
  const write = async (text: string, rerender: (ui: JSX.Element) => void, streaming = true) => {
    rerender(<Markdown text={text} streaming={streaming} />)
    await act(async () => { for (const ask of worker.asked.splice(0)) ask.answer(structuredClone(lex(ask.text))) })
  }
  beforeEach(() => { vi.stubGlobal('Worker', class {}); worker.on = true })

  it('draws only the block that grows', async () => {
    const text = `${code(1)}${code(2)}Now the`
    const { rerender, container } = render(<Markdown text={text} streaming />)
    expect(container.querySelectorAll('.m-code')).toHaveLength(2)
    drawn.code.length = 0
    for (const more of [' last', ' last words', ' last words come']) await write(text + more, rerender)
    expect(container).toHaveTextContent('Now the last words come')
    expect(drawn.code).toEqual([])
  })

  it('reads the same as one drawn whole, at every step', async () => {
    const whole = `# Plan\n\nSee [notes][n] and **this**.\n\n${code(1)}1. one\n2. two\n\n   more\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> said\n\n[n]: https://example.com/notes\n\nEnd`
    const growing = render(<Markdown text="#" streaming />)
    for (let end = 2; end <= whole.length; end += 1) {
      const text = whole.slice(0, end)
      await write(text, growing.rerender)
      const fresh = render(<Markdown text={text} streaming />)
      expect(growing.container.innerHTML).toBe(fresh.container.innerHTML)
      fresh.unmount()
    }
  })

  it('draws a link as plain words again once its address is no longer one', async () => {
    const start = 'See [docs][n].\n\n[n]: https://example.com/'
    const { rerender, container } = render(<Markdown text={start} streaming />)
    await write(`${start} `, rerender)
    expect(container.querySelector('a')).not.toBeNull()
    await write(`${start} details`, rerender)
    expect(container.querySelector('p')).toHaveTextContent('See [docs][n].')
  })

  it('draws what the worker read, and does not read the text again itself', async () => {
    const { rerender, container } = render(<Markdown text="One" streaming />)
    rerender(<Markdown text="One two" streaming />)
    expect(worker.asked.map((ask) => ask.text)).toEqual(['One two'])
    // Tokens only the worker could have given.
    await act(async () => worker.asked[0]!.answer(lex('From the worker')))
    expect(container).toHaveTextContent('From the worker')
  })

  it('keeps what was read for its last words, once it ends with them', async () => {
    const { rerender } = render(<Markdown text="It starts" streaming />)
    await write('It starts and ends', rerender)
    expect(markdownTokens.get('It starts and ends')).toBeUndefined()
    await write('It starts and ends', rerender, false)
    expect(markdownTokens.get('It starts and ends')?.[0]).toMatchObject({ type: 'paragraph' })
  })

  it('keeps no block from one text to the next where there is no worker, as each would hold on to a whole old text', () => {
    vi.unstubAllGlobals()
    worker.on = false
    const { rerender } = render(<Markdown text={`${code(1)}Now`} streaming />)
    drawn.code.length = 0
    rerender(<Markdown text={`${code(1)}Now more`} streaming />)
    expect(drawn.code).toEqual(['const part1 = 1'])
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
