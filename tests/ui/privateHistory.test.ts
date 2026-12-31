import { expect, it } from 'vitest'
import { joinHistory } from '../../src/ui/groups/history'

const message = (n: number) => ({ messageId: `m${n}`, sequence: String(n), memberId: 'jo', text: `words ${n}` })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i))
const page = (messages: ReturnType<typeof range>, floor?: string) => ({ head: messages.at(-1)!.sequence, messages, ...(floor ? { floor } : {}) })

it('joins only runs with no gap that agree on every message', () => {
  expect(joinHistory(range(1, 2), page(range(3, 4)))?.messages).toEqual(range(1, 4))
  expect(joinHistory(range(1, 2), page(range(4, 5)))).toBeNull()
  expect(joinHistory(range(1, 3), page([{ ...message(3), messageId: 'x' }, message(4)]))).toBeNull()
  // The same message at another sequence is another history too.
  expect(joinHistory([{ ...message(1), messageId: 'A' }, { ...message(2), messageId: 'B' }], page([{ ...message(3), messageId: 'B' }, { ...message(4), messageId: 'C' }]))).toBeNull()
  expect(joinHistory([{ ...message(1), sequence: 'x' }], page(range(2, 3)))).toBeNull()
  // Past the newer head: a server restored from a backup. Up to the floor: no longer kept.
  expect(joinHistory(range(1, 5), page(range(2, 3)))?.messages).toEqual(range(1, 3))
  expect(joinHistory(range(1, 3), page(range(4, 5), '2'))?.messages).toEqual(range(3, 5))
})
