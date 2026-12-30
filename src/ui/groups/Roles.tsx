import { useEffect, useState } from 'react'
import { ChevronRight } from '../components/icons'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { joinNames } from './audience'
import { nameRule, ROLE_NAME_LIMIT, validName, type GroupInfo, type GroupRole, type GroupRoles } from './contract'
import { goesOut, useChange } from './permissionCalls'
import { Roster, roster } from './Roster'
import type { Directory } from './useGroups'

/** The Group's roles: named sets of people. A role is also a name to mention, and gives nothing by itself. */
export function Roles({ directory, group, roles, mark, accept, again }: {
  directory: Directory; group: GroupInfo; roles: GroupRoles; mark(): string; accept(began: string, roles: GroupRoles): void; again(): void
}) {
  // The role as it was when it was opened, and the version of the roles it is from: one never goes without the other.
  const [editing, setEditing] = useState<{ role?: GroupRole; version: number }>()
  const { canEdit, version } = roles
  useEffect(() => { if (!canEdit) setEditing(undefined) }, [canEdit])
  const names = (role: GroupRole) => joinNames(role.memberIds.map(id => group.members.find(m => m.memberId === id)?.name ?? 'Former member')) || 'Nobody yet'
  return (
    <section aria-label="Roles">
      <h3>{`Roles · ${roles.roles.length}`}</h3>
      <div className="mg-card">
        {roles.roles.length === 0 && <p>A role is a name for a few people, such as Design. Use it to say who may use a bot.</p>}
        {roles.roles.map(role => (roles.canEdit ? (
          <button key={role.roleId} type="button" className="mg-row" onClick={() => setEditing({ role, version })}>
            <span className="mg-name"><span className="mg-name__text">@{role.name}</span><small className="mg-plain">{names(role)}</small></span><ChevronRight size={18} aria-hidden />
          </button>
        ) : <div key={role.roleId} className="mg-row"><span className="mg-name"><span className="mg-name__text">@{role.name}</span><small className="mg-plain">{names(role)}</small></span></div>))}
      </div>
      {roles.canEdit && <div className="mg-actions mg-after"><Button onClick={() => setEditing({ version })}>Add role</Button></div>}
      {editing && roles.canEdit && <RoleSheet directory={directory} group={group} roles={roles} role={editing.role} version={editing.version}
        mark={mark} done={(began, next) => { accept(began, next); setEditing(undefined) }} again={again} onClose={() => setEditing(undefined)} />}
    </section>
  )
}

function RoleSheet({ directory, group, roles, role, version, mark, done, again, onClose }: {
  directory: Directory; group: GroupInfo; roles: GroupRoles; role?: GroupRole; version: number; mark(): string; done(began: string, roles: GroupRoles): void; again(): void; onClose(): void
}) {
  const { groupId } = group
  const { request } = directory.session
  const { busy, trouble, held, input, run } = useChange(request, `role:${groupId}:${role?.roleId ?? 'new'}`, () => goesOut(directory, groupId))
  // Opened again while a save has no answer: it is still that save, with what it said.
  const [unsaved] = useState(() => (held === 'save' ? input as { name: string; memberIds: string[]; expectedVersion: number } : undefined))
  // Saved for the version that what is written here began with: a change by somebody else since is never written over.
  const [expectedVersion] = useState(unsaved?.expectedVersion ?? version)
  const [name, setName] = useState(unsaved?.name ?? role?.name ?? '')
  const [memberIds, setMemberIds] = useState(unsaved?.memberIds ?? role?.memberIds ?? [])
  const [removing, setRemoving] = useState(held === 'remove')
  // 64 characters until this phone has long names: then a role name may be any length, as a Group's or a channel's.
  const longNames = directory.session.longNames === true
  const good = validName(name.replace(/^@/, ''), longNames, ROLE_NAME_LIMIT)
  // A change with no answer may have been made: then the newer version, and the name, are its own.
  const taken = !held && roles.roles.some(other => other.roleId !== role?.roleId && other.name.toLowerCase() === good?.toLowerCase())
  const stale = !held && roles.version !== expectedVersion
  const save = async () => {
    const began = mark()
    const answer = await run('save', 'groups.roles.save', { groupId, expectedVersion, ...(role ? { roleId: role.roleId } : {}), name: good!, memberIds: [...memberIds].sort() })
    if (answer) done(began, answer)
    else again()
  }
  const remove = async () => {
    const began = mark()
    const answer = await run('remove', 'groups.roles.remove', { groupId, expectedVersion, roleId: role!.roleId })
    if (answer) done(began, answer)
    else again()
  }
  const people = roster(group).people.map(person => ({ ...person, self: false }))
  return (
    <Sheet open title={role ? `@${role.name}` : 'New role'} onClose={onClose} dismissible={!busy}
      footer={<div className="mg-actions"><Button variant="primary" busy={busy} disabled={!good || taken || stale || (!!held && held !== 'save')} onClick={() => void save()}>Save</Button></div>}>
      <div className="mg-sheet mg-stack">
        {(trouble || stale) && <Notice>{stale ? 'Someone else changed this. Nothing was saved. Close it to see the new version.' : trouble}</Notice>}
        <fieldset className="mg-lock" disabled={busy || !!held}>
          <Field label="Name"><input className="m-input" value={name} placeholder="Design" onChange={event => setName(event.target.value)} /></Field>
          {taken && <p role="alert">There is a role with that name.</p>}
          {!good && name.trim() !== '' && name.trim() !== '@' && <p role="alert">{nameRule(longNames, ROLE_NAME_LIMIT)}</p>}
          <Roster title="People" entries={people} selection={{ ids: memberIds, set: setMemberIds }} />
          <p>For Group bots, a change here counts at once. For somebody’s own bot, a person you add waits for its owner’s yes.</p>
        </fieldset>
        {role && !removing && <Button variant="ghost" disabled={busy || (!!held && held !== 'remove')} onClick={() => setRemoving(true)}>Remove role</Button>}
        {role && removing && (
          <div className="mg-stack">
            <p>People keep the Group, and lose what only @{role.name} could use.</p>
            <Button variant="danger" disabled={busy || stale} onClick={() => void remove()}>Remove @{role.name}</Button>
            {!held && <Button onClick={() => setRemoving(false)}>Cancel</Button>}
          </div>
        )}
      </div>
    </Sheet>
  )
}
