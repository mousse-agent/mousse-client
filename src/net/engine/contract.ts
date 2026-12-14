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

export interface EngineComputerStatus {
  identity: string
  name: string
  kind: EngineComputerStatusKind
}

export type EngineConnectionPath = 'direct' | 'relay'
/** `quic`: a punched UDP path from the relay (direct QUIC). */
export type EngineDirectKind = 'lan' | 'tailnet' | 'public' | 'tunnel' | 'quic'
export type EnginePathChange = 'connected' | 'network_changed' | 'found_direct' | 'direct_lost'

export interface EngineConnectionInfo {
  identity: string
  kind: EngineComputerStatusKind
  path?: EngineConnectionPath
  connectMs?: number
  directFailed: boolean
  directKind?: EngineDirectKind
  changedAtMs?: number
  change?: EnginePathChange
  directProblem?: string
}

export interface EngineReach {
  kind: 'network' | 'tunnel' | 'relay'
  host: string
  last: boolean
}

export type PairingInputKind = 'qr' | 'link' | 'ip' | 'invalid'

export interface ParsedPairingInput {
  kind: PairingInputKind
  requiresCode: boolean
  computerName?: string
  host?: string
  port?: number
  error?: string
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

/** A Plus device link the engine started: the user approves `userCode` at `verifyUrl`. */
export interface PlusLinkStart {
  userCode: string
  verifyUrl: string
  /** Unix seconds. */
  expiresAt: number
  pollMs: number
}

/** The engine's Plus link state; `linkResult` is set once Plus has answered. */
export interface PlusLinkStatus {
  linked: boolean
  pending: boolean
  linkResult?: 'approved' | 'denied' | 'expired' | 'gone'
}

export interface MousseNetListenerHandle {
  remove(): Promise<void>
}

/**
 * Stable control-plane Capacitor plugin interface (~17 methods).
 * Never changes when desktop adds new RPCs — all app traffic rides the loopback binary WebSocket.
 */
export interface MousseNetPluginInterface {
  start(): Promise<{ protocol: string; minor: number; bytePath: BytePathEndpoint }>
  stop(): Promise<void>
  engineProtocol(): Promise<{ protocol: string; minor: number }>
  bytePathEndpoint(): Promise<BytePathEndpoint>
  listComputers(): Promise<EngineComputersChangedEvent>
  connectionInfo(options: { identity: string }): Promise<EngineConnectionInfo>
  reaches(options: { identity: string }): Promise<{ reaches: EngineReach[] }>
  forgetComputer(options: { identity: string }): Promise<void>
  probeDirectNow(options: { identity: string }): Promise<void>
  parsePairingInput(options: { raw: string }): Promise<ParsedPairingInput>
  startPairing(options: { raw: string; code?: string; deviceName?: string; /** True when the link came from the in-app QR scanner; required for in-person codes. */ scanned?: boolean }): Promise<{ attemptId: string }>
  pairWithIp(options: { host: string; port?: number; code: string; deviceName?: string }): Promise<{ attemptId: string }>
  cancelPairing(options: { attemptId: string }): Promise<void>
  onForeground(): Promise<void>
  onBackground(): Promise<void>
  onNetworkChange(): Promise<void>
  perfSpans(): Promise<{ spans: EnginePerfSpan[] }>
  /**
   * Mousse Plus device link (mousse-net helper `plus.link.*`). Optional: a build without it
   * answers unimplemented, and the app then shows Plus sign-in as unavailable. The engine polls Plus itself;
   * the app reads the result with plusLinkStatus().
   */
  plusLinkStart?(): Promise<PlusLinkStart>
  plusLinkStatus?(): Promise<PlusLinkStatus>
  plusLinkCancel?(): Promise<void>
  /** Unlink this phone from its Mousse Plus account. */
  plusUnlink?(): Promise<void>
  /** The account and usage, fresh from Plus (the helper's `plus.status` shape). */
  plusAccount?(): Promise<Record<string, unknown>>
  addListener(
    eventName: 'computersChanged',
    listener: (event: EngineComputersChangedEvent) => void,
  ): Promise<MousseNetListenerHandle>
  addListener(
    eventName: 'pairingUpdate',
    listener: (event: PairingUpdateEvent) => void,
  ): Promise<MousseNetListenerHandle>
}

/** Stream abstraction consumed by TS `EngineClient` over the loopback pipe. */
export interface EngineStream {
  readonly label: EngineLabel
  write(bytes: Uint8Array): void
  end(): void
  reset(reason?: string): void
  ready?(): Promise<void>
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
}
