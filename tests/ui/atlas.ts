import type { ChannelInfo, GroupInfo } from '../../src/ui/groups/contract'

export function atlas(): GroupInfo {
  return {
    groupId: 'atlas', name: 'Atlas', revision: '9007199254740993', myMemberId: 'mina',
    role: 'owner', membersCanAddChannels: true, membersCanInvite: false, retentionDays: 30,
    members: [
      { memberId: 'mina', name: 'Mina', role: 'owner' },
      { memberId: 'jo', name: 'Jo', role: 'member' },
    ],
    bots: [
      { botId: 'build', name: 'Build', ownerMemberId: 'jo', online: true },
      { botId: 'notes', name: 'Notes', ownerMemberId: 'mina', online: false },
    ],
    channels: [{ channelId: 'g', name: 'general', isGeneral: true, unread: 2 }],
  }
}

export function design(group: GroupInfo): ChannelInfo {
  return {
    groupId: group.groupId, revision: group.revision, channelId: 'd', name: 'Design',
    isGeneral: false, canManage: true, adminsOnly: false, muted: false, unread: 1,
    memberIds: ['jo', 'mina'], botIds: ['notes'],
  }
}
