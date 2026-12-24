import { followNetwork } from './followNetwork'
// Wires the native MousseNet plugin, the app's computer key and pins, and EngineMousseConnection into one
// ready-to-use connection, and tells the engine when the app or the network changes.
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { Network } from '@capacitor/network'
import { followForeground } from '../ui/lib/pictureInPicture'
import type { MousseNetPluginInterface } from '../net/engine'
import { appComputerIdentity, appComputerPins } from './computerProofPort'
import { EngineMousseConnection } from './engineConnection'
import { untoldComputerStorage } from '../storage'
import type { MousseConnection } from './types'

export interface CreateEngineConnectionOptions {
  plugin: MousseNetPluginInterface
  /** The name computers get for this phone; the engine's own name for it by default (`Build.MODEL` on Android). */
  deviceName?: string
}

export function isEngineConnection(connection: MousseConnection): connection is EngineMousseConnection {
  return connection instanceof EngineMousseConnection
}

/**
 * Starts the native mousse-net engine and the connection over it.
 * Throws if the native engine library isn't bundled in this build.
 */
export async function createNativeEngineConnection(
  options: CreateEngineConnectionOptions,
): Promise<EngineMousseConnection> {
  const { plugin, deviceName } = options
  const connection = new EngineMousseConnection({
    plugin,
    deviceName,
    forgotten: (identity) => appComputerPins().forget(identity),
    untoldStorage: untoldComputerStorage,
  })
  await plugin.start()
  // Links that name a computer by its id read the pins before any hello; the computer key loads (or is made, when
  // nothing is paired) before any pairing can be saved.
  void appComputerPins().load()
  void appComputerIdentity(plugin).identity.load()
  await connection.start()

  if (Capacitor.isNativePlatform()) {
    // A picture-in-picture window on screen (Android) counts as the foreground: the app is paused there but its page
    // still streams. Off screen (the screen turned off, the window closed), the app is in the background again.
    const setActive = followForeground((foreground) => {
      void (foreground ? plugin.onForeground() : plugin.onBackground()).catch(() => undefined)
    })
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => setActive(isActive))
    // Android reports a status change on every capability update (often every few seconds); each
    // onNetworkChange drops and redials every session, so pass on only a real change of network.
    const network = followNetwork(() => { void plugin.onNetworkChange().catch(() => undefined) })
    void Network.getStatus().then(network.seed, () => undefined)
    void Network.addListener('networkStatusChange', network.changed)
    void plugin.addListener('networkReplaced', () => {
      network.replaced()
      void Network.getStatus().then(network.changed, () => undefined)
    })
  }

  return connection
}
