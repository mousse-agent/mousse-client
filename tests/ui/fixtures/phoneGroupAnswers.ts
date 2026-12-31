/**
 * Answers of the computer's `groups.phone.personal.*` calls, in the form its own code makes them. DERIVED FROM THE CODE, NOT
 * RECORDED: read off the desktop app, branch `groups-combined-249a95`, in
 * - src/mms/bridge/routed/phoneGroups.ts (`run`, `TOLD`): `{ ok: false, error: { code, message } }`, `earlier_access` on
 *   `status` alone, any other refusal `not_available`;
 * - src/mms/groups/runtime/phoneAuthority.ts (`phoneOutcome`): `added` with a 32 hex `botId`, `refused` with `expired`,
 *   `not_confirmed` or `stale_revision`, otherwise `unknown`, never a code with any other state;
 * - src/mms/groups/runtime/phoneReviews.ts (`offer`): `confirm_on_computer` without `expires`.
 * Made-up IDs only.
 */
import { accessOf } from '../../../src/net/accessByPerson'

/** What a computer says of a phone with Full access: the level, and nothing of whose the phone is. */
export const SAID_FULL = accessOf({ level: 'full' })!
/** The version of the three calls in its `net.info`. */
export const CALLS = 2
/**
 * A list as it goes to the phone. Each device has a `groupId` of its own for the same Group, so the computer's stays there
 * (src/mms/groups/runtime/phoneList.ts): it says which Group this is about by the member that asked.
 */
export function asSent(memberId: string, list: unknown): unknown {
  const without = (value: unknown) => {
    if (!value || typeof value !== 'object') return value
    const { groupId: _own, ...rest } = value as Record<string, unknown>
    return rest
  }
  if (!list || typeof list !== 'object') return list
  const { template, roles, ...rest } = list as Record<string, unknown>
  return { memberId, ...rest, template: without(template), roles: without(roles) }
}
/** The computer turns away a call with a field that it doesn't know (`exact` in src/mms/groups/validation.ts), such as the phone's own `groupId`. */
export const known = (params: unknown): boolean => !('groupId' in (params as object))

const told = (code: string, message: string) => ({ ok: false, error: { code, message } })
export const ok = (result: Record<string, unknown>) => ({ ok: true, result })

export const ADD_ERRORS = {
  limit: told('limit', 'Too many requests wait on this computer.'),
  stale_revision: told('stale_revision', 'The Group changed. Choose again.'),
  invalid_params: told('invalid_params', 'The request is not valid.'),
  id_conflict: told('id_conflict', 'Another request has this ID.'),
  // A refused choice (`requireChoice` in src/mms/groups/abilities/personal.ts), an `earlier_access` of an `add`, and every
  // refusal not in `TOLD` reach the phone as this.
  not_available: told('not_available', 'This request is unavailable.'),
} as const
export const STATUS_EARLIER = told('earlier_access', 'This request belongs to an earlier period of access.')

export const STATES = {
  confirm: ok({ state: 'confirm_on_computer' }),
  adding: ok({ state: 'adding' }),
  added: ok({ state: 'added', botId: '0123456789abcdef0123456789abcdef' }),
  expired: ok({ state: 'refused', code: 'expired' }),
  notConfirmed: ok({ state: 'refused', code: 'not_confirmed' }),
  stale: ok({ state: 'refused', code: 'stale_revision' }),
  unknown: ok({ state: 'unknown' }),
} as const

/**
 * A whole `groups.phone.personal.list` answer, field by field as the computer's `phoneList` makes it (src/mms/groups/
 * runtime/phoneList.ts `phoneList`, `phoneChoices`; src/mms/groups/abilities/personal.ts `GroupPersonalBots.choices`,
 * `catalogue`): bots and template with `about: ''`, every calendar `on: false` with its tool's `name` and 64 hex `digest` but
 * no `account`, `fields` on calendar abilities, roles as `roleId`, `name`, `memberIds` with `canEdit`, `privateAnswers: []`
 * since private answers are on, and `pending` from the journal. DERIVED FROM THE CODE, NOT RECORDED.
 *
 * `place`: the Group's own IDs (who asks, its owner, roles and their members), which the phone reads from the Group itself and
 * which must be the same here. Everything the computer alone makes has its real form.
 */
export const BOT = { pip: '5f1c0b7e9a2d4c6e8b0a1f3d5c7e9b2a', notes: '7a3e5c1b9d0f2e4a6c8b0d1f3a5e7c9b' }
export const CALENDAR = { work: 'cal_work', home: 'cal_home' }
export const TOOL = {
  work: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  home: '0f9e8d7c6b5a49382716f5e4d3c2b1a00f9e8d7c6b5a49382716f5e4d3c2b1a0',
}
export const SNAPSHOT = '3c9d2e7f1a0b4c8d6e5f7a9b1c3d2e4f6a8b0c1d3e5f7a9b2c4d6e8f0a1b3c5d'
type Place = { memberId: string; groupOwner: string; rolesVersion: number; roles: { roleId: string; name: string; memberIds: string[] }[] }
export function phoneListAnswer({ memberId, groupOwner, rolesVersion, roles }: Place, over: {
  snapshotId?: string; bots?: { mousseBotId: string; name: string; joined: boolean }[]; workTool?: string
} = {}) {
  const scope = () => [
    { id: CALENDAR.work, name: 'Work', on: false, tool: { name: 'Google Calendar', digest: over.workTool ?? TOOL.work } },
    { id: CALENDAR.home, name: 'Home', on: false, tool: { name: 'Google Calendar', digest: TOOL.home } },
  ]
  const bots = over.bots ?? [{ mousseBotId: BOT.pip, name: 'Pip', joined: false }, { mousseBotId: BOT.notes, name: 'Notes', joined: true }]
  return {
    memberId, snapshotId: over.snapshotId ?? SNAPSHOT, rolesVersion,
    bots: bots.map(bot => ({ ...bot, about: '' })),
    template: {
      personal: true, about: '', canEdit: true, agreements: [], groupOwner,
      abilities: [
        { abilityId: 'answer', name: 'Answer questions', about: 'Reply using the text and skills chosen here.', kind: 'answer', version: 1, to: [] },
        { abilityId: 'free_busy', name: 'See when I’m free', about: 'Free and busy times for up to 14 days.', kind: 'read', version: 1, to: [], scope: scope(),
          fields: { input: ['Calendar', 'Start', 'End'], output: ['Start', 'End', 'Free or busy'] } },
        { abilityId: 'create_event', name: 'Create an event', about: 'Create a calendar event and return its ID.', kind: 'act', version: 1, to: [], scope: scope(), alone: false,
          fields: { input: ['Calendar', 'Start', 'End', 'Title', 'Invitees'], output: ['Event ID'] } },
      ],
      skills: [{ id: 'print', name: 'Print prices', on: false }, { id: 'travel', name: 'Travel plans', on: false }],
      privateAnswers: [],
    },
    roles: { version: rolesVersion, canEdit: true, roles: roles.map(({ roleId, name, memberIds }) => ({ roleId, name, memberIds: [...memberIds] })) },
    pending: [],
  }
}

/**
 * `validPhoneProposal('groups.phone.personal.add', …)` of the computer (src/mms/groups/validation.ts `phoneInputs`,
 * `admission`, `rights(true)`, `abilityChange(true)`, `exact`), written out. `id`: the rule for the Group's own IDs, which
 * there are 32 hex.
 */
export function validPhoneAdd(value: unknown, id: (v: unknown) => boolean = v => typeof v === 'string' && /^[a-f0-9]{32}$/.test(v)): string | undefined {
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))
  const token = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_:.-]{1,128}$/.test(v)
  const digest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
  const version = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
  const list = (v: unknown, each: (one: unknown) => boolean, key?: string) => Array.isArray(v) && v.length <= 256 && v.every(each)
    && new Set(v.map(one => (key ? (one as Record<string, unknown>)[key] : one))).size === v.length
  const exact = (v: unknown, required: Record<string, (v: unknown) => boolean>, optional: Record<string, (v: unknown) => boolean> = {}) => {
    if (!plain(v)) return false
    const fields = v as Record<string, unknown>
    return Object.keys(fields).every(key => (required[key] ?? optional[key])?.(fields[key]) === true) && Object.keys(required).every(key => key in fields)
  }
  const holder = (v: unknown) => exact(v, { kind: k => k === 'person', memberId: id }) || exact(v, { kind: k => k === 'role', roleId: id }) || exact(v, { kind: k => k === 'everyone' })
  const holders = (v: unknown) => list(v, holder)
  const ability = (v: unknown) => {
    if (!exact(v, { abilityId: token, version, to: holders }, { scope: s => list(s, token), tools: t => list(t, one => exact(one, { id: token, digest }), 'id'), alone: a => typeof a === 'boolean' })) return false
    const { abilityId, to, scope, tools } = v as { abilityId: string; to: unknown[]; scope?: string[]; tools?: { id: string }[] }
    if (abilityId !== 'free_busy' && abilityId !== 'create_event') return tools === undefined
    if (!scope) return tools === undefined && !to.length
    if ((!scope.length && to.length) || (tools?.length ?? 0) !== scope.length) return false
    return (tools ?? []).every(tool => scope.includes(tool.id))
  }
  if (!plain(value)) return 'not a plain object'
  const required: Record<string, (v: unknown) => boolean> = {
    channelId: id, memberId: id, opId: token, mousseBotId: token, snapshotId: digest,
    about: v => typeof v === 'string' && v.length <= 2000 && !/[\u0000\p{Cs}]/u.test(v),
    skills: v => list(v, token), abilities: v => list(v, ability, 'abilityId'),
  }
  const optional: Record<string, (v: unknown) => boolean> = { privateAnswers: holders }
  for (const key of Object.keys(value as object)) if (!(required[key] ?? optional[key])) return `unexpected field ${key}`
  const fields = value as Record<string, unknown>
  for (const key of Object.keys(required)) if (!(key in fields)) return `missing field ${key}`
  for (const [key, rule] of Object.entries({ ...required, ...optional })) if (key in fields && !rule(fields[key])) return `invalid ${key}`
  return undefined
}
