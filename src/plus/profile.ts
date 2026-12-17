// The Mousse ID profile's rules on the phone: what a username may be, a first suggestion from the sign-in email, the
// pictures it takes, and the refusals in plain words. Plus checks the same rules; these only spare a round trip.
import type { ProfileErrorCode, UsernameCheck } from '../net/engine/contract'
import { plusErrorCode } from './plusApi'

export const USERNAME_MIN = 3
export const USERNAME_MAX = 24
/** 3–24 characters, lowercase a–z, 0–9, `_`, `.` and `-`, starting with a letter. */
const USERNAME = /^[a-z][a-z0-9_.-]{2,23}$/

/** The largest picture Plus takes. */
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024
export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

/** What is wrong with `name` by the rule, in plain words; undefined when it follows it. */
export function usernameProblem(name: string): string | undefined {
  if (name.length < USERNAME_MIN) return `At least ${USERNAME_MIN} characters.`
  if (name.length > USERNAME_MAX) return `At most ${USERNAME_MAX} characters.`
  if (!/^[a-z]/.test(name)) return 'Start with a letter.'
  if (!USERNAME.test(name)) return 'Use lowercase letters, numbers, and _ . - only.'
  return undefined
}

/** What the field keeps of a typed name: lowercase, nothing outside the rule's characters, at most the longest. */
export function cleanUsername(typed: string): string {
  return typed.toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, USERNAME_MAX)
}

/**
 * A first username from the sign-in email's local part (`Alex.Morgan+work@…` → `alex.morgan`), made to follow the
 * rule; undefined when nothing usable is left.
 */
export function suggestUsername(email: string | undefined): string | undefined {
  if (!email) return undefined
  let name = cleanUsername(email.split('@')[0].split('+')[0])
  name = name.replace(/^[^a-z]+/, '').replace(/[_.-]+$/, '')
  if (!name) return undefined
  while (name.length < USERNAME_MIN) name += '0'
  return usernameProblem(name) ? undefined : name
}

/** A refused profile change in plain words. */
export function profileErrorText(cause: unknown): string {
  switch (plusErrorCode(cause) as ProfileErrorCode | string | undefined) {
    case 'taken': return 'That Mousse ID is taken. Try another.'
    case 'invalid': return 'That Mousse ID isn’t allowed. Use 3–24 lowercase letters, numbers, _ . or -, starting with a letter.'
    case 'reserved': return 'That Mousse ID is reserved. Try another.'
    case 'rate_limited': return 'Too many changes for now. Try again in a little while.'
    case 'too_large':
    case 'avatar_too_large': return 'That picture is too large. Choose one under 5 MB.'
    case 'avatar_type': return 'Choose a PNG, JPEG or WebP picture.'
    case 'username_invalid': return 'That Mousse ID isn’t allowed. Use 3–24 lowercase letters, numbers, _ . or -, starting with a letter.'
    case 'plus_switched': return 'Mousse ID switched to another address meanwhile. Try again.'
    case 'profile_unavailable': return 'Mousse ID profiles aren’t available yet. Try again later.'
    case 'unreachable': return 'Couldn’t reach Mousse ID. Check your internet connection.'
  }
  const message = cause instanceof Error ? cause.message : ''
  return message || 'Couldn’t save your Mousse ID.'
}

/** A username's availability in a few words, for the line under the field. */
export function availabilityText(check: UsernameCheck): string {
  if (check.available) return 'Available'
  switch (check.reason) {
    case 'taken': return 'Taken'
    case 'reserved': return 'Reserved'
    case 'invalid': return 'Not allowed'
  }
}

/** Why a picked file can't be the picture; undefined when it can. */
export function avatarProblem(file: Blob): string | undefined {
  if (!(AVATAR_TYPES as readonly string[]).includes(file.type)) return 'Choose a PNG, JPEG or WebP picture.'
  if (file.size > AVATAR_MAX_BYTES) return 'That picture is too large. Choose one under 5 MB.'
  return undefined
}

/**
 * The account email as Settings › Account shows it until the eye is tapped: the first letters of the name and of the
 * domain, the rest dots, and the ending kept (`alex.morgan@gmail.com` → `al•••@g•••.com`).
 */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  const local = at < 0 ? email : email.slice(0, at)
  const head = (text: string, keep: number) => `${Array.from(text).slice(0, keep).join('')}•••`
  const name = head(local, local.length > 3 ? 2 : 1)
  if (at < 0) return name
  const labels = email.slice(at + 1).split('.')
  const ending = labels.length > 1 ? `.${labels[labels.length - 1]}` : ''
  return `${name}@${head(labels[0], 1)}${ending}`
}
