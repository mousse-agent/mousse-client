import { routedCall } from '../../connection/terminals'
import { mayWrite } from '../../net/accessByPerson'
import type { RpcOptions, SessionLink } from '../../net/session'
import type { GroupPermissionCalls, GroupRoles } from './groupPermissions'
import { checkedAnswer } from './permissionAnswers'
import { codeOf } from './problems'

/**
 * Adding a bot of one's own to a Group through the computer it lives on. Its key never leaves that computer, and the
 * person confirms there: the phone only asks, and is told where it stands. All of the contract with the computer is in
 * this file. None of it ever goes to the Group's own client.
 */
const LIST = 'groups.phone.personal.list'
const ADD = 'groups.phone.personal.add'
const STATUS = 'groups.phone.personal.status'
/**
 * The version of the three calls that this phone knows. A computer that lacks one of them offers none. 1 named the Group by
 * its `groupId`, which each device makes for itself, so no computer ever knew the phone's.
 */
const SINCE = 2
/** One question about where an add stands is not waited for longer than this. */
const STATUS_DEADLINE_MS = 15_000

/** The Group as this phone knows it. The computer is told `memberId` alone: it is this person's on all their devices, `groupId` only here. */
export type Place = { groupId: string; memberId: string }
export type AddInput = Omit<GroupPermissionCalls['groups.personal.add'][0], 'opId'>
/** `roles`: those the list was made with. `pending`: all adds of this phone with no end to them yet, one for each bot. */
export type OwnBots = GroupPermissionCalls['groups.personal.list'][1] & { roles: GroupRoles; pending: Pending[] }
export type Pending = { opId: string; mousseBotId: string }

const STATES = ['confirm_on_computer', 'adding', 'added', 'refused', 'unknown'] as const
const CODES = ['not_confirmed', 'stale_revision', 'id_conflict', 'expired', 'not_available', 'cannot_check'] as const
export type AddCode = (typeof CODES)[number]
/**
 * What both `add` and `status` answer. Only `added` says that the bot is there, and only `refused` that it is not, however
 * long `unknown` lasts: the phone never decides that by itself, nor from a call that failed.
 */
export type AddState = { state: (typeof STATES)[number]; code?: AddCode; /** Of one that was `added`: its ID in the Group. */ botId?: string }

export interface GroupBotsLink {
  /** Whether this computer has all three calls. False when it can't be known. */
  offered(): Promise<boolean>
  list(place: Place): Promise<OwnBots>
  /** Goes once for each `opId`, never again: where it stands is asked with `status`. */
  add(memberId: string, input: AddInput & { opId: string }): Promise<AddState>
  status(place: Place & { opId: string }): Promise<AddState>
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const oneOf = <T extends string>(values: readonly T[], value: unknown): value is T => (values as readonly unknown[]).includes(value)
/** An answer that is not one: nothing of it counts, nor what it is about. */
const unfit = { code: 'cannot_check' }

function ownBots({ groupId, memberId }: Place, raw: Record<string, unknown>): OwnBots {
  // About the Group it was asked for. From here on that has the ID this phone knows it by.
  if (raw.memberId !== memberId || !record(raw.template) || !record(raw.roles)) throw unfit
  const { bots, template, snapshotId, rolesVersion } = checkedAnswer('groups.personal.list', { groupId }, { ...raw, template: { ...raw.template, groupId } })
  const roles = checkedAnswer('groups.roles.list', { groupId }, { ...raw.roles, groupId })
  if (roles.version !== rolesVersion) throw unfit
  // Always all of them, also when there are none. Without that, or with only a part, it is no answer: one that isn't named
  // could still be there.
  if (!Array.isArray(raw.pending) || raw.partial || raw.next !== undefined) throw unfit
  const pending = raw.pending.map((one: unknown): Pending => {
    if (!record(one) || !id(one.opId) || !id(one.mousseBotId)) throw unfit
    return { opId: one.opId, mousseBotId: one.mousseBotId }
  })
  if (new Set(pending.map(one => one.mousseBotId)).size !== pending.length) throw unfit
  return { bots, template, snapshotId, rolesVersion, roles, pending }
}

function addState({ state, code, botId }: Record<string, unknown>): AddState {
  // An end without its proof is none: the bot that is there now, or why there is none.
  if (!oneOf(STATES, state) || (state === 'added' ? !id(botId) : botId !== undefined) || (state === 'refused' ? !oneOf(CODES, code) : code !== undefined)) throw unfit
  return { state, ...(oneOf(CODES, code) ? { code } : {}), ...(id(botId) ? { botId } : {}) }
}

/** What a failed call was, in the codes that Groups are read with. A code the phone has no word for says nothing. */
const AS: Readonly<Record<string, string>> = {
  peer_offline: 'offline', route_unreachable: 'offline', deadline_exceeded: 'timeout', outcome_uncertain: 'unknown', internal: 'unknown', rate_limited: 'unavailable',
  unknown_method: 'not_available', upgrade_required: 'not_available', unsupported_version: 'not_available', profile_unsupported: 'not_available', forbidden: 'not_available',
}
/**
 * Said of an add's status alone: this phone asked for it, under a Full access or a pairing that is over. No end to it, and
 * nothing of how it ended. Any other failure, `not_available` too, says nothing of the kind.
 */
export const EARLIER_ACCESS = 'earlier_access'
/** The computer is not in the Group that was asked about, as far as it can read its own. */
export const NOT_IN_GROUP = 'not_in_group'
/**
 * The codes the computer's own refusals of these calls come with, as the error's own code
 * (`TOLD` in the computer's src/mms/bridge/routed/phoneGroups.ts). Every other refusal there is `not_available`.
 */
const TOLD = ['invalid_params', NOT_IN_GROUP, EARLIER_ACCESS, 'id_conflict', 'limit', 'stale_revision']
function failure(error: unknown): { code: string } {
  const code = codeOf(error)
  if (TOLD.includes(code)) return { code }
  const reason = (error as { reason?: unknown } | null)?.reason
  // A refusal of the call's own comes inside a `conflict`.
  if (code === 'conflict' && (reason === EARLIER_ACCESS || oneOf(CODES, reason))) return { code: reason }
  return { code: AS[code] ?? code }
}

export class SessionGroupBots implements GroupBotsLink {
  constructor(private readonly link: Pick<SessionLink, 'state' | 'access' | 'rpc' | 'routedVersion'>) {}

  /** As the computer last said, also while a call waits: this phone may change things there. */
  private get own(): boolean { return mayWrite(this.link.access) }

  /** A connection that ended says nothing more: the next one may be under another grant of access. */
  private get open(): boolean { return this.link.state === 'open' }

  async offered(): Promise<boolean> {
    // Not a routed link: what its computer has cannot be read, so it is asked nothing.
    if (!this.link.routedVersion || !this.own) return false
    try {
      const versions = await Promise.all([LIST, ADD, STATUS].map(method => this.link.routedVersion!(method)))
      return this.own && versions.every(version => version >= SINCE)
    } catch { return false }
  }

  list(place: Place): Promise<OwnBots> {
    return this.call(LIST, { memberId: place.memberId }, raw => ownBots(place, raw))
  }

  add(memberId: string, { groupId: _ours, ...chosen }: AddInput & { opId: string }): Promise<AddState> {
    // The computer knows it by the `opId` in it alone, and keeps that itself: no answer kept by the connection counts for it.
    return this.call(ADD, { memberId, ...chosen }, addState, { replay: false })
  }

  status({ memberId, opId }: Place & { opId: string }): Promise<AddState> {
    return this.call(STATUS, { memberId, opId }, addState, { deadlineMs: STATUS_DEADLINE_MS })
  }

  private async call<T>(method: string, params: Record<string, unknown>, read: (raw: Record<string, unknown>) => T, options?: RpcOptions): Promise<T> {
    const offered = await this.offered()
    // `unsent`: it never left this phone. Nothing else that fails says so.
    if (!this.open) throw { code: 'offline', unsent: true }
    if (!offered || !this.own) throw { code: 'not_available', unsent: true }
    let raw: Record<string, unknown>
    try { raw = await routedCall(this.link, method, params, options) } catch (error) { throw failure(error) }
    // No longer Full access since it was asked: what it says now is under another one.
    if (!this.own || !this.open) throw { code: 'closed' }
    return read(raw)
  }
}
