import type { AbilityResource, AbilityRight, ApprovalCard, BotRights, GroupPermissionMethod, GroupRoles, Input, Method, Reply, Request } from '../../src/ui/groups/contract'
import type { atlasPrivate } from './atlasPrivate'

export const PERMISSIONS: GroupPermissionMethod[] = ['groups.roles.list', 'groups.roles.save', 'groups.roles.remove', 'groups.rights.read', 'groups.rights.save', 'groups.rights.agree',
  'groups.personal.list', 'groups.personal.add', 'groups.approvals.list', 'groups.approvals.decide', 'groups.approvals.revise', 'groups.approvals.end', 'groups.receipts.list']

/** A calendar behind a tool that was set up for Group work. `digest`: of exactly that tool. */
export const calendar = (id: string, digest?: string, over: Partial<AbilityResource> = {}): AbilityResource =>
  ({ id, name: `${id[0]!.toUpperCase()}${id.slice(1)}`, on: false, ...(digest ? { tool: { name: 'Example Calendar', account: 'jo@example.com', digest } } : {}), ...over })
/** Free and busy times, through these calendars. */
export const freeBusy = (scope: AbilityResource[], over: Partial<AbilityRight> = {}): AbilityRight => ({
  abilityId: 'free_busy', name: 'See when I’m free', about: 'Start, end, free or busy. Never what it is.', kind: 'read', version: 1, to: [],
  // Its own copy: the sample changes it when it is saved.
  scope: structuredClone(scope),
  fields: { input: ['start', 'end'], output: ['free or busy'] }, ...over,
})

/** Roles, rights and approvals for the Atlas sample, in memory. `fail` ends the next change with that code. */
export function atlasPermissions(sample: ReturnType<typeof atlasPrivate>) {
  const { session, group, calls } = sample
  const before = sample.request
  const groupId = group.groupId
  const roles: GroupRoles = { groupId, version: 3, canEdit: true, roles: [{ roleId: 'design', name: 'Design', memberIds: ['jo', 'sam'] }] }
  const rights = (botId: string, personal: boolean): BotRights => ({
    groupId, botId, version: 5, personal, about: personal ? 'Knows my calendar and the print shop.' : 'Answers questions about the workshop.',
    skills: personal ? [{ id: 'print', name: 'Print prices', on: true }, { id: 'travel', name: 'Travel plans', on: false }] : [],
    abilities: [
      { abilityId: 'answer', name: 'Answer questions', about: 'It answers from what it reads here.', kind: 'answer', version: 1, to: [{ kind: 'everyone' }] },
      { abilityId: 'free', name: 'See when I’m free', about: 'Start, end, free or busy. Never what it is.', kind: 'read', version: 1, to: [{ kind: 'role', roleId: 'design' }], scope: [{ id: 'work', name: 'Work', on: true }, { id: 'home', name: 'Home', on: false }] },
      { abilityId: 'event', name: 'Create events', about: 'Title, time and invited people.', kind: 'act', version: 1, to: [], alone: false },
    ],
    ...(personal ? { privateAnswers: [] } : {}), groupOwner: 'lee', agreements: [], canEdit: true,
  })
  const bots = new Map([['scout', rights('scout', false)], ['notes', rights('notes', true)]])
  const card: ApprovalCard = {
    groupId, channelId: 'd', approvalId: 'a1', botId: 'notes', messageId: 'd-9', askerId: 'lee', askerName: 'Lee', question: 'Are you around on Thursday?', state: 'open',
    text: 'Yes, from 3 to 5. I’m at the clinic before that.', files: [{ name: 'map.png', bytes: 84_000 }], digest: 'digest-1', expires: Date.now() + 8.64e7, canToday: true,
    audience: { version: 1, everyone: false, laterReadEarlier: false, bots: [{ botId: 'notes', name: 'Notes' }], readers: [
      { memberId: 'jo', name: 'Jo', why: 'you' }, { memberId: 'lee', name: 'Lee', why: 'started' }, { memberId: 'sam', name: 'Sam', why: 'group_owner' }] },
  }
  // Notes is Jo's own bot here.
  group.bots.find(bot => bot.botId === 'notes')!.ownerMemberId = 'jo'
  // This person’s own bots, and what one starts with.
  const { botId: _, version: __, ...template } = rights('mine', true)
  const own: Pick<Reply<'groups.personal.list'>, 'bots' | 'template'> = {
    bots: [{ mousseBotId: 'm1', name: 'Pip', about: 'Helps with my week.', joined: false }, { mousseBotId: 'm2', name: 'Notes', about: '', joined: true }],
    template: { ...template, abilities: template.abilities.map(one => ({ ...one, to: [] })) },
  }
  /** Names all that a yes to adding a bot depends on: another one as soon as any of it changes. */
  const snapshot = () => [...JSON.stringify([roles, own.template, group.members])].reduce((sum, char) => (sum * 31 + char.codePointAt(0)!) >>> 0, 7).toString(16).padStart(64, '0')
  const cards: ApprovalCard[] = []
  const state = { fail: undefined as string | undefined }
  const change = <T>(answer: () => T) => { if (state.fail) throw { code: state.fail }; return structuredClone(answer()) }
  const request = (async (method: Method, input: Input<Method>) => {
    if (method === 'groups.features') { const { methods } = await before(method, input as Input<'groups.features'>); return { methods: [...methods, ...PERMISSIONS] } }
    if (!PERMISSIONS.includes(method as GroupPermissionMethod)) return before(method, input as never)
    calls.push({ method, input })
    switch (method) {
      case 'groups.roles.list': return structuredClone(roles)
      case 'groups.roles.save': return change(() => {
        const { roleId = 'new', name, memberIds, expectedVersion } = input as Input<'groups.roles.save'>
        if (expectedVersion !== roles.version) throw { code: 'stale_revision' }
        roles.roles = [...roles.roles.filter(one => one.roleId !== roleId), { roleId, name, memberIds }]
        roles.version++
        return roles
      })
      case 'groups.roles.remove': return change(() => { roles.roles = roles.roles.filter(one => one.roleId !== (input as Input<'groups.roles.remove'>).roleId); roles.version++; return roles })
      case 'groups.rights.read': return structuredClone(bots.get((input as Input<'groups.rights.read'>).botId))
      case 'groups.rights.save': return change(() => {
        const next = input as Input<'groups.rights.save'>, now = bots.get(next.botId)!
        if (!now.personal && next.rolesVersion !== undefined) throw { code: 'invalid_request' }
        if (next.expectedVersion !== now.version || (now.personal && next.rolesVersion !== roles.version)) throw { code: 'stale_revision' }
        const of = (id: string) => next.abilities.find(a => a.abilityId === id)!
        // A yes to another tool than there is now is none.
        for (const one of now.abilities) for (const { id, digest } of of(one.abilityId).tools ?? []) if (one.scope?.find(s => s.id === id)?.tool?.digest !== digest) throw { code: 'stale_revision' }
        now.about = next.about
        for (const one of now.abilities) {
          const { to, scope, tools } = of(one.abilityId)
          one.to = to
          for (const item of one.scope ?? []) {
            item.on = !!scope?.includes(item.id)
            if (item.tool && tools?.some(tool => tool.id === item.id)) delete item.tool.changed
          }
          if (!one.scope?.some(item => item.on && item.tool?.changed)) delete one.paused
        }
        if (next.privateAnswers) now.privateAnswers = next.privateAnswers
        now.version++
        return now
      })
      case 'groups.rights.agree': return change(() => { const now = bots.get((input as Input<'groups.rights.agree'>).botId)!; now.agreements = []; now.version++; return now })
      case 'groups.personal.list': return structuredClone({ ...own, snapshotId: snapshot(), rolesVersion: roles.version })
      case 'groups.personal.add': return change(() => { if ((input as Input<'groups.personal.add'>).snapshotId !== snapshot()) throw { code: 'stale_revision' }; return { botId: 'pip' } })
      case 'groups.receipts.list': return (input as Input<'groups.receipts.list'>).cursor
        // By ID, as the client sends them: one in Notes's rights, one known but no longer there, one nobody has words for.
        ? { receipts: [{ id: 'r1', at: 1, askerId: 'gone', botIds: ['notes', 'scout'], ability: 'weather_report', result: 'refused' }] }
        : { receipts: [{ id: 'r3', at: 3, askerId: 'jo', botIds: ['notes'], ability: 'event', result: 'read' }, { id: 'r2', at: 2, askerId: 'lee', botIds: ['notes'], ability: 'private_answers', result: 'sent_with_ok' }], next: 'c1' }
      case 'groups.approvals.list': return structuredClone({ cards, agreements: [] })
      case 'groups.approvals.decide': return change(() => {
        const { approvalId, digest, decision } = input as Input<'groups.approvals.decide'>, one = cards.find(c => c.approvalId === approvalId)!
        if (digest !== one.digest) throw { code: 'approval_void' }
        Object.assign(one, decision === 'reject' ? { state: 'rejected' } : decision === 'once' ? { state: 'sent' } : { state: 'today', until: Date.now() + 3.6e6 })
        return one
      })
      case 'groups.approvals.revise': return change(() => { const { approvalId, text } = input as Input<'groups.approvals.revise'>, one = cards.find(c => c.approvalId === approvalId)!; Object.assign(one, { text: text ?? one.text, digest: 'digest-2' }); return one })
      case 'groups.approvals.end': return change(() => { const one = cards.find(c => c.approvalId === (input as Input<'groups.approvals.end'>).approvalId)!; one.state = 'ended'; return one })
      default: throw { code: 'unsupported' }
    }
  }) as Request
  session.request = request
  Object.assign(session, { manage: true, asksOwner: true })
  return { ...sample, request, roles, bots, own, cards, card, change: state }
}
