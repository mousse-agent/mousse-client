import { useState } from 'react'
import type { ChannelInfo, GroupInfo, PrivateWith } from './contract'
import { channelBots } from './groupMentions'
import { settled, useRead, type Features } from './permissionCalls'
import { Roster, roster } from './Roster'
import type { Directory } from './useGroups'

type Entries = ReturnType<typeof roster>
type Role = { id: string; name: string; members: string[] }

/**
 * Who a private conversation can be for: those of this channel, without this person and those `there` already. Somebody
 * already chosen (`to`) elsewhere, such as a bot's owner, stays in it while they are in the Group.
 */
export function choicesOf(group: GroupInfo, channel: ChannelInfo, { there, to }: { there?: PrivateWith; to?: PrivateWith } = {}): Entries {
  const all = roster(group), here = new Set(channelBots(group, channel).map(bot => bot.botId))
  return {
    people: all.people.filter(({ id, self }) => !self && !there?.memberIds.includes(id) && (channel.isGeneral || channel.memberIds.includes(id) || !!to?.memberIds.includes(id))),
    bots: all.bots.filter(({ id }) => here.has(id) && !there?.botIds.includes(id)),
  }
}
/** Those chosen who can still be: somebody who went meanwhile is asked no more. */
export const stillThere = (to: PrivateWith, { people, bots }: Entries): PrivateWith => ({
  memberIds: to.memberIds.filter(id => people.some(one => one.id === id)), botIds: to.botIds.filter(id => bots.some(one => one.id === id)),
})

const same = (a: readonly string[] | undefined, b: readonly string[]) => !!a && a.length === b.length && a.every(id => b.includes(id))
/** The one that was put in or taken out. */
const changed = (before: readonly string[], after: readonly string[]) => [...before, ...after].find(id => before.includes(id) !== after.includes(id))

/**
 * The bots and people to choose from, and the Group's roles. A role puts in the people who are in it now, each by name:
 * only names leave here, and who joins it later does not come in. Taken off again, it leaves those chosen by name and
 * those of another role that is on. A role that changed or went meanwhile is off, and those it put in stay, by name.
 */
export function PeopleChoice({ directory, features, groupId, choices: { people, bots }, to, set }: {
  directory?: Directory; features?: Features; groupId: string; choices: Entries; to: PrivateWith; set(to: PrivateWith): void
}) {
  const ready = !!directory && settled(directory, groupId)
  const read = useRead(directory, features?.has('groups.roles.list') ? groupId : undefined, () => directory!.session.request('groups.roles.list', { groupId }), { keep: true, ready })
  // The list keeps its place while it is read again, but only one just confirmed puts anybody in.
  const current = ready && !read.loading
  const roles: Role[] = read.failed ? [] : (read.value?.roles ?? []).flatMap(({ roleId, name, memberIds }) => {
    const members = memberIds.filter(id => people.some(person => person.id === id))
    return members.length ? [{ id: roleId, name, members }] : []
  })
  const [names, setNames] = useState<readonly string[]>(to.memberIds)
  const [ticked, setTicked] = useState<ReadonlyMap<string, readonly string[]>>(new Map())
  const on = roles.filter(({ id, members }) => same(ticked.get(id), members) && members.every(one => to.memberIds.includes(one)))
  const named = to.memberIds.filter(id => names.includes(id) || !on.some(role => role.members.includes(id)))
  function put(byName: string[], next: Role[]) {
    setNames(byName)
    setTicked(new Map(next.map(role => [role.id, role.members])))
    set({ ...to, memberIds: [...new Set([...byName, ...next.flatMap(role => role.members)])] })
  }
  function toggleRole(id?: string) {
    const role = roles.find(one => one.id === id)
    if (role) put(named, on.includes(role) ? on.filter(one => one !== role) : [...on, role])
  }
  function togglePerson(id?: string) {
    if (!id) return
    if (!to.memberIds.includes(id)) return put([...named, id], on)
    // Without them it is not the role any more: its others stay, by name.
    const without = on.filter(role => role.members.includes(id))
    put([...new Set([...named, ...without.flatMap(role => role.members)])].filter(one => one !== id), on.filter(role => !without.includes(role)))
  }
  const onIds = on.map(role => role.id)
  return (
    <>
      {bots.length > 0 && <Roster title="Bots" entries={bots} selection={{ ids: to.botIds, set: botIds => set({ ...to, botIds }) }} />}
      {roles.length > 0 && (
        <fieldset className="mg-lock" disabled={!current}>
          <Roster title="Roles" hint="A role adds the people who are in it now."
            entries={roles.map(({ id, name, members }) => ({ id, name, self: false, plain: true, detail: members.map(one => people.find(person => person.id === one)!.name).join(', ') }))}
            selection={{ ids: onIds, set: ids => toggleRole(changed(onIds, ids)) }} />
        </fieldset>
      )}
      {people.length > 0 && <Roster title="People" entries={people} selection={{ ids: to.memberIds, set: ids => togglePerson(changed(to.memberIds, ids)) }} />}
    </>
  )
}
