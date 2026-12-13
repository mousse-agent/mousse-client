// The shared vector of `usage.limits` (test-vectors/usage-limits-1.json, the same file in the desktop app, whose test
// checks `answer` is what a computer tells): this phone keeps exactly `phone.parsed` of it, its times moved onto this
// phone's clock. `UPDATE_USAGE_VECTOR=1` writes `phone` from the code instead of checking it. Synthetic accounts only.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDeviceUsage } from '../../src/connection/usageLimits'
import { usageView, deviceSources } from '../../src/ui/usage/usage'

const FILE = join(__dirname, '../../test-vectors/usage-limits-1.json')

describe('usage.limits shared vector', () => {
  it('parses every field a computer tells, drops nothing it needs, and keeps the accounts apart as told', () => {
    const vector = JSON.parse(readFileSync(FILE, 'utf8')) as { answer: { now: string }; phone?: { receivedAt: string; parsed: unknown } }
    // This phone's clock is two minutes ahead of the computer's.
    const receivedAt = Date.parse(vector.answer.now) + 2 * 60_000
    const parsed = parseDeviceUsage(vector.answer, receivedAt)
    const json = JSON.parse(JSON.stringify(parsed)) as unknown
    if (process.env.UPDATE_USAGE_VECTOR === '1') writeFileSync(FILE, `${JSON.stringify({ ...vector, phone: { receivedAt: new Date(receivedAt).toISOString(), parsed: json } }, null, 2)}\n`)
    const kept = JSON.parse(readFileSync(FILE, 'utf8')) as typeof vector
    expect(kept.phone?.receivedAt).toBe(new Date(receivedAt).toISOString())
    expect(json).toEqual(kept.phone?.parsed)
    // Every provider and account the computer told is kept.
    expect(parsed!.providers).toHaveLength(8)
    // As cards: one keyed account per provider kind, the proxy's two sign-ins apart (unkeyed), the budget, and the rest
    // as notes. Nothing is merged by a label.
    const view = usageView(deviceSources('node-a', 'Studio Mac', parsed!, receivedAt), new Map([['node-a', 'Studio Mac']]), receivedAt)
    expect(view.cards.map((card) => [card.name, card.email ?? null, card.limits.length])).toEqual([
      ['ChatGPT', 'dev@example.com', 1],
      ['OpenRouter', null, 0],
      ['Claude', 'Sam.Rivera@example.com', 3],
      ['Claude', 'first@example.com', 1],
      ['Claude', null, 1],
    ])
    expect(view.noLimits).toEqual([{ name: 'Gemini', computers: ['Studio Mac'] }, { name: 'xAI', computers: ['Studio Mac'] }])
    expect(view.failed).toEqual([{ name: 'Claude', computers: ['Studio Mac'] }, { name: 'OpenAI', computers: ['Studio Mac'] }])
    expect(view.pending).toEqual([])
  })
})
