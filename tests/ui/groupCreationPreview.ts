import type { CreationResult, GroupCreateRequest, CreationSession } from '../../src/ui/groups/creation'
import { atlas, design } from './atlas'
import { atlasPreview } from './atlasPreview'

// Controlled browser and UI scenarios only. Discard pasted text and never open a browser or a server.
export function groupCreationPreview(mode = 'zero') {
  const sample = atlasPreview()
  const { session, groups, channels } = sample
  groups.length = channels.length = 0
  const submitted = new Map<string, GroupCreateRequest>()
  const receipts = new Map<string, Extract<CreationResult, { state: 'created' }>>()
  const create = async (input: GroupCreateRequest): Promise<CreationResult> => {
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
    }
  const port: CreationSession['port'] = mode === 'private' ? {
    kind: 'private', 'groups.create': create,
    review: async () => ({ host: 'team.example', fingerprint: 'AABB CCDD 1122 3344', candidateId: 'candidate', trust: 'verified', capabilities: ['create'] }),
    confirm: async () => ({ state: 'ready', serverHandle: 'reviewed' }),
  } : {
    kind: 'hosted', 'groups.create': create,
    usage: async () => ({ used: groups.length, limit: 60 }),
    'groups.cancel': async () => ({ state: 'failed', errorCode: 'cancelled' }),
  }
  session.creation = { port }
  return { ...sample, port }
}
