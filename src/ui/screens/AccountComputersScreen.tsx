// The computers of this phone's Mousse Plus account, reached with no pairing (docs/mousse-net-bridge-contract.md,
// "Account computers"). The list offers Connect on each; connecting asks the computer, whose owner chooses Allow there
// the first time. Until then the phone waits, asking again every few seconds, and shows its short device ID to compare
// with the one on the computer's prompt.
import { useCallback, useEffect, useRef, useState } from 'react'
import { HiddenEmail } from '../components/HiddenEmail'
import type { AccountDevice } from '../../net/engine/contract'
import { accountComputerLabel } from '../../connection/engineConnection'
import {
  accountConnectState,
  groupedShortId,
  type AccountComputersApi,
  type AccountConnectState,
} from '../../connection/accountComputers'
import { Button, IconButton, MousseLogo, Notice, Spinner, StatusDot, TopBar } from '../components/primitives'
import { AlertTriangle, ChevronLeft, CircleCheck, CircleX, Monitor, RefreshCw, WifiOff } from '../components/icons'
import { useBackLayer } from '../state/backLayers'
import '../theme/plus.css'

/** What a list row says of a computer: its platform, and where connecting to it stands when it does. */
function rowDetail(device: AccountDevice, state: AccountConnectState | undefined): string {
  const platform = device.platform.trim()
  const where = state === undefined ? undefined : {
    connected: 'Connected',
    connecting: 'Connecting…',
    waiting: 'Waiting for Allow',
    declined: 'Declined',
    offline: 'Offline',
    update: 'Needs an update',
  }[state]
  return [platform, where].filter(Boolean).join(' · ')
}

/**
 * Follows the account's computers and their states, read again whenever the engine says something changed. Without
 * `accounts` (not signed in to Mousse ID) there are none to follow.
 */
export function useAccountComputers(accounts: AccountComputersApi | undefined) {
  const [devices, setDevices] = useState<AccountDevice[]>()
  const [error, setError] = useState<string>()
  const [, setTick] = useState(0)
  const read = useRef(0)
  const load = useCallback(async () => {
    const mine = ++read.current
    if (!accounts) {
      setDevices(undefined)
      setError(undefined)
      return
    }
    try {
      const next = await accounts.devices()
      if (mine !== read.current) return
      setDevices(next)
      setError(undefined)
    } catch (cause) {
      if (mine === read.current) setError(cause instanceof Error && cause.message ? cause.message : 'Couldn’t read your computers.')
    }
  }, [accounts])
  useEffect(() => {
    void load()
    if (!accounts) return
    return accounts.onChange(() => {
      setTick((n) => n + 1)
      void load()
    })
  }, [accounts, load])
  return { devices, error, load }
}

export interface AccountComputerListProps {
  accounts: AccountComputersApi
  /** The account's email, shown under the heading scrambled and blurred until its eye is tapped. */
  email?: string
  onConnect(identity: string, name: string): void
  /** Pair with a code instead; absent where pairing isn't offered. */
  onPair?(): void
}

/** The account's computers with Connect on each, the empty state, and Pair with a code instead. */
export function AccountComputerList({ accounts, email, onConnect, onPair }: AccountComputerListProps) {
  const { devices, error, load } = useAccountComputers(accounts)
  const [refreshing, setRefreshing] = useState(false)
  async function refresh() {
    setRefreshing(true)
    try {
      await accounts.refresh()
    } catch {
      /* The list read below says what it can. */
    }
    await load()
    setRefreshing(false)
  }
  const pair = onPair && <button type="button" className="m-plus__link" onClick={onPair}>Pair with a code instead</button>

  if (!devices) {
    return (
      <div className="m-account-computers" aria-busy={!error}>
        {error ? <><Notice>{error}</Notice><Button onClick={() => void refresh()}>Try again</Button></> : <Spinner label="Loading your computers" />}
      </div>
    )
  }
  if (!devices.length) {
    return (
      <div className="m-account-computers m-account-computers--empty" data-testid="account-computers-empty">
        <div className="m-plus__text">
          <h2>No computers yet.</h2>
          <p>Sign in on your computer in Mousse → Settings → Devices.</p>
        </div>
        <Button block icon={<RefreshCw size={18} />} busy={refreshing} onClick={() => void refresh()}>Refresh</Button>
        {pair}
      </div>
    )
  }
  return (
    <div className="m-account-computers" data-testid="account-computers">
      {email && <p className="m-account-computers__email"><HiddenEmail email={email} /></p>}
      <ul className="m-account-computers__list" aria-label="Your computers">
        {devices.map((device) => {
          const kept = accounts.has(device.identity)
          const state = kept ? accountConnectState(accounts.status(device.identity)) : undefined
          const name = accountComputerLabel(device)
          return (
            <li key={device.identity} className="m-account-computers__row">
              <span className="m-row__icon"><Monitor size={22} />{state && <StatusDot state={state === 'connected' ? 'online' : state === 'waiting' || state === 'connecting' ? 'waiting' : 'offline'} />}</span>
              <span className="m-account-computers__text">
                <span className="m-account-computers__name">{name}</span>
                <span className="m-account-computers__detail">{rowDetail(device, state)}</span>
              </span>
              {state !== 'connected' && (
                <Button variant="primary" onClick={() => onConnect(device.identity, name)} aria-label={`Connect to ${name}`}>Connect</Button>
              )}
            </li>
          )
        })}
      </ul>
      <p className="m-account-computers__note">For the first connection, you’ll need to approve this phone on your computer.</p>
      {pair}
    </div>
  )
}

/** Settings › Your computers: the list on a screen of its own. */
export function AccountComputersScreen(props: AccountComputerListProps & { onBack(): void }) {
  const { onBack, ...list } = props
  return (
    <main className="m-screen m-plus">
      <TopBar title="Your computers" leading={<IconButton label="Back" onClick={onBack}><ChevronLeft size={22} /></IconButton>} />
      <div className="m-plus__body">
        <div className="m-plus__panel"><AccountComputerList {...list} /></div>
      </div>
    </main>
  )
}

export interface AccountConnectScreenProps {
  accounts: AccountComputersApi
  identity: string
  name: string
  /** Connected: on to the computer. */
  onDone(): void
  /** Cancelled or given up: back to the list. */
  onBack(): void
}

/**
 * How long a computer stays out of reach before the screen stops promising it is only offline: a few of the engine's
 * tries (2, 4 and 8 s apart). A phone the owner blocked looks the same at the relay.
 */
export const OFFLINE_HINT_MS = 15_000

/** Whether `offline` has held for [`OFFLINE_HINT_MS`] without a break. */
function useLongOffline(offline: boolean): boolean {
  const [long, setLong] = useState(false)
  useEffect(() => {
    setLong(false)
    if (!offline) return undefined
    const timer = setTimeout(() => setLong(true), OFFLINE_HINT_MS)
    return () => clearTimeout(timer)
  }, [offline])
  return long
}

/** Follows one account computer's state from the engine. */
function useConnectState(accounts: AccountComputersApi, identity: string): AccountConnectState {
  const read = useCallback(() => accountConnectState(accounts.status(identity)), [accounts, identity])
  const [state, setState] = useState(read)
  useEffect(() => {
    setState(read())
    return accounts.onChange(() => setState(read()))
  }, [accounts, read])
  return state
}

/** Connecting to one account computer: waiting for Allow, declined, offline, needs an update, or connected. */
export function AccountConnectScreen({ accounts, identity, name, onDone, onBack }: AccountConnectScreenProps) {
  const state = useConnectState(accounts, identity)
  const [shortId, setShortId] = useState<string>()
  const [failure, setFailure] = useState<string>()
  const [leaving, setLeaving] = useState(false)
  const longOffline = useLongOffline(state === 'offline')

  const connect = useCallback(async () => {
    setFailure(undefined)
    try {
      await accounts.connect(identity, name)
    } catch (cause) {
      setFailure(cause instanceof Error && cause.message ? cause.message : 'Couldn’t start connecting.')
    }
  }, [accounts, identity, name])

  // Once on open: a computer already connected stays as it is.
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    if (!accounts.has(identity) || accountConnectState(accounts.status(identity)) !== 'connected') void connect()
    accounts.shortId().then(setShortId, () => undefined)
  }, [accounts, identity, connect])

  async function cancel() {
    setLeaving(true)
    await accounts.disconnect(identity).catch(() => undefined)
    onBack()
  }

  // Android's Back leaves as the Back icon does: while not connected, it stops asking.
  useBackLayer(true, () => (state === 'connected' ? onBack() : void cancel()))

  const cancelLink = <button type="button" className="m-plus__link m-plus__link--accent" disabled={leaving} onClick={() => void cancel()}>Cancel</button>
  const back = <IconButton label="Back" onClick={() => (state === 'connected' ? onBack() : void cancel())}><ChevronLeft size={22} /></IconButton>

  let body
  if (failure) {
    body = (
      <>
        <div className="m-plus__done m-plus__done--bad" aria-hidden="true"><AlertTriangle size={48} /></div>
        <Heading title={`Couldn’t connect to ${name}`} text={failure} />
        <Button variant="primary" block onClick={() => void connect()}>Try again</Button>
        {cancelLink}
      </>
    )
  } else if (state === 'connected') {
    body = (
      <>
        <div className="m-plus__done" aria-hidden="true"><CircleCheck size={56} /></div>
        <Heading title="You’re connected" text={`You can now use ${name} from this phone.`} />
        <Button variant="primary" block onClick={onDone}>Done</Button>
      </>
    )
  } else if (state === 'waiting') {
    body = (
      <>
        <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={64} /></div>
        <Heading title={`Waiting for ${name} to allow this phone`} text={`On ${name}, Mousse asks whether to allow this phone.`} />
        <div className="m-plus__code" data-testid="account-short-id">
          <span className="m-plus__code-url">This phone’s ID</span>
          <span className="m-plus__code-value m-account-connect__id">{shortId ? groupedShortId(shortId) : '…'}</span>
        </div>
        <p className="m-account-connect__hint">Choose Allow on {name} only if it shows this ID.</p>
        <div className="m-plus__waiting"><Spinner size={18} /><span>Waiting for Allow…</span></div>
        {cancelLink}
      </>
    )
  } else if (state === 'declined') {
    body = (
      <>
        <div className="m-plus__done m-plus__done--bad" aria-hidden="true"><CircleX size={56} /></div>
        <Heading title="Request declined" text={`${name} didn’t allow this phone.`} />
        <Button variant="primary" block onClick={() => void connect()}>Ask again</Button>
        <button type="button" className="m-plus__link" disabled={leaving} onClick={() => void cancel()}>Back to your computers</button>
      </>
    )
  } else if (state === 'offline') {
    body = (
      <>
        <div className="m-plus__done m-plus__done--muted" aria-hidden="true"><WifiOff size={48} /></div>
        {longOffline ? (
          <>
            {/* The relay refuses a blocked phone as it does an offline computer: the screen says both. */}
            <Heading title={`Can’t reach ${name}`} text="It may be offline, or the owner declined this phone." />
            <Button variant="primary" block disabled={leaving} onClick={() => void cancel()}>Stop trying</Button>
            <button type="button" className="m-plus__link" disabled={leaving} onClick={onBack}>Back to your computers</button>
          </>
        ) : (
          <>
            <Heading title={`Can’t reach ${name}`} text={`Make sure Mousse is open on ${name} and it’s online.`} />
            <div className="m-plus__waiting"><Spinner size={18} /><span>Trying again…</span></div>
            {cancelLink}
          </>
        )}
      </>
    )
  } else if (state === 'update') {
    body = (
      <>
        <div className="m-plus__done m-plus__done--muted" aria-hidden="true"><AlertTriangle size={48} /></div>
        <Heading title={`${name} needs an update`} text={`Update Mousse on ${name}, then try again.`} />
        <Button variant="primary" block onClick={() => void connect()}>Try again</Button>
        <button type="button" className="m-plus__link" disabled={leaving} onClick={() => void cancel()}>Back to your computers</button>
      </>
    )
  } else {
    body = (
      <>
        <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={64} /></div>
        <Heading title={`Connecting to ${name}…`} />
        <Spinner size={22} label={`Connecting to ${name}`} />
        {cancelLink}
      </>
    )
  }

  return (
    <main className="m-screen m-plus">
      <TopBar title="Connect" leading={back} />
      <div className="m-plus__body">
        <div className="m-plus__panel" aria-live="polite" data-state={failure ? 'failed' : state}>{body}</div>
      </div>
    </main>
  )
}

function Heading({ title, text }: { title: string; text?: string }) {
  return (
    <div className="m-plus__text">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
    </div>
  )
}
