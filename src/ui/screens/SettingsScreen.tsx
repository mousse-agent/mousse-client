import { HiddenEmail } from '../components/HiddenEmail'
import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import { isEngineConnection } from '../../connection/createEngineConnection'
import type { Computer } from '../../connection/types'
import { speechComputerIn, useComputers, useConnection } from '../hooks/connection'
import { useAppearance } from '../hooks/useAppearance'
import { useRouter } from '../state/router'
import { ACCENT_COLORS, type ThemePreference } from '../theme/appearance'
import { Bot, Check, ChevronLeft, CircleGauge, ChevronRight, ExternalLink, Folder, Info, LogOut, MessageSquare, Mic, Monitor, Palette, QrCode, Smartphone, Trash2, UserCircle, type IconComponent } from '../components/icons'
import { Button, IconButton, MousseLogo, Notice, Segmented, StatusDot, TopBar } from '../components/primitives'
import { faceGuardTripped, faceMode, setFaceMode, subscribeFaceGuard, type FaceMode } from '../bots/face/faceGuard'
import { LIVE_FACES } from '../bots/face/liveFaces'
import { interruptByVoice, setInterruptByVoice, setSpeechComputer, speechComputer, subscribeVoicePrefs } from '../lib/voicePrefs'
import { SendModeChoice } from '../components/SendModeChoice'
import { Collapse } from '../components/Collapse'
import { showToast } from '../toast/toastStore'
import { MEDIA_CACHE_LIMIT, clearMediaCache, mediaCacheBytes, onMediaCacheChange } from '../lib/mediaCache'
import { clearMediaThumbs, mediaThumbBytes } from '../lib/mediaThumbs'
import { fileSizeText } from '../lib/replyFiles'
import { BUNDLED_CHANGELOG } from '../lib/changelog'
import { usePlus } from '../hooks/plus'
import { PlusAddressField } from '../components/PlusAddressField'
import { PLUS_DASHBOARD_URL, isHostedPlus } from '../../plus/plusAddress'
import { plusErrorText } from '../../plus/plusApi'
import type { AccountDevice, PeerConnectionState, PlusStatus, RouteEdit } from '../../net/engine/contract'
import { openLink } from '../timeline/actions'
import { useAccountComputers } from './AccountComputersScreen'
import { accountComputerLabel, type EngineMousseConnection } from '../../connection/engineConnection'
import '../theme/plus.css'

/** 3D bot faces on or off, with `LIVE_FACES` only. The app turns them off by itself when they stopped it last time. */
function BotFacesSection() {
  const mode = useSyncExternalStore(subscribeFaceGuard, faceMode, faceMode)
  const tripped = useSyncExternalStore(subscribeFaceGuard, faceGuardTripped, faceGuardTripped)
  return (
    <SettingsGroup title="Bots" icon={Bot}>
      <SettingsRow
        title="Bot faces"
        description={tripped
          ? 'Turned off because the 3D faces stopped the app on this phone. Bots show their last 3D picture instead; an update tries again.'
          : 'Off shows each bot’s last 3D picture and uses less of the phone.'}
      >
        <Segmented<FaceMode>
          label="Bot faces"
          value={mode}
          onChange={(next) => void setFaceMode(next)}
          options={[{ value: 'live', label: '3D' }, { value: 'still', label: 'Off' }]}
        />
      </SettingsRow>
    </SettingsGroup>
  )
}

/**
 * The pictures, videos and files kept on this phone so they open without downloading again (`mediaCache.ts`): how much
 * room they take, and Clear to let them all go.
 */
function StorageSection() {
  const [bytes, setBytes] = useState<number>()
  const [clearing, setClearing] = useState(false)
  useEffect(() => {
    let live = true
    const read = () => { void mediaCacheBytes().then((total) => { if (live) setBytes(total + mediaThumbBytes()) }, () => undefined) }
    read()
    const off = onMediaCacheChange(read)
    return () => {
      live = false
      off()
    }
  }, [])
  async function clear() {
    setClearing(true)
    try {
      // Posters and first pages go too, so a file kept from before shows nothing of it.
      clearMediaThumbs()
      await clearMediaCache()
      showToast({ key: 'media-cache', message: 'Media cache cleared' })
    } finally {
      setClearing(false)
    }
  }
  const used = bytes === undefined ? '' : ` Using ${fileSizeText(bytes)} of ${Math.round(MEDIA_CACHE_LIMIT / 1024 / 1024)} MB.`
  return (
    <SettingsGroup title="Storage" icon={Folder}>
      <SettingsRow
        title="Media cache"
        description={`Pictures, videos and files you sent or opened, kept so they open without downloading again.${used}`}
        testId="media-cache"
        control={<Button variant="secondary" icon={<Trash2 size={16} />} busy={clearing} disabled={bytes === 0} aria-label="Clear media cache" onClick={() => void clear()}>Clear</Button>}
      />
    </SettingsGroup>
  )
}

/**
 * Where a message sent while the agent replies goes, for every thread on this phone: the composer has no switch of its
 * own. Voice chat and dictated words follow it too. A thread's list of panels shows the same choice.
 */
function MessagesSection() {
  return (
    <SettingsGroup title="Messages" icon={MessageSquare}>
      <SettingsRow
        title="While the agent replies, send messages to"
        description="Queue waits for the reply to end. Steer joins it."
      >
        <SendModeChoice label="While the agent replies, send messages to" />
      </SettingsRow>
    </SettingsGroup>
  )
}

/**
 * Voice on this phone, as the desktop's Settings › Pill › Voice: whether speaking over a reply cuts it short, and
 * which computer turns speech into text and reads aloud. A computer that is gone shows as the thread's computer.
 */
function VoiceSection({ computers }: { computers?: Computer[] }) {
  const interrupt = useSyncExternalStore(subscribeVoicePrefs, interruptByVoice, interruptByVoice)
  const picked = speechComputerIn(useSyncExternalStore(subscribeVoicePrefs, speechComputer, speechComputer), computers)
  const choices = (computers ?? []).filter((device) => device.kind === 'computer' && device.enrolled)
  const options = [{ nodeId: null as string | null, name: 'Thread’s computer', detail: 'The computer of the open thread or bot.' }, ...choices.map((device) => ({ nodeId: device.nodeId as string | null, name: device.name, detail: lastSeen(device) }))]
  return (
    <SettingsGroup title="Voice" icon={Mic}>
      {choices.length > 0 && (
        <SettingsRow
          title="Speech runs on"
          description="Dictation, read aloud and voice chat use this computer. If it can’t help, the thread’s computer does."
        >
          <div className="m-set-choices" role="radiogroup" aria-label="Speech runs on">
            {options.map((option) => {
              const selected = option.nodeId === picked
              return (
                <button
                  key={option.nodeId ?? 'thread'}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="m-set-choice"
                  onClick={() => setSpeechComputer(option.nodeId)}
                >
                  <span className="m-set-choice__text">
                    <span className="m-set-choice__name">{option.name}</span>
                    <span className="m-set-choice__detail">{option.detail}</span>
                  </span>
                  {selected && <Check size={16} strokeWidth={2.4} aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        </SettingsRow>
      )}
      <SettingsRow
        title="Interrupt by voice"
        description="Talk over a reply to stop it."
      >
        <Segmented<'on' | 'off'>
          label="Interrupt by voice"
          value={interrupt ? 'on' : 'off'}
          onChange={(next) => setInterruptByVoice(next === 'on')}
          options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]}
        />
      </SettingsRow>
    </SettingsGroup>
  )
}

/** Settings → Advanced: what the 3D bot faces are doing on this phone, and why, in a screenshot-ready form. */
function BotFacesDiagnosticsRow() {
  // The renderer's code loads with the row, never with Settings itself (it is in a chunk of its own).
  const [text, setText] = useState('Reading…')
  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    void import('../bots/face/faceDiagnosticsText').then((module) => {
      if (!live) return
      const update = () => setText(module.currentFaceDiagnosticsLines().join('\n'))
      update()
      stop = module.subscribeFaceDiagnosticsLines(update)
    })
    return () => { live = false; stop?.() }
  }, [])
  return (
    <SettingsRow
      title="Bot faces"
      description={<span className="font-mono" style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{text}</span>}
    />
  )
}

/** Online, or when the device was last seen. */
export function lastSeen(device: Computer, now = Date.now()): string {
  if (device.online) return 'Online'
  if (!device.lastSeenAt) return 'Offline'
  const days = Math.floor((now - device.lastSeenAt) / 86_400_000)
  if (days < 1) return 'Offline · seen today'
  if (days === 1) return 'Offline · seen yesterday'
  return `Offline · seen ${days} days ago`
}

/**
 * Settings, laid out like the desktop's settings pages (mousse/src/renderer/styles/settings.css): a
 * heading per group, its rows on one subtle surface (title left, one control right, hairlines between),
 * buttons outside the surface, and the rarely needed rows behind one Advanced fold at the end.
 */
function SettingsGroup({ title, icon: Icon, label, children, after }: { title: string; icon?: IconComponent; label?: string; children?: ReactNode; after?: ReactNode }) {
  const headingId = useId()
  return (
    <section className="m-set-group" aria-labelledby={headingId}>
      <h2 id={headingId} className="m-set-group__title">{Icon && <Icon size={16} strokeWidth={1.8} aria-hidden="true" />}{title}</h2>
      {children && <div className="m-set-rows" aria-label={label}>{children}</div>}
      {after && <div className="m-set-after">{after}</div>}
    </section>
  )
}

/** One setting: a title (and a quieter line under it) on the left, one control on the right, or full width under the title. */
function SettingsRow({ title, description, leading, control, children, testId }: {
  title: ReactNode
  description?: ReactNode
  leading?: ReactNode
  control?: ReactNode
  children?: ReactNode
  testId?: string
}) {
  return (
    <div className={`m-set-row${children ? ' m-set-row--stack' : ''}`}>
      <div className="m-set-row__main">
        {leading && <span className="m-set-row__leading">{leading}</span>}
        <span className="m-set-row__text">
          <span className="m-set-row__title">{title}</span>
          {description && <span className="m-set-row__desc" data-testid={testId}>{description}</span>}
        </span>
        {control && <span className="m-set-row__control">{control}</span>}
      </div>
      {children}
    </div>
  )
}

const noPeerSnapshot = () => undefined
const noPeerSubscription = () => () => undefined

const connectionPaths: Record<NonNullable<PeerConnectionState['path']>, string> = {
  lan: 'Local network',
  tailnet: 'Private network',
  public: 'Direct address',
  tunnel: 'Tunnel',
  quic: 'Direct QUIC',
  relay: 'Relay',
}

function DeviceRoutes({ connection, identity, routes }: {
  connection: EngineMousseConnection
  identity: string
  routes: PeerConnectionState['routes']
}) {
  const [pending, setPending] = useState<string>()
  const [error, setError] = useState<string>()
  if (!routes.length) return null
  async function change(id: string, edit: RouteEdit) {
    setPending(id)
    setError(undefined)
    try {
      await connection.editRoute(identity, id, edit)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not change this route.')
    } finally {
      setPending(undefined)
    }
  }
  return (
    <details>
      <summary>Alternate routes</summary>
      {routes.map((route) => (
        <SettingsRow key={route.id} title={route.host}
          description={`${route.kind === 'network' ? 'Direct address' : route.kind === 'tunnel' ? 'Tunnel' : 'Self-hosted relay'} · ${route.enabled ? 'Enabled' : 'Disabled'}`}
          control={<>
            <Button disabled={pending !== undefined} busy={pending === route.id}
              aria-label={`${route.enabled ? 'Disable' : 'Enable'} ${route.host}`}
              onClick={() => void change(route.id, route.enabled ? 'disable' : 'enable')}>
              {route.enabled ? 'Disable' : 'Enable'}
            </Button>
            <IconButton label={`Remove ${route.host}`} disabled={pending !== undefined} onClick={() => void change(route.id, 'remove')}>
              <Trash2 size={18} />
            </IconButton>
          </>}
        />
      ))}
      {error && <Notice>{error}</Notice>}
    </details>
  )
}

/**
 * The paired computers and, signed in to Mousse ID, the account's computers this phone hasn't connected to yet (with
 * Connect on each), with Pair a computer as the way to add one.
 */
function DevicesSection({ computers }: { computers: ReturnType<typeof useComputers> }) {
  const connection = useConnection()
  const router = useRouter()
  const plus = usePlus()
  const engine = isEngineConnection(connection)
  const account = useAccountComputers(plus.status?.linked ? connection.accounts : undefined)
  const peers = useSyncExternalStore(
    engine ? connection.onPeerStatesChange : noPeerSubscription,
    engine ? connection.peerSnapshot : noPeerSnapshot,
  )
  useEffect(() => connection.onComputersChange?.(computers.reload), [connection, computers.reload])
  const [forgetting, setForgetting] = useState<string>()
  async function forget(nodeId: string) {
    if (!isEngineConnection(connection)) return
    setForgetting(nodeId)
    try {
      await connection.forgetComputer(nodeId)
      computers.reload()
    } catch (cause) {
      showToast({ key: 'forget-computer', tone: 'error', message: `Could not forget this computer: ${cause instanceof Error && cause.message ? cause.message : String(cause)}` })
    } finally {
      setForgetting(undefined)
    }
  }
  const list = computers.data ?? []
  const desktops = list.filter((device) => device.kind === 'computer')
  const phones = list.filter((device) => device.kind === 'phone')
  // An account computer this phone connected to is in the list above already.
  const notConnected = (account.devices ?? []).filter((device) => !list.some((computer) => computer.nodeId === device.identity))
  const accountRow = (device: AccountDevice) => {
    const name = accountComputerLabel(device)
    const platform = device.platform.trim()
    return (
      <SettingsRow
        key={device.identity}
        leading={<span className="m-row__icon"><Monitor /></span>}
        title={name}
        description={[platform, 'Not connected'].filter(Boolean).join(' · ')}
        control={
          <Button variant="primary" onClick={() => router.push({ name: 'accountConnect', identity: device.identity, computerName: name })} aria-label={`Connect to ${name}`}>Connect</Button>
        }
      />
    )
  }
  const row = (device: Computer) => {
    const Icon = device.kind === 'phone' ? Smartphone : Monitor
    const peer = peers?.get(device.nodeId)
    const online = peer ? peer.state === 'connected' : device.online
    const detail = peer?.path ? `Online · ${connectionPaths[peer.path]}`
      : peer?.state === 'connecting' ? 'Connecting…'
      : peer?.reason === 'awaiting_approval' ? 'Waiting for Allow'
      : peer?.reason === 'update_needed' ? 'Update needed'
      : peer?.reason === 'access_denied' ? 'Access denied'
      : device.kind === 'computer' && !device.enrolled ? `${lastSeen(device)} · not added` : lastSeen(device)
    return (
      <div key={device.nodeId}>
        <SettingsRow
          leading={<span className="m-row__icon"><Icon /><StatusDot state={online ? 'online' : 'offline'} /></span>}
          title={device.name}
          description={detail}
          control={
            engine && device.kind === 'computer' ? (
              !online ? (
                <Button variant="danger" busy={forgetting === device.nodeId} onClick={() => void forget(device.nodeId)}>Forget</Button>
              ) : <IconButton label={`Connection to ${device.name}`} onClick={() => router.push({ name: 'speed', nodeId: device.nodeId, computerName: device.name })}>
                <CircleGauge size={20} />
              </IconButton>
            ) : undefined
          }
        />
        {engine && peer && <DeviceRoutes connection={connection} identity={device.nodeId} routes={peer.routes} />}
      </div>
    )
  }
  return (
    <SettingsGroup
      title="Devices"
      icon={Monitor}
      after={
        <>
          {computers.error && !computers.data && <Notice>{computers.error}</Notice>}
          {computers.data && !list.length && !notConnected.length && <p className="m-muted">No paired computers yet.</p>}
          {/* Pairing runs in the engine: a build without it (the demo) has none to offer. */}
          {engine && <Button variant="primary" block icon={<QrCode />} onClick={() => router.push({ name: 'pair' })}>Pair a computer</Button>}
        </>
      }
    >
      {list.length > 0 && (
        <>
          {desktops.length > 0 && <div className="m-set-subrows" role="group" aria-label="Computers">{desktops.map(row)}</div>}
          {phones.length > 0 && <div className="m-set-subrows" role="group" aria-label="Phones">{phones.map(row)}</div>}
        </>
      )}
      {notConnected.length > 0 && <div className="m-set-subrows" role="group" aria-label="On your Mousse ID account">{notConnected.map(accountRow)}</div>}
    </SettingsGroup>
  )
}

/** A Plus plan in a few words, with its date when it has one (`Active · renews 1 Jan`). */
export function plusPlanText(status: Pick<PlusStatus, 'plan' | 'periodEndsAt'>, locale?: string): string | undefined {
  const date = status.periodEndsAt
    ? new Date(status.periodEndsAt * 1000).toLocaleDateString(locale, { day: 'numeric', month: 'short' })
    : undefined
  switch (status.plan) {
    case 'active': return date ? `Active · renews ${date}` : 'Active'
    case 'past_due': return 'Payment due'
    case 'cancelled': return date ? `Cancelled · ends ${date}` : 'Cancelled'
    case 'none': return 'Free'
    default: return undefined
  }
}

/**
 * Settings › Account with Mousse Plus: the account's email and plan, Manage in dashboard, and Sign out (the phone is
 * unlinked from the account, and the app goes back to its first screen unless a paired computer keeps it open). A phone
 * that came in by pairing alone can sign in from here.
 */
function PlusAccountSection({ status }: { status: PlusStatus }) {
  const plus = usePlus()
  const connection = useConnection()
  const router = useRouter()
  const [signingOut, setSigningOut] = useState(false)
  const plan = status.linked ? plusPlanText(status) : undefined

  async function signOut() {
    if (!plus.api) return
    setSigningOut(true)
    try {
      // The account shown: if a returned code switched Plus URLs meanwhile, this fails instead of signing out another.
      await plus.api.unlink(status.url)
    } catch (cause) {
      showToast({ key: 'plus-sign-out', tone: 'error', message: `Couldn’t sign out: ${plusErrorText(cause)}` })
      setSigningOut(false)
      return
    }
    await plus.refresh()
    setSigningOut(false)
    router.reset()
  }

  return (
    <SettingsGroup
      title="Account"
      icon={UserCircle}
      after={status.linked
        ? <Button variant="danger" block icon={<LogOut />} busy={signingOut} onClick={() => void signOut()}>Sign out</Button>
        : <Button variant="primary" block onClick={() => router.push({ name: 'plusSignIn' })}>Sign in with Mousse ID</Button>}
    >
      <SettingsRow
        leading={<MousseLogo size={28} />}
        title="Mousse ID"
        description={
          <span className="m-plus-card__email">
            {status.linked
              ? status.linkedAccount ? <HiddenEmail email={status.linkedAccount} /> : 'Signed in'
              : 'Not signed in · using paired computers'}
          </span>
        }
        testId="plus-account"
      />
      {plan && <SettingsRow title="Plan" control={<span className="m-set-row__value" data-testid="plus-plan">{plan}</span>} />}
      {status.linked && connection.accounts && (
        <button type="button" className="m-set-row m-set-row--link" onClick={() => router.push({ name: 'computers' })} data-testid="plus-computers">
          <span className="m-set-row__main">
            <span className="m-set-row__text">
              <span className="m-set-row__title">Your computers</span>
              <span className="m-set-row__desc">Connect to your account’s computers, no pairing needed.</span>
            </span>
            <span className="m-set-row__control"><ChevronRight size={18} aria-hidden="true" /></span>
          </span>
        </button>
      )}
      {/* The account shown is on the Plus it was linked through, not the address kept for the next sign-in. */}
      {status.linked && isHostedPlus(status.url) && (
        <button type="button" className="m-set-row m-set-row--link" onClick={() => void openLink(PLUS_DASHBOARD_URL)}>
          <span className="m-set-row__main">
            <span className="m-set-row__text">
              <span className="m-set-row__title">Manage in dashboard</span>
              <span className="m-set-row__desc">Plan, devices and account, on dash.mousse.work.</span>
            </span>
            <span className="m-set-row__control"><ExternalLink size={18} aria-hidden="true" /></span>
          </span>
        </button>
      )}
    </SettingsGroup>
  )
}

export function SettingsScreen() {
  const connection = useConnection()
  const router = useRouter()
  const { appearance, setAppearance } = useAppearance()
  const [advanced, setAdvanced] = useState(false)
  const devices = useComputers()
  const engine = isEngineConnection(connection)
  const plus = usePlus()
  const plusStatus = plus.api ? plus.status ?? undefined : undefined
  const [engineProto, setEngineProto] = useState<string>()
  useEffect(() => {
    if (!engine) return
    let live = true
    connection.engineProtocol().then((p) => { if (live) setEngineProto(p.protocol) }, () => undefined)
    return () => { live = false }
  }, [connection, engine])
  const advancedId = useId()

  return (
    <main className="m-screen">
      <TopBar leading={<IconButton label="Back" onClick={router.pop}><ChevronLeft size={22} /></IconButton>} title="Settings" />
      <div className="m-scroll" data-overscroll=""><div className="m-content m-settings">
        {/* The Plus status is read at start; until then no account card flashes. A build with no Plus has none. */}
        {plusStatus && <PlusAccountSection status={plusStatus} />}

        <DevicesSection computers={devices} />

        <SettingsGroup title="Appearance" icon={Palette}>
          <SettingsRow title="Theme">
            <Segmented<ThemePreference>
              label="Theme"
              value={appearance.theme}
              onChange={(theme) => setAppearance({ theme })}
              options={[{ value: 'mousse-dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }]}
            />
          </SettingsRow>
          <SettingsRow title="Accent">
            <div className="m-swatches" role="radiogroup" aria-label="Accent">
              {ACCENT_COLORS.map((color) => {
                const selected = color.value.toLowerCase() === appearance.accentColor.toLowerCase()
                return (
                  <button
                    key={color.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={color.label}
                    title={color.label}
                    className="m-swatch"
                    style={{ ['--swatch' as string]: color.value }}
                    onClick={() => setAppearance({ accentColor: color.value })}
                  >
                    {selected && <Check size={14} strokeWidth={2.4} />}
                  </button>
                )
              })}
            </div>
          </SettingsRow>
        </SettingsGroup>

        <MessagesSection />

        <VoiceSection computers={devices.data} />

        {LIVE_FACES && <BotFacesSection />}

        <StorageSection />

        <SettingsGroup title="About" icon={Info}>
          <SettingsRow leading={<MousseLogo size={22} />} title="Mousse for phones" control={<span className="m-set-row__value">Version {__APP_VERSION__}</span>} />
          {engineProto && <SettingsRow title="Networking engine" control={<span className="m-set-row__value font-mono">mousse-net {engineProto}</span>} />}
          {BUNDLED_CHANGELOG.length > 0 && (
            <button type="button" className="m-set-row m-set-row--link" onClick={() => router.push({ name: 'changelog' })}>
              <span className="m-set-row__main">
                <span className="m-set-row__text">
                  <span className="m-set-row__title">Changelog</span>
                  <span className="m-set-row__desc">What changed in each version.</span>
                </span>
                <span className="m-set-row__control"><ChevronRight size={18} aria-hidden="true" /></span>
              </span>
            </button>
          )}
        </SettingsGroup>

        <section className="m-set-fold">
          <button type="button" className="m-set-fold__toggle" aria-expanded={advanced} aria-controls={advancedId} onClick={() => setAdvanced((value) => !value)}>
            <span>Advanced</span>
            <ChevronRight size={16} className="m-set-fold__chevron" aria-hidden="true" />
          </button>
          <Collapse open={advanced}>
            <div id={advancedId} className="m-set-rows">
              {plus.api && plus.status && (
                <div className="m-set-row">
                  <PlusAddressField hint="For testing. Leave empty to use Mousse ID. Counts from the next sign-in." />
                </div>
              )}
              {LIVE_FACES && <BotFacesDiagnosticsRow />}
            </div>
          </Collapse>
        </section>
      </div></div>
    </main>
  )
}
