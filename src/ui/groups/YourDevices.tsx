import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { useCommand } from './command'
import type { DeviceEntry, GroupInfo, Request } from './contract'

function formatAdded(addedAt?: number) {
  if (typeof addedAt !== 'number' || !Number.isFinite(addedAt) || addedAt <= 0) return null
  const ms = addedAt > 1e12 ? addedAt : addedAt * 1000
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

/** Also the label of a revoke of this device. */
const CURRENT = 'this device'
/** What a device is called, as on the computer. */
const nameOf = ({ current, deviceId }: DeviceEntry) => (current ? CURRENT : `device ${deviceId.slice(0, 8)}`)
/** A refusal of `list`: this client keeps no devices for the person here, so nothing is shown. Anything else is tried again. */
const REFUSED = new Set(['unsupported', 'unknown_method', 'not_supported', 'method_not_found', 'access_denied', 'not_found'])

// The person's own devices in a Group, hosted or private, where the client answers `list`. They can revoke one with a
// frozen opId command. Waiting `requests` are not shown: the phone has no action to approve one.
export function YourDevices({ profileId, group, request, gone }: {
  profileId: string; group: GroupInfo; request: Request
  /** This device was revoked from here: the Group is no longer this device's. */
  gone(): void
}) {
  const { groupId } = group
  const [devices, setDevices] = useState<DeviceEntry[]>()
  const [failed, setFailed] = useState(false)
  const [refused, setRefused] = useState(false)
  const [revision, setRevision] = useState(group.revision)
  const [confirming, setConfirming] = useState<string>()
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])

  const load = useCallback(async () => {
    setFailed(false)
    try {
      const page = await request('groups.devices', { action: 'list', groupId })
      if (live.current && page.groupId === groupId) setDevices((page.devices ?? []).filter(d => !d.revoked).sort((a, b) => Number(b.current) - Number(a.current)))
    } catch (reason) {
      if (!live.current) return
      if (REFUSED.has((reason as { code?: string } | null)?.code ?? '')) setRefused(true)
      else setFailed(true)
    }
  }, [request, groupId])
  useEffect(() => { void load() }, [load])

  const command = useCommand(`devices:${profileId}:${groupId}`, request, (result, done) => {
    // Also when Try again confirms it: the frozen command, not the list now shown, says which device it was.
    if (done.label === CURRENT) return gone()
    const next = (result as { revision?: unknown })?.revision
    if (typeof next === 'string') setRevision(next)
    setConfirming(undefined)
    void load()
  }, () => {
    void request('groups.info', { groupId }).then(info => { if (live.current) setRevision(info.revision) }, () => {})
    void load()
  })

  const revoking = command.pending?.input.deviceId
  if (refused && !command.pending) return null
  return (
    <section className="mg-card mg-stack" aria-label="Your devices">
      <strong>Your devices</strong>
      {command.error && <Notice>{command.error}</Notice>}
      {command.pending && command.uncertain && <Button disabled={command.busy} onClick={command.retry}>Try again</Button>}
      {failed && <Button onClick={() => void load()}>Reload devices</Button>}
      {!devices && !failed && <p role="status">Loading…</p>}
      {devices?.length === 0 && <p>No active devices found.</p>}
      {devices?.filter(d => d.deviceId !== revoking).map(d => {
        const added = formatAdded(d.addedAt), name = nameOf(d)
        return (
          <div key={d.deviceId} className="mg-row">
            <span className="mg-name">
              {name[0]!.toUpperCase() + name.slice(1)}
              {added && <small>Added {added}</small>}
            </span>
            {confirming === d.deviceId ? (
              <>
                {d.current && <p>This takes this phone out of the Group. What it shows of the Group goes from it, and it has to
                  be added again to come back.</p>}
                <Button variant="danger" disabled={command.busy || !!command.pending}
                  aria-label={`Confirm: revoke ${name}`}
                  onClick={() => command.start('groups.devices', {
                    action: 'revoke', groupId, expectedRevision: revision, deviceId: d.deviceId,
                  }, d.current ? CURRENT : undefined)}>Revoke</Button>
                <Button variant="ghost" disabled={command.busy} onClick={() => setConfirming(undefined)}>Cancel</Button>
              </>
            ) : (
              <Button variant="ghost" disabled={!!command.pending}
                aria-label={`Revoke ${name}`}
                onClick={() => setConfirming(d.deviceId)}>Revoke</Button>
            )}
          </div>
        )
      })}
    </section>
  )
}
