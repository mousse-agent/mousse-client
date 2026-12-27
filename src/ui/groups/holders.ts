import { joinNames } from './audience'
import type { GroupInfo, GroupRole, RightHolder } from './contract'

type Names = { group: Pick<GroupInfo, 'members'>; roles: readonly GroupRole[] }

/** Whose bot it is: one's own, somebody else's, or the Group's. */
export type Whose = 'mine' | 'theirs' | 'group'

/** Who may use something, in a few words. Somebody no longer known is said so, never left out. */
export function holderWords(to: readonly RightHolder[], { group, roles }: Names, whose: Whose): string {
  if (!to.length) return { mine: 'Only me', theirs: 'Only its owner', group: 'Nobody yet' }[whose]
  if (to.some(holder => holder.kind === 'everyone')) return 'Everyone'
  return joinNames(to.map(holder => (holder.kind === 'role'
    ? roles.find(role => role.roleId === holder.roleId)?.name ?? 'A removed role'
    : holder.kind === 'person' ? group.members.find(m => m.memberId === holder.memberId)?.name ?? 'Former member' : 'Everyone')))
}
export const isEveryone = (to: readonly RightHolder[]) => to.some(holder => holder.kind === 'everyone')
