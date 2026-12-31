import { describe, expect, it } from 'vitest'
import type { EnginePerfSpan } from '../../src/net/engine/contract'
import { spansFor } from '../../src/ui/screens/ConnectionSpeedScreen'

const row = (name: string, subject: string): EnginePerfSpan =>
  ({ name, subject, startedAtMs: 0, marks: [], calls: 0, bytesIn: 0, bytesOut: 0, notes: [] })

describe('the speed log of a computer', () => {
  it('shows its own rows and the Groups rows, never another computer’s', () => {
    const spans = [row('connect', 'abcdefgh'), row('connect', 'zzzzzzzz'), row('groups', 'open'), row('groups.watch', '01234567')]
    expect(spansFor(spans, 'abcdefgh-the-rest').map((span) => `${span.name} ${span.subject}`))
      .toEqual(['connect abcdefgh', 'groups open', 'groups.watch 01234567'])
  })
})
