import { useState } from 'react'
import { Button, Field, IconButton } from '../components/primitives'
import { MoreHorizontal } from '../components/icons'
import { Sheet } from '../components/Sheet'
import { Roster, roster, Switch } from './Roster'
import { validName, type GroupInfo, type Input, type Request } from './contract'

type Edit = Pick<Input<'groups.rename'>, 'groupId' | 'opId' | 'expectedRevision'>
export type Write = (action: (edit: Edit) => Promise<{ revision: string; channelId?: string } | { muted: boolean }>) => void

const kept = (days: number) => days === 0 ? 'Forever' : days === 1 ? '1 day' : `${days} days`

export function GroupSettings({ group, manage, write, request, writable, longNames = false }: {
  group: GroupInfo
  manage: boolean
  writable: boolean
  write: Write
  request: Request
  longNames?: boolean
}) {
  const admin = group.role !== 'member'
  const [name, setName] = useState(group.name)
  const [days, setDays] = useState(String(group.retentionDays))
  const [member, setMember] = useState<GroupInfo['members'][number]>()
  const [bot, setBot] = useState<GroupInfo['bots'][number]>()
  const { people, bots } = roster(group)
  const nextName = validName(name, longNames)
  const retentionDays = Number(days)
  const permissions = (membersCanAddChannels: boolean, membersCanInvite: boolean) =>
    write(edit => request('groups.permissions', { ...edit, membersCanAddChannels, membersCanInvite }))
  const close = () => { setMember(undefined); setBot(undefined) }

  return (
    <>
      {manage && admin && (
        <>
          <Field label="Group name">
            <input className="m-input" value={name} onChange={event => setName(event.target.value)} />
          </Field>
          <Button disabled={!nextName || nextName === group.name}
            onClick={() => nextName && write(edit => request('groups.rename', { ...edit, name: nextName }))}>Rename Group</Button>
          <Field label="Message retention in days" hint={`Now ${kept(group.retentionDays)}. 0 keeps messages forever.`}>
            <input className="m-input" inputMode="numeric" value={days} onChange={event => setDays(event.target.value)} />
          </Field>
          <Button disabled={!/^\d+$/.test(days) || !Number.isSafeInteger(retentionDays) || retentionDays === group.retentionDays}
            onClick={() => write(edit => request('groups.policy.set', { ...edit, retentionDays }))}>Save retention</Button>
        </>
      )}
      {!manage && (
        <div className="mg-card">
          <Switch label="Members can add channels" disabled={!writable || !admin} checked={group.membersCanAddChannels}
            toggle={() => permissions(!group.membersCanAddChannels, group.membersCanInvite)} />
          <Switch label="Members can invite people" disabled={!writable || !admin} checked={group.membersCanInvite}
            toggle={() => permissions(group.membersCanAddChannels, !group.membersCanInvite)} />
          <div className="mg-row">Message retention <span>{kept(group.retentionDays)}</span></div>
        </div>
      )}
      <Roster title="People" entries={people} actions={id => {
        const person = group.members.find(m => m.memberId === id)!
        if (!manage || !admin || id === group.myMemberId || (group.role !== 'owner' && person.role !== 'member')) return
        return <IconButton label={`Manage ${person.name}`} onClick={() => setMember(person)}><MoreHorizontal /></IconButton>
      }} />
      {bots.length > 0 && <Roster title="Bots" entries={bots} actions={id => {
        const entry = group.bots.find(b => b.botId === id)!
        if (!manage || (!admin && entry.ownerMemberId !== group.myMemberId)) return
        return <IconButton label={`Manage ${entry.name}`} onClick={() => setBot(entry)}><MoreHorizontal /></IconButton>
      }} />}
      <p>Everyone in this Group joins #general{bots.length > 0 && ', including bots'}.</p>
      {member && (
        <Sheet open title={member.name} onClose={close}>
          {group.role === 'owner' && (
            <Button disabled={!writable} onClick={() => {
              close()
              write(edit => request('groups.moderate', {
                ...edit, action: 'member.role', memberId: member.memberId, role: member.role === 'admin' ? 'member' : 'admin',
              }))
            }}>{member.role === 'admin' ? 'Make member' : 'Make admin'}</Button>
          )}
          <p>{member.name} will lose access to {group.name} and all its channels on every device.
            Bots they run will lose access too.</p>
          <Button variant="danger" disabled={!writable} onClick={() => {
            close()
            write(edit => request('groups.moderate', { ...edit, action: 'member.remove', memberId: member.memberId }))
          }}>{`Remove ${member.name} from Group`}</Button>
          <Button onClick={close}>Cancel</Button>
        </Sheet>
      )}
      {bot && (
        <Sheet open title="Remove bot?" onClose={close}>
          <p>{bot.name} will lose access to {group.name} and all its channels.</p>
          <Button variant="danger" disabled={!writable} onClick={() => {
            close()
            write(edit => request('groups.bots', { ...edit, action: 'bot.remove', botId: bot.botId }))
          }}>Remove bot</Button>
          <Button onClick={close}>Cancel</Button>
        </Sheet>
      )}
    </>
  )
}
