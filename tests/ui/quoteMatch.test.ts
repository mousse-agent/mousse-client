// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { findQuoted, looseWords, ownWords, quotesWhole } from '../../src/ui/lib/quoteMatch'
import { lightUp, SHOWN_ATTRIBUTE, SHOWN_MS } from '../../src/ui/lib/lightUp'

const text = (message: string) => message

describe('finding a quoted message by its words', () => {
  const messages = [
    'Here is the **plan**:\n\n1. Keep the queue\n2. Start the backoff again',
    'Something else entirely.',
    'The plan again: keep the queue',
    '> Keep the queue\n\nWhy that first?',
  ]

  it('finds the nearest message before the reply that holds the words, Markdown marks and case aside', () => {
    expect(findQuoted(messages, text, 'keep the queue', 3)).toBe(2)
    expect(findQuoted(messages, text, 'Here is the plan:\n1. Keep the queue', 3)).toBe(0)
    expect(looseWords('Here is the **plan**:\n\n1. `Keep`  the [queue](https://example.com)')).toBe('here is the plan: 1. keep the queue')
  })

  it('reads a person’s message without the quotes it replied with, so a reply is not its own source', () => {
    expect(findQuoted(messages, ownWords, 'Keep the queue')).toBe(2)
    expect(findQuoted(messages, text, 'Keep the queue')).toBe(3)
  })

  it('looks for a cut opening without its "…", and for the first line of a quote across messages', () => {
    expect(findQuoted(messages, text, 'Something else…')).toBe(1)
    expect(findQuoted(messages, text, 'Something else entirely.\nThe plan again: keep the', 3)).toBe(1)
  })

  it('takes a cut opening for the whole message, and a selection with a "…" of its own for these words only', () => {
    expect(quotesWhole('Here is the plan: keep…', 'Here is the **plan**: keep the queue')).toBe(true)
    expect(quotesWhole('All of it.', 'All of it.')).toBe(true)
    expect(quotesWhole('Wait…', 'Wait…')).toBe(true)
    expect(quotesWhole('Wait…', 'Wait… the queue is still full.')).toBe(false)
    expect(quotesWhole('Wait…', 'Wait a moment. Wait… now go.')).toBe(false)
    expect(quotesWhole('keep', 'Here is the plan: keep the queue')).toBe(false)
  })

  it('finds nothing for words no message before the reply has', () => {
    expect(findQuoted(messages, text, 'a second socket for voice')).toBe(-1)
    expect(findQuoted(messages, text, 'The plan again', 2)).toBe(-1)
    expect(findQuoted(messages, text, '  ')).toBe(-1)
  })
})

describe('the message a quote took the reader to', () => {
  afterEach(() => { vi.useRealTimers() })

  it('is lit for a moment, one at a time, by a mark its row drawing again leaves alone', () => {
    vi.useFakeTimers()
    const first = document.body.appendChild(document.createElement('div'))
    const second = document.body.appendChild(document.createElement('div'))
    lightUp(first)
    expect(first.hasAttribute(SHOWN_ATTRIBUTE)).toBe(true)
    // React sets a row's class as a whole when it draws it again: the light stays.
    first.className = 'm-tl-user is-selecting'
    expect(first.hasAttribute(SHOWN_ATTRIBUTE)).toBe(true)
    lightUp(second)
    expect(first.hasAttribute(SHOWN_ATTRIBUTE)).toBe(false)
    vi.advanceTimersByTime(SHOWN_MS)
    expect(second.hasAttribute(SHOWN_ATTRIBUTE)).toBe(false)
    first.remove()
    second.remove()
  })

  it('only changes its background: no opacity, no blink, and a still tint with reduced motion', () => {
    const css = readFileSync(resolve(__dirname, '../../src/ui/theme/quotes.css'), 'utf8')
    const keyframes = css.match(/@keyframes m-quote-shown \{([\s\S]*?)\n\}/)![1]!
    const properties = [...keyframes.matchAll(/([a-z-]+)\s*:/g)].map((match) => match[1])
    expect(new Set(properties)).toEqual(new Set(['background-color']))
    // Lit once, then fading: two stops, the tint and nothing, never back and forth.
    expect(keyframes.match(/\{[^}]*\}/g)).toHaveLength(2)
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\[data-quote-shown\] \{ animation: none; background-color:/)
    // The old lights that came and went with a class are gone.
    const bots = readFileSync(resolve(__dirname, '../../src/ui/bots/bots.css'), 'utf8')
    expect(`${css}\n${bots}`).not.toMatch(/\.is-shown\b/)
  })
})
