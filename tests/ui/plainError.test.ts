import { describe, expect, it } from 'vitest'
import { COULD_NOT_TAKE_IT, plainErrorMessage } from '../../src/ui/lib/plainError'

describe('plainErrorMessage', () => {
  it('never shows the computer’s internal ids', () => {
    expect(plainErrorMessage(new Error('Run run:thread:9530dcd2-e248-4436-8991-32f78be289cc:ordinal:254 has not started its turn yet, so its mode is not known; try again once it is running.'))).toBe(COULD_NOT_TAKE_IT)
  })

  it('keeps a plain message, on one line', () => {
    expect(plainErrorMessage(new Error('Write a message first.'))).toBe('Write a message first.')
    expect(plainErrorMessage(new Error('The computer is busy.\nstack: at foo'))).toBe('The computer is busy.')
  })
})
