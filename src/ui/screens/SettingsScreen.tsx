// Settings: one short page. What has more to it than a value (the account, devices, voice, about) opens a page of its
// own (src/ui/settings), so nothing here takes over the list.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { SpeechKind } from '../../connection/speech'
import { faceGuardTripped, faceMode, setFaceMode, subscribeFaceGuard } from '../bots/face/faceGuard'
import { LIVE_FACES } from '../bots/face/liveFaces'
import { AlertTriangle, BotActive, Check, Folder, Monitor, MonitorCog, Moon, Palette, Sun, VolumeHigh, type IconComponent } from '../components/icons'
import { Button, MousseLogo } from '../components/primitives'
import { SteerRow } from '../components/SteerRow'
import { usePlus } from '../hooks/plus'
import { useAppearance } from '../hooks/useAppearance'
import { clearMediaCache, mediaCacheBytes, onMediaCacheChange } from '../lib/mediaCache'
import { clearMediaThumbs, mediaThumbBytes } from '../lib/mediaThumbs'
import { fileSizeText } from '../lib/replyFiles'
import { reportProblem } from '../reports/reportStore'
import { AboutPage } from '../settings/AboutPage'
import { AccountCard, AccountPage } from '../settings/AccountPage'
import { DevicesPage, devicesValue, useDevices } from '../settings/DevicesPage'
import { ModelsPage } from '../settings/ModelsPage'
import { Group, Row, SettingsPage, SwitchRow, Tile } from '../settings/parts'
import { PopMenu } from '../settings/PopMenu'
import { useSpeechComputers, VoicePage } from '../settings/VoicePage'
import { useVoicePill } from '../speech/backgroundVoice'
import { useRouter, type SettingsPageName } from '../state/router'
import { ACCENT_COLORS, resolveTheme, type ThemePreference } from '../theme/appearance'
import { showToast } from '../toast/toastStore'

export function SettingsScreen({ page, nodeId, kind }: { page?: SettingsPageName; nodeId?: string; kind?: SpeechKind }) {
  switch (page) {
    case 'account': return <AccountPage />
    case 'devices': return <DevicesPage />
    case 'voice': return <VoicePage nodeId={nodeId} />
    case 'models': return nodeId ? <ModelsPage nodeId={nodeId} kind={kind ?? 'dictation'} /> : <VoicePage />
    case 'about': return <AboutPage />
    default: return <MainPage />
  }
}

function MainPage() {
  const router = useRouter()
  const plus = usePlus()
  const status = plus.api ? plus.status ?? undefined : undefined
  const { entries } = useDevices()
  const devices = devicesValue(entries)
  const open = (page: SettingsPageName) => () => router.push({ name: 'settings', page })
  return (
    <SettingsPage title="Settings">
      {/* The Plus status is read at start; until then no account card flashes. A build with no Plus has none. */}
      {status && <AccountCard status={status} />}
      <Group label="Computers">
        <Row lead={<Tile icon={Monitor} hue={2} />} name="Devices" value={devices.value} valueTone={devices.warn ? 'warning' : undefined} onClick={open('devices')} />
        <VoiceRow onClick={open('voice')} />
      </Group>
      <Group label="Appearance and replies">
        <ThemeRow />
        <AccentRow />
        <SteerRow />
        {LIVE_FACES && <FacesRow />}
      </Group>
      <Group label="App">
        <CacheRow />
        <Row lead={<Tile icon={AlertTriangle} hue={4} />} name="Report a problem" onClick={reportProblem} />
        <Row lead={<span className="s-tile s-tile--app" aria-hidden="true"><MousseLogo size={19} /></span>} name="About" value={__APP_VERSION__} onClick={open('about')} />
      </Group>
    </SettingsPage>
  )
}

/** Voice, with the computer it runs on. Not there while there is nothing to set: no computer, and no floating pill. */
function VoiceRow({ onClick }: { onClick(): void }) {
  const { computers, picked } = useSpeechComputers()
  const pill = useVoicePill()
  if (!computers.length && !pill.supported) return null
  const one = computers.length > 1 ? computers.find((device) => device.nodeId === picked) : computers[0]
  return <Row lead={<Tile icon={VolumeHigh} hue={3} />} name="Voice" value={one?.name ?? (computers.length ? 'Thread’s computer' : '')} onClick={onClick} />
}

const THEMES: Array<{ value: ThemePreference; name: string; icon: IconComponent }> = [
  { value: 'mousse-dark', name: 'Dark', icon: Moon },
  { value: 'light', name: 'Light', icon: Sun },
  { value: 'system', name: 'System', icon: MonitorCog },
]

function ThemeRow() {
  const { appearance, setAppearance } = useAppearance()
  return (
    <Row
      lead={<Tile icon={resolveTheme(appearance.theme) === 'light' ? Sun : Moon} hue={5} />}
      name="Theme"
      end={
        <span className="s-seg" role="radiogroup" aria-label="Theme">
          {THEMES.map(({ value, name, icon: Icon }) => (
            <button key={value} type="button" role="radio" aria-checked={appearance.theme === value} aria-label={name} title={name} className="s-seg__option" onClick={() => setAppearance({ theme: value })}>
              <Icon size={17} />
            </button>
          ))}
        </span>
      }
    />
  )
}

function AccentRow() {
  const { appearance, setAppearance } = useAppearance()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const now = ACCENT_COLORS.find((color) => color.value.toLowerCase() === appearance.accentColor.toLowerCase())
  return (
    <div ref={anchor} className="s-menurow">
      <Row lead={<Tile icon={Palette} hue={1} />} name="Accent" value={<><span className="m-sr-only">{now?.label ?? 'Custom'}</span><i className="s-dot" /></>} menu expanded={open} onClick={() => setOpen(true)} />
      <PopMenu open={open} label="Accent" anchor={anchor} onClose={() => setOpen(false)}>
        <div className="s-swatches" role="radiogroup" aria-label="Accent">
          {ACCENT_COLORS.map((color) => (
            <button
              key={color.id}
              type="button"
              role="radio"
              aria-checked={color === now}
              aria-label={color.label}
              title={color.label}
              className="m-swatch"
              style={{ ['--swatch' as string]: color.value }}
              onClick={() => setAppearance({ accentColor: color.value })}
            >
              {color === now && <Check size={14} strokeWidth={2.4} />}
            </button>
          ))}
        </div>
      </PopMenu>
    </div>
  )
}

/** 3D bot faces on or off, with `LIVE_FACES` only. The app turns them off by itself when they stopped it last time. */
function FacesRow() {
  const mode = useSyncExternalStore(subscribeFaceGuard, faceMode, faceMode)
  const tripped = useSyncExternalStore(subscribeFaceGuard, faceGuardTripped, faceGuardTripped)
  return (
    <SwitchRow
      lead={<Tile icon={BotActive} hue={6} />}
      name="3D bot faces"
      on={mode === 'live'}
      onChange={(on) => void setFaceMode(on ? 'live' : 'still')}
      below={tripped && <p className="s-row__note">Off because they stopped the app on this phone. An update tries again.</p>}
    />
  )
}

/** The pictures, videos and files kept on this phone so they open without downloading again (`mediaCache.ts`). */
function CacheRow() {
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
  return (
    <Row
      lead={<Tile icon={Folder} />}
      name="Media cache"
      value={bytes === undefined ? '' : bytes ? fileSizeText(bytes) : 'Empty'}
      testId="media-cache"
      end={<Button busy={clearing} disabled={bytes === 0} aria-label="Clear media cache" onClick={() => void clear()}>Clear</Button>}
    />
  )
}
