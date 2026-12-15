// The phone's connection: the embedded mousse-net engine, through the native MousseNet plugin. Builds without the
// engine (iOS for now, and the web outside the demo) have no way to reach a computer.
import { nativeMousseNet } from '../net/engine/plugin'
import { createNativeEngineConnection } from './createEngineConnection'
import type { MousseConnection } from './types'
import { NO_ENGINE_MESSAGE } from './noEngine'

export { EngineMousseConnection } from './engineConnection'
export { createNativeEngineConnection, isEngineConnection } from './createEngineConnection'

/** Creates the phone's connection over the native engine; rejects where this build has none. */
export async function createMousseConnection(): Promise<MousseConnection> {
  const plugin = nativeMousseNet()
  if (!plugin) throw new Error(NO_ENGINE_MESSAGE)
  try {
    return await createNativeEngineConnection({ plugin })
  } catch {
    // The plugin is there but the engine's native library isn't in this build.
    throw new Error(NO_ENGINE_MESSAGE)
  }
}
