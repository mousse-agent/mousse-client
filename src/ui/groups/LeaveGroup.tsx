import { useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { unfinished, useCommand } from './command'
import type { GroupInfo, Request } from './contract'

// Unfinished departures belong to the profile that started them.
const departSlot = (profileId: string, groupId: string) => `depart:${profileId}:${groupId}`

// Members leave; only the owner deletes. Both ask once, then run as one
// frozen command that a lost reply cannot repeat.
export function LeaveGroup({ profileId, group, request, gone }: { profileId: string; group: GroupInfo; request: Request; gone(): void }) {
  const { groupId, name } = group
  const owner = group.role === 'owner'
  const [confirming, setConfirming] = useState(false)
  const command = useCommand(departSlot(profileId, groupId), request, () => gone())
  const verb = owner ? 'Delete' : 'Leave'

  return (
    <div className="mg-stack">
      {command.error && <Notice>{command.error}</Notice>}
      {command.pending && command.uncertain ? (
        <Button variant="danger" disabled={command.busy} onClick={command.retry}>Try again</Button>
      ) : confirming ? (
        <>
          <p>{owner ? `Delete ${name} for everyone? Its channels and messages go away.` : `Leave ${name}? You need a new invite to come back.`}</p>
          <Button variant="danger" disabled={command.busy || !!command.pending}
            onClick={() => command.start(owner ? 'groups.delete' : 'groups.leave', { groupId, expectedRevision: group.revision }, name)}>
            {verb} {name}
          </Button>
          <Button variant="ghost" disabled={command.busy} onClick={() => setConfirming(false)}>Cancel</Button>
        </>
      ) : (
        <Button variant="danger" onClick={() => setConfirming(true)}>{verb} Group</Button>
      )}
    </div>
  )
}

// A departure whose reply was lost stays frozen. Once its Group is gone from
// the list, only this row can confirm it.
export function UnfinishedDepartures({ profileId, listed, request, refresh }: { profileId: string; listed: string[]; request: Request; refresh(): void }) {
  const rows = unfinished(departSlot(profileId, '')).filter(({ command }) => !listed.includes(command.input.groupId))
  return <>{rows.map(({ slot, command }) => <Departure key={slot} slot={slot} label={command.label} deleting={command.method === 'groups.delete'} request={request} refresh={refresh} />)}</>
}

function Departure({ slot, label, deleting, request, refresh }: { slot: string; label?: string; deleting: boolean; request: Request; refresh(): void }) {
  const command = useCommand(slot, request, () => refresh())
  if (!command.pending) return null
  return (
    <div className="mg-stack">
      <Notice>{`${deleting ? 'Deleting' : 'Leaving'} ${label ?? 'a Group'} is not confirmed yet.`}</Notice>
      <Button disabled={command.busy} onClick={command.retry}>Try again</Button>
    </div>
  )
}
