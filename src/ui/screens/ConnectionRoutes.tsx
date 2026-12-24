import { useState, useSyncExternalStore } from 'react'
import type { AddRouteKind, AlternateRoute, PeerConnectionState, RouteEdit } from '../../net/engine/contract'
import { Plus, Trash2 } from '../components/icons'
import { Button, Field, IconButton, Notice, SectionHeading } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { DirectQuicInfo } from '../components/DirectQuicInfo'
import { errorMessage } from '../hooks/useAsync'

const KINDS: Record<AlternateRoute['kind'], string> = {
  lan: 'LAN',
  network: 'Address',
  tailnet: 'Tailscale',
  public: 'Address',
  tunnel: 'Tunnel',
  ssh: 'SSH',
  relay: 'Relay',
  quic: 'Direct QUIC',
}

const ADD_KINDS: Record<AddRouteKind, { label: string; placeholder?: string }> = {
  address: { label: 'Address', placeholder: 'computer.example:47100' },
  tunnel: { label: 'Tunnel', placeholder: 'wss://computer.example/mousse-net/1' },
  tailscale: { label: 'Tailscale address', placeholder: '100.101.102.103:47100' },
  relay: { label: 'Relay', placeholder: 'relay://…' },
  quic: { label: 'Direct QUIC' },
}

interface Props {
  identity: string
  snapshot(): ReadonlyMap<string, PeerConnectionState> | undefined
  subscribe(listener: () => void): () => void
  addRoute(kind: AddRouteKind, address: string): Promise<void>
  editRoute(id: string, edit: RouteEdit): Promise<void>
}

export function ConnectionRoutes({ identity, snapshot, subscribe, addRoute, editRoute }: Props) {
  const peer = useSyncExternalStore(subscribe, snapshot)?.get(identity)
  const routes = [...(peer?.routes ?? [])].sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0))
  const [adding, setAdding] = useState(false)
  const [kind, setKind] = useState<AddRouteKind>('address')
  const [address, setAddress] = useState('')
  const [removing, setRemoving] = useState<AlternateRoute>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [dialogError, setDialogError] = useState<string>()
  const field = ADD_KINDS[kind]

  async function change(action: () => Promise<void>, onDone?: () => void) {
    setPending(true)
    setError(undefined)
    setDialogError(undefined)
    try {
      await action()
      onDone?.()
    } catch (cause) {
      (onDone ? setDialogError : setError)(errorMessage(cause))
    } finally {
      setPending(false)
    }
  }

  function openAdd() {
    setKind('address')
    setAddress('')
    setDialogError(undefined)
    setAdding(true)
  }

  return (
    <section className="m-route-settings" aria-label="Routes">
      <SectionHeading action={<Button variant="ghost" icon={<Plus size={16} />} disabled={!peer || pending} onClick={openAdd}>Add route</Button>}>Routes</SectionHeading>
      {routes.length ? (
        <ul className="m-route-list">
          {routes.map((route) => {
            const label = KINDS[route.kind]
            const name = [label, route.host].filter(Boolean).join(' ')
            const state = !route.enabled ? 'Off' : route.active ? 'In use' : route.failure ? 'Failed' : route.proven ? 'Available' : 'Not confirmed on this network'
            return (
              <li key={route.id} className="m-route-row">
                <div className="m-route-row__text">
                  <div className="m-route-row__title">
                    <strong>{label}</strong>
                    {route.kind === 'quic' && <DirectQuicInfo />}
                    {route.automatic && <span>Automatic</span>}
                  </div>
                  {route.host && <span className="m-route-row__address">{route.host}</span>}
                  <span className="m-route-row__state" data-state={state}>
                    {state}{state === 'Failed' && route.failure ? ` · ${route.failure}` : ''}
                  </span>
                </div>
                {!route.automatic && (
                  <div className="m-route-row__controls">
                    <button type="button" className="m-route-switch" role="switch" aria-label={name}
                      aria-checked={route.enabled} disabled={pending}
                      onClick={() => void change(() => editRoute(route.id, route.enabled ? 'disable' : 'enable'))}>
                      <span className="m-route-switch__track" aria-hidden="true" />
                    </button>
                    <IconButton label={`Remove ${name}`} disabled={pending} onClick={() => { setDialogError(undefined); setRemoving(route) }}>
                      <Trash2 size={18} />
                    </IconButton>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : <p className="m-conn__line">{peer ? 'No routes.' : 'Loading…'}</p>}
      {error && <Notice>{error}</Notice>}

      <Sheet open={adding} title="Add route" onClose={() => setAdding(false)} dismissible={!pending}>
        <form className="m-route-form" onSubmit={(event) => {
          event.preventDefault()
          if (!pending) void change(() => addRoute(kind, address.trim()), () => setAdding(false))
        }}>
          <Field label="Route kind">
            <select className="m-input" value={kind} onChange={(event) => {
              setKind(event.target.value as AddRouteKind)
              setAddress('')
              setDialogError(undefined)
            }}>
              {Object.entries(ADD_KINDS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
            </select>
          </Field>
          {field.placeholder && <Field label={kind === 'relay' ? 'Relay route' : 'Address'}>
            <input className="m-input" required value={address} onChange={(event) => setAddress(event.target.value)}
              placeholder={field.placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </Field>}
          {dialogError && <Notice>{dialogError}</Notice>}
          <Button block type="submit" variant="primary" busy={pending}>Add route</Button>
        </form>
      </Sheet>

      <Sheet open={!!removing} title="Remove route?" onClose={() => setRemoving(undefined)} dismissible={!pending}>
        {removing && <div className="m-route-form">
          <p>{[KINDS[removing.kind], removing.host].filter(Boolean).join(' · ')}</p>
          {dialogError && <Notice>{dialogError}</Notice>}
          <div className="m-route-form__actions">
            <Button disabled={pending} onClick={() => setRemoving(undefined)}>Cancel</Button>
            <Button variant="danger" busy={pending} onClick={() => void change(() => editRoute(removing.id, 'remove'), () => setRemoving(undefined))}>Remove route</Button>
          </div>
        </div>}
      </Sheet>
    </section>
  )
}
