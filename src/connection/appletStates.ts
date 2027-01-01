// What a person did in an applet, kept on the applet's computer, where its other devices and the agent see it too:
// `routed.applets.state.get` and `routed.applets.state.save` (mousse/src/shared/bridge/routed.ts) for a thread's. A
// bot's goes through its message (`ComputerBots.appletState`).
import type { RpcOptions, SessionLink } from '../net/session'
import { routedCall } from './terminals'

export interface AppletId { appletId: string; revisionId: string }

/** The saved states of the applets in a computer's threads. */
export interface ThreadAppletStates {
  /** What was last saved in it, or null. */
  appletState(threadId: string, applet: AppletId): Promise<unknown>
  saveAppletState(threadId: string, applet: AppletId, state: unknown): Promise<void>
}

/**
 * How a save goes: now or not at all, and never again by itself on another path. One that arrived late would undo what
 * was done on another device meanwhile.
 */
export const appletSaveOptions = (): RpcOptions => ({ idem: crypto.randomUUID(), replay: false, notAfter: Date.now() + 5_000 })

export class SessionAppletStates implements ThreadAppletStates {
  constructor(private readonly link: Pick<SessionLink, 'rpc'>) {}

  async appletState(threadId: string, { appletId, revisionId }: AppletId): Promise<unknown> {
    return (await routedCall(this.link, 'applets.state.get', { threadId, appletId, revisionId })).state ?? null
  }

  async saveAppletState(threadId: string, { appletId, revisionId }: AppletId, state: unknown): Promise<void> {
    await routedCall(this.link, 'applets.state.save', { threadId, appletId, revisionId, state }, appletSaveOptions())
  }
}
