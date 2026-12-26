// What a computer's owner gave whoever holds this phone (the desktop's shared/accessByPerson.ts, as far as the phone
// reads it), and what of the phone's own calls each level lets through. The computer checks every call itself; the phone
// asks for nothing it knows is refused.
import { NetError } from './errors'
import type { Project, Thread } from './liveListsRows'

/** `read`: in the projects the owner ticked. `off`: nothing. */
export type AccessLevel = 'off' | 'read' | 'full'

/** As the computer says it in its hello, and in `access.changed` each time it changes. */
export interface Access {
  level: AccessLevel
  /** The phone is the owner's own. */
  isMe: boolean
  /**
   * The phone's own count of the changes it saw to whose it is or its level on that computer (never sent by the computer):
   * a change and back between two looks still moves it.
   */
  generation?: number
  /** The computer gave the level without saying whose the phone is: `isMe` is false then, and says nothing of a change. */
  isMeUnknown?: true
}

export function accessOf(value: unknown): Access | undefined {
  const { level, isMe, isMeUnknown } = (value ?? {}) as Partial<Access>
  if (level !== 'off' && level !== 'read' && level !== 'full') return undefined
  // Also as saved on the phone, where an unknown one was kept with `isMeUnknown`.
  return typeof isMe === 'boolean' && isMeUnknown !== true ? { level, isMe } : { level, isMe: false, isMeUnknown: true }
}

/** Everything, as its owner. Not known allows nothing that writes. */
export const mayWrite = (access: Access | undefined): boolean => access?.level === 'full'
/** Known to be less than everything: nothing is offered there that would be refused. */
export const isLimited = (access: Access | undefined): boolean => access !== undefined && !mayWrite(access)

export type ReaderProject = Pick<Project, 'id' | 'name' | 'order'>
export type ReaderThread = Pick<Thread, 'id' | 'name' | 'createdAt' | 'updatedAt'> & { projectId?: string; working: boolean }
/** `size` is 0 where it isn't known. An applet is one too, of the type `READER_APPLET_MIME`. */
export type ReaderAttachment = { id: string; name: string; mime: string; size: number }
export const READER_APPLET_MIME = 'application/x-mousse-applet'
export type ReaderMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: string
  attachments?: readonly ReaderAttachment[]
}
/** The lists view's whole state for a reader. Its changes are `lists.thread` and `lists.projects`, with these rows. */
export interface ReaderLists {
  kind: 'reader'
  projects: readonly ReaderProject[]
  threads: readonly ReaderThread[]
}
/** A thread view's whole state for a reader. Its changes are `thread.message`, `thread.message-updated` and `thread.metadata`. */
export interface ReaderThreadState {
  kind: 'reader'
  thread: ReaderThread
  messages: readonly ReaderMessage[]
  earlier?: { before: string }
}

/** What says nothing of what is on the computer. */
const ALWAYS: ReadonlySet<string> = new Set(['net.info'])
/** The calls and views that only read threads: all a reader's phone may send. */
const READS: ReadonlySet<string> = new Set([
  'view:lists',
  'view:thread',
  'thread.messages',
  'thread.handedFile',
])

/** Why a level refuses something: whose choice it was, and what to do next. */
export function refusalText(access: Access | undefined): string {
  if (!access) return 'Update Mousse on this computer to use it from this phone.'
  return access.level === 'read'
    ? 'The owner lets you read on this computer. Ask them for Full.'
    : 'The owner doesn’t let you in on this computer. Ask them for access.'
}

/** The refusal of a call or view the phone doesn't send; undefined for one it may. Not known may write nothing. */
export function refusalOf(access: Access | undefined, name: string): NetError | undefined {
  if (mayWrite(access) || ALWAYS.has(name) || (access?.level !== 'off' && READS.has(name))) return undefined
  return new NetError('forbidden', refusalText(access), { reason: access?.level === 'read' ? 'read_only' : access?.level ?? 'unknown' })
}
