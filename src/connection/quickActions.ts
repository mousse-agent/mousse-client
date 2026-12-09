// The quick actions a thread's side card shows on the desktop, in its Actions section. A computer that has
// `quickActions.list` answers them all for a thread: its window's own actions for every project (the built-in "Commit
// and push" among them), which the window hands its computer, then the project's. It is a phone method (`net.info`'s
// `remote`), which a phone may call with only the read grant, as `threads.get`; on an engine link it goes as the routed
// row of the same name. An older computer has only the routed row `projects.quickActions`, a project's own actions,
// which needs the grant the computer gives its other computers: the phone falls back to it, and says why when refused.
// Each action is one of three kinds, run as the desktop runs it (ActionsPanel.tsx): a message sent to the thread, a new
// thread in the project with a first message, or a command typed into a new terminal of the thread.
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
  /** The project the action belongs to; none for one of the window's actions for every project. */
  projectId?: string
  /** One Mousse comes with, such as "Commit and push". */
  isBuiltIn?: boolean
}

/** A thread's actions, and why the computer's actions for every project are missing from them, if they are. */
export interface ThreadQuickActions {
  actions: QuickAction[]
  /**
   * `outdated`: the computer's Mousse predates the read that brings them, so only the project's actions are here;
   * `noWindow`: no window there has shared them yet.
   */
  missing?: 'outdated' | 'noWindow'
}

export interface QuickActionsApi {
  /**
   * Whether this computer lets this phone read a thread's actions: `true`, the short reason it refuses, or undefined
   * when it has no such read. One read tells whether this phone may make it.
   */
  offer(thread: { threadId: string; projectId?: string }): Promise<PanelOffer>
  /** The thread's actions, in the order its side card on the computer lists them. */
  list(thread: { threadId: string; projectId?: string }): Promise<ThreadQuickActions>
}

/** The routed row with every action a thread's side card shows. */
export const THREAD_ACTIONS_ROW = 'quickActions.list'
/** The routed row with a project's own actions, all an older computer has. */
export const PROJECT_ACTIONS_ROW = 'projects.quickActions'

/** What each kind does, in the desktop's words (`quickActionKindLabel`). */
export function quickActionKindLabel(kind: QuickActionKind): string {
  if (kind === 'send-new-chat') return 'New thread + send'
  if (kind === 'bash') return 'Run command'
  return 'Send here'
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isKind = (value: unknown): value is QuickActionKind => value === 'send-current' || value === 'send-new-chat' || value === 'bash'

/** An action as the computer lists it, held to the desktop's rules (`readWindowQuickAction`); undefined when it breaks one. */
export function readQuickAction(raw: unknown): QuickAction | undefined {
  if (!isObject(raw)) return undefined
  const { id, label, kind, payload, projectId, isBuiltIn } = raw
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,110}$/.test(id) || !isKind(kind)) return undefined
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 60) return undefined
  if (typeof payload !== 'string' || !payload.trim() || payload.length > 4000) return undefined
  if (projectId !== undefined && (typeof projectId !== 'string' || !projectId)) return undefined
  return { id, label: label.trim(), kind, payload, ...(projectId ? { projectId } : {}), ...(isBuiltIn === true ? { isBuiltIn: true } : {}) }
}

const actionsOf = (result: Record<string, unknown>, row: string): QuickAction[] => {
  if (!Array.isArray(result.actions)) throw new NetError('bad_request', `The computer sent an unexpected answer to ${row}.`)
  return result.actions.flatMap((raw) => {
    const action = readQuickAction(raw)
    return action ? [action] : []
  })
}

/** What `net.info` says this computer answers: its routed rows, and its phone methods. */
interface Answers {
  routed: Record<string, unknown>
  phone: ReadonlySet<string>
}

/** A phone method's reply as the computer meant it, its pages put together (`wholeReply`). */
type PhoneRead = (method: string, params: Record<string, unknown>) => Promise<unknown>

export class SessionQuickActions implements QuickActionsApi {
  private info?: Promise<Answers>
  private readonly offers = new Map<string, Promise<PanelOffer>>()
  private readonly phoneRead: PhoneRead

  constructor(private readonly link: Link, phoneRead?: PhoneRead) {
    this.phoneRead = phoneRead ?? ((method, params) => link.rpc(method, params))
  }

  /** The routed rows and phone methods this computer answers (`net.info`); none from a Mousse that does not say. */
  private answers(): Promise<Answers> {
    this.info ??= this.link.rpc('net.info', {}).then(
      (info) => ({
        routed: isObject(info) && isObject(info.routed) ? info.routed : {},
        phone: new Set(isObject(info) && Array.isArray(info.remote) ? info.remote.filter((entry): entry is string => typeof entry === 'string') : []),
      }),
      (error: unknown) => {
        this.info = undefined
        throw error
      },
    )
    return this.info
  }

  offer(thread: { threadId: string; projectId?: string }): Promise<PanelOffer> {
    const key = JSON.stringify([thread.threadId, thread.projectId ?? null])
    let offered = this.offers.get(key)
    if (!offered) {
      offered = this.ask(thread)
      // A failure that is not a refusal (the computer didn't answer) is asked again next time.
      offered.catch(() => this.offers.delete(key))
      this.offers.set(key, offered)
    }
    return offered
  }

  private async ask(thread: { threadId: string; projectId?: string }): Promise<PanelOffer> {
    const { routed, phone } = await this.answers()
    const whole = phone.has(THREAD_ACTIONS_ROW) || THREAD_ACTIONS_ROW in routed
    if (!whole && !(PROJECT_ACTIONS_ROW in routed)) return undefined
    // An older computer has no actions for a thread with no project: its panel says so.
    if (!whole && !thread.projectId) return true
    // `net.info` lists the methods whether or not this phone may call them: one read tells, and a refusal says why.
    try {
      await this.list(thread)
      return true
    } catch (error) {
      const refused = panelRefusal(error)
      if (refused) return refused
      if (error instanceof NetError && error.code === 'forbidden') return 'This computer does not share its actions with this phone'
      throw error
    }
  }

  async list(thread: { threadId: string; projectId?: string }): Promise<ThreadQuickActions> {
    const { routed, phone } = await this.answers()
    if (phone.has(THREAD_ACTIONS_ROW) || THREAD_ACTIONS_ROW in routed) {
      // The phone method first: it needs only the read grant. A computer that has the routed row alone is read there.
      const answer = phone.has(THREAD_ACTIONS_ROW)
        ? await this.phoneRead(THREAD_ACTIONS_ROW, { threadId: thread.threadId })
        : await routedRead(this.link, THREAD_ACTIONS_ROW, { threadId: thread.threadId })
      const result = isObject(answer) ? answer : {}
      return { actions: actionsOf(result, THREAD_ACTIONS_ROW), ...(result.windowCopy === false ? { missing: 'noWindow' as const } : {}) }
    }
    if (!thread.projectId) return { actions: [], missing: 'outdated' }
    const result = await routedRead(this.link, PROJECT_ACTIONS_ROW, { projectId: thread.projectId })
    // A project's own actions all belong to it.
    return { actions: actionsOf(result, PROJECT_ACTIONS_ROW).map((action) => ({ ...action, projectId: thread.projectId })), missing: 'outdated' }
  }
}
