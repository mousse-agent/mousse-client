// The native MousseNet Capacitor plugin: the control plane of the embedded mousse-net engine
// (lifecycle, pairing, computers, connection status, diagnostics). App traffic never goes through
// it; it rides the loopback byte path the plugin's start() returns. Android and iOS ship the plugin;
// the web has none, and there nativeMousseNet() returns undefined.
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { MousseNetPluginInterface } from './contract'

export { PLUS_RETURN_LINK, plusReturnCode } from './contract'
export type {
  AccountDevice,
  AccountState,
  AccountStatus,
  BytePathEndpoint,
  EngineComputerStatus,
  EngineComputerStatusKind,
  EngineComputersChangedEvent,
  EngineConnectionInfo,
  EngineConnectionPath,
  EngineDirectKind,
  EnginePathChange,
  EnginePerfSpan,
  EngineReach,
  MousseNetListenerHandle,
  MousseNetPluginInterface,
  PairingInputKind,
  PairingPhase,
  PairingUpdateEvent,
  ParsedPairingInput,
  PlusChangedEvent,
  PlusErrorCode,
  PlusLinkStart,
  PlusLinkState,
  PlusPendingLink,
  PlusReturnEvent,
  PlusStatus,
} from './contract'

type PhoneEngine = MousseNetPluginInterface & {
  hostedSession(): Promise<{ profileId: string; sessionId: string; pending: import('../../ui/groups/creation').GroupCreateRequest | null }>
  hostedRequest<T>(args: { sessionId: string; method: string; inputJson: string }): Promise<T>
  hostedWatch?(args: { sessionId: string; groupId: string; channelIds: string[] }): Promise<unknown>
  hostedUnwatch?(args: { sessionId: string; groupId: string }): Promise<void>
  addListener(
    eventName: 'groups.changed',
    listener: (event: import('../../ui/groups/contract').Changed) => void,
  ): Promise<import('@capacitor/core').PluginListenerHandle>
}

const MousseNet = registerPlugin<PhoneEngine>('MousseNet')

/** Whether this build has the native engine plugin (native platforms only). */
export function isMousseNetAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MousseNet')
}

/** The native engine plugin, or undefined where there is none (the web). */
export function nativeMousseNet(): PhoneEngine | undefined {
  return isMousseNetAvailable() ? MousseNet : undefined
}
