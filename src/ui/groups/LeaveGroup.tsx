import { useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { useCommand } from './command'
import type { GroupInfo, Request } from './contract'

// Members leave; only the owner deletes. Both ask once, then run as one
// frozen command that a lost reply cannot repeat.
export function LeaveGroup({ group, request, gone }: { group: GroupInfo; request: Request; gone(): void }) {
  const { groupId, name } = group
  const owner = group.role === 'owner'
  const [confirming, setConfirming] = useState(false)
  const command = useCommand('depart:' + groupId, request, () => gone())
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
            onClick={() => command.start(owner ? 'groups.delete' : 'groups.leave', { groupId, expectedRevision: group.revision })}>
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
