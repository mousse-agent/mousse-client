import { describe, expect, it } from 'vitest'
import { avatarProblem, cleanUsername, maskEmail, profileErrorText, suggestUsername, usernameProblem } from '../../src/plus/profile'

describe('Mousse ID usernames', () => {
  it('follows the rule: 3–24 lowercase letters, numbers, _ . -, starting with a letter', () => {
    for (const ok of ['abc', 'alex.morgan', 'a_b-c.9', 'a'.repeat(24)]) expect(usernameProblem(ok), ok).toBeUndefined()
    expect(usernameProblem('ab')).toBe('At least 3 characters.')
    expect(usernameProblem('a'.repeat(25))).toBe('At most 24 characters.')
    expect(usernameProblem('1abc')).toBe('Start with a letter.')
    expect(usernameProblem('_abc')).toBe('Start with a letter.')
    expect(usernameProblem('ab c')).toBe('Use lowercase letters, numbers, and _ . - only.')
  })

  it('keeps only what the rule allows as it is typed', () => {
    expect(cleanUsername('Alex Morgan!')).toBe('alexmorgan')
    expect(cleanUsername('x'.repeat(30))).toHaveLength(24)
  })

  it('suggests one from the email', () => {
    expect(suggestUsername('Alex.Morgan+work@example.com')).toBe('alex.morgan')
    expect(suggestUsername('42.jo@example.com')).toBe('jo0')
    expect(suggestUsername('___@example.com')).toBeUndefined()
    expect(suggestUsername(undefined)).toBeUndefined()
  })
})

describe('pictures and refusals', () => {
  it('takes PNG, JPEG and WebP up to 5 MB', () => {
    expect(avatarProblem(new Blob(['x'], { type: 'image/png' }))).toBeUndefined()
    expect(avatarProblem(new Blob(['x'], { type: 'image/gif' }))).toBe('Choose a PNG, JPEG or WebP picture.')
    expect(avatarProblem(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/jpeg' }))).toMatch(/too large/)
  })

  it('says each refusal plainly', () => {
    const coded = (code: string) => Object.assign(new Error('x'), { code })
    expect(profileErrorText(coded('taken'))).toMatch(/taken/)
    expect(profileErrorText(coded('reserved'))).toMatch(/reserved/)
    expect(profileErrorText(coded('invalid'))).toMatch(/isn’t allowed/)
    expect(profileErrorText(coded('rate_limited'))).toMatch(/Too many changes/)
  })
})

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
