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
import { EngineMousseConnection } from './engineConnection'
import { unreachable, type MousseConnection } from './types'

// The engine's connect attempt is bounded at 10 s (OPEN_WITHIN): never give up inside one.
const CONNECT_WAIT_MS = 10_000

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
  /**
   * The name this phone gives a computer, in pairing and in each hello. By default the engine's name for this device
   * (`Build.MODEL` on Android, the device's name on iOS), or `Phone` when the engine says none.
   */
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
 * Tells the engine the role an account computer's hello answer said this phone has there: the engine learns none for an
 * account grant, and offers this phone's addresses for direct QUIC only where it is `owner`. Nothing when it said none.
 */
export function tellAccountRole(plugin: MousseNetPluginInterface, identity: string, role: string | undefined): void {
  if (!role || !plugin.accountRole) return
  void plugin.accountRole({ identity, role }).catch(() => undefined)
}

/**
 * Starts the native mousse-net engine and connects the loopback binary WebSocket.
 * Throws if the native engine library isn't bundled in this build.
 */
export async function createNativeEngineConnection(
  options: CreateEngineConnectionOptions,
): Promise<EngineMousseConnection> {
  const { plugin, deviceName, webSocketFactory, connectWaitMs = CONNECT_WAIT_MS } = options
  // Set once the engine says this device's name; a computer shows the hello's name for a phone on the account.
  let helloName = deviceName ?? 'Phone'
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

  const openSessionLink = async (identity: string, held: HeldThreads): Promise<SessionLink> => {
    const activePipe = await ensurePipe()
    const conn = await waitForPeerConnection(activePipe, identity, connectWaitMs, gate)
    const client = new EngineClient(conn)
    const account = connection.isAccountComputer(identity)
    const answer = await client.hello(helloName, undefined, about, account ? withoutPairing(proof) : proof)
    if (account) {
      tellAccountRole(plugin, identity, answer.role)
      // Plus names an account computer only by its platform: the name it says here is its own.
      connection.accountComputerSaid(identity, answer.name)
    }
    return new RoutedSessionLink(client, { held, ...(answer.computer ? { computer: answer.computer } : {}) })
  }

  const connection = new EngineMousseConnection({
    plugin,
    openSessionLink,
    // None by default: pairing then gives the computer the engine's own name for this device, as the hello does.
    deviceName,
    forgotten: (identity) => appComputerPins().forget(identity),
  })
  const started = await plugin.start()
  endpoint = started.bytePath
  if (deviceName === undefined && started.deviceName?.trim()) helloName = started.deviceName.trim()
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
