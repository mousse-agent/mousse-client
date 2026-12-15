import type { CreationResult, GroupCreateRequest, GroupCreationAdapter } from '../../src/ui/groups/creation'
import { atlas, design } from './atlas'
import { atlasPreview } from './atlasPreview'

// Controlled browser and UI scenarios only. Discard pasted text and never open a browser or a server.
export function groupCreationPreview(mode = 'zero') {
  const sample = atlasPreview()
  const { session, groups, channels } = sample
  groups.length = channels.length = 0
  const submitted = new Map<string, GroupCreateRequest>()
  const receipts = new Map<string, Extract<CreationResult, { state: 'created' }>>()
  const port: GroupCreationAdapter = {
    displayName: 'Mina',
    protectInput: () => 'protected',
    'groups.prepare': async () => ({ state: mode === 'signin' ? 'sign_in' : 'ready' }),
    'groups.connect': async () => ({
      host: 'team.example', fingerprint: 'AABB CCDD 1122 3344', candidateId: 'candidate',
      trust: mode === 'untrusted' ? 'mismatch' : 'verified', capabilities: ['create'],
    }),
    'groups.confirm': async input => {
      if (input.decision === 'connect') return { state: 'ready', serverHandle: 'reviewed' }
      if (input.decision === 'add_agents') {
        const receipt = receipts.get(input.operationId)
        const group = groups.find(g => g.groupId === receipt?.groupId)!
        const general = channels.find(c => c.groupId === group.groupId && c.isGeneral)!
        group.bots = submitted.get(input.operationId)!.agentIds!.map(botId => ({
          botId, name: 'Notes', ownerMemberId: group.myMemberId, online: true,
        }))
        general.botIds = group.bots.map(b => b.botId)
        group.revision = String(BigInt(group.revision) + 1n)
      }
      return { state: 'ready' }
    },
    'groups.cancel': async () => ({ state: 'cancelled' }),
    'groups.create': async input => {
      const { opId, name } = input
      const known = receipts.get(opId)
      if (known) return known
      const first = !submitted.has(opId)
      submitted.set(opId, input)
      if (mode === 'retry' && first) throw { code: 'timeout' }
      const group = atlas()
      group.name = name
      group.groupId = 'group-' + groups.length
      group.members = group.members.slice(0, 1)
      group.bots = []
      const channelId = 'lobby-' + groups.length
      group.channels = [{ channelId, name: 'general', isGeneral: true, unread: 0 }]
      groups.push(group)
      channels.push({ ...design(group), ...group.channels[0], memberIds: [group.myMemberId], botIds: [] })
      const receipt = { state: 'created' as const, groupId: group.groupId, channelId }
      receipts.set(opId, receipt)
      if (mode === 'timeout') throw { code: 'timeout' }
      if (mode === 'pending') return { state: 'pending' }
      return receipt
    },
    'groups.status': async ({ operationId }) => receipts.get(operationId) ?? { state: 'retry' },
  }
  session.creation = {
    port,
    ...(mode === 'agents' && {
      projects: [{ id: 'local', name: 'Design' }],
      agents: [{ id: 'notes', name: 'Notes', available: true }, { id: 'build', name: 'Build', available: false }],
    }),
  }
  return { ...sample, port }
}
