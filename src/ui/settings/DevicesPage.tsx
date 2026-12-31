// Settings › Devices: the paired computers and phones, how each is reached, and the account's computers this phone has
// not connected to yet.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { isEngineConnection } from '../../connection/createEngineConnection'
import { accountComputerLabel } from '../../connection/engineConnection'
import type { ComputerView } from '../../connection/computerStore'
import type { Computer } from '../../connection/types'
import { isLimited, refusalText } from '../../net/accessByPerson'
import { plusLinked, type PeerConnectionState } from '../../net/engine/contract'
import { ConnectionNotice, connectionProblem } from '../components/ConnectionNotice'
import { Laptop, Lock, Monitor, Plus, QrCode, Smartphone, type IconComponent } from '../components/icons'
import { Button, IconButton, Notice } from '../components/primitives'
import { useComputers, useComputerStores, useComputerViews, useConnection } from '../hooks/connection'
import { usePlus } from '../hooks/plus'
import { threadComputers } from '../lib/newThread'
import { useAccountComputers } from '../screens/AccountComputersScreen'
import { useRouter } from '../state/router'
import { Fold, Group, Row, SettingsPage, Tile } from './parts'

const noPeerSnapshot = () => undefined
const noPeerSubscription = () => () => undefined

const PATHS: Record<NonNullable<PeerConnectionState['path']>, string> = {
  lan: 'Local network',
  tailnet: 'Private network',
  public: 'Direct address',
  tunnel: 'Tunnel',
  quic: 'Direct QUIC',
  relay: 'Relay',
}

/** What the person has to do about a computer that does not let this phone through. */
const REASONS: Partial<Record<NonNullable<PeerConnectionState['reason']>, string>> = {
  awaiting_approval: 'Waiting for Allow',
  update_needed: 'Update needed',
  access_denied: 'Doesn’t let this phone in',
  route_not_allowed: 'Route not allowed',
}

/** How long ago a device was last there. */
export function lastSeen(device: Pick<Computer, 'lastSeenAt'>, now = Date.now()): string {
  if (!device.lastSeenAt) return 'Offline'
  const days = Math.floor((now - device.lastSeenAt) / 86_400_000)
  return days < 1 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`
}

export interface DeviceEntry {
  device: Computer
  online: boolean
  /** How it is reached, or why it is not. */
  value: string
  /** It is there, and this phone can't use it: the person may have to do something. */
  problem: boolean
  view?: ComputerView
}

/** The paired devices as Settings shows them, computers first. */
export function useDevices(): { entries?: DeviceEntry[]; error?: string } {
  const connection = useConnection()
  const computers = useComputers()
  const engine = isEngineConnection(connection)
  const peers = useSyncExternalStore(
    engine ? connection.onPeerStatesChange : noPeerSubscription,
    engine ? connection.peerSnapshot : noPeerSnapshot,
  )
  useEffect(() => connection.onComputersChange?.(computers.reload), [connection, computers.reload])
  const { data, error } = computers
  const views = useComputerViews(useMemo(() => threadComputers(data ?? []).map(({ nodeId }) => ({ nodeId, connect: false })), [data]))
  const entries = data?.map((device): DeviceEntry => {
    const peer = peers?.get(device.nodeId)
    const reason = peer?.reason ? REASONS[peer.reason] : undefined
    const online = peer ? peer.state === 'connected' : device.online
    const view = device.online ? views.get(device.nodeId) : undefined
    const lost = !!view && !!connectionProblem(device.name, view)
    return {
      device,
      online,
      value: peer?.path ? PATHS[peer.path]
        : peer?.state === 'connecting' ? 'Connecting…'
        : reason ?? (device.kind === 'computer' && !device.enrolled ? 'Not added' : online ? 'Online' : lastSeen(device)),
      problem: !!reason || lost,
      ...(view ? { view } : {}),
    }
  })
  return {
    ...(entries ? { entries: [...entries.filter(({ device }) => device.kind === 'computer'), ...entries.filter(({ device }) => device.kind === 'phone')] } : {}),
    ...(error && !data ? { error } : {}),
  }
}

/** The devices in a few words, for their row in Settings. */
export function devicesValue(entries: DeviceEntry[] | undefined): { value: string; warn: boolean } {
  const computers = (entries ?? []).filter(({ device }) => device.kind === 'computer')
  const bad = computers.filter(({ problem }) => problem).length
  if (bad) return { value: `${bad} can’t connect`, warn: true }
  const online = computers.filter((entry) => entry.online).length
  return { value: !entries ? '' : !computers.length ? 'None' : online ? `${online} online` : 'Offline', warn: false }
}

/** A device's picture: a phone, or a computer that by its name is carried around or not. */
export const deviceIcon = (name: string, kind: Computer['kind'] = 'computer'): IconComponent =>
  kind === 'phone' ? Smartphone : /laptop|book|thinkpad|surface|xps/i.test(name) ? Laptop : Monitor

export function DevicesPage() {
  const connection = useConnection()
  const router = useRouter()
  const plus = usePlus()
  const engine = isEngineConnection(connection)
  const { entries, error } = useDevices()
  const stores = useComputerStores()
  const account = useAccountComputers(plusLinked(plus.status) ? connection.accounts : undefined)
  // An account computer this phone connected to is in the list above already.
  const notConnected = entries ? (account.devices ?? []).filter((device) => !entries.some((entry) => entry.device.nodeId === device.identity)) : []
  const pair = () => router.push({ name: 'pair' })
  // The demo build has no engine: it brings made-up data for a computer's page instead.
  const hasPages = engine || 'speedDemo' in connection

  const row = ({ device, online, value, view }: DeviceEntry) => {
    const access = connection.accessTo?.(device.nodeId)
    const lost = view && connectionProblem(device.name, view)
    return (
      <Row
        key={device.nodeId}
        lead={<Tile icon={deviceIcon(device.name, device.kind)} hue={online ? 2 : 0} dot={online ? 'online' : 'offline'} />}
        name={device.name}
        value={access?.level === 'read' ? `${value} · Read-only` : value}
        tone={online ? undefined : 'dim'}
        onClick={hasPages && device.kind === 'computer' ? () => router.push({ name: 'speed', nodeId: device.nodeId, computerName: device.name }) : undefined}
        // Why this phone couldn't open a computer that is there, with a way to try again: the lists only mark its rows.
        below={<>
          {lost && <ConnectionNotice name={device.name} view={view} onRetry={() => stores?.(device.nodeId).retry()} />}
          {access?.level === 'off' && isLimited(access) && <p className="s-row__note">{refusalText(access)}</p>}
        </>}
      />
    )
  }
  const away = (entry: DeviceEntry) => !entry.online && !entry.problem && entry.value !== 'Connecting…'
  const there = (entries ?? []).filter((entry) => !away(entry))
  const gone = (entries ?? []).filter(away)
  const none = !!entries && !entries.length && !notConnected.length
  return (
    <SettingsPage
      title="Devices"
      // Pairing runs in the engine: a build without it (the demo) has none to offer.
      trailing={engine && <IconButton label="Pair a computer" onClick={pair}><Plus size={22} /></IconButton>}
    >
      {error && <Notice>{error}</Notice>}
      {there.length > 0 && <Group label="Devices">{there.map(row)}</Group>}
      {gone.length > 0 && (there.length > 0
        ? <Fold label={`${gone.length} offline`}><Group label="Offline">{gone.map(row)}</Group></Fold>
        : <Group label="Devices">{gone.map(row)}</Group>)}
      {notConnected.length > 0 && (
        <Group title="On your Mousse ID account">
          {notConnected.map((device) => {
            const name = accountComputerLabel(device)
            return (
              <Row
                key={device.identity}
                lead={<Tile icon={deviceIcon(name)} />}
                name={name}
                value={device.platform.trim()}
                end={<Button onClick={() => router.push({ name: 'accountConnect', identity: device.identity, computerName: name })} aria-label={`Connect to ${name}`}>Connect</Button>}
              />
            )
          })}
        </Group>
      )}
      {none && <p className="s-note s-note--mid">No paired computers yet</p>}
      {none && engine && <Button variant="primary" block icon={<QrCode />} onClick={pair}>Pair a computer</Button>}
      {/* Said once here, not on each row: every connection Mousse makes is end-to-end encrypted. */}
      {!none && entries && <p className="s-note s-note--mid"><Lock size={14} />End-to-end encrypted</p>}
    </SettingsPage>
  )
}
