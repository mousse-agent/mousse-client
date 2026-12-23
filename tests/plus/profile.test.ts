import { describe, expect, it, vi } from 'vitest'
import type { MousseNetPluginInterface } from '../../src/net/engine/contract'
import { pluginPlusApi, plusRetryAfter } from '../../src/plus/plusApi'
import { availabilityText, cleanUsername, maskEmail, pictureUrl, profileErrorText, suggestUsername, usernameProblem, withSafePicture } from '../../src/plus/profile'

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
  const coded = (code: string, data?: { retryAfter: number }) => Object.assign(new Error(`Plus answered ${code}`), { code, ...(data ? { data } : {}) })

  it('says each refusal plainly', () => {
    expect(profileErrorText(coded('taken'))).toMatch(/taken/)
    expect(profileErrorText(coded('reserved'))).toMatch(/reserved/)
    expect(profileErrorText(coded('invalid'))).toMatch(/isn’t allowed/)
    expect(profileErrorText(coded('rate_limited'))).toMatch(/Too many changes/)
  })

  it('says a refused picture is the picture’s problem, not the name’s', () => {
    expect(profileErrorText(coded('invalid'), 'picture')).toBe('That picture couldn’t be used. Choose another one.')
    expect(profileErrorText(coded('too_large'), 'picture')).toBe('That picture is too large. Choose a smaller one.')
  })

  it('says how long to wait while Plus is busy, and when the account is closing', () => {
    expect(profileErrorText(coded('unavailable', { retryAfter: 5 }), 'picture')).toBe('Mousse ID is busy with other pictures. Try again in 5 seconds.')
    expect(profileErrorText(coded('unavailable'), 'picture')).toBe('Mousse ID is busy with other pictures. Try again in a few seconds.')
    expect(profileErrorText(coded('forbidden'))).toBe('This Mousse ID account is being closed, so it can’t be changed.')
  })

  it('never shows Plus’s own words', () => {
    expect(profileErrorText(coded('internal'))).toBe('Couldn’t save your Mousse ID. Try again.')
    expect(profileErrorText(coded('internal'), 'picture')).toBe('Couldn’t save the picture. Try again.')
    expect(profileErrorText(new Error('Plus answered 500 internal'))).not.toMatch(/Plus answered/)
  })

  it('reads a refusal with no reason as not available', () => {
    expect(availabilityText({ available: false })).toBe('Not available')
    expect(availabilityText({ available: false, reason: 'taken' })).toBe('Taken')
  })
})

describe('picture URLs', () => {
  const plus = 'https://api.mousse.work'
  const picture = 'https://api.mousse.work/v1/avatars/0a1b.webp'

  it('loads only https pictures from the signed-in Plus address', () => {
    expect(pictureUrl(picture, plus)).toBe(picture)
    expect(pictureUrl(picture, 'https://api.mousse.work/')).toBe(picture)
    expect(pictureUrl('https://avatars.example/me.png', plus)).toBeNull()
    expect(pictureUrl('http://api.mousse.work/v1/avatars/0a1b.webp', plus)).toBeNull()
    expect(pictureUrl('data:image/png;base64,AAAA', plus)).toBeNull()
    expect(pictureUrl('javascript:alert(1)', plus)).toBeNull()
    expect(pictureUrl('/v1/avatars/0a1b.webp', plus)).toBeNull()
    expect(pictureUrl('https://api.mousse.work.example/x.webp', plus)).toBeNull()
    expect(pictureUrl(picture, undefined)).toBeNull()
    expect(pictureUrl(null, plus)).toBeNull()
  })

  it('drops a profile’s picture from anywhere else', () => {
    expect(withSafePicture({ username: 'alex', avatarUrl: 'https://avatars.example/me.png', revision: 2 }, plus))
      .toEqual({ username: 'alex', avatarUrl: null, revision: 2 })
    const kept = { username: 'alex', avatarUrl: picture, revision: 2 }
    expect(withSafePicture(kept, plus)).toEqual(kept)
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

describe('the plugin’s profile calls', () => {
  it('name the Plus URL on a read, as on the writes', async () => {
    const plusProfile = vi.fn(async () => ({ username: 'alex', avatarUrl: null, revision: 1 }))
    const api = pluginPlusApi({ plusProfile } as unknown as MousseNetPluginInterface)
    await api.profile!('https://api.mousse.work')
    await api.profile!()
    expect(plusProfile.mock.calls).toEqual([[{ url: 'https://api.mousse.work' }], [{}]])
  })

  it('read the wait Plus asked for from the rejection', () => {
    expect(plusRetryAfter(Object.assign(new Error('busy'), { code: 'unavailable', data: { retryAfter: 5 } }))).toBe(5)
    expect(plusRetryAfter(Object.assign(new Error('busy'), { code: 'unavailable' }))).toBeUndefined()
    expect(plusRetryAfter(Object.assign(new Error('busy'), { data: { retryAfter: 'soon' } }))).toBeUndefined()
  })
})
