// Shared control-plane and binary data-plane contract between:
// 1. Native Rust transport crate (`native/mousse-phone-net`)
// 2. Native Capacitor plugin (`MousseNetPlugin` on Android/iOS + `src/net/engine/plugin.ts`)
// 3. TypeScript engine client (`src/net/engine/pipe.ts`, `client.ts`, `routedSession.ts`)
// 4. Connection & pairing UI (`src/connection/engineConnection.ts`, `PairComputerScreen.tsx`, `ConnectionSpeedScreen.tsx`)

export const PIPE_PROTOCOL_VERSION = 1

export const PIPE_OP = {
  OPEN_STREAM: 0x01,
  STREAM_DATA: 0x02,
  STREAM_FIN: 0x03,
  STREAM_RESET: 0x04,
  STREAM_OPENED: 0x05,
  CONN_STATE: 0x06,
  PING: 0x07,
  PONG: 0x08,
  PEER_SNAPSHOT: 0x09,
  CONTROL: 0x0a,
  CONTROL_RESULT: 0x0b,
  OPEN_STREAM_AT: 0x0c,
  WATCH_PEERS: 0x0d,
} as const

export type PipeOp = (typeof PIPE_OP)[keyof typeof PIPE_OP]

export const PIPE_PRIORITY = {
  INTERACTIVE: 0,
  BULK: 1,
} as const

export type PipePriority = (typeof PIPE_PRIORITY)[keyof typeof PIPE_PRIORITY]

export const PIPE_CONN_STATE = {
  OFFLINE: 0,
  CONNECTING: 1,
  CONNECTED: 2,
  REMOVED: 3,
} as const

export type PipeConnState = (typeof PIPE_CONN_STATE)[keyof typeof PIPE_CONN_STATE]

export const PIPE_PATH_KIND = {
  NONE: 0,
  DIRECT: 1,
  RELAY: 2,
} as const

export type PipePathKind = (typeof PIPE_PATH_KIND)[keyof typeof PIPE_PATH_KIND]

/** Stream labels matching desktop `ENGINE_LABELS` (`src/mms/netEngine/session/transport.ts`). */
export const ENGINE_LABELS = [
  'mousse.hello',
  'mousse.rpc',
  'mousse.sub',
  'mousse.blob',
  'mousse.put',
  'mousse.tunnel',
  'mousse.botsub',
  'mousse.botrpc',
  'mousse.botview',
] as const

export type EngineLabel = (typeof ENGINE_LABELS)[number]

export interface BytePathEndpoint {
  /** `ws://127.0.0.1:<port>/bytes` (caller appends `?t=<token>`). */
  url: string
  /** 32-byte random per-launch hex token verified in constant time. */
  token: string
  port: number
}

export type EngineComputerStatusKind = 'offline' | 'connecting' | 'connected' | 'removed'

/**
 * Why an offline computer can't be used: `access_denied` (it removed this phone, or an account computer declined it),
 * `update_needed`, `awaiting_approval` (an account computer whose owner has not chosen Allow for this phone yet), or
 * `route_not_allowed` (it turned off the route that reached it for this phone, and no other route got through).
 */
export type EngineComputerReason = 'access_denied' | 'update_needed' | 'awaiting_approval' | 'route_not_allowed'

export interface EngineComputerStatus {
  identity: string
  name: string
  kind: EngineComputerStatusKind
  reason?: EngineComputerReason
}

export interface AlternateRoute {
  readonly id: string
  readonly kind: 'network' | 'lan' | 'tailnet' | 'public' | 'tunnel' | 'ssh' | 'relay' | 'quic'
  readonly host: string
  readonly enabled: boolean
  readonly cost?: number
  readonly automatic?: boolean
  readonly active?: boolean
  /** Why its last try failed, in plain words. */
  readonly failure?: string
  /** It reached the computer on the network the phone is on now, and has not failed since. */
  readonly proven?: boolean
}

export type AddRouteKind = 'address' | 'tunnel' | 'tailscale' | 'relay' | 'quic'
export type RouteEdit = 'enable' | 'disable' | 'remove'

export interface PeerConnectionState {
  readonly identity: string
  readonly name: string
  readonly generation: string | null
  readonly state: EngineComputerStatusKind
  readonly reason: EngineComputerReason | null
  readonly path: EngineDirectKind | 'relay' | null
  readonly routes: readonly AlternateRoute[]
  readonly appReady: boolean
  readonly deadline: number | null
  readonly candidate: string | null
  readonly companion: string | null
}

export interface PeerSnapshot {
  readonly revision: number
  readonly computers: readonly PeerConnectionState[]
}

export type EngineConnectionPath = 'direct' | 'relay'
/** `quic`: a punched UDP path from the relay (direct QUIC). */
export type EngineDirectKind = 'lan' | 'tailnet' | 'public' | 'tunnel' | 'quic'
export type EnginePathChange = 'connected' | 'network_changed' | 'found_direct' | 'direct_lost'

export interface EngineConnectionInfo {
  identity: string
  kind: EngineComputerStatusKind
  path?: EngineConnectionPath
  /** `mousse`: the computer's signed manifest lists the active relay as a Mousse relay. */
  relayKind?: 'mousse'
  connectMs?: number
  directFailed: boolean
  directKind?: EngineDirectKind
  changedAtMs?: number
  change?: EnginePathChange
  /** A code of the engine's `MobileDirectProblem`, such as `no_local_network`. */
  directProblem?: string
}

export interface EngineReach {
  kind: 'network' | 'tunnel' | 'relay'
  host: string
  last: boolean
  /**
   * A relay the computer's owner set up: one of its pairing-ticket hints, which name only relays added on the computer
   * with a `mousse-relay://` link. Hosted relays never have it, nor does a ticket relay on the same host as a hosted
   * relay in the computer's manifest. Absent from engines older than this field.
   */
  own?: boolean
}

export type PairingInputKind = 'qr' | 'link' | 'ip' | 'invalid'

export interface ParsedPairingInput {
  kind: PairingInputKind
  requiresCode: boolean
  computerName?: string
  host?: string
  port?: number
  error?: string
  /**
   * An in-person code's computer: its short device id (16 hex digits). Pasted or opened as a link, it pairs only once
   * the person compared this with the computer's screen; `startPairing` then sends it as `confirmed`.
   */
  hostDevice?: string
}

export type PairingPhase =
  | 'connecting'
  | 'code_required'
  | 'awaiting_approval'
  | 'paired'
  | 'failed'
  | 'cancelled'

export interface PairingUpdateEvent {
  attemptId: string
  phase: PairingPhase
  identity?: string
  computerName?: string
  attemptsRemaining?: number
  errorCode?: string
  message?: string
}

export interface EnginePerfSpan {
  name: string
  subject: string
  startedAtMs: number
  marks: Array<{ label: string; elapsedMs: number }>
  calls: number
  bytesIn: number
  bytesOut: number
  notes: string[]
}

export interface EngineComputersChangedEvent {
  revision: number
  computers: EngineComputerStatus[]
}

/** The phone app's return link for sign-in through the browser (mousse-net `APP_RETURN_TARGET`). */
export const PLUS_RETURN_LINK = 'com.ryspa.mousse:/plus/return' as const

/**
 * Where this phone stands with Mousse Plus: not linked, a sign-in waiting for the browser, or linked and
 * answering (`connected`), answering with no hosted relay live (`degraded`), or not answering (`offline`).
 */
export type PlusState = 'unlinked' | 'linking' | 'connected' | 'degraded' | 'offline'

/** Whether a phone in this Plus state is linked, whether Plus answers now or not. */
export function plusLinked(status: { state: PlusState } | null | undefined): boolean {
  return status?.state === 'connected' || status?.state === 'degraded' || status?.state === 'offline'
}

/** Mousse Plus as the engine last saw it: its cache, no network. */
export interface PlusStatus {
  /** The Plus URL; absent until `plusOpen`. */
  url?: string
  state: PlusState
  /** A sign-in waiting for the browser. */
  link?: PlusPendingLink
  /** The last sign-in result. */
  linkResult?: 'approved' | 'denied' | 'expired' | 'gone'
  /** The account this phone was signed in to (its email), when Plus named it. */
  linkedAccount?: string
  plan?: 'active' | 'past_due' | 'cancelled' | 'none'
  /** Unix seconds. */
  periodEndsAt?: number
  /** When account and usage were last fetched (Unix seconds, 0 never). */
  fetchedAt: number
  /** `offline`: Plus has not answered since then (Unix seconds). */
  since?: number
}

/**
 * The Mousse ID profile: what the phone shows wherever the account appears instead of the email (which shows only in
 * Settings › Account, and over Your computers while there is no profile). mousse-plus-client `profile()`.
 */
export interface PlusProfile {
  /** Null until one is chosen. */
  username: string | null
  /** The picture's URL; null for none. */
  avatarUrl: string | null
  revision: number
}

/** One picture of the designed set (`avatar_defaults()`). */
export interface AvatarDefault {
  id: string
  url: string
}

/**
 * Why a profile call failed: Plus's refusals (`taken`, `invalid`, `reserved`, `rate_limited`, `too_large`, `forbidden`
 * while the account is closing, and `unavailable` while Plus is busy with other pictures: the error's
 * `data.retryAfter` says how many seconds to wait), the engine's own checks before sending (`username_invalid`,
 * `avatar_type`, `avatar_too_large`), a call meant for another Plus URL (`plus_switched`), and a Plus with no profiles
 * yet, which answers 404 (`profile_unavailable`; the app then shows no profile, as without these calls).
 */
export type ProfileErrorCode =
  | 'taken'
  | 'invalid'
  | 'reserved'
  | 'rate_limited'
  | 'too_large'
  | 'forbidden'
  | 'unavailable'
  | 'username_invalid'
  | 'avatar_type'
  | 'avatar_too_large'
  | 'plus_switched'
  | 'profile_unavailable'

/** Why a username can't be had (mousse-net `check_username`: `Unavailable(reason, suggestion?)`). */
export type UsernameRefusal = 'taken' | 'invalid' | 'reserved'

/** A username as Plus would take it now (`check_username`: `Available`, or `Unavailable` with a reason). */
export type UsernameCheck =
  | { available: true }
  | {
    available: false
    /** Why, when Plus says (the plugin leaves it out otherwise). */
    reason?: UsernameRefusal
    /** A free one close to it, when Plus offers one. */
    suggestion?: string
  }

export interface PlusPendingLink {
  userCode: string
  verifyUrl: string
  /** Unix seconds. */
  expiresAt: number
  browserUrl?: string
}

/** A sign-in through the browser, started. */
export interface PlusLinkStart {
  /**
   * The page to open in the browser. It carries the verifier after `#v=`: never log it or send it
   * anywhere else. Absent from an older Plus that takes no return link; the person then types
   * `userCode` at `verifyUrl`.
   */
  browserUrl?: string
  userCode: string
  verifyUrl: string
  /** Unix seconds. */
  expiresAt: number
}

/**
 * Why a Plus call failed: the rejected call's `code`. Local failures carry their reason code
 * (`plus_key_create`, `plus_key_load`, `state_file`, `account_key`, ...); Plus's own error codes pass
 * through unchanged.
 */
export type PlusErrorCode =
  | 'plus_off'
  | 'bad_url'
  | 'not_linked'
  | 'unreachable'
  | 'bad_answer'
  | 'no_link'
  | 'bad_code'
  | 'code_rejected'
  /** A code the browser brought back past the two a sign-in takes: only a pasted code counts now. */
  | 'code_dropped'
  /** The call named a Plus URL, but a returned code switched to another since: nothing was done. */
  | 'plus_switched'
  | 'plus_error'
  | (string & {})

/**
 * The Plus URL a call means. A code the browser brings back can switch the open URL to the one whose sign-in waits
 * for it; a call naming the URL it read before then fails as `plus_switched` instead of acting on the other one.
 */
export interface PlusTarget {
  url?: string
}

export type PlusLinkState = 'approved' | 'denied' | 'expired' | 'gone' | 'unlinked' | 'code_rejected'

export type PlusChangedEvent =
  /** A sign-in ended, or this phone was unlinked. */
  /** `alreadyUnlinked`: Plus had already unlinked this phone (401 or not_found), so it was signed out here only. */
  | { kind: 'link'; state: PlusLinkState; linkedAccount?: string; alreadyUnlinked?: boolean }
  /** Account and usage were refreshed: read `plusStatus` again. */
  | { kind: 'status' }
  /** Where this phone stands with Plus changed; `offline` since `since` (Unix seconds). */
  | { kind: 'state'; state: PlusState; since?: number }

/**
 * The browser came back to the app link and its code went to the engine. `accepted` says the engine
 * queued it for its sign-in (the Plus URL whose sign-in waits for it, opened if another one was).
 * Not accepted: `code_dropped` past two returned codes per sign-in (only a pasted code counts then),
 * `code_rejected` for a code Plus already refused. A wrong new code is refused by Plus later; whether
 * the sign-in went through comes only as a `plusChanged` link event.
 */
export interface PlusReturnEvent {
  accepted: boolean
  /** Not accepted: a `PlusErrorCode`. */
  error?: PlusErrorCode
}

export type AccountState =
  | 'off'
  | 'signed_out'
  | 'unsupported'
  | 'checking'
  | 'active'
  | 'stale'
  | 'key_changed'
  | 'error'

/** Account trust: this phone's view of its Mousse Plus account (its signed device list). */
export interface AccountStatus {
  state: AccountState
  /** The account id (hex). */
  account?: string
  epoch?: number
  sequence?: number
  /** When the device list shown stops counting (Unix seconds). */
  notAfter?: number
  /** `error`: what failed. `signed_out`: `refused` when Plus refused this phone's link (401, an unlink in the dashboard). */
  why?: string
}

/** Another device on the account, as the last verified device list named it. */
export interface AccountDevice {
  declaredName?: string | null
  nameSource?: 'label' | 'platform'

  /** Identity key (hex, SEC1). */
  identity: string
  /** Plus endpoint id (hex). */
  endpoint: string
  kind: 'computer' | 'client'
  /** Display only, from Plus (`macOS arm64`). */
  platform: string
}

/** The `code` a return link `com.ryspa.mousse:/plus/return?code=…` carries, or undefined for any other link. */
export function plusReturnCode(link: string): string | undefined {
  const trimmed = link.trim()
  const colon = trimmed.indexOf(':')
  if (colon < 0 || trimmed.slice(0, colon).toLowerCase() !== 'com.ryspa.mousse') return undefined
  const rest = trimmed.slice(colon + 1).split('#')[0]
  const question = rest.indexOf('?')
  if (question < 0 || rest.slice(0, question) !== '/plus/return') return undefined
  const codes = rest
    .slice(question + 1)
    .split('&')
    .filter((pair) => pair.split('=')[0] === 'code')
    // A bare `code` (no `=`) has an empty value, so it is refused below.
    .map((pair) => (pair.includes('=') ? pair.slice(pair.indexOf('=') + 1) : ''))
  if (codes.length !== 1 || codes[0].length === 0 || codes[0].length > 16) return undefined
  return codes[0]
}

export interface MousseNetListenerHandle {
  remove(): Promise<void>
}

/**
 * Stable control-plane Capacitor plugin interface (~17 methods, plus the optional Mousse Plus ones).
 * Never changes when desktop adds new RPCs — all app traffic rides the loopback binary WebSocket.
 */
export interface MousseNetPluginInterface {
  /** `deviceName`: this phone's model (`Build.MODEL` on Android) or, on iOS, its name. */
  start(): Promise<{ protocol: string; minor: number; bytePath: BytePathEndpoint; deviceName?: string }>
  stop(): Promise<void>
  engineProtocol(): Promise<{ protocol: string; minor: number }>
  bytePathEndpoint(): Promise<BytePathEndpoint>
  listComputers(): Promise<EngineComputersChangedEvent>
  connectionInfo(options: { identity: string }): Promise<EngineConnectionInfo>
  reaches(options: { identity: string }): Promise<{ reaches: EngineReach[] }>
  forgetComputer(options: { identity: string }): Promise<void>
  /**
   * This phone's endpoint (hex of its public key, as computers name it) and its enrollment with one paired computer,
   * for the hello's computer proof. Absent in builds whose engine has no enrollments: their hellos stay plain.
   */
  proofContext?(options: { identity: string }): Promise<{ endpoint: string; enrollment: string }>
  probeDirectNow(options: { identity: string }): Promise<void>
  parsePairingInput(options: { raw: string }): Promise<ParsedPairingInput>
  startPairing(options: { raw: string; code?: string; deviceName?: string; /** True when the link came from the in-app QR scanner; required for in-person codes. */ scanned?: boolean; /** An in-person link's `hostDevice`, once the person compared it with the computer's screen. */ confirmed?: string }): Promise<{ attemptId: string }>
  pairWithIp(options: { host: string; port?: number; code: string; deviceName?: string }): Promise<{ attemptId: string }>
  cancelPairing(options: { attemptId: string }): Promise<void>
  onForeground(): Promise<void>
  onBackground(): Promise<void>
  onNetworkChange(): Promise<void>
  perfSpans(): Promise<{ spans: EnginePerfSpan[] }>
  /**
   * Mousse Plus and account trust. Optional: a build without them (iOS for now) answers
   * unimplemented. Failures reject with a `PlusErrorCode` as the code.
   *
   * Use Plus at `url` (`https://api.mousse.work`); the engine remembers it for the next start.
   */
  plusOpen?(options: { url: string }): Promise<PlusStatus>
  plusStatus?(): Promise<PlusStatus>
  /**
   * Start a sign-in through the browser: open `browserUrl`. The browser comes back to
   * `PLUS_RETURN_LINK`, whose code the native side hands to the engine (`plusReturn`; at most two
   * returned codes count per sign-in, since any app can fire the link); the result arrives as a
   * `plusChanged` link event.
   */
  plusLinkStart?(options?: PlusTarget): Promise<PlusLinkStart>
  /** A code pasted from the sign-in page's Show code (either case, with or without the hyphen). */
  plusLinkCode?(options: { code: string } & PlusTarget): Promise<void>
  plusLinkCancel?(options?: PlusTarget): Promise<void>
  /** Unlink this phone from its Plus account. */
  plusUnlink?(options?: PlusTarget): Promise<void>
  accountStatus?(): Promise<AccountStatus>
  /**
   * The Mousse ID profile (mousse-plus-client `profile`, `set_profile`, `upload_avatar`, `avatar_defaults`). Optional
   * until the engine pins the mousse-net release with them; a build without them answers unimplemented and the app
   * shows no profile. Refusals reject with a `ProfileErrorCode`. `url`: the Plus URL the read means, as on the writes;
   * another one open fails with `plus_switched`.
   */
  plusProfile?(options?: PlusTarget): Promise<PlusProfile>
  /**
   * Sets the username, the picture to one of the defaults, or both, in one write. `url`: the Plus URL the write means;
   * another one open fails with `plus_switched` and changes nothing.
   */
  plusSetProfile?(options: { username?: string; defaultId?: string } & PlusTarget): Promise<PlusProfile>
  /** A picture of this person's own (PNG, JPEG or WebP, at most 5 MB), as base64; answers its URL. `url` as above. */
  plusUploadAvatar?(options: { data: string; type: string } & PlusTarget): Promise<{ url: string }>
  plusAvatarDefaults?(): Promise<{ defaults: AvatarDefault[] }>
  /** Whether `username` is free now, for the live check while it is typed. */
  plusCheckUsername?(options: { username: string }): Promise<UsernameCheck>
  accountDevices?(): Promise<{ devices: AccountDevice[] }>
  /** Fetch the account's device list again now. */
  accountRefresh?(): Promise<void>
  /**
   * Reach a computer of the Plus account with no pairing. It shows in `computersChanged` like a paired one, named
   * `name`: `offline` with reason `awaiting_approval` until its owner chooses Allow (asked again every few seconds),
   * `access_denied` once declined. The engine keeps none across starts: the app adds its account computers after each
   * start. Rejects `not_linked` when the phone is signed out.
   */
  accountConnect?(options: { identity: string; name: string }): Promise<void>
  /** Stop reaching an account computer (Cancel, or forgotten). */
  accountDisconnect?(options: { identity: string }): Promise<void>
  /** This phone's short device ID (16 hex digits), as account computers show it on their Allow prompt. */
  accountShortId?(): Promise<{ shortId: string }>
  addListener(
    eventName: 'computersChanged',
    listener: (event: EngineComputersChangedEvent) => void,
  ): Promise<MousseNetListenerHandle>
  addListener(
    eventName: 'pairingUpdate',
    listener: (event: PairingUpdateEvent) => void,
  ): Promise<MousseNetListenerHandle>
  addListener(
    eventName: 'plusChanged',
    listener: (event: PlusChangedEvent) => void,
  ): Promise<MousseNetListenerHandle>
  /** The account status or its devices changed: read them again. */
  addListener(eventName: 'accountChanged', listener: () => void): Promise<MousseNetListenerHandle>
  /** Android put the app on another network, perhaps of the same kind: a VPN on or off, another Wi-Fi. */
  addListener(eventName: 'networkReplaced', listener: () => void): Promise<MousseNetListenerHandle>
  addListener(
    eventName: 'plusReturn',
    listener: (event: PlusReturnEvent) => void,
  ): Promise<MousseNetListenerHandle>
}

/** Stream abstraction consumed by TS `EngineClient` over the loopback pipe. */
export interface EngineStream {
  readonly label: EngineLabel
  write(bytes: Uint8Array): void
  end(): void
  reset(reason?: string): void
  ready?(): Promise<void>
  /** Resolves once the native side has read every byte written so far (at once when the pipe is gone). */
  drained?(): Promise<void>
  onData(listener: (bytes: Uint8Array) => void): void
  onEnd(listener: (reason?: string) => void): void
}

/** Connection abstraction for one paired computer over the loopback pipe. */
export interface EngineConnection {
  readonly id: string
  readonly peer: string
  open(label: EngineLabel, options?: { priority?: PipePriority }): EngineStream
  onClose(listener: (reason: string) => void): void
  close(reason: string): void
  isOpen(): boolean
  markAppReady?(): void
}
