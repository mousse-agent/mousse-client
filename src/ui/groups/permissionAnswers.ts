import { isAudience } from './audience'
import { isMessage } from './contract'
import type { AbilityRight, ApprovalCard, BotRights, GroupAudience, GroupPermissionCalls, GroupPermissionMethod, GroupReader, GroupRequest, PendingAgreement } from './groupPermissions'

/**
 * What the phone's client answers to a permission call, checked field by field before a screen sees any of it. One that
 * is not what the contract says is no answer: nothing of it shows, and nothing is guessed.
 */
type Check = (value: unknown) => boolean
type Fields = Record<string, Check>

const text: Check = value => typeof value === 'string'
const id: Check = value => typeof value === 'string' && value.length > 0
const flag: Check = value => typeof value === 'boolean'
const time: Check = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const count: Check = value => Number.isSafeInteger(value) && (value as number) >= 0
const counter: Check = value => typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)
const one = (...values: string[]): Check => value => typeof value === 'string' && values.includes(value)
const list = (check: Check): Check => value => Array.isArray(value) && value.every(check)
const maybe = (check: Check): Check => value => value === undefined || check(value)
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const shape = (fields: Fields): Check => value => record(value) && Object.entries(fields).every(([key, check]) => check(value[key]))
/** A list whose items are told apart by `key`: the same one twice is no answer. */
const each = (key: string, fields: Fields): Check => value => list(shape(fields))(value)
  && new Set((value as Record<string, unknown>[]).map(item => item[key])).size === (value as unknown[]).length

const audience: Check = isAudience
const receiver = shape({ memberId: id, name: id, why: text, botId: maybe(id) })
const place = { groupId: id, channelId: id }
/** Each author once: a bot by its own ID, a person by theirs. */
const repliers: Check = value => list(shape({ memberId: id, botId: maybe(id) }))(value)
  && new Set((value as { memberId: string; botId?: string }[]).map(one => (one.botId ? `bot:${one.botId}` : `member:${one.memberId}`))).size === (value as unknown[]).length
const conversation: Fields = {
  ...place, conversationId: id, under: maybe(id), startedBy: id, audience, head: counter, count, unread: count, repliers: maybe(repliers),
  last: maybe(shape({ memberId: id, botId: maybe(id), text, at: maybe(text) })),
  readsFrom: maybe(shape({ reason: one('added', 'new_owner'), at: text })),
}
/** As `isMessage`, and every field the chat draws beside it. */
const message: Check = value => isMessage(value) && shape({
  botId: maybe(id), mentions: maybe(list(text)), mark: maybe(shape({ okBy: maybe(id), earlierTo: maybe(text) })),
})(value)
const page = shape({ ...place, head: counter, floor: maybe(counter), maxRead: maybe(counter), messages: list(message) })
const receipt = shape({ ...place, clientMessageId: id, messageId: id, sequence: counter })

const holder: Check = value => shape({ kind: one('everyone') })(value) || shape({ kind: one('role'), roleId: id })(value) || shape({ kind: one('person'), memberId: id })(value)
const holders = list(holder)
const choice = each('id', { id, name: id, on: flag })
/** What an ability covers, with the tool behind it where there is one: exactly that tool is what a yes is given to. */
const resource = each('id', { id, name: id, on: flag, tool: maybe(shape({ name: text, account: maybe(text), digest: id, changed: maybe(value => value === true) })) })
const provider: Fields = { toolId: id, name: id, state: one('ready', 'needs_sign_in', 'unreachable', 'no_calendar'), account: maybe(text) }
const roles = shape({ groupId: id, version: count, canEdit: flag, roles: each('roleId', { roleId: id, name: id, memberIds: list(id) }) })
const agreement: Fields = { agreementId: id, kind: one('joined_role', 'new_group_owner'), memberId: id, roleId: maybe(id), abilityIds: list(id) }
const rightsBase: Fields = {
  groupId: id, personal: flag, set: maybe(flag), holdersOnly: maybe(flag), unnamed: maybe(flag), about: text, skills: choice, privateAnswers: maybe(holders), groupOwner: id, canEdit: flag, agreements: each('agreementId', agreement),
  abilities: each('abilityId', {
    abilityId: id, name: id, about: text, kind: one('answer', 'read', 'act'), version: count, to: holders,
    scope: maybe(resource), fields: maybe(shape({ input: list(text), output: list(text) })), alone: maybe(flag), paused: maybe(one('changed')),
  }),
}
const rightsShape = shape({ ...rightsBase, botId: id, version: count })
/** Who may not change a bot is told what they can use themselves, and never who else can. */
const rights: Check = value => rightsShape(value) && ((value as { canEdit: boolean }).canEdit
  || ((value as { abilities: { to: unknown[] }[] }).abilities.every(ability => !ability.to.length) && !(value as { privateAnswers?: unknown[] }).privateAnswers?.length))

const cardShape = shape({
  ...place, approvalId: id, conversationId: maybe(id), botId: id, botName: maybe(id), messageId: id, askerId: id, askerName: id, question: text,
  state: one('open', 'nothing', 'void', 'sending', 'sent', 'rejected', 'today', 'ended'),
  nothing: maybe(one('not_found', 'failed', 'too_long', 'others_source')), text,
  files: list(shape({ name: id, bytes: count, hiddenDetails: maybe(value => value === true), preview: maybe(text) })),
  audience, digest: id, changed: maybe(list(one('readers', 'question', 'text', 'rights', 'source'))), expires: time, until: maybe(time), canToday: flag, sentAs: maybe(id),
})
/** One that waits for a yes has something to say yes to: words or files. */
const card: Check = value => cardShape(value) && ((value as { state: string }).state !== 'open'
  || /\S/.test((value as { text: string }).text) || (value as { files: unknown[] }).files.length > 0)

const request = shape({
  ...place, requestId: id, version: count, messageId: id, conversationId: maybe(id), botId: id, askerId: id, opens: maybe(id), owner: maybe(id),
  state: one('waiting', 'working', 'done', 'cancelled', 'notice'),
  notice: maybe(one('refused', 'other_reader_not_allowed', 'answered_privately', 'confirm_passing_on', 'confirm_action', 'waiting_for_owner', 'no_answer', 'cannot_check',
    'bot_away', 'too_many', 'steered_without_right', 'may_have_run')),
  can: list(text),
  confirm: maybe(shape({
    digest: id, ability: id, input: list(shape({ label: text, value: text })), receivers: list(receiver), toBotId: maybe(id), expires: time, as: one('asker', 'resource_owner'),
  })),
})
const draft = shape({
  locked: value => value === true, text, mentions: list(id), memberIds: list(id), botIds: list(id), audienceVersion: count, under: maybe(id), conversationId: maybe(id),
})
const drafts = shape({ drafts: each('id', { id, draft }) })
const empty: Check = record

const answers: Record<GroupPermissionMethod, Check> = {
  'groups.features': shape({ methods: list(text), private: maybe(flag) }),
  'groups.audience': audience,
  'groups.private.preview': audience,
  'groups.private.list': shape({ conversations: value => each('conversationId', conversation)(value) && (value as { count: number; repliers?: unknown[] }[]).every(one => (one.repliers?.length ?? 0) <= one.count) }),
  'groups.private.start': shape({ conversation: shape(conversation), receipt }),
  'groups.private.open': page,
  'groups.private.history': page,
  'groups.private.send': receipt,
  'groups.private.people': audience,
  'groups.private.drafts.list': drafts,
  'groups.private.drafts.save': drafts,
  'groups.requests.list': shape({ requests: each('requestId', { requestId: id }) }),
  'groups.requests.cancel': empty,
  'groups.requests.confirm': empty,
  'groups.requests.mine': empty,
  'groups.roles.list': roles,
  'groups.roles.save': roles,
  'groups.roles.remove': roles,
  'groups.rights.read': rights,
  'groups.rights.save': rights,
  'groups.rights.agree': rights,
  'groups.personal.list': shape({ bots: each('mousseBotId', { mousseBotId: id, name: id, about: text, joined: flag, look: maybe(text) }), template: shape(rightsBase),
    snapshotId: value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), rolesVersion: count }),
  'groups.personal.add': shape({ botId: id }),
  'groups.tools.list': shape({ providers: each('toolId', provider) }),
  'groups.tools.signIn': shape(provider),
  'groups.tools.cancel': empty,
  'groups.tools.remove': empty,
  'groups.approvals.list': shape({ cards: list(card), agreements: each('agreementId', { ...agreement, groupId: id, botId: id, expectedVersion: count }) }),
  'groups.approvals.decide': card,
  'groups.approvals.revise': card,
  'groups.approvals.end': card,
  'groups.receipts.list': shape({
    receipts: each('id', { id, at: time, askerId: id, botIds: list(id), ability: text, result: one('read', 'done', 'refused', 'unknown', 'sent_with_ok') }), next: maybe(id),
  }),
}

const ofReader = ({ memberId, name, why, botId }: GroupReader): GroupReader => ({ memberId, name, why, ...(botId && { botId }) })
const ofAudience = (one: GroupAudience): GroupAudience => ({
  version: one.version, everyone: one.everyone, laterReadEarlier: one.laterReadEarlier, readers: one.readers.map(ofReader), bots: one.bots.map(({ botId, name }) => ({ botId, name })),
  ...(one.unconfirmed && { unconfirmed: one.unconfirmed }),
})
/** What the owner is asked, and nothing else of the record behind it: not where the answer came from, nor what was tried. */
const ofCard = (one: ApprovalCard): ApprovalCard => ({
  groupId: one.groupId, channelId: one.channelId, approvalId: one.approvalId, botId: one.botId, messageId: one.messageId, askerId: one.askerId, askerName: one.askerName, question: one.question,
  state: one.state, text: one.text, digest: one.digest, expires: one.expires, canToday: one.canToday, audience: ofAudience(one.audience),
  files: one.files.map(({ name, bytes, hiddenDetails, preview }) => ({ name, bytes, ...(hiddenDetails && { hiddenDetails }), ...(preview !== undefined && { preview }) })),
  ...(one.conversationId && { conversationId: one.conversationId }), ...(one.botName && { botName: one.botName }), ...(one.nothing && { nothing: one.nothing }),
  ...(one.changed && { changed: [...one.changed] }), ...(one.sentAs && { sentAs: one.sentAs }), ...(one.until !== undefined && { until: one.until }),
})
const ofAgreement = (one: PendingAgreement): PendingAgreement => ({
  groupId: one.groupId, botId: one.botId, expectedVersion: one.expectedVersion, agreementId: one.agreementId, kind: one.kind, memberId: one.memberId, abilityIds: [...one.abilityIds],
  ...(one.roleId && { roleId: one.roleId }),
})
/** Fields of the owner's own records. A client that sends one of them has not filtered what it gives. */
const RAW_REQUEST = ['answerReaders', 'status', 'asker', 'actor'], RAW_CARD = ['context', 'answer', 'operations', 'selection', 'pending', 'consent', 'stays']
const unfiltered = (raw: readonly string[]) => (one: unknown) => record(one) && raw.some(key => key in one)

/** What a request says to this person, and nothing else that came with it: no log, no other readers, no other owner. */
const ofRequest = (one: GroupRequest): GroupRequest => ({
  groupId: one.groupId, channelId: one.channelId, requestId: one.requestId, version: one.version, messageId: one.messageId, botId: one.botId, askerId: one.askerId, state: one.state, can: [...one.can],
  ...(one.conversationId && { conversationId: one.conversationId }), ...(one.notice && { notice: one.notice }), ...(one.opens && { opens: one.opens }), ...(one.owner && { owner: one.owner }),
  ...(one.confirm && { confirm: {
    digest: one.confirm.digest, ability: one.confirm.ability, expires: one.confirm.expires, as: one.confirm.as, ...(one.confirm.toBotId && { toBotId: one.confirm.toBotId }),
    input: one.confirm.input.map(({ label, value }) => ({ label, value })),
    receivers: one.confirm.receivers.map(ofReader),
  } }),
})

/** Every version an answer carries, as the number the screens compare: the client may write one as a decimal string. */
function versions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(versions)
  if (!record(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, (key === 'version' || key === 'expectedVersion' || key === 'rolesVersion') && counter(item) && Number.isSafeInteger(Number(item)) ? Number(item) : versions(item)]))
}

/** The one ability of a Group bot so far, in Mousse's own words. */
const ANSWER = { name: 'Answer questions', about: 'Answer a mention in the channel.' }
/** A Group bot's right, with only `to` to change: nothing else of its sheet is kept anywhere yet. */
export type HoldersOnly = { holdersOnly?: true }

/**
 * The Group's log keeps only who holds the right of a Group bot. Its words are Mousse's own, and are added here. An
 * ability this app has no words for is no answer, never left out: the person would save the sheet without it.
 */
export function groupBotRights(raw: unknown): unknown {
  if (!record(raw) || raw.personal !== false || 'about' in raw || !Array.isArray(raw.abilities)) return raw
  return { ...raw, about: '', skills: [], agreements: [], holdersOnly: true,
    abilities: raw.abilities.map(ability => (record(ability) && ability.abilityId === 'answer' ? { ...ANSWER, ...ability } : ability)) }
}

/** A personal bot's rights as its owner's client reads them: without the names, which only its computer has (`labelled`). */
export type Unnamed = { unnamed?: true }

/**
 * The owner's own client gives a personal bot's sealed rights by ID alone: names and descriptions of skills, calendars
 * and abilities are the computer's own. Each is shown by its ID until that computer names it. A calendar keeps the
 * tool it was allowed with, so a save says yes to that same one. One allowed without a tool, or a tool for nothing it
 * covers, is no answer, as on the computer.
 */
export function personalBotRights(raw: unknown): unknown {
  if (!record(raw) || raw.personal !== true || !Array.isArray(raw.abilities) || !Array.isArray(raw.skills)) return raw
  if (!raw.abilities.some(ability => record(ability) && !('name' in ability))) return raw
  const abilities = raw.abilities.map(ability => {
    if (!record(ability) || 'name' in ability) return ability
    const { tools, scope, ...rest } = ability
    const pins = new Map<unknown, unknown>()
    for (const tool of Array.isArray(tools) ? tools : []) if (record(tool) && id(tool.id) && !pins.has(tool.id)) pins.set(tool.id, tool.digest)
    if (tools !== undefined && (!Array.isArray(tools) || pins.size !== tools.length)) return ability
    if (scope === undefined) return pins.size ? ability : { ...rest, name: rest.abilityId, about: '' }
    if (!Array.isArray(scope)) return ability
    const items = scope.map(item => {
      if (!record(item) || (item.on === true && !pins.has(item.id))) return undefined
      const digest = pins.get(item.id)
      pins.delete(item.id)
      return { id: item.id, name: item.id, on: item.on, ...(digest === undefined ? {} : { tool: { name: '', digest } }) }
    })
    if (items.includes(undefined) || pins.size) return ability
    return { ...rest, name: rest.abilityId, about: '', scope: items }
  })
  return { ...raw, unnamed: true, abilities,
    skills: raw.skills.map(skill => (record(skill) && !('name' in skill) ? { ...skill, name: skill.id } : skill)) }
}

/** What the computer a personal bot is on calls what the client gave by ID: only where every one of them agrees. */
export function labelled<F extends { skills: BotRights['skills']; abilities: AbilityRight[] }>(form: F, templates: readonly Pick<BotRights, 'skills' | 'abilities'>[]): F & { nameless: boolean } {
  let nameless = false
  const agreed = <T, V>(found: (T | undefined)[], value: (one: T) => V): V | undefined => {
    const all = found.filter((one): one is T => one !== undefined).map(one => JSON.stringify(value(one)))
    if (all.length && all.every(one => one === all[0])) return JSON.parse(all[0]!) as V
    nameless = true
    return undefined
  }
  const skills = form.skills.map(skill => ({ ...skill, ...agreed(templates.map(one => one.skills.find(other => other.id === skill.id)), one => ({ name: one.name })) }))
  const abilities = form.abilities.map(ability => {
    const found = templates.map(one => one.abilities.find(other => other.abilityId === ability.abilityId))
    const words = agreed(found, ({ name, about, fields }) => ({ name, about, ...(fields ? { fields } : {}) }))
    const scope = ability.scope?.map(item => {
      const named = agreed(found.map(one => one?.scope?.find(other => other.id === item.id)), one => ({ name: one.name, tool: one.tool }))
      if (!named) return item
      // The tool's own words only for the very one it was allowed with.
      const same = item.tool && named.tool?.digest === item.tool.digest
      return { ...item, name: named.name, ...(same ? { tool: { ...item.tool!, name: named.tool!.name, ...(named.tool!.account ? { account: named.tool!.account } : {}) } } : {}) }
    })
    return { ...ability, ...words, ...(scope ? { scope } : {}) }
  })
  return { ...form, skills, abilities, nameless }
}

/**
 * A bot whose rights nobody saved in this Group can be used by nobody, in every Group alike. A list that its computer kept
 * from before gives nothing, whoever sends it along: who may change the rights starts from nobody, and nobody else is
 * told of anything to use.
 */
function unsetIsNobody(raw: unknown): unknown {
  if (!record(raw) || raw.set !== false || !Array.isArray(raw.abilities)) return raw
  return { ...raw, ...('privateAnswers' in raw ? { privateAnswers: [] } : {}),
    abilities: raw.canEdit === true ? raw.abilities.map(ability => (record(ability) ? { ...ability, to: [] } : ability)) : [] }
}

/** The place an answer is about must be the one that was asked for. */
function same(input: Record<string, unknown>, answer: Record<string, unknown>): boolean {
  // Also of what an answer holds: the conversation that was started, its receipt, and each row of a list.
  const parts = [answer.conversation, answer.receipt, ...['conversations', 'requests'].flatMap(key => (Array.isArray(answer[key]) ? answer[key] : []))].filter(record)
  if (parts.some(part => !same({ groupId: input.groupId, channelId: input.channelId, ...('receipt' in answer ? { clientMessageId: input.clientMessageId } : {}) }, part))) return false
  return (['groupId', 'channelId', 'conversationId', 'botId', 'clientMessageId', 'approvalId'] as const)
    .every(key => input[key] === undefined || answer[key] === undefined || input[key] === answer[key])
}

export function checkedAnswer<M extends GroupPermissionMethod>(method: M, input: GroupPermissionCalls[M][0], raw: unknown): GroupPermissionCalls[M][1] {
  const answer = versions(method === 'groups.rights.read' || method === 'groups.rights.save' || method === 'groups.rights.agree' ? unsetIsNobody(personalBotRights(groupBotRights(raw))) : raw)
  // A changed answer makes a new card, with an ID of its own.
  const { approvalId, ...rest } = input as Record<string, unknown>
  const asked = approvalId === undefined || method === 'groups.approvals.revise' ? rest : { ...rest, approvalId }
  if (!answers[method](answer) || !same(asked, answer as Record<string, unknown>)) throw { code: 'cannot_check' }
  // Where a request stands is one line each: one this app has no words for is left out, and the others show.
  if (method === 'groups.requests.list') {
    const { requests } = answer as { requests: unknown[] }
    if (requests.some(unfiltered(RAW_REQUEST))) throw { code: 'cannot_check' }
    return { requests: requests.filter((one): one is GroupRequest => request(one)).map(ofRequest) } as GroupPermissionCalls[M][1]
  }
  if (method === 'groups.approvals.list') {
    const { cards, agreements } = answer as GroupPermissionCalls['groups.approvals.list'][1]
    if (cards.some(unfiltered(RAW_CARD))) throw { code: 'cannot_check' }
    return { cards: cards.map(ofCard), agreements: agreements.map(ofAgreement) } as GroupPermissionCalls[M][1]
  }
  if (method === 'groups.approvals.decide' || method === 'groups.approvals.revise' || method === 'groups.approvals.end') {
    if (unfiltered(RAW_CARD)(answer)) throw { code: 'cannot_check' }
    return ofCard(answer as ApprovalCard) as GroupPermissionCalls[M][1]
  }
  return answer as GroupPermissionCalls[M][1]
}
