// A reply of a thread as it is written out: its words come in steps, each asked of the worker once the one before is on
// screen, fade in once, and are never lost, held back or played again.
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { ChatItem, ThreadDisplayState } from '../../src/connection/types'
import { installMatchMedia } from './helpers'

/** A worker that answers each text asked of it after `delay` ms, with a copy, as a message from a worker is. */
const worker = vi.hoisted(() => ({ delay: 10, asked: [] as string[], open: 0, most: 0 }))
vi.mock('../../src/ui/timeline/useHighlight', async (importOriginal) => {
  const { lexMarkdown } = await import('../../src/ui/timeline/markdownLexer')
  return {
    ...(await importOriginal<typeof import('../../src/ui/timeline/useHighlight')>()),
    lexInWorker: (text: string) => new Promise((answer) => {
      worker.asked.push(text)
      worker.most = Math.max(worker.most, ++worker.open)
      setTimeout(() => { worker.open -= 1; answer(structuredClone(lexMarkdown(text))) }, worker.delay)
    }),
  }
})
const { Timeline } = await import('../../src/ui/timeline/Timeline')

const TEXT = 'The garden notes are in one file and the harvest list is in another, so I will read **both of them** before I write the plan for the week. Then I will check `npm test` once more.'
const question: ChatItem = { id: 'q1', role: 'user', kind: 'message', text: 'What is next?', createdAt: 1, status: 'done', turnId: 'r1' }
const reply = (text: string, extra: Partial<ChatItem> = {}): ChatItem => ({ id: 'a1', role: 'assistant', kind: 'message', text, createdAt: 2, status: 'streaming', turnId: 'r1', ...extra })
const LIVE: ThreadDisplayState = { questions: [], phase: 'streaming' }
const thread = (items: ChatItem[], { display = LIVE, active = true, selectionKey = 't1' }: { display?: ThreadDisplayState; active?: boolean; selectionKey?: string } = {}) => (
  <StrictMode><Timeline items={items} display={display} active={active} selectionKey={selectionKey} /></StrictMode>
)
/** Time passes in small steps, as React draws only once each `act` ends. */
const wait = async (ms: number) => { for (let passed = 0; passed < ms; passed += 5) await act(async () => { await vi.advanceTimersByTimeAsync(5) }) }
const words = () => document.querySelector('.m-tl-assistant__text')?.textContent ?? ''
const shownWords = (text: string) => text.replace(/\*\*|`/g, '')
const fresh = () => [...document.querySelectorAll('.m-word[data-new]')].map((word) => word.textContent)

/** A thread open and live, before the reply's first words. */
async function start() {
  const view = render(thread([question]))
  await wait(20)
  return view
}

describe('the words of a reply', () => {
  beforeEach(() => {
    installMatchMedia()
    vi.useFakeTimers()
    vi.stubGlobal('Worker', class {})
    Object.assign(worker, { delay: 10, asked: [], open: 0, most: 0 })
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('come a few at a time, only the new ones fading in', async () => {
    const { rerender } = await start()
    rerender(thread([question, reply('The garden notes are in one file and ')]))
    expect(words()).toBe('The ')
    // The block is new, and fades in whole.
    expect(document.querySelector('.m-tl-assistant .m-md')).toHaveAttribute('data-streaming')
    expect(fresh()).toEqual([])
    const seen: string[] = []
    for (let passed = 0; passed < 700; passed += 10) {
      await wait(10)
      if (words() !== seen.at(-1)) {
        expect(words().startsWith(seen.at(-1) ?? '')).toBe(true)
        expect(words().endsWith(fresh().join(''))).toBe(true)
        seen.push(words())
      }
    }
    expect(seen.length).toBeGreaterThan(5)
    expect(words()).toBe('The garden notes are in one file and ')
    // What has faded in is plain text again with the next words.
    expect(document.querySelectorAll('.m-word').length).toBeLessThan(seen.length)
  })

  it('are asked of the worker once those before are on screen, so a slow one never leaves the reply standing still', async () => {
    worker.delay = 90
    const { rerender } = await start()
    let longest = 0
    let last = 0
    let length = 0
    // New text every 16 ms, far sooner than the worker answers.
    for (let end = 4; end < TEXT.length; end += 2) {
      rerender(thread([question, reply(TEXT.slice(0, end))]))
      await wait(16)
      const now = performance.now()
      if (words().length !== length) { longest = Math.max(longest, last && now - last); length = words().length; last = now }
    }
    expect(worker.most).toBe(1)
    expect(length).toBeGreaterThan(60)
    expect(longest).toBeLessThan(400)
    rerender(thread([question, reply(TEXT, { status: 'done' })], { active: false, display: { questions: [], phase: 'idle' } }))
    await wait(900)
    expect(words()).toBe(shownWords(TEXT))
  })

  it('are all there within the limit when the reply ends, with the buttons under them in place from the start', async () => {
    const { rerender } = await start()
    rerender(thread([question, reply('The garden ')]))
    await wait(50)
    rerender(thread([question, reply(TEXT, { status: 'done' })], { active: false, display: { questions: [], phase: 'idle' } }))
    await wait(50)
    expect(words().length).toBeLessThan(40)
    expect(document.querySelector('.m-tl-assistant .m-tl-toolbar')).toHaveAttribute('data-waits')
    await wait(650)
    expect(words()).toBe(shownWords(TEXT))
    await wait(400)
    expect(document.querySelector('.m-tl-assistant .m-tl-toolbar')).not.toHaveAttribute('data-waits')
    expect(document.querySelector('.m-tl-assistant')).not.toHaveAttribute('aria-busy')
    // Nothing runs once it is written.
    expect(vi.getTimerCount()).toBe(0)
    expect(worker.open).toBe(0)
  })

  it.each([
    ['stopped', { status: 'done', incomplete: true }],
    ['failed', { status: 'error', error: { code: 'provider', message: 'The provider went away.' } }],
  ] as const)('are all there at once when the reply is %s', async (_name, extra) => {
    const { rerender } = await start()
    rerender(thread([question, reply('The garden ')]))
    await wait(50)
    rerender(thread([question, reply(TEXT, extra as Partial<ChatItem>)], { active: false, display: { questions: [], phase: 'stopped' } }))
    await wait(20)
    expect(words()).toBe(shownWords(TEXT))
    expect(fresh()).toEqual([])
  })

  it('are as the reply has them now when it changes instead of growing', async () => {
    const { rerender } = await start()
    rerender(thread([question, reply('The garden notes are in ')]))
    await wait(600)
    expect(words()).toBe('The garden notes are in ')
    rerender(thread([question, reply('One moment, I look again. ')]))
    await wait(20)
    expect(words()).toBe('One moment, I look again. ')
    rerender(thread([question, reply('One moment')]))
    await wait(20)
    expect(words()).toBe('One moment')
  })

  it('show at once, with no fade, in a thread that opens in the middle of them, and only later ones are written', async () => {
    const half = TEXT.slice(0, 60)
    const { rerender } = render(thread([question, reply(half)], { display: { ...LIVE, live: 'catching_up' } }))
    expect(words()).toBe(half)
    expect(document.querySelector('.m-tl-assistant .m-md')).not.toHaveAttribute('data-streaming')
    // The computer's copy knows more by now: that was there before the reader too.
    const more = TEXT.slice(0, 100)
    rerender(thread([question, reply(more)]))
    await wait(20)
    expect(words()).toBe(shownWords(more))
    expect(fresh()).toEqual([])
    rerender(thread([question, reply(TEXT)]))
    await wait(60)
    expect(words().length).toBeGreaterThan(shownWords(more).length)
    expect(words().length).toBeLessThan(shownWords(TEXT).length)
    await wait(700)
    expect(words()).toBe(shownWords(TEXT))
  })

  it('show at once in another thread the timeline goes to', async () => {
    const { rerender } = await start()
    rerender(thread([question, reply('The garden ')]))
    await wait(50)
    rerender(thread([{ ...question, id: 'q9' }, reply(TEXT, { id: 'a9' })], { selectionKey: 't2' }))
    expect(words()).toBe(shownWords(TEXT))
  })

  it('go on from where they were when the turn is drawn anew, as when the saved copy of its question comes', async () => {
    const { rerender } = render(thread([{ ...question, id: 'pending:send:k1' }]))
    await wait(20)
    rerender(thread([{ ...question, id: 'pending:send:k1' }, reply(TEXT)]))
    await wait(300)
    // Between two steps, not with one on its way to the screen.
    while (worker.open) await wait(5)
    const before = words()
    expect(before.length).toBeGreaterThan(20)
    const element = document.querySelector('.m-tl-assistant__text')
    rerender(thread([question, reply(TEXT)]))
    expect(document.querySelector('.m-tl-assistant__text')).not.toBe(element)
    expect(words()).toBe(before)
    expect(document.querySelector('.m-tl-assistant .m-md')).not.toHaveAttribute('data-streaming')
    await wait(700)
    expect(words()).toBe(shownWords(TEXT))
  })

  it('that come while the app is away, and the first after it is back, show at once', async () => {
    const { rerender } = await start()
    rerender(thread([question, reply('The garden notes are in one file ')]))
    await wait(50)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await wait(20)
    expect(words()).toBe('The garden notes are in one file ')
    rerender(thread([question, reply(TEXT.slice(0, 60))]))
    await wait(20)
    expect(words()).toBe(TEXT.slice(0, 60))
    hidden.mockReturnValue(false)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    rerender(thread([question, reply(TEXT.slice(0, 100))]))
    await wait(20)
    expect(words()).toBe(shownWords(TEXT.slice(0, 100)))
    expect(fresh()).toEqual([])
    rerender(thread([question, reply(TEXT)]))
    await wait(60)
    expect(words().length).toBeLessThan(shownWords(TEXT).length)
  })

  it('stay the elements they are while the reader selects some of them', async () => {
    const { rerender } = await start()
    rerender(thread([question, reply('The garden notes are in one file ')]))
    await wait(700)
    const text = document.querySelector('.m-tl-assistant .m-md-p')!.firstChild as Text
    const selection = window.getSelection()!
    selection.setBaseAndExtent(text, 0, text, text.length)
    const selected = selection.toString()
    expect(selected.length).toBeGreaterThan(3)
    for (const end of [80, 120, TEXT.length]) {
      rerender(thread([question, reply(TEXT.slice(0, end))]))
      await wait(500)
      expect(selection.toString()).toBe(selected)
    }
    rerender(thread([question, reply(TEXT, { status: 'done' })], { active: false, display: { questions: [], phase: 'idle' } }))
    await wait(1_500)
    expect(words()).toBe(shownWords(TEXT))
    expect(selection.toString()).toBe(selected)
    selection.removeAllRanges()
  })

  it('show as they come, as before, where motion is reduced', async () => {
    installMatchMedia((query) => query.includes('reduced-motion'))
    const { rerender } = await start()
    rerender(thread([question, reply(TEXT)]))
    await wait(20)
    expect(words()).toBe(shownWords(TEXT))
    expect(document.querySelector('.m-word')).toBeNull()
  })
})
