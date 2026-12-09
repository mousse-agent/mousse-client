// A project's quick actions, as the desktop's thread side card lists them in its Actions section: the actions the
// project shares with every device, read with the routed row `projects.quickActions` (mousse/src/shared/bridge/
// routed.ts), which a phone may call (access class `view`). The desktop's own actions for every project are kept in that
// window alone, so a phone does not see them. Each action is one of three kinds, run as the desktop runs it
// (ActionsPanel.tsx): a message sent to the thread, a new thread in the project with a first message, or a command
// typed into a new terminal of the thread.
import { NetError } from '../net/errors'
import type { SessionLink } from '../net/session'
import { panelRefusal, type PanelOffer } from './threadPanels'
import { routedRead } from './workspaceFiles'

type Link = Pick<SessionLink, 'rpc'>

export type QuickActionKind = 'send-current' | 'send-new-chat' | 'bash'

export interface QuickAction {
  id: string
  label: string
  kind: QuickActionKind
  /** The message to send, or the command to type. */
  payload: string
}

export interface QuickActionsApi {
  /**
   * Whether this computer lets this phone read its projects' actions: `true`, the short reason it refuses, or
   * undefined when it has no such read. With a project, one read tells whether this phone may make it.
   */
  offer(projectId?: string): Promise<PanelOffer>
  /** The project's actions, in the computer's order. */
  list(projectId: string): Promise<QuickAction[]>
}

/** The routed row behind the Actions panel. */
export const QUICK_ACTIONS_ROW = 'projects.quickActions'

/** What each kind does, in the desktop's words (`quickActionKindLabel`). */
export function quickActionKindLabel(kind: QuickActionKind): string {
  if (kind === 'send-new-chat') return 'New thread + send'
  if (kind === 'bash') return 'Run command'
  return 'Send here'
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isKind = (value: unknown): value is QuickActionKind => value === 'send-current' || value === 'send-new-chat' || value === 'bash'

/** An action as the computer lists it, held to the desktop's rules (`readProjectQuickAction`); undefined when it breaks one. */
export function readQuickAction(raw: unknown): QuickAction | undefined {
  if (!isObject(raw)) return undefined
  const { id, label, kind, payload } = raw
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,110}$/.test(id) || !isKind(kind)) return undefined
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 60) return undefined
  if (typeof payload !== 'string' || !payload.trim() || payload.length > 4000) return undefined
  return { id, label: label.trim(), kind, payload }
}

export class SessionQuickActions implements QuickActionsApi {
  private routes?: Promise<Record<string, unknown> | undefined>
  private readonly offers = new Map<string, Promise<PanelOffer>>()

  constructor(private readonly link: Link) {}

  /** The routed rows this computer accepts (`net.info`'s `routed`); undefined from a Mousse that does not say. */
  private routed(): Promise<Record<string, unknown> | undefined> {
    this.routes ??= this.link.rpc('net.info', {}).then(
      (info) => (isObject(info) && isObject(info.routed) ? info.routed : undefined),
      (error: unknown) => {
        this.routes = undefined
        throw error
      },
    )
    return this.routes
  }

  offer(projectId?: string): Promise<PanelOffer> {
    const key = projectId ?? ''
    let offered = this.offers.get(key)
    if (!offered) {
      offered = this.ask(projectId)
      // A failure that is not a refusal (the computer didn't answer) is asked again next time.
      offered.catch(() => this.offers.delete(key))
      this.offers.set(key, offered)
    }
    return offered
  }

  private async ask(projectId: string | undefined): Promise<PanelOffer> {
    const routed = await this.routed()
    if (!routed || !(QUICK_ACTIONS_ROW in routed)) return undefined
    // A thread with no project has no actions to read: its panel says so.
    if (!projectId) return true
    // `net.info` lists the row whether or not this phone may call it: one read tells.
    try {
      await this.list(projectId)
      return true
    } catch (error) {
      const refused = panelRefusal(error)
      if (refused) return refused
      if (error instanceof NetError && error.code === 'forbidden') return 'This computer does not share its actions with this phone'
      throw error
    }
  }

  async list(projectId: string): Promise<QuickAction[]> {
    const result = await routedRead(this.link, QUICK_ACTIONS_ROW, { projectId })
    if (!Array.isArray(result.actions)) throw new NetError('bad_request', 'The computer sent an unexpected answer to projects.quickActions.')
    return result.actions.flatMap((raw) => {
      const action = readQuickAction(raw)
      return action ? [action] : []
    })
  }
}
