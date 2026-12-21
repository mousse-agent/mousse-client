import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { useCommand } from './command'
import type { DeviceEntry, GroupInfo, Request } from './contract'

function shortId(deviceId: string) {
  return deviceId.length > 8 ? deviceId.slice(0, 8) : deviceId
}

function formatAdded(addedAt?: number) {
  if (typeof addedAt !== 'number' || !Number.isFinite(addedAt) || addedAt <= 0) return null
  const ms = addedAt > 1e12 ? addedAt : addedAt * 1000
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

// Hosted Groups bind each device via Mousse ID. Members can inspect and revoke
// their own devices here using a frozen opId command that works under manageV1.
export function YourDevices({ profileId, group, request }: { profileId: string; group: GroupInfo; request: Request }) {
  const { groupId } = group
  const [devices, setDevices] = useState<DeviceEntry[]>()
  const [failed, setFailed] = useState(false)
  const [revision, setRevision] = useState(group.revision)
  const [confirming, setConfirming] = useState<string>()
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const page = await request('groups.devices', { action: 'list', groupId })
      if (live.current && page.groupId === groupId) setDevices((page.devices ?? []).filter(d => !d.revoked))
    } catch {
      if (live.current) setFailed(true)
    }
  }, [request, groupId])
  useEffect(() => { void load() }, [load])

  const command = useCommand(`devices:${profileId}:${groupId}`, request, result => {
    const next = (result as { revision?: unknown })?.revision
    if (typeof next === 'string') setRevision(next)
    setConfirming(undefined)
    void load()
  }, () => {
    void request('groups.info', { groupId }).then(info => { if (live.current) setRevision(info.revision) }, () => {})
    void load()
  })

  const revoking = command.pending?.input.deviceId
  return (
    <section className="mg-card mg-stack" aria-label="Your devices">
      <strong>Your devices</strong>
      {command.error && <Notice>{command.error}</Notice>}
      {command.pending && command.uncertain && <Button disabled={command.busy} onClick={command.retry}>Try again</Button>}
      {failed && <Button onClick={() => void load()}>Reload devices</Button>}
      {!devices && !failed && <p role="status">Loading…</p>}
      {devices?.length === 0 && <p>No active devices found.</p>}
      {devices?.filter(d => d.deviceId !== revoking).map(d => {
        const added = formatAdded(d.addedAt)
        return (
          <div key={d.deviceId} className="mg-row">
            <span className="mg-name">
              <code className="mg-code">{shortId(d.deviceId)}</code>{d.current ? ' (this device)' : ''}
              {added && <small>Added {added}</small>}
            </span>
            {confirming === d.deviceId ? (
              <>
                <Button variant="danger" disabled={command.busy || !!command.pending}
                  aria-label={`Confirm revoke ${shortId(d.deviceId)}`}
                  onClick={() => command.start('groups.devices', {
                    action: 'revoke', groupId, expectedRevision: revision, deviceId: d.deviceId,
                  })}>Revoke</Button>
                <Button variant="ghost" disabled={command.busy} onClick={() => setConfirming(undefined)}>Cancel</Button>
              </>
            ) : (
              <Button variant="ghost" disabled={!!command.pending}
                aria-label={`Revoke ${shortId(d.deviceId)}`}
                onClick={() => setConfirming(d.deviceId)}>Revoke</Button>
            )}
          </div>
        )
      })}
    </section>
  )
}
