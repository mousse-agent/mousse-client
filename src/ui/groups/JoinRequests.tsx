import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { useCommand } from './command'
import type { GroupInfo, JoinRequest, Request } from './contract'

// Owners and admins approve or decline people waiting to join. Each decision
// is one frozen command; the code lets both sides confirm the same request.
export function JoinRequests({ profileId, group, request }: { profileId: string; group: GroupInfo; request: Request }) {
  const { groupId } = group
  const admin = group.role !== 'member'
  const [requests, setRequests] = useState<JoinRequest[]>()
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(group.revision)
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const page = await request('groups.pending.list', { groupId })
      if (live.current && page.groupId === groupId) setRequests(page.requests)
    } catch {
      if (live.current) setFailed(true)
    }
  }, [request, groupId])
  useEffect(() => { if (admin) void load() }, [admin, load])

  const command = useCommand(`decide:${profileId}:${groupId}`, request, result => {
    const next = (result as { revision?: unknown })?.revision
    if (typeof next === 'string') setRevision(next)
    void load()
  }, () => {
    // The Group changed underneath: read its revision again with the queue.
    void request('groups.info', { groupId }).then(info => { if (live.current) setRevision(info.revision) }, () => {})
    void load()
  })

  if (!admin) return null
  const deciding = command.pending?.input.requestId
  return (
    <section className="mg-card mg-stack" aria-label="Join requests">
      <strong>Join requests</strong>
      {command.error && <Notice>{command.error}</Notice>}
      {command.pending && command.uncertain && <Button disabled={command.busy} onClick={command.retry}>Try again</Button>}
      {failed && <Button onClick={() => void load()}>Reload requests</Button>}
      {!requests && !failed && <p role="status">Loading…</p>}
      {requests?.length === 0 && <p>No one is waiting to join.</p>}
      {requests?.filter(r => r.requestId !== deciding).map(r => (
        <div key={r.requestId} className="mg-line">
          <span>{r.displayName}</span>
          <code className="mg-code">{r.comparison}</code>
          <Button disabled={!!command.pending} aria-label={`Approve ${r.displayName}`}
            onClick={() => command.start('groups.pending.decide', { groupId, expectedRevision: revision, requestId: r.requestId, approve: true })}>Approve</Button>
          <Button variant="ghost" disabled={!!command.pending} aria-label={`Decline ${r.displayName}`}
            onClick={() => command.start('groups.pending.decide', { groupId, expectedRevision: revision, requestId: r.requestId, approve: false })}>Decline</Button>
        </div>
      ))}
    </section>
  )
}
