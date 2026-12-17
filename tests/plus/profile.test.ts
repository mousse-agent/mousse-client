import { describe, expect, it } from 'vitest'
import { maskEmail } from '../../src/plus/profile'

describe('maskEmail', () => {
  it('keeps the first letters of the name and the domain, and the ending', () => {
    expect(maskEmail('alex.morgan@gmail.com')).toBe('al•••@g•••.com')
    expect(maskEmail('alex.morgan@example.com')).toBe('al•••@e•••.com')
    expect(maskEmail('sam@mail.example.co.uk')).toBe('s•••@m•••.uk')
    expect(maskEmail('jo@localhost')).toBe('j•••@l•••')
    expect(maskEmail('not-an-email')).toBe('no•••')
    // Never the whole name, however short.
    expect(maskEmail('a@b.io')).toBe('a•••@b•••.io')
  })
})
