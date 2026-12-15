// The phone's connection: the embedded mousse-net engine, through the native MousseNet plugin. Builds without the
// engine (iOS for now, and the web outside the demo) have no way to reach a computer.
import { nativeMousseNet } from '../net/engine/plugin'
import { createNativeEngineConnection } from './createEngineConnection'
import type { MousseConnection } from './types'
import { NO_ENGINE_MESSAGE } from './noEngine'

export { EngineMousseConnection } from './engineConnection'
export { createNativeEngineConnection, isEngineConnection } from './createEngineConnection'

/** Whether a failed engine start says this build has no engine (iOS for now), not that it failed to start. */
export function noEngineFailure(cause: unknown): boolean {
  const code = (cause as { code?: unknown } | undefined)?.code
  return code === 'UNAVAILABLE' || code === 'UNIMPLEMENTED'
}

/**
 * Creates the phone's connection over the native engine. Rejects with `NO_ENGINE_MESSAGE` where this build has none,
 * and with the engine's own reason where it has one that could not start.
 */
export async function createMousseConnection(): Promise<MousseConnection> {
  const plugin = nativeMousseNet()
  if (!plugin) throw new Error(NO_ENGINE_MESSAGE)
  try {
    return await createNativeEngineConnection({ plugin })
  } catch (cause) {
    if (noEngineFailure(cause)) throw new Error(NO_ENGINE_MESSAGE)
    const reason = cause instanceof Error && cause.message ? cause.message : String(cause)
    throw new Error(`Mousse’s networking engine could not start: ${reason}`, { cause })
  }
}
