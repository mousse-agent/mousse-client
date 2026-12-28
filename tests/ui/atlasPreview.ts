import type { GroupInfo, Input, Method, Request, Session } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'

// In-memory sample for the browser walkthrough and UI tests only.
export function atlasPreview() {
  const group = atlas()
  const second: GroupInfo = { ...atlas(), groupId: 'other', members: group.members.slice(0, 1), bots: [] }
  const channels = [group, second].map(g => ({ ...design(g), ...g.channels[0], memberIds: [] as string[], botIds: [] as string[] }))
  channels.push(design(group))
  group.channels.push({ channelId: 'd', name: 'Design', isGeneral: false, unread: 1 })
  const groups = [group, second]
  const request = async (method: Method, input: Input<Method>) => {
    if (method === 'groups.list') return { groups: structuredClone(groups) }
    if (!('groupId' in input)) throw new Error()
    const current = groups.find(g => g.groupId === input.groupId)!
    const { groupId, revision } = current
    if (method === 'groups.info') return structuredClone(current)
    if ('expectedRevision' in input && input.expectedRevision !== revision) throw { code: 'stale_revision' }
    const channelId = 'channelId' in input ? input.channelId : String(current.channels.length + 1)
    const channel = channels.find(c => c.channelId === channelId && c.groupId === groupId)
    if (method === 'groups.channels.info') {
      if (!channel) throw { code: 'access_denied' }
      return { ...channel, revision }
    }
    if ('muted' in input && channel) return { muted: channel.muted = input.muted }
    if ((method === 'groups.channels.create' || method === 'groups.channels.update') && 'memberIds' in input && 'name' in input && 'botIds' in input) {
      const summary = { channelId: channelId!, isGeneral: false, name: input.name, unread: 0 }
      const access = { memberIds: input.memberIds, botIds: input.botIds }
      if (channel) {
        Object.assign(channel, summary, access)
        Object.assign(current.channels.find(c => c.channelId === channelId)!, summary)
      } else {
        current.channels.push(summary)
        channels.push({ ...design(current), ...summary, ...access })
      }
    } else if ('membersCanInvite' in input) {
      current.membersCanInvite = input.membersCanInvite
      current.membersCanAddChannels = input.membersCanAddChannels
    } else if ('adminsOnly' in input && channel) channel.adminsOnly = input.adminsOnly
    else if ('name' in input) current.name = input.name
    else if ('retentionDays' in input) current.retentionDays = input.retentionDays
    else if ('action' in input) {
      if (input.action === 'member.role') current.members.find(m => m.memberId === input.memberId)!.role = input.role
      if (input.action === 'member.remove') {
        current.members = current.members.filter(m => m.memberId !== input.memberId)
        current.bots = current.bots.filter(b => b.ownerMemberId !== input.memberId)
      }
      if (input.action === 'bot.remove') current.bots = current.bots.filter(b => b.botId !== input.botId)
      for (const saved of channels.filter(c => c.groupId === current.groupId)) {
        saved.memberIds = saved.memberIds.filter(id => current.members.some(m => m.memberId === id))
        saved.botIds = saved.botIds.filter(id => current.bots.some(b => b.botId === id))
      }
    } else throw new Error()
    current.revision = String(BigInt(current.revision) + 1n)
    return 'memberIds' in input ? { revision: current.revision, channelId } : { revision: current.revision }
  }
  const session: Session = { profileId: 'sample', sessionId: 'preview', writable: true, request: request as Request }
  return { session, group, second, groups, channels }
}
