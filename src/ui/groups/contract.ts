import type { ChannelMessage, ChannelMessageCalls, Reaction, Watched } from './channelMessages'
import type { CreationSession } from './creation'
import type { MousseIdPicture } from './mousseIdPicture'
import type { GroupMessageMark, GroupPermissionCalls, GroupPermissionEvent } from './groupPermissions'
export * from './channelMessages'
export * from './groupPermissions'

/** `unread`: of its main list. `unreadReplies`: under messages this person follows. */
export type ChannelSummary = { channelId: string; name: string; isGeneral: boolean; unread: number; unreadReplies?: number; maxRead?: string }
export type GroupSummary = {
  groupId: string
  name: string
  revision: string
  myMemberId: string
  role: 'owner' | 'admin' | 'member'
  membersCanAddChannels: boolean
  membersCanInvite: boolean
  channels: ChannelSummary[]
  discovered?: boolean
  /** Why this Group cannot be read right now (a code). Nothing else about it is known then but its last name. */
  unreachable?: string
  spaceId?: string
  owned?: boolean
  epoch?: number
}
export type GroupInfo = GroupSummary & {
  retentionDays: number
  /**
   * `picture`: the SHA-256 of the picture they have there (`groups.picture.read`). `follows`: in one's own row, the mark
   * of the Mousse ID it follows. Without, it was chosen for this Group.
   */
  members: { memberId: string; name: string; role: GroupSummary['role']; picture?: string; follows?: string }[]
  bots: { botId: string; name: string; ownerMemberId: string; online: boolean; inactive?: boolean; active?: boolean; look?: string }[]
}
export type DeviceEntry = { deviceId: string; current: boolean; revoked: boolean; addedAt?: number }
export type ChannelInfo = ChannelSummary & {
  groupId: string
  revision: string
  memberIds: string[]
  botIds: string[]
  canManage: boolean
  adminsOnly: boolean
  muted: boolean
}

type Group = { groupId: string }
type Channel = Group & { channelId: string }
type Edit = Group & { opId: string; expectedRevision: string }
type Access = Edit & { name: string; memberIds: string[]; botIds: string[] }
type Revision = { revision: string }
type Saved = Revision & { channelId: string }
type Methods = GroupPermissionCalls & ChannelMessageCalls & {
  'groups.list': [{ cursor?: string }, { groups: GroupSummary[]; next?: string }]
  'groups.info': [Group & { includeLook?: true }, GroupInfo]
  'groups.channels.info': [Channel, ChannelInfo]
  'groups.channels.create': [Access, Saved]
  'groups.channels.update': [Access & Channel, Saved]
  'groups.rename': [Edit & { name: string }, Revision]
  'groups.policy.set': [Edit & { retentionDays: number }, Revision]
  'groups.permissions': [Edit & { membersCanAddChannels: boolean; membersCanInvite: boolean }, Revision]
  'groups.channels.posting': [Edit & Channel & { adminsOnly: boolean }, Revision]
  'groups.channels.mute': [Channel & { opId: string; muted: boolean }, { muted: boolean }]
  'groups.moderate': [Edit & (
    | { action: 'member.role'; memberId: string; role: 'admin' | 'member' }
    | { action: 'member.remove'; memberId: string }
  ), Revision]
  'groups.bots': [Edit & { action: 'bot.remove'; botId: string }, Revision]
  'groups.devices': [
    | { action: 'list'; groupId: string; cursor?: string; revoked?: boolean }
    | (Edit & { action: 'revoke'; deviceId: string })
    // Of this phone, by the link of a device that is in the Group. The same call again, under the same ID, goes on with it.
    | { action: 'add'; operationId: string; locator: string },
    {
      groupId: string
      /** Of `add`: `pending` has the code to compare, `added` the Group's ID. */
      operationId?: string
      state?: 'pending' | 'added'
      comparison?: string
      group?: string
      memberId?: string
      devices?: DeviceEntry[]
      requests?: unknown[]
      next?: string
      revision?: string
      deviceId?: string
    },
  ]
  // `kind` is `device` for a link that adds one more device of somebody who is in the Group. Offline. `trust` is whether
  // this phone knows the link's server: `new` needs a review and a yes first, `changed` ends it. Without it, as `known`.
  'groups.join.preview': [{ locator: string }, { kind: string; host: string; fingerprint: string; expires: number; trust?: 'known' | 'new' | 'changed' }]
  // Contacts the link's server and proves its key against the link. Saves nothing and sends nothing of the person.
  'groups.server.review': [{ locator: string }, { candidateId: string; host: string; fingerprint: string; network: 'public' | 'private'; expires: number }]
  // After the phone's own confirmation. The same call again gives the same answer.
  'groups.server.trust': [{ operationId: string; candidateId: string; fingerprint: string }, { state: 'trusted' }]
  'groups.join': [{ operationId: string; locator: string; displayName: string }, JoinState]
  'groups.join.status': [{ operationId: string }, JoinState]
  'groups.pending.list': [Group, { groupId: string; requests: JoinRequest[] }]
  'groups.pending.decide': [Edit & { requestId: string; approve: boolean }, Revision]
  'groups.leave': [Edit, Revision]
  'groups.delete': [Edit, Revision]
  'groups.commands.status': [Group & { opId: string }, { opId: string; state: string; result?: unknown }]
  'groups.send': [Send, Channel & { clientMessageId: string; messageId: string; sequence: string; created?: number; committed?: number }]
  // A file for a message, begun or gone on with: the same file from this phone goes on where it stopped.
  'groups.files.begin': [Channel & FileInfo & { sha256: string }, Uploaded]
  // The next bytes of it, at most `FILE_PIECE`, in base64.
  'groups.files.part': [{ uploadId: string; offset: string; data: string }, Uploaded]
  // The bytes of a message's file from `offset` on, as many as the server gives at once.
  'groups.files.read': [Channel & { messageId: string; index: number; offset: string }, { offset: string; size: string; sha256: string; data: string; more: boolean }]
  // Somebody's picture, a WebP in base64. `gone`: they have another one by now, or left.
  'groups.picture.read': [Group & { memberId: string; picture: string }, { data: string }]
  // This person's own, a still square WebP, or none.
  'groups.picture.set': [Edit & { picture: { data: string; follows?: string } | null }, Revision & { picture: string | null }]
}

export type JoinState = { operationId: string } & (
  | { state: 'pending'; comparison: string; expires: number }
  | { state: 'joined'; groupId: string; memberId: string; channelId?: string }
  | { state: 'retry' | 'cancelled' }
  | { state: 'failed'; errorCode: string }
)
export type JoinRequest = { requestId: string; displayName: string; comparison: string; expires?: number }

/** Whom the words of a message name, by ID: its bots (`mentions`), members, and all who read the channel, or those of them who are online. */
export type MessageNames = { mentions?: string[]; people?: string[]; everyone?: 'channel' | 'here' }
/**
 * A message as a row shows it: of a channel (`ChannelMessage`), or of a private conversation, whose messages never change.
 * `botId`: the bot that wrote it, and `memberId` its owner.
 * `fallback`: it was written without words, and `text` only tells an app that shows no files that it has some.
 * `created`: when it was written, by its writer's clock. `committed`: when the server took it (both Unix ms).
 * `parentId`: the message it replies to. `alsoInChannel`: such a reply stands in the channel's main list too. `edited`: when its words were last changed. `removed`: nothing is left of it but its place and its replies.
 * `waits`: only on this phone, what this person did with it is not at the server yet (`withChanges`).
 */
export type Message = MessageNames & {
  messageId: string; sequence: string; memberId: string; text: string; created?: number; committed?: number; botId?: string
  mark?: GroupMessageMark; files?: MessageFile[]; fallback?: boolean
  edited?: number; removed?: { by: string; at: number }; reactions?: Reaction[]; parentId?: string; alsoInChannel?: true; waits?: true
}
// `files`: complete uploads, in order. `text` may be empty only with them.
/**
 * `createdAt`: when it was written (Unix ms). With it a repeated send is known as the same one, also once the client's own record of it is lost.
 */
export type Send = Channel & MessageNames & { clientMessageId: string; createdAt?: number; text: string; mentions: string[]; files?: string[]; parentId?: string; alsoInChannel?: true }

/** `size`: bytes, as a decimal string. */
export type FileInfo = { name: string; type: string; size: string }
export type MessageFile = FileInfo & { index: number; sha256: string }
type Uploaded = { uploadId: string; offset: string; complete: boolean }
/** The most bytes of a file that go in one request. */
export const FILE_PIECE = 128 * 1024
/** Named by a build whose client has files, and by a Group (`groups.features`) whose server has them too. */
export const FILE_METHODS = ['groups.files.begin', 'groups.files.part', 'groups.files.read'] as const
/** Named by a build whose client has pictures of people. */
export const PICTURE_METHODS = ['groups.picture.read', 'groups.picture.set'] as const

/** A message with every field the chat reads without a guard (`botId` and `mentions` are read with one). */
export function isMessage(value: unknown): value is Message {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const message = value as Record<string, unknown>
  return typeof message.messageId === 'string' && typeof message.sequence === 'string'
    && typeof message.memberId === 'string' && typeof message.text === 'string'
}

/** `unbounded`: counts such as mentions (`unbounded-v1`). `longBody`: messages over 16 KiB (`long-body-v1`). */
export type Limits = { unbounded: boolean; longBody: boolean }
/**
 * What every enrolled device of the owner takes past the old caps (mousse-spaces#155): approval cards over 4,000 characters
 * or 10 files (`approvals`), and a personal bot's about over 2,000 characters and more than 256 skills (`botText`).
 */
export type Uncapped = { approvals: boolean; botText: boolean }
const maxMessageBytes = 16 * 1024
// Mirrors the desktop and Spaces check: some non-space text, no lone surrogates, and at most 16 KiB unless the Group
// takes longer messages (`Limits.longBody`).
export function messageText(value: string, longBody = false) {
  return /\P{White_Space}/u.test(value) && !/\p{Cs}/u.test(value)
    && (longBody || new TextEncoder().encode(value).length <= maxMessageBytes)
}

export type Method = keyof Methods
export type Input<M extends Method> = Methods[M][0]
export type Reply<M extends Method> = Methods[M][1]
export type Request = <M extends Method>(method: M, input: Input<M>) => Promise<Reply<M>>
export type Availability = { sessionId: string; writable: boolean }
// `chat`: the profile can open channels and send (`chatV1` from native).
export type Session = Availability & {
  profileId: string
  request: Request
  /** The picture of the Mousse ID that is signed in. Without one, a person has only pictures they chose for a Group. */
  mousseId?: MousseIdPicture
  creation?: CreationSession
  chat?: boolean
  manage?: boolean
  /** This build of the client can ask a bot's owner for a yes. Whether any Group does is another question. */
  asksOwner?: boolean
  /** This build of the client says who can read a channel. That is no question for the Group: it does so in each. */
  namesReaders?: boolean
  /**
   * This build of the client can list private conversations, and the live watch of this Group is up. Whether the Group
   * offers them is another question, for `groups.features`.
   */
  listsPrivate?(groupId: string): boolean
  /**
   * What this Group takes past the old wire caps (mousse-spaces#152): each only with both words, that this build's client
   * lifts its own (`groups.limits`) and that the Group's live watch, up now, said its server does
   * (`limits`). Without either, the old caps hold. A hint for what to offer: the client decides at each send.
   */
  limits?(groupId: string): Limits
  /**
   * What the owner's devices all take past the old caps, as the Group's live watch, up now, said (`uncapped`). Without it,
   * the old caps hold. A hint for what to offer: the client decides at each save.
   */
  uncapped?(groupId: string): Uncapped
  /**
   * This phone reads and writes names past the old limits (`groups.names`): no length is checked here. A Group's server
   * without long names still refuses a longer one, with `invalid_name`.
   */
  longNames?: boolean
  /**
   * `places`: the channels whose messages are kept, each with the place it goes on from, or `''` for one that starts now.
   * `by`: who wants it, an open screen unless said otherwise. It is on for as long as one of them does.
   */
  watch?(groupId: string, channelIds: string[], places?: Record<string, string>, by?: WatchedBy): Promise<unknown>
  unwatch?(groupId: string, by?: WatchedBy): Promise<void>
}
/**
 * Who wants a Group's live watch: a screen of the Group, the list of Groups, or a message that waits to go. That one asks
 * only where nobody else has a watch, and a screen's takes its place.
 */
export type WatchedBy = 'screen' | 'list' | 'waiting'
export type Changed = Group & {
  state?: string
  revision?: string
  unread?: number
  channelId?: string
  /** `watched` is this app's own word: the live watch of the Group came up, and more may be offered there now. */
  reason?: string
  /** Permission events invalidate a view. They never carry the content of the change. */
  what?: GroupPermissionEvent['what']
  conversationId?: string
  /** The live watch that tells of it. */
  watchId?: string
  /** With `ended`: why the live watch stopped (a code). */
  error?: string
  /** With `coverage` and `resumed`: from where the channels whose messages are kept go on. */
  channels?: Watched[]
  /** With `coverage`, `resumed` and `capabilities`: what the Group's server takes past the old wire caps, as its watch said. */
  limits?: Partial<Limits>
  /** With `coverage`, `resumed` and `uncapped`: what the owner's devices all take past the old caps, as the watch said. */
  uncapped?: Partial<Uncapped>
  /** With `revision`: the channels this device no longer has. */
  channelsRemoved?: string[]
  /** With `messages`, `read` and `reset`, which are a `MessagesEvent`. */
  place?: string
  messages?: ChannelMessage[]
  maxRead?: string
}
/**
 * Whether this word of a Group may have taken something away from this person, without saying what: its rights changed, it
 * was handed over, or its live watch stopped or began anew. All that was known of what they may do or read there goes at
 * once, before anything is asked again. What happens to messages takes nothing away. A change of a kind this app does not
 * know may.
 */
const TAKES_NOTHING: readonly unknown[] = ['audience', 'requests', 'roles', 'approvals']
export const mayTakeAccess = ({ reason, what, channelId, conversationId }: Changed) =>
  ['ended', 'resumed'].includes(reason ?? '') || (reason === 'permissions' && !TAKES_NOTHING.includes(what) && !(what === 'private' && (channelId || conversationId)))

export type GroupsSource = {
  session(): Promise<Session | undefined>
  listen(change: (event: Changed) => void, reset: () => void, availability: (event: Availability) => void): Promise<() => void>
}

export function visibleChannels({ channels }: Pick<GroupSummary, 'channels'>) {
  return [...channels].sort((a, b) => Number(b.isGeneral) - Number(a.isGeneral) || a.name.localeCompare(b.name))
}

/** The old limits of a name, in characters: they hold until this phone has long names (`Session.longNames`). */
export const NAME_LIMIT = 120
export const ROLE_NAME_LIMIT = 64

export function validName(input: string, long = false, limit = NAME_LIMIT) {
  const name = input.trim().normalize('NFC')
  return name && (long || [...name].length <= limit) && !/[\p{Cc}\p{Cs}]/u.test(name) ? name : null
}

/** What a name may be, in the app's own words. */
export const nameRule = (long = false, limit = NAME_LIMIT) =>
  long ? 'Use a name without control characters.' : `Use 1 to ${limit} characters without control characters.`

/** `invalid_name` for a name this phone took: the Group's server has no long names yet. What was typed stays. */
export const NAME_REFUSED = 'This Group’s server can’t take a name this long yet. Try a shorter one.'

const fold = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase())

export function channelName(input: string, channels: ChannelSummary[], editing?: string, long = false) {
  const name = validName(input, long)
  if (!name || fold(name) === 'general') return null
  return channels.some(c => c.channelId !== editing && fold(c.name) === fold(name)) ? null : name
}

export function canCreate(group: GroupSummary) {
  return group.role !== 'member' || group.membersCanAddChannels
}

export function operationId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}
