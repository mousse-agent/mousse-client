// A Mousse Plus that answers in memory, for the demo build and tests (src/plus/plusApi.ts):
//   ?plus                      the first screen signs in with Mousse Plus (also without ?signedIn)
//   &plusApproveMs=3000        the sign-in is approved that long after it starts
//   &plusLinked                already signed in (Settings shows the account card)
//   &plusOld                   an older Plus with no return to the app (the typed code)
//   &plusOffline               Plus can't be reached
//   &plusRefused               unlinked in the dashboard: the app signs out here at start
//   &plusNewId                 no Mousse ID chosen yet: a sign-in asks for one (Choose your Mousse ID)
//   &plusNoProfiles            an engine with no profile calls yet: no profile anywhere
import type { AvatarDefault, PlusChangedEvent, PlusLinkStart, PlusProfile, PlusReturnEvent, PlusStatus, UsernameAvailability } from '../../net/engine/contract'
import type { PlusApi } from '../../plus/plusApi'

export interface FakePlusOptions {
  linked?: boolean
  email?: string
  plan?: PlusStatus['plan']
  periodEndsAt?: number
  /** Approve a started sign-in after this long. */
  approveAfterMs?: number
  /** An older Plus: no browser URL. */
  older?: boolean
  /** Plus can't be reached: starting fails. */
  offline?: boolean
  /** Unlinked in the dashboard: the account says `signed_out` and Plus refuses the unlink (401). */
  refused?: boolean
  /** The Mousse ID already chosen (`alex` by default); null for none yet, so a sign-in asks for one. */
  username?: string | null
  /** No profile calls (an engine from before profiles). */
  noProfiles?: boolean
  /** How long the availability check and saves take (ms, default 250). */
  profileMs?: number
}

/** Names another account holds, and names nobody may take, in the fake. */
export const FAKE_TAKEN = ['alex', 'alex.morgan', 'sam']
export const FAKE_RESERVED = ['admin', 'mousse', 'support']

/** The fake's designed set: plain shapes on colours, as SVG data URLs. */
export function fakeAvatarDefaults(): AvatarDefault[] {
  const colours = ['#7c5cff', '#2bb3a3', '#f0a03c', '#e0607e', '#4f8fe8', '#8fbf4d', '#c77ddb', '#6d7a8c']
  const shapes = [
    '<circle cx="32" cy="32" r="14" fill="#fff" opacity=".9"/>',
    '<rect x="18" y="18" width="28" height="28" rx="6" fill="#fff" opacity=".9"/>',
    '<path d="M32 14 50 46H14z" fill="#fff" opacity=".9"/>',
    '<path d="M16 40c8-16 24-16 32 0" stroke="#fff" stroke-width="6" fill="none" stroke-linecap="round"/>',
  ]
  return colours.map((colour, index) => ({
    id: `d${index + 1}`,
    url: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${colour}"/>${shapes[index % shapes.length]}</svg>`)}`,
  }))
}

export interface FakePlus extends PlusApi {
  /** End the pending sign-in as the engine would tell it. */
  finish(state: 'approved' | 'denied' | 'expired'): void
  /** The browser's code reached the engine. */
  returned(event: PlusReturnEvent): void
  /** The phone is unlinked in the dashboard: the account turns `signed_out`. */
  revoke(): void
  readonly calls: string[]
}

function failure(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

export function createFakePlus(options: FakePlusOptions = {}): FakePlus {
  const email = options.email ?? 'alex.morgan@example.com'
  const changed = new Set<(event: PlusChangedEvent) => void>()
  const returns = new Set<(event: PlusReturnEvent) => void>()
  const calls: string[] = []
  const accountListeners = new Set<() => void>()
  let refused = !!options.refused
  let url: string | undefined = options.linked ? 'https://api.mousse.work' : undefined
  let linked = !!options.linked
  let link: PlusLinkStart | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const defaults = fakeAvatarDefaults()
  const profileMs = options.profileMs ?? 250
  let profile: PlusProfile = { username: options.username === undefined ? 'alex' : options.username, avatarUrl: null, revision: 1 }
  const later = () => new Promise<void>((resolve) => setTimeout(resolve, profileMs))
  const availability = (name: string): UsernameAvailability => {
    if (!/^[a-z][a-z0-9_.-]{2,23}$/.test(name)) return 'invalid'
    if (FAKE_RESERVED.includes(name)) return 'reserved'
    if (FAKE_TAKEN.includes(name) && name !== profile.username) return 'taken'
    return 'available'
  }
  const notLinked = () => failure('not_linked', 'This phone isn’t signed in to Mousse ID.')

  const status = (): PlusStatus => ({
    ...(url ? { url } : {}),
    linked,
    ...(link ? { link: { userCode: link.userCode, verifyUrl: link.verifyUrl, expiresAt: link.expiresAt, ...(link.browserUrl ? { browserUrl: link.browserUrl } : {}) } } : {}),
    ...(linked ? { linkedAccount: email, plan: options.plan ?? 'active', periodEndsAt: options.periodEndsAt ?? Math.floor(Date.UTC(2027, 0, 1) / 1000) } : {}),
    fetchedAt: linked ? Math.floor(Date.now() / 1000) : 0,
  })
  const emit = (event: PlusChangedEvent) => { for (const listener of [...changed]) listener(event) }
  // A call naming a Plus URL other than the open one fails, as the engine's does after a switch.
  const meant = (target?: string) => {
    if (target && url && target !== url) throw failure('plus_switched', 'Mousse ID switched to another address')
  }

  const fake: FakePlus = {
    calls,
    async open(next) {
      calls.push(`open ${next}`)
      url = next
      return status()
    },
    async status() {
      return status()
    },
    async linkStart(target) {
      calls.push('linkStart')
      meant(target)
      if (options.offline) throw failure('unreachable', 'Plus did not answer')
      link = {
        userCode: 'BCDF-GHJK',
        verifyUrl: 'https://dash.mousse.work/link',
        expiresAt: Math.floor(Date.now() / 1000) + 600,
        ...(options.older ? {} : { browserUrl: 'https://dash.mousse.work/link/r/demo#v=demo' }),
      }
      if (options.approveAfterMs !== undefined) {
        clearTimeout(timer)
        timer = setTimeout(() => fake.finish('approved'), options.approveAfterMs)
      }
      return link
    },
    async linkCode(code, target) {
      calls.push(`linkCode ${code}`)
      meant(target)
      if (!link) throw failure('no_link', 'No sign-in is waiting')
      if (code.replace(/-/g, '').length < 8) throw failure('bad_code', 'Not a code')
      setTimeout(() => fake.finish('approved'), 0)
    },
    async linkCancel(target) {
      calls.push('linkCancel')
      meant(target)
      clearTimeout(timer)
      link = undefined
    },
    async unlink(target) {
      calls.push('unlink')
      meant(target)
      // Refused by Plus or not, the engine signs out here.
      refused = false
      linked = false
      emit({ kind: 'link', state: 'unlinked' })
    },
    onChanged(listener) {
      changed.add(listener)
      return () => changed.delete(listener)
    },
    onReturn(listener) {
      returns.add(listener)
      return () => returns.delete(listener)
    },
    finish(state) {
      if (!link) return
      link = undefined
      if (state === 'approved') linked = true
      emit({ kind: 'link', state, ...(state === 'approved' ? { linkedAccount: email } : {}) })
    },
    returned(event) {
      for (const listener of [...returns]) listener(event)
    },
    async accountStatus() {
      return refused && linked ? { state: 'signed_out', why: 'refused' } : { state: linked ? 'active' : 'signed_out' }
    },
    onAccountChanged(listener) {
      accountListeners.add(listener)
      return () => { accountListeners.delete(listener) }
    },
    revoke() {
      refused = true
      for (const listener of [...accountListeners]) listener()
    },
    async profile() {
      if (!linked) throw notLinked()
      return { ...profile }
    },
    async setProfile(change) {
      calls.push(`setProfile ${JSON.stringify(change)}`)
      await later()
      if (!linked) throw notLinked()
      if (change.username !== undefined) {
        const state = availability(change.username)
        if (state !== 'available') throw failure(state, `That name is ${state}`)
      }
      const chosen = change.defaultId ? defaults.find((d) => d.id === change.defaultId) : undefined
      if (change.defaultId && !chosen) throw failure('invalid', 'No such picture')
      profile = {
        username: change.username ?? profile.username,
        avatarUrl: chosen ? chosen.url : profile.avatarUrl,
        revision: profile.revision + 1,
      }
      return { ...profile }
    },
    async uploadAvatar(picture) {
      calls.push(`uploadAvatar ${picture.type} ${picture.size}`)
      await later()
      if (picture.size > 5 * 1024 * 1024) throw failure('too_large', 'Too large')
      const url = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => resolve('')
        reader.readAsDataURL(picture)
      })
      profile = { ...profile, avatarUrl: url, revision: profile.revision + 1 }
      return url
    },
    async avatarDefaults() {
      return defaults.map((d) => ({ ...d }))
    },
    async checkUsername(name) {
      await later()
      return availability(name)
    },
  }
  if (options.noProfiles) {
    for (const key of ['profile', 'setProfile', 'uploadAvatar', 'avatarDefaults', 'checkUsername'] as const) {
      fake[key] = (async () => { throw failure('UNIMPLEMENTED', 'not in this version') }) as never
    }
  }
  return fake
}

/** The demo's fake Plus from the page's query, or undefined without `?plus`. */
export function fakePlusFromQuery(search: string): FakePlus | undefined {
  const query = new URLSearchParams(search)
  // A demo that starts outside the app (no ?signedIn) starts on Mousse ID sign-in: there is no other way in.
  if (!query.has('plus') && !query.has('plusLinked') && query.has('signedIn')) return undefined
  const approve = Number(query.get('plusApproveMs'))
  return createFakePlus({
    linked: query.has('plusLinked'),
    older: query.has('plusOld'),
    offline: query.has('plusOffline'),
    refused: query.has('plusRefused'),
    ...(query.has('plusNewId') ? { username: null } : {}),
    noProfiles: query.has('plusNoProfiles'),
    ...(Number.isFinite(approve) && approve > 0 ? { approveAfterMs: approve } : {}),
  })
}
