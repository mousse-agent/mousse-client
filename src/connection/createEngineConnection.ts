// Wires the native MousseNet control-plane plugin, the loopback binary WebSocket pipe,
// TS EngineClient, RoutedSessionLink, and EngineMousseConnection into one ready-to-use connection.
import type { HeldThreads } from '../net/engine/heldThreads'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { Network } from '@capacitor/network'
import { followForeground } from '../ui/lib/pictureInPicture'
import { NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import {
  EngineClient,
  LoopbackPipeClient,
  PIPE_CONN_STATE,
  RoutedSessionLink,
  type BytePathEndpoint,
  type EngineConnection,
  type HelloAbout,
  type HelloProofPort,
  type MousseNetPluginInterface,
  type PipeSocketFactory,
} from '../net/engine'
import { appComputerIdentity, appComputerPins, phoneProofPort } from './computerProofPort'
import { EngineMousseConnection, type SpanNote } from './engineConnection'
import { unreachable, type MousseConnection } from './types'

// The engine's connect attempt is bounded at 10 s (OPEN_WITHIN): never give up inside one.
const CONNECT_WAIT_MS = 10_000
/**
 * The most hellos one open says. A hello is said again when the app went to the background during it or its link
 * dropped under it: the engine then has (or is making) a fresh connection, so the open need not wait out the hello's
 * 10 s deadline or the screen's next reconnect.
 */
export const HELLO_TRIES = 3

/**
 * Whether the app is on screen. A wait for a computer runs its clock only while it is: in the background Android
 * freezes timers and the engine does not dial, so a wait started there would end minutes later on return.
 */
export class ForegroundGate {
  private listeners = new Set<(active: boolean) => void>()
  constructor(private current = true) {}
  get active(): boolean {
    return this.current
  }
  set(active: boolean): void {
    if (active === this.current) return
    this.current = active
    for (const listener of [...this.listeners]) listener(active)
  }
  onChange(listener: (active: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}

export interface CreateEngineConnectionOptions {
  plugin: MousseNetPluginInterface
  deviceName?: string
  webSocketFactory?: PipeSocketFactory
  connectWaitMs?: number
  /** What the hello says of this app; the app's own version and platform by default. */
  about?: HelloAbout
  /** The hello's computer proof; this app's computer key and pins by default. */
  proof?: HelloProofPort
}

export function isEngineConnection(connection: MousseConnection): connection is EngineMousseConnection {
  return connection instanceof EngineMousseConnection
}

/**
 * Waits until `pipe` reports an open connection for `identity`, or rejects on removal/timeout. The timeout runs only
 * while `gate` is active, and starts over in full on each return to the foreground.
 */
export function waitForPeerConnection(
  pipe: LoopbackPipeClient,
  identity: string,
  timeoutMs: number,
  gate: ForegroundGate = new ForegroundGate(),
): Promise<EngineConnection> {
  const existing = pipe.connection(identity)
  if (existing?.isOpen()) return Promise.resolve(existing)
  const latest = pipe.connState(identity)
  if (latest?.state === PIPE_CONN_STATE.REMOVED) {
    return Promise.reject(new NetError('revoked', 'This computer removed this phone. Forget it and pair again.'))
  }
  return new Promise<EngineConnection>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        cleanup()
        reject(unreachable(new NetError('peer_offline', 'Could not reach this computer in time.')))
      }, timeoutMs)
    }
    if (gate.active) arm()
    const offGate = gate.onChange((active) => {
      if (active) arm()
      else clearTimeout(timer)
    })
    const offState = pipe.onConnState((event) => {
      if (event.peer !== identity) return
      if (event.state === PIPE_CONN_STATE.CONNECTED) {
        const conn = pipe.connection(identity)
        if (conn?.isOpen()) {
          cleanup()
          resolve(conn)
        }
      } else if (event.state === PIPE_CONN_STATE.REMOVED) {
        cleanup()
        reject(new NetError('revoked', 'This computer removed this phone. Forget it and pair again.'))
      }
    })
    const offClose = pipe.onClose(() => {
      cleanup()
      reject(unreachable(new NetError('peer_offline', 'The local engine pipe closed.')))
    })
    const cleanup = () => {
      clearTimeout(timer)
      offGate()
      offState()
      offClose()
    }
  })
}

export interface OpenOverLinkOptions<T> {
  pipe: LoopbackPipeClient
  identity: string
  gate: ForegroundGate
  connectWaitMs: number
  /** Says hello on `conn` and resolves with the session's start. */
  hello: (conn: EngineConnection) => Promise<T>
  note?: SpanNote
  now?: () => number
}

/**
 * Waits for the engine's connection to `identity`, then says hello on it. The hello is said again, at once and on the
 * connection the engine has by then, up to `HELLO_TRIES` times in all, when:
 * - the app went to the background while it ran: on return it is dropped, since its request or answer may have been
 *   lost with a path Android paused, and waiting would only run out its 10 s deadline;
 * - it failed while the app was away, or because the link dropped (`peer_offline`, as after a return finds a stale
 *   connection and the engine replaces it).
 * A refusal, a removal or a deadline run out on screen ends the open as before.
 */
export async function openOverLink<T>(options: OpenOverLinkOptions<T>): Promise<T> {
  const { pipe, identity, gate, connectWaitMs, hello, note = () => undefined, now = () => Date.now() } = options
  // Time spent in the background during the open, so a slow open can be told from one that waited for the app.
  let awaySince = gate.active ? undefined : now()
  const offAway = gate.onChange((active) => {
    if (!active) awaySince ??= now()
    else if (awaySince !== undefined) {
      note('away', now() - awaySince)
      awaySince = undefined
    }
  })
  const timed = async <R>(stage: 'link' | 'hello', work: () => Promise<R>): Promise<R> => {
    const startedAt = now()
    try {
      return await work()
    } finally {
      note(stage, now() - startedAt)
    }
  }
  try {
    for (let tries = 1; ; tries++) {
      const conn = await timed('link', () => waitForPeerConnection(pipe, identity, connectWaitMs, gate))
      note('tries', 1)
      const outcome = await timed('hello', () => helloOnScreen(conn, gate, hello))
      if (outcome.ok) return outcome.value
      // A closed engine socket fails at once, as before: the screen's reconnect opens a new one.
      if (!outcome.again || tries >= HELLO_TRIES || !pipe.isOpen()) throw outcome.error
      // The next hello gets a fresh view of the engine's connection, not one a stuck stream may still hold.
      if (conn.isOpen()) conn.close('hello_again')
      // Said again on screen only: one said in the background could be cut off the same way.
      if (!gate.active) await new Promise<void>((resolve) => {
        const off = gate.onChange((active) => {
          if (!active) return
          off()
          resolve()
        })
      })
    }
  } finally {
    offAway()
    if (awaySince !== undefined) note('away', now() - awaySince)
  }
}

type HelloOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown; again: boolean }

/** Runs one hello on `conn`, ending it early on a return to the foreground when the app left while it ran. */
function helloOnScreen<T>(conn: EngineConnection, gate: ForegroundGate, hello: (conn: EngineConnection) => Promise<T>): Promise<HelloOutcome<T>> {
  return new Promise((resolve) => {
    let away = !gate.active
    let settled = false
    const settle = (outcome: HelloOutcome<T>): void => {
      if (settled) return
      settled = true
      offGate()
      resolve(outcome)
    }
    const offGate = gate.onChange((active) => {
      if (!active) {
        away = true
        return
      }
      if (!away) return
      // Ends this app's use of the connection (its hello stream is reset); the engine keeps the connection itself.
      conn.close('hello_again')
      settle({ ok: false, error: new NetError('peer_offline', 'The hello was cut off by the app leaving.'), again: true })
    })
    hello(conn).then(
      (value) => settle({ ok: true, value }),
      (error: unknown) => settle({ ok: false, error, again: away || (error instanceof NetError && error.code === 'peer_offline') }),
    )
  })
}

/**
 * The proof port for a computer reached through the Plus account: the computer proof rides a pairing's enrollment, so
 * with no pairing (`proofContext` refuses it) the hello is plain. The same computer paired too still proves.
 */
export function withoutPairing(proof: HelloProofPort): HelloProofPort {
  return {
    ...proof,
    prepare: async (peer) => {
      try {
        return await proof.prepare(peer)
      } catch {
        return undefined
      }
    },
  }
}

/**
 * Starts the native mousse-net engine and connects the loopback binary WebSocket.
 * Throws if the native engine library isn't bundled in this build.
 */
export async function createNativeEngineConnection(
  options: CreateEngineConnectionOptions,
): Promise<EngineMousseConnection> {
  const { plugin, deviceName = 'Phone', webSocketFactory, connectWaitMs = CONNECT_WAIT_MS } = options
  const about = options.about ?? { version: __APP_VERSION__, platform: Capacitor.getPlatform() }
  let pipe: LoopbackPipeClient | undefined
  let pipeConnecting: Promise<LoopbackPipeClient> | undefined
  let endpoint: BytePathEndpoint | undefined
  const gate = new ForegroundGate()
  const proof = options.proof ?? phoneProofPort({ plugin, ...appComputerIdentity(plugin), log: (line) => console.info(`[mousse] ${line}`) })

  const ensurePipe = async (): Promise<LoopbackPipeClient> => {
    if (pipe?.isOpen()) return pipe
    pipeConnecting ??= (async () => {
      const target = endpoint ?? (await plugin.bytePathEndpoint())
      endpoint = target
      const next = new LoopbackPipeClient(target, { webSocketFactory })
      await next.connect()
      next.onClose(() => {
        if (pipe === next) pipe = undefined
      })
      pipe = next
      return next
    })().finally(() => {
      pipeConnecting = undefined
    })
    return pipeConnecting
  }

  const openSessionLink = async (identity: string, held: HeldThreads, note?: SpanNote): Promise<SessionLink> => {
    const pipeStarted = Date.now()
    const activePipe = await ensurePipe()
    note?.('pipe', Date.now() - pipeStarted)
    const helloProof = connection.isAccountComputer(identity) ? withoutPairing(proof) : proof
    return openOverLink({
      pipe: activePipe,
      identity,
      gate,
      connectWaitMs,
      ...(note ? { note } : {}),
      hello: async (conn) => {
        const client = new EngineClient(conn)
        const answer = await client.hello(deviceName, undefined, about, helloProof)
        return new RoutedSessionLink(client, { held, ...(answer.computer ? { computer: answer.computer } : {}) })
      },
    })
  }

  const connection = new EngineMousseConnection({
    plugin,
    openSessionLink,
    deviceName,
    forgotten: (identity) => appComputerPins().forget(identity),
  })
  const started = await plugin.start()
  endpoint = started.bytePath
  if (!options.proof) {
    // Links that name a computer by its id read the pins before any hello; the computer key loads (or is made, when
    // nothing is paired) before any pairing can be saved.
    void appComputerPins().load()
    void appComputerIdentity(plugin).identity.load()
  }
  await connection.start()
  // Open the loopback binary socket immediately so CONN_STATE updates stream in ahead of first tap.
  void ensurePipe().catch(() => undefined)

  if (Capacitor.isNativePlatform()) {
    // A picture-in-picture window on screen (Android) counts as the foreground: the app is paused there but its page
    // still streams. Off screen (the screen turned off, the window closed), the app is in the background again.
    const setActive = followForeground((foreground) => {
      gate.set(foreground)
      void (foreground ? plugin.onForeground() : plugin.onBackground()).catch(() => undefined)
    })
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => setActive(isActive))
    // Android reports a status change on every capability update (often every few seconds); each
    // onNetworkChange drops and redials every session, so pass on only a real change of network.
    let lastNetwork: string | undefined
    void Network.getStatus().then((status) => { lastNetwork ??= networkKey(status) }, () => undefined)
    void Network.addListener('networkStatusChange', (status) => {
      const key = networkKey(status)
      if (key === lastNetwork) return
      lastNetwork = key
      void plugin.onNetworkChange().catch(() => undefined)
    })
  }

  return connection
}

/** What identifies a network for redial purposes: connected or not, and its kind. */
export function networkKey(status: { connected: boolean; connectionType: string }): string {
  return `${status.connected}:${status.connectionType}`
}
