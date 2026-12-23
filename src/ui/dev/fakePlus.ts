// A Mousse Plus that answers in memory, for the demo build and tests (src/plus/plusApi.ts):
//   ?plus                      the first screen signs in with Mousse Plus (also without ?signedIn)
//   &plusApproveMs=3000        the sign-in is approved that long after it starts
//   &plusLinked                already signed in (Settings shows the account card)
//   &plusOld                   an older Plus with no return to the app (the typed code)
//   &plusOffline               Plus can't be reached
//   &plusRefused               unlinked in the dashboard: the app signs out here at start
//   &plusNewId                 no Mousse ID chosen yet: a sign-in asks for one (Choose your Mousse ID)
//   &plusNoProfiles            an engine with no profile calls yet: no profile anywhere
//   &plusNoServerProfiles      the calls, but Plus answers 404 (no profiles on the server yet): no profile either
//   &plusUploadRefused=invalid Plus refuses an uploaded picture with that code (`invalid`, `unavailable`, ...)
// The demo serves its swirls (and an uploaded picture) from the app itself, which only a demo build's picture check
// (`pictureUrl`) takes; the app takes pictures from the Plus address alone.
// Its problem reports (`POST /v1/reports`, src/reports/reportsApi.ts) answer in memory too, with or without ?plus:
//   &reports=existing          a report adds a +1 to an issue that is already open
//   &reports=limited           too many reports: 429 with a message and a retryAfter
//   &reports=unavailable       Plus can't file reports now (503)
//   &reports=offline           nothing answers
//   &revoke=forbidden          Revoke is refused (403); &revoke=missing: Plus doesn't know the report (404)
//   &revoke=limited            too many revokes: 429 with a message and a retryAfter
//   &reportsMs=1200            each call takes that long
import type { AvatarDefault, PlusChangedEvent, PlusLinkStart, PlusProfile, PlusReturnEvent, PlusStatus, UsernameCheck } from '../../net/engine/contract'
// The approved default pictures (mousse-agent/mousse `assets/avatars`), for the demo only: the app shows the list
// Plus serves (`avatar_defaults()`), never bundled copies.
import lilac from './avatars/lilac.svg?url&no-inline'
import sorbet from './avatars/sorbet.svg?url&no-inline'
import lagoon from './avatars/lagoon.svg?url&no-inline'
import pistachio from './avatars/pistachio.svg?url&no-inline'
import cosmos from './avatars/cosmos.svg?url&no-inline'
import honey from './avatars/honey.svg?url&no-inline'
import glacier from './avatars/glacier.svg?url&no-inline'
import hibiscus from './avatars/hibiscus.svg?url&no-inline'
import tide from './avatars/tide.svg?url&no-inline'
import truffle from './avatars/truffle.svg?url&no-inline'
import iris from './avatars/iris.svg?url&no-inline'
import ember from './avatars/ember.svg?url&no-inline'
import type { PlusApi } from '../../plus/plusApi'
import type { ReportsHttp, ReportsHttpRequest } from '../../reports/reportsApi'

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
  /** The calls are there but Plus has no profiles yet: it answers 404 (`profile_unavailable`). */
  profilesUnavailable?: boolean
  /** How long the availability check and saves take (ms, default 250). */
  profileMs?: number
  /**
   * Where the pictures are served from: the demo's own origin (its bundled swirls, and an uploaded picture as a local
   * object URL). Without it, from the hosted service's address, as Plus serves them; nothing loads them in tests.
   */
  pictureOrigin?: string
  /** Plus refuses every upload with this code (`unavailable` with a 5 second wait). */
  uploadRefusal?: string
}

/** The address the fake's pictures are on without `pictureOrigin`: the hosted service's, as the app opens by default. */
const FAKE_PLUS_URL = 'https://api.mousse.work'


/** Names another account holds, and names nobody may take, in the fake. */
export const FAKE_TAKEN = ['alex', 'alex.morgan', 'sam']
export const FAKE_RESERVED = ['admin', 'mousse', 'support']

/** The approved set, in its order, served from `origin`; a user with no picture of their own gets `lilac`. */
export function fakeAvatarDefaults(origin = FAKE_PLUS_URL): AvatarDefault[] {
  const urls = { lilac, sorbet, lagoon, pistachio, cosmos, honey, glacier, hibiscus, tide, truffle, iris, ember }
  return Object.entries(urls).map(([id, url]) => ({ id, url: new URL(url, origin).href }))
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

function failure(code: string, message: string, data?: { retryAfter: number }): Error {
  return Object.assign(new Error(message), { code, ...(data ? { data } : {}) })
}

export function createFakePlus(options: FakePlusOptions = {}): FakePlus {
  const email = options.email ?? 'alex.morgan@example.com'
  const changed = new Set<(event: PlusChangedEvent) => void>()
  const returns = new Set<(event: PlusReturnEvent) => void>()
  const calls: string[] = []
  const accountListeners = new Set<() => void>()
  let refused = !!options.refused
  let url: string | undefined = options.linked ? FAKE_PLUS_URL : undefined
  let linked = !!options.linked
  let link: PlusLinkStart | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const pictures = options.pictureOrigin ?? FAKE_PLUS_URL
  const defaults = fakeAvatarDefaults(pictures)
  let uploads = 0
  const profileMs = options.profileMs ?? 250
  let profile: PlusProfile = { username: options.username === undefined ? 'alex' : options.username, avatarUrl: defaults[0].url, revision: 1 }
  const later = () => new Promise<void>((resolve) => setTimeout(resolve, profileMs))
  const availability = (name: string): UsernameCheck => {
    if (!/^[a-z][a-z0-9_.-]{2,23}$/.test(name)) return { available: false, reason: 'invalid' }
    if (FAKE_RESERVED.includes(name)) return { available: false, reason: 'reserved' }
    if (FAKE_TAKEN.includes(name) && name !== profile.username) {
      return { available: false, reason: 'taken', suggestion: `${name.slice(0, 22)}${Math.min(99, name.length + 2)}` }
    }
    return { available: true }
  }
  const notLinked = () => failure('not_linked', 'This phone isn’t signed in to Mousse ID.')

  const status = (): PlusStatus => ({
    ...(url ? { url } : {}),
    state: linked ? 'connected' : link ? 'linking' : 'unlinked',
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
    async profile(target) {
      meant(target)
      if (!linked) throw notLinked()
      return { ...profile }
    },
    async setProfile(change, target) {
      calls.push(`setProfile ${JSON.stringify(change)}`)
      await later()
      meant(target)
      if (!linked) throw notLinked()
      if (change.username !== undefined) {
        const check = availability(change.username)
        if (!check.available) throw failure(check.reason ?? 'invalid', `That name is ${check.reason ?? 'not available'}`)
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
    async uploadAvatar(picture, target) {
      calls.push(`uploadAvatar ${picture.type} ${picture.size}`)
      await later()
      meant(target)
      if (!linked) throw notLinked()
      if (picture.size > 5 * 1024 * 1024) throw failure('too_large', 'Too large')
      if (options.uploadRefusal) {
        throw failure(options.uploadRefusal, `Plus answered ${options.uploadRefusal}`, options.uploadRefusal === 'unavailable' ? { retryAfter: 5 } : undefined)
      }
      // Served by its content from the fake's address, as Plus serves it; the demo shows the picked one itself.
      const uploaded = options.pictureOrigin ? URL.createObjectURL(picture) : new URL(`/v1/avatars/upload-${++uploads}.webp`, pictures).href
      profile = { ...profile, avatarUrl: uploaded, revision: profile.revision + 1 }
      return uploaded
    },
    async avatarDefaults() {
      return defaults.map((d) => ({ ...d }))
    },
    async checkUsername(name) {
      await later()
      return availability(name)
    },
  }
  if (options.profilesUnavailable) {
    for (const key of ['profile', 'setProfile', 'uploadAvatar', 'avatarDefaults', 'checkUsername'] as const) {
      fake[key] = (async () => { throw failure('profile_unavailable', 'Plus answered 404') }) as never
    }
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
    profilesUnavailable: query.has('plusNoServerProfiles'),
    ...(query.get('plusUploadRefused') ? { uploadRefusal: query.get('plusUploadRefused')! } : {}),
    // The demo's swirls are the app's own bundled files.
    ...(typeof location !== 'undefined' ? { pictureOrigin: location.origin } : {}),
    ...(Number.isFinite(approve) && approve > 0 ? { approveAfterMs: approve } : {}),
  })
}

export type FakeFileAnswer = 'filed' | 'existing' | 'limited' | 'unavailable' | 'offline'
export type FakeRevokeAnswer = 'revoked' | 'forbidden' | 'missing' | 'limited'

export interface FakeReportsOptions {
  file?: FakeFileAnswer
  revoke?: FakeRevokeAnswer
  /** Each call takes this long. */
  latencyMs?: number
  /** The first issue number given out. */
  firstNumber?: number
  /** The open issue a +1 goes to (`existing`). */
  existingNumber?: number
}

export interface FakeReportIssue {
  number: number
  title: string
  body: string
  /** The token of the filing that made this entry. */
  revokeToken: string
  open: boolean
}

/** One filing as Plus keeps it: its issue, whether it opened it or added a +1, and its token. */
export interface FakeReportFiling {
  number: number
  kind: 'filed' | 'existing'
  revokeToken: string
  revoked: boolean
}

export interface FakeReportsServer {
  http: ReportsHttp
  /** Every call, as the phone sent it. */
  readonly requests: ReportsHttpRequest[]
  readonly issues: Map<number, FakeReportIssue>
  /** Every filing, in order, each with its own token. */
  readonly filings: FakeReportFiling[]
  /** Change how the next calls answer. */
  set(options: Partial<Pick<FakeReportsOptions, 'file' | 'revoke'>>): void
}

const REPORT_REPOSITORY = 'mousse-agent/mousse-client'

/** Mousse Plus's report service in memory: files issues, gives each a revoke token, and takes them back. */
export function createFakeReportsServer(options: FakeReportsOptions = {}): FakeReportsServer {
  let file = options.file ?? 'filed'
  let revoke = options.revoke ?? 'revoked'
  let next = options.firstNumber ?? 412
  const existingNumber = options.existingNumber ?? 377
  const requests: ReportsHttpRequest[] = []
  const issues = new Map<number, FakeReportIssue>()
  const filings: FakeReportFiling[] = []
  const token = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, options.latencyMs ?? 0))
  const http: ReportsHttp = async (request) => {
    requests.push(request)
    await wait()
    if (file === 'offline') throw new Error('Unable to resolve host')
    const body = request.body
    if (body.repository !== REPORT_REPOSITORY) return { status: 400, data: { status: 'bad_request', message: 'Unknown repository.' } }
    if (body.action === 'file') {
      if (typeof body.title !== 'string' || !body.title.trim() || typeof body.body !== 'string') return { status: 400, data: { status: 'bad_request', message: 'A title and body are needed.' } }
      if (file === 'limited') return { status: 429, data: { status: 'limited', message: 'Too many reports from this network. Try again in a few minutes.', retryAfter: 600 } }
      if (file === 'unavailable') return { status: 503, data: { status: 'unavailable', message: 'Reports are paused for maintenance.' } }
      const number = file === 'existing' ? existingNumber : next++
      const filing: FakeReportFiling = { number, kind: file, revokeToken: token(), revoked: false }
      filings.push(filing)
      if (!issues.has(number)) issues.set(number, { number, title: body.title, body: body.body, revokeToken: filing.revokeToken, open: true })
      return { status: 200, data: { status: file, number, url: `https://github.com/${REPORT_REPOSITORY}/issues/${number}`, revokeToken: filing.revokeToken } }
    }
    if (body.action === 'revoke') {
      if (revoke === 'limited') return { status: 429, data: { status: 'limited', message: 'Too many revokes from this network. Try again in a few minutes.', retryAfter: 300 } }
      const ofIssue = filings.filter((filing) => filing.number === body.number)
      if (revoke === 'missing' || ofIssue.length === 0) return { status: 404, data: { status: 'not_found', message: 'No report with that number was sent through Mousse.' } }
      const filing = ofIssue.find((other) => other.revokeToken === body.revokeToken)
      if (revoke === 'forbidden' || !filing) return { status: 403, data: { status: 'forbidden', message: 'That revoke token is not right for this report.' } }
      filing.revoked = true
      // As Plus: the filer's withdrawal closes the issue (not planned) once no +1 from others is live; a +1's only
      // takes the +1 back.
      const issue = issues.get(filing.number)
      if (issue && ofIssue.every((other) => other.revoked || other.kind === 'filed') && ofIssue.some((other) => other.kind === 'filed' && other.revoked)) issue.open = false
      return { status: 200, data: { status: 'revoked' } }
    }
    return { status: 400, data: { status: 'bad_request' } }
  }
  return {
    http,
    requests,
    issues,
    filings,
    set(change) {
      if (change.file) file = change.file
      if (change.revoke) revoke = change.revoke
    },
  }
}

const FILE_ANSWERS: readonly FakeFileAnswer[] = ['filed', 'existing', 'limited', 'unavailable', 'offline']
const REVOKE_ANSWERS: readonly FakeRevokeAnswer[] = ['revoked', 'forbidden', 'missing', 'limited']

/** The demo's fake report service, from the page's query. */
export function fakeReportsFromQuery(search: string): FakeReportsServer {
  const query = new URLSearchParams(search)
  const file = query.get('reports') as FakeFileAnswer | null
  const revoke = query.get('revoke') as FakeRevokeAnswer | null
  const latency = Number(query.get('reportsMs'))
  return createFakeReportsServer({
    ...(file && FILE_ANSWERS.includes(file) ? { file } : {}),
    ...(revoke && REVOKE_ANSWERS.includes(revoke) ? { revoke } : {}),
    latencyMs: Number.isFinite(latency) && latency > 0 ? latency : 900,
  })
}
