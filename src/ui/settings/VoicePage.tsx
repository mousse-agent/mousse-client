// Settings › Voice: who reads aloud and what listens, on the computer picked for speech or, with none picked, on each.
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import type { SpeechKind, SpeechOptions, SpeechSelection } from '../../connection/speech'
import type { Computer } from '../../connection/types'
import { SPEECH_SPEEDS } from '../../connection/voiceAsk'
import { isLimited } from '../../net/accessByPerson'
import { BakedBotFace } from '../bots/face/BotFace'
import { ConnectionNotice } from '../components/ConnectionNotice'
import { ChevronDown, ChevronRight, CircleGauge, Languages, MessageSquare, Mic, Monitor, PictureInPicture, Play, Stop, VolumeHigh } from '../components/icons'
import { speechComputerIn, useComputer, useComputers, useConnection } from '../hooks/connection'
import { setSpeechComputer, setVoiceValues, speechComputer, subscribeVoicePrefs, voiceValues } from '../lib/voicePrefs'
import { useVoicePill } from '../speech/backgroundVoice'
import { readAloud, useReadAloud } from '../speech/readAloud'
import { useRouter } from '../state/router'
import { showToast } from '../toast/toastStore'
import { deviceIcon } from './DevicesPage'
import { LanguageRow } from './LanguageRow'
import { OnlineProviders } from './OnlineProviders'
import { Group, MenuRow, Row, SettingsPage, SwitchRow, Tile, type Choice } from './parts'
import { PopMenu } from './PopMenu'
import { isSelected } from './speechSetup'
import { familyInUse, LANGUAGE_CHOICES, voiceMouse, voiceName } from './speechNames'
import { useSpeechSetup } from './useSpeechSetup'

const THREAD = 'thread'
const SAMPLE_KEY = 'voice-sample'

/** The computers speech can run on: ones this phone was added to and may use fully. */
export function useSpeechComputers(): { computers: Computer[]; picked: string | null; known: boolean } {
  const { data } = useComputers()
  const connection = useConnection()
  const wanted = speechComputerIn(useSyncExternalStore(subscribeVoicePrefs, speechComputer, speechComputer), data)
  const computers = (data ?? []).filter((device) => device.kind === 'computer' && device.enrolled && !isLimited(connection.accessTo?.(device.nodeId)))
  return { computers, picked: computers.some((device) => device.nodeId === wanted) ? wanted : null, known: !!data }
}

export function VoicePage({ nodeId }: { nodeId?: string }) {
  const { computers, picked, known } = useSpeechComputers()
  // Voice chat's floating pill, where the phone can show one.
  const pill = useVoicePill()
  const pillRow = pill.supported ? <SwitchRow lead={<Tile icon={PictureInPicture} hue={1} />} name="Floating pill" on={pill.on} onChange={pill.set} /> : undefined
  const only = nodeId ? computers.find((device) => device.nodeId === nodeId) : undefined
  // Leaving the page ends the sample.
  useEffect(() => () => { if (readAloud.get().activeKey?.startsWith(SAMPLE_KEY)) readAloud.stop() }, [])
  if (nodeId) {
    return (
      <SettingsPage title={only?.name ?? 'Voice'}>
        {only ? <ComputerVoice key={nodeId} computer={only} /> : known && <p className="s-note">This phone can’t change that computer.</p>}
      </SettingsPage>
    )
  }
  const several = computers.length > 1
  const one = several ? computers.find((device) => device.nodeId === picked) : computers[0]
  return (
    <SettingsPage title="Voice">
      {one ? <ComputerVoice key={one.nodeId} computer={one} runsOn={several ? <RunsOn computers={computers} picked={picked} /> : undefined} more={pillRow} />
        : several ? (
          <>
            <section className="s-glass" aria-label="Voice"><RunsOn computers={computers} picked={picked} /></section>
            <Group title="Models on each computer">{computers.map((device) => <EachComputer key={device.nodeId} computer={device} />)}</Group>
            {pillRow && <Group label="Voice chat">{pillRow}</Group>}
          </>
        ) : (
          <>
            {known && <p className="s-note">Voice runs on your computers. Pair one to use it.</p>}
            {pillRow && <Group label="Voice chat">{pillRow}</Group>}
          </>
        )}
    </SettingsPage>
  )
}

/** Which computer does the listening and speaking: one for everything, or that of the open thread. */
function RunsOn({ computers, picked }: { computers: Computer[]; picked: string | null }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const choices: Choice[] = [
    { id: THREAD, name: 'Thread’s computer', icon: MessageSquare },
    ...computers.map((device) => ({ id: device.nodeId, name: device.name, ...(device.online ? {} : { detail: 'Offline' }), icon: deviceIcon(device.name) })),
  ]
  return (
    <div ref={anchor} className="s-glass__rowline">
      <button type="button" className="s-glass__run" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
        <Monitor size={18} />
        <span className="s-row__name">Runs on</span>
        <span className="s-row__value"><span>{computers.find((device) => device.nodeId === picked)?.name ?? 'Thread’s computer'}</span></span>
        <ChevronDown size={16} className="s-row__arrow" />
      </button>
      <PopMenu open={open} label="Runs on" anchor={anchor} choices={choices} picked={picked ?? THREAD} onPick={(id) => setSpeechComputer(id === THREAD ? null : id)} onClose={() => setOpen(false)} />
    </div>
  )
}

/** The model in use in a few words: its maker's name goes, the page it opens says where it runs. */
export function modelName(options: SpeechOptions): string | undefined {
  const { selection } = options
  if (!selection) return undefined
  const own = [...options.providers, ...(options.onlyWhenPicked ?? [])].find((model) => isSelected(selection, { source: 'provider', providerId: model.providerId, modelId: model.modelId }))
  return own?.label ?? familyInUse(options)?.label ?? selection.label
}

/** What a kind is set to on its computer, as its row says it. */
function modelValue(options: SpeechOptions | undefined): { value: string; warn?: boolean } {
  if (!options) return { value: '' }
  if (options.runsElsewhere) return { value: 'Another computer' }
  const { selection } = options
  if (!selection) return { value: 'Choose' }
  if (missing(options, selection)) return { value: 'Not downloaded', warn: true }
  return { value: modelName(options)! }
}

/** The chosen model is one of the computer's own, and is not on it any more. */
const missing = (options: SpeechOptions, selection: SpeechSelection): boolean =>
  selection.source === 'local' && options.local.find((model) => model.id === selection.modelId)?.state.status === 'not-downloaded'

/** With no one computer picked: each computer, with what it listens and speaks with. One that is off is not dialled for it. */
function EachComputer({ computer }: { computer: Computer }) {
  return computer.online ? <ThereComputer computer={computer} /> : <ComputerRow computer={computer} there={false} value="Offline" />
}

function ThereComputer({ computer }: { computer: Computer }) {
  const { view, link } = useSpeechSetup(computer.nodeId)
  const there = link.link === 'open'
  const words = [view.dictation, view.readAloud].flatMap((options) => (options && !options.runsElsewhere && modelName(options)?.split(' ')[0]) || [])
  const value = there || words.length ? words.join(' · ') || (view.dictation || view.readAloud ? 'Set up' : '') : link.link === 'connecting' || link.link === 'idle' ? '' : 'Can’t connect'
  return <ComputerRow computer={computer} there={there} value={value} />
}

function ComputerRow({ computer, there, value }: { computer: Computer; there: boolean; value: string }) {
  const router = useRouter()
  return (
    <Row
      lead={<Tile icon={deviceIcon(computer.name)} hue={there ? 3 : 0} dot={there ? 'online' : 'offline'} />}
      name={computer.name}
      value={value}
      tone={there ? undefined : 'dim'}
      wholeName
      onClick={() => router.push({ name: 'settings', page: 'voice', nodeId: computer.nodeId })}
    />
  )
}

/** One computer's voice: the voice itself on the glass card, then what listens, what speaks and how fast. */
function ComputerVoice({ computer, runsOn, more }: { computer: Computer; runsOn?: ReactNode; more?: ReactNode }) {
  const router = useRouter()
  const { view, setup, link, retry } = useSpeechSetup(computer.nodeId)
  const { dictation, readAloud: reading } = view
  const openModels = (kind: SpeechKind) => () => router.push({ name: 'settings', page: 'models', nodeId: computer.nodeId, kind })
  const listens = modelValue(dictation)
  const speaks = modelValue(reading)
  const known = !!(dictation || reading)
  // Asked for by voice on this phone, else the computer's own.
  const speed = voiceValues().speed ?? reading?.speed ?? 1
  const setSpeed = (next: number) => {
    // A speed asked for by voice on this phone goes before the computer's: it follows, or this would change nothing here.
    try { if (voiceValues().speed !== undefined) setVoiceValues({ speed: next }) } catch { /* kept as it was: the computer's changes */ }
    void setup?.configure({ speed: next })
  }
  const language = dictation?.selection ? dictation.language : undefined
  return (
    <>
      <VoiceCard computer={computer} options={reading} runsOn={runsOn} openModels={openModels('readAloud')} />
      <ConnectionNotice name={computer.name} view={link} onRetry={retry} />
      {view.problem && !known && <p className="s-note" role="status">{view.problem}</p>}
      {(dictation?.shares === false || reading?.shares === false) && <p className="s-note" role="status">{computer.name} keeps its voice to itself. Turn sharing on there, in Settings, Speech.</p>}
      {known && (
        <Group label="Models">
          {dictation && <Row lead={<Tile icon={Mic} hue={5} />} name="Listening" value={listens.value} valueTone={listens.warn ? 'warning' : undefined} wholeName onClick={openModels('dictation')} />}
          {dictation && setup && <LanguageRow kind="dictation" options={dictation} view={view} setup={setup} />}
          {language !== undefined && (
            <MenuRow
              lead={<Tile icon={Languages} hue={2} />}
              name="Language"
              value={LANGUAGE_CHOICES.find(({ id }) => id === language)?.name ?? language}
              choices={LANGUAGE_CHOICES}
              picked={language}
              onPick={(id) => void setup?.configure({ language: id })}
            />
          )}
          {reading && <Row lead={<Tile icon={VolumeHigh} hue={3} />} name="Speaking" value={speaks.value} valueTone={speaks.warn ? 'warning' : undefined} wholeName onClick={openModels('readAloud')} />}
          {reading && setup && <LanguageRow kind="readAloud" options={reading} view={view} setup={setup} />}
          {reading?.selection && (
            <MenuRow
              lead={<Tile icon={CircleGauge} hue={6} />}
              name="Speed"
              value={`${speed}×`}
              choices={SPEECH_SPEEDS.map((each) => ({ id: String(each), name: `${each}×` }))}
              picked={String(speed)}
              onPick={(id) => setSpeed(Number(id))}
            />
          )}
          {more}
        </Group>
      )}
      {setup && view.connections && <OnlineProviders view={view} setup={setup} computerName={computer.name} />}
      {!known && more && <Group label="Voice chat">{more}</Group>}
    </>
  )
}

/** Read out as a sample, so a voice is heard before it is kept. */
const sampleText = (name: string): string => `Hi, I’m ${name}. This is how I read your replies.`

function VoiceCard({ computer, options, runsOn, openModels }: { computer: Computer; options?: SpeechOptions; runsOn?: ReactNode; openModels(): void }) {
  const { store } = useComputer(computer.nodeId)
  const [open, setOpen] = useState(false)
  const who = useRef<HTMLButtonElement>(null)
  const reading = useReadAloud()
  const key = `${SAMPLE_KEY}:${computer.nodeId}`
  const playing = reading.activeKey === key && reading.status !== 'idle'
  const selection = options?.selection
  const speaks = !!options && !!selection && !options.runsElsewhere && !missing(options, selection)
  const voices = options?.voices ?? []
  const named = voices.map((voice, at) => ({ ...voice, ...voiceName(voice, at) }))
  const current = named.find(({ id }) => id === options?.voice) ?? (options?.voice ? { id: options.voice, ...voiceName({ id: options.voice }) } : undefined)
  const speech = store.speech()
  const setup = useSpeechSetup(computer.nodeId).setup
  // Why a sample could not start: said once, by a toast.
  const hint = reading.hint?.key === key ? reading.hint.message : undefined
  useEffect(() => { if (hint) showToast({ key: 'voice-sample', tone: 'error', message: hint }) }, [hint])
  // The model went away meanwhile: this page shows it, so the chooser of a chat is not asked for.
  const asks = reading.chooser?.key === key
  useEffect(() => {
    if (!asks) return
    readAloud.closeChooser()
    void setup?.read()
  }, [asks, setup])
  const text = (
    <>
      <span className="s-face"><BakedBotFace look={voiceMouse(current?.id ?? 'af_nicole')} state={playing ? 'happy' : 'idle'} size={52} view="head" /></span>
      <span className="s-glass__text">
        <span className="s-glass__name"><span>{speaks ? current?.name ?? modelName(options) : 'Pick a voice'}</span>{speaks && named.length > 1 && <ChevronDown size={16} />}</span>
        {playing ? <Wave /> : <span className="s-glass__line">{speaks ? (current ? modelName(options) : `On ${computer.name}`) : `Runs on ${computer.name}`}</span>}
      </span>
    </>
  )
  const pick = (voice: string) => {
    if (!selection || !setup) return
    const choice = selection.source === 'provider' && selection.providerId
      ? { source: 'provider' as const, providerId: selection.providerId, modelId: selection.modelId }
      : { source: 'local' as const, modelId: selection.modelId }
    readAloud.stop()
    void setup.configure({ voice: { selection: choice, voice } })
  }
  // Until the computer answers there is nothing to say of its voice: only where it runs.
  if (!options) return runsOn ? <section className="s-glass" aria-label="Voice">{runsOn}</section> : null
  return (
    <section className="s-glass s-glass--voice" aria-label="Voice">
      {speaks ? (
        <div className="s-glass__main">
          {named.length > 1
            ? <button ref={who} type="button" className="s-glass__who" aria-label={`Voice: ${current?.name ?? 'choose'}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>{text}</button>
            : <div className="s-glass__who">{text}</div>}
          <button type="button" className="s-play" aria-label={playing ? 'Stop the sample' : 'Play a sample'} disabled={!speech || reading.blocked} onClick={() => readAloud.toggle(speech, key, sampleText(current?.name ?? 'your voice'))}>
            {playing ? <Stop size={17} /> : <Play size={17} />}
          </button>
          <PopMenu open={open} label="Voice" anchor={who} start choices={named.map(({ id, name, detail }) => ({ id, name, ...(detail ? { detail } : {}) }))} picked={current?.id} onPick={pick} onClose={() => setOpen(false)} />
        </div>
      ) : (
        <button type="button" className="s-glass__main" onClick={openModels}>
          <span className="s-glass__who">{text}</span>
          <ChevronRight size={17} className="s-glass__arrow" />
        </button>
      )}
      {runsOn}
    </section>
  )
}

/** Sound, drawn: a few bars that move while the sample is read. */
function Wave() {
  return (
    <span className="s-wave" role="img" aria-label="Reading a sample">
      {Array.from({ length: 22 }, (_, at) => <i key={at} style={{ '--n': at, '--a': (0.22 + 0.78 * Math.abs(Math.sin(at * 0.9) * Math.cos(at * 0.37 + 0.6))).toFixed(2) } as CSSProperties} />)}
    </span>
  )
}
