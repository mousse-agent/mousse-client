// The Mousse ID profile's rules on the phone: what a username may be, a first suggestion from the sign-in email, which
// picture URLs the app loads, and the refusals in plain words. Plus checks the same rules; these only spare a round trip.
import type { PlusProfile, ProfileErrorCode, UsernameCheck } from '../net/engine/contract'
import { plusErrorCode, plusRetryAfter } from './plusApi'

export const USERNAME_MIN = 3
export const USERNAME_MAX = 24
/** 3–24 characters, lowercase a–z, 0–9, `_`, `.` and `-`, starting with a letter. */
const USERNAME = /^[a-z][a-z0-9_.-]{2,23}$/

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

const NAME_RULE = 'That Mousse ID isn’t allowed. Use 3–24 lowercase letters, numbers, _ . or -, starting with a letter.'
const PICTURE_UNUSABLE = 'That picture couldn’t be used. Choose another one.'

/** A wait of `seconds` in words: "5 seconds", "a minute", "3 minutes". */
function waitText(seconds: number | undefined): string {
  if (seconds === undefined) return 'a few seconds'
  if (seconds <= 1) return 'a second'
  if (seconds < 60) return `${Math.ceil(seconds)} seconds`
  const minutes = Math.ceil(seconds / 60)
  return minutes === 1 ? 'a minute' : `${minutes} minutes`
}

/**
 * A refused profile change in plain words. `about`: what the failed call was saving (the name, or the picture), so
 * Plus's `invalid` speaks of the right one. Never Plus's own words, which are for logs.
 */
export function profileErrorText(cause: unknown, about: 'name' | 'picture' = 'name'): string {
  switch (plusErrorCode(cause) as ProfileErrorCode | string | undefined) {
    case 'taken': return 'That Mousse ID is taken. Try another.'
    case 'invalid': return about === 'picture' ? PICTURE_UNUSABLE : NAME_RULE
    case 'username_invalid': return NAME_RULE
    case 'reserved': return 'That Mousse ID is reserved. Try another.'
    case 'rate_limited': return 'Too many changes for now. Try again in a little while.'
    case 'unavailable': return `Mousse ID is busy with other pictures. Try again in ${waitText(plusRetryAfter(cause))}.`
    case 'forbidden': return 'This Mousse ID account is being closed, so it can’t be changed.'
    case 'too_large':
    case 'avatar_too_large': return 'That picture is too large. Choose a smaller one.'
    case 'avatar_type': return PICTURE_UNUSABLE
    case 'avatar_decode': return 'That picture couldn’t be opened. Choose another one.'
    case 'plus_switched': return 'Mousse ID switched to another address meanwhile. Try again.'
    case 'profile_unavailable': return 'Mousse ID profiles aren’t available yet. Try again later.'
    case 'unreachable': return 'Couldn’t reach Mousse ID. Check your internet connection.'
    case 'not_linked': return 'This phone isn’t signed in to Mousse ID.'
  }
  return about === 'picture' ? 'Couldn’t save the picture. Try again.' : 'Couldn’t save your Mousse ID. Try again.'
}

/** A username's availability in a few words, for the line under the field. */
export function availabilityText(check: UsernameCheck): string {
  if (check.available) return 'Available'
  switch (check.reason) {
    case 'taken': return 'Taken'
    case 'reserved': return 'Reserved'
    case 'invalid': return 'Not allowed'
    default: return 'Not available'
  }
}

/** A demo build (the fake connection and Plus), whose fake serves its pictures from the app itself. */
const DEMO_BUILD = import.meta.env.VITE_FAKE_CONNECTION === '1'

/**
 * `url` when the app may load it as a profile picture: an `https:` URL on the origin of `plusUrl`, the Plus address
 * the account is signed in at (Plus serves every picture there, `/v1/avatars/<sha256>.webp`). Anything else, and
 * anything when there is no Plus address, is null: the app shows no picture rather than load it. A demo build also
 * takes the app's own files, where its fake Plus serves the swirls.
 */
export function pictureUrl(url: string | null | undefined, plusUrl: string | undefined): string | null {
  if (!url) return null
  try {
    const picture = new URL(url)
    if (DEMO_BUILD && typeof location !== 'undefined' && picture.origin === location.origin) return picture.href
    if (!plusUrl) return null
    const plus = new URL(plusUrl)
    return picture.protocol === 'https:' && plus.protocol === 'https:' && picture.origin === plus.origin ? picture.href : null
  } catch {
    return null
  }
}

/** `profile` with its picture URL kept only when the app may load it (`pictureUrl`). */
export function withSafePicture(profile: PlusProfile, plusUrl: string | undefined): PlusProfile {
  const avatarUrl = pictureUrl(profile.avatarUrl, plusUrl)
  return avatarUrl === profile.avatarUrl ? profile : { ...profile, avatarUrl }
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
