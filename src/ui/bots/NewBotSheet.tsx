// New bot on the phone, in the desktop NewBotDialog's steps: Look (one the owner's other bots don't wear, already
// picked), What it does (an optional name and one sentence, which Next waits for), Computer (the computers that make
// bots for this phone, online or offline, the last one used picked), Models (its Talk and Work picks on that computer's
// models, starting from the owner's last bot there), Sandbox and Devices where that computer takes them, then Review,
// whose Create bot opens the new bot's chat. Back and Next move between steps; the dots show where you are.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  BotModelGoneError,
  type BotModelEntry,
  type BotModelOption,
  type BotModelPick,
  type BotModelRows,
  type BotModelSlotKey,
  type BotSandboxNetworkKind,
  type ComputerBots,
  type ListBot,
  type NewBotChoices,
  type NewBotSandbox,
} from '../../connection/bots'
import { Sheet } from '../components/Sheet'
import { Button, ListRow, Notice, Segmented, Spinner, StatusDot } from '../components/primitives'
import { Check, Monitor, Smartphone, Sparkles } from '../components/icons'
import { ProviderIcon } from '../components/providerIcons'
import { SettingRow } from '../components/ThreadTitleBar'
import { BotLookPicker } from './face/BotLookPicker'
import { BotFace } from './face/BotFace'
import { PermissionSwitch } from './BotAboutSections'
import { BotEffortOptions, BotModelOptions, pickText, runsOnRows } from './BotRunsOn'
import { BOT_SANDBOX_NETWORK_KINDS, BOT_SANDBOX_NETWORK_NAMES, BOT_SANDBOX_NETWORK_TIPS, BOT_SANDBOX_OFF_TIP, BOT_SANDBOX_SWITCH } from './botSandbox'
import { pickDistinctLook, type KnownBotLook } from './look'
import {
  NEW_BOT_STEP_LABELS,
  canPickHost,
  defaultNewBotComputer,
  defaultNewBotRows,
  hostDetail,
  loadKnownBotHosts,
  newBotComputerRows,
  newBotSteps,
  rememberBotHost,
  saveLastBotComputer,
  type NewBotComputerRow,
  type NewBotHostState,
  type NewBotStep,
} from './newBotFlow'
import './bots.css'

/** One of the phone's computers, as Home knows it. */
export interface NewBotComputer {
  nodeId: string
  name: string
  offline: boolean
  /** Its bots while this phone is connected to it. */
  bots?: ComputerBots
  /** It lists bots for this phone. */
  hasBots?: boolean
}

export interface NewBotSheetProps {
  open: boolean
  computers: readonly NewBotComputer[]
  /** The bots listed on the phone: the first look is one none of them wears. */
  existing: readonly ListBot[]
  /** The computers to start on, first that can be picked: the last one a bot was made on, then the last one used. */
  preferred?: readonly (string | undefined)[]
  onClose(): void
  onCreated(bot: ListBot, nodeId: string): void
}

const SANDBOX_DEFAULT: NewBotSandbox = { sandbox: 'off', network: { kind: 'public' } }

/** The choices read for the computer picked: undefined while read, null from a computer without them. */
type ChoicesRead = { nodeId: string; choices: NewBotChoices | null } | { nodeId: string; error: string } | { nodeId: string; loading: true }

/** A Models row being picked: its model, then (when it has them) its level. */
type Picking = { label: string; slots: BotModelSlotKey[]; entry?: BotModelEntry; model?: BotModelOption }

export function NewBotSheet({ open, computers, existing, preferred = [], onClose, onCreated }: NewBotSheetProps) {
  const [look, setLookState] = useState<KnownBotLook>(() => pickDistinctLook(existing.map((bot) => bot.look)))
  // Anything the owner changed beyond typing (a look, a computer, a model, the sandbox, a device): Close asks first then.
  const [edited, setEdited] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const setLook = (next: KnownBotLook) => { setLookState(next); setEdited(true) }
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [current, setCurrent] = useState<NewBotStep>('look')
  const [nodeId, setNodeId] = useState<string>()
  const [pinned, setPinned] = useState(false)
  const [hosts, setHosts] = useState<ReadonlyMap<string, NewBotHostState>>(new Map())
  const [read, setRead] = useState<ChoicesRead>()
  const [rows, setRows] = useState<BotModelRows>()
  const [picking, setPicking] = useState<Picking>()
  const [sandbox, setSandbox] = useState<NewBotSandbox>(SANDBOX_DEFAULT)
  const [devices, setDevices] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // A model refused on create: said until another is picked.
  const [modelError, setModelError] = useState<string>()

  useEffect(() => {
    if (open) setError(undefined)
  }, [open])

  // Each connected computer is asked once each time New bot opens whether it makes bots for this phone.
  const askable = computers.filter((computer) => !computer.offline && computer.bots?.newBotHost)
  const asked = useRef(new WeakSet<ComputerBots>())
  const probe = useCallback((nodeId: string, bots: ComputerBots, again = false) => {
    asked.current.add(bots)
    setHosts((before) => new Map(before).set(nodeId, again ? 'checking' : before.get(nodeId) ?? 'checking'))
    bots.newBotHost!().then((host) => {
      if (host === 'ready' || host === 'needsFull') rememberBotHost(nodeId)
      setHosts((before) => new Map(before).set(nodeId, host))
    }, () => {
      setHosts((before) => new Map(before).set(nodeId, 'unknown'))
    })
  }, [])
  useEffect(() => {
    if (!open) { asked.current = new WeakSet(); return }
    for (const computer of askable) if (!asked.current.has(computer.bots!)) probe(computer.nodeId, computer.bots!)
  })

  const known = useMemo(() => (open ? loadKnownBotHosts() : new Set<string>()), [open, hosts])
  const listed = useMemo(() => newBotComputerRows(computers.map((computer): NewBotComputerRow => ({
    nodeId: computer.nodeId,
    name: computer.name,
    offline: computer.offline || !computer.bots,
    host: computer.bots?.newBotHost ? hosts.get(computer.nodeId) : computer.bots ? 'older' : undefined,
    knownHost: known.has(computer.nodeId) || !!computer.hasBots,
  }))), [computers, hosts, known])

  // The computer follows the default (the last one a bot was made on, else the last used, else the first that can be
  // picked) until one is picked here or the owner moves on from the Computer step with the one shown.
  const preferredKey = preferred.join('\n')
  // Once picked, it stays picked even while it can't take a bot: Create bot waits, and only the owner picks another.
  useEffect(() => {
    if (pinned) return
    const next = defaultNewBotComputer(listed, preferredKey.split('\n'))
    if (next !== nodeId) setNodeId(next)
  }, [listed, nodeId, preferredKey, pinned])

  const computer = computers.find((entry) => entry.nodeId === nodeId)
  const row = listed.find((entry) => entry.nodeId === nodeId)
  const ready = !!row && canPickHost(row)
  const bots = ready ? computer?.bots : undefined

  // The computer's choices, read once it can be picked; picking another starts its rows, devices and sandbox again.
  const reads = useRef(0)
  const loadChoices = useCallback(() => {
    if (!bots || !nodeId) return
    const count = ++reads.current
    // Read again for the same computer, what it offered stays shown meanwhile.
    setRead((before) => (before?.nodeId === nodeId && 'choices' in before ? before : { nodeId, loading: true }))
    const load = bots.newBotChoices ? bots.newBotChoices() : Promise.resolve(undefined)
    load.then((choices) => {
      if (count !== reads.current) return
      setRead({ nodeId, choices: choices ?? null })
      setRows((before) => before ?? (choices ? defaultNewBotRows(choices) : undefined))
    }, (failure: unknown) => {
      if (count !== reads.current) return
      setRead({ nodeId, error: failure instanceof Error ? failure.message : 'Its models couldn’t be read.' })
    })
  }, [bots, nodeId])
  // Another computer starts the rows, devices and sandbox again; the same one reconnecting keeps them.
  const draftOf = useRef(nodeId)
  useEffect(() => {
    if (draftOf.current === nodeId) return
    draftOf.current = nodeId
    setRows(undefined)
    setDevices([])
    setSandbox(SANDBOX_DEFAULT)
    setPicking(undefined)
    setModelError(undefined)
    setRead(undefined)
  }, [nodeId])
  useEffect(() => {
    loadChoices()
    return () => { reads.current += 1 }
  }, [loadChoices])

  // Opened again: what the computer offers now (its devices, its newest bot's picks); the rows picked stay. A computer
  // picked before that can't take a bot now gives way to the default again.
  const wasOpen = useRef(open)
  useEffect(() => {
    if (open && !wasOpen.current) {
      if (!ready) setPinned(false)
      loadChoices()
    }
    wasOpen.current = open
  }, [open, loadChoices, ready])

  const choicesNow = read && read.nodeId === nodeId ? read : undefined
  const choices = choicesNow && 'choices' in choicesNow ? choicesNow.choices : undefined
  // Models stays while its read failed, to say so with Try again.
  const steps = newBotSteps(choices)
  const step = steps.includes(current) ? current : 'review'
  const index = steps.indexOf(step)
  const last = step === 'review'
  const described = description.trim().length > 0
  const modelsReady = choices === null || (!!choices && (!choices.entries.length || !!rows))
  const canGo = !busy && (
    step === 'look' ? true
      : step === 'about' ? described
        : step === 'computer' ? ready
          : step === 'models' ? modelsReady && !picking
            : step === 'review' ? described && ready && modelsReady
              : true)

  const goTo = (next: NewBotStep) => { if (!busy) { setPicking(undefined); setCurrent(next) } }
  const back = () => {
    if (picking) { setPicking(picking.model ? { label: picking.label, slots: picking.slots } : undefined); return }
    if (index > 0) goTo(steps[index - 1]!)
  }

  const submit = async () => {
    if (!canGo || !bots || !nodeId || !last) return
    setBusy(true)
    setError(undefined)
    try {
      const trimmed = name.trim()
      const offered = new Set(choices?.devices.map((device) => device.node) ?? [])
      const chosen = devices.filter((device) => offered.has(device))
      const bot = await bots.create({
        look,
        description: description.trim(),
        ...(trimmed ? { name: trimmed } : {}),
        ...(choices?.entries.length && rows ? { slots: rows } : {}),
        ...(choices?.devices.length ? { access: chosen.length ? { mode: 'chosen' as const, nodes: chosen } : { mode: 'this_computer' as const } } : {}),
        ...(choices?.sandbox ? { sandbox } : {}),
      })
      saveLastBotComputer(nodeId)
      // The next New bot starts from the default computer again (this one, while it can take a bot).
      setPinned(false)
      setName('')
      setDescription('')
      setCurrent('look')
      setLookState(pickDistinctLook([...existing.map((entry) => entry.look), bot.look]))
      setEdited(false)
      setDevices([])
      setSandbox(SANDBOX_DEFAULT)
      // The next bot starts from this one's picks, as the computer has them now.
      setRows(undefined)
      loadChoices()
      onCreated(bot, nodeId)
    } catch (failure) {
      if (failure instanceof BotModelGoneError) {
        // A model gone there meanwhile: its models are read again and Models shows them.
        setRows(undefined)
        loadChoices()
        setCurrent('models')
        setModelError(failure.message)
      } else setError(failure instanceof Error ? failure.message : 'Could not make the bot.')
    } finally {
      setBusy(false)
    }
  }

  const primary = () => {
    if (last) { void submit(); return }
    if (!canGo) return
    // Past the Computer step, the computer shown stays: a slower computer answering later doesn't take its place.
    if (step === 'computer') setPinned(true)
    goTo(steps[index + 1]!)
  }
  const touched = edited || !!(name.trim() || description.trim())

  // Close (the X, a tap beside the sheet, a swipe down, Back on the first step): asks first once anything changed.
  const requestClose = () => {
    if (busy) return
    if (touched) setDiscarding(true)
    else onClose()
  }
  const discard = () => {
    setDiscarding(false)
    setName('')
    setDescription('')
    setCurrent('look')
    setLookState(pickDistinctLook(existing.map((entry) => entry.look)))
    setEdited(false)
    setPinned(false)
    setDevices([])
    setSandbox(SANDBOX_DEFAULT)
    setPicking(undefined)
    setModelError(undefined)
    setError(undefined)
    setRows(undefined)
    loadChoices()
    onClose()
  }
  // Android's back and Escape: out of a model list, else one step back, else Close.
  const goBack = () => {
    if (busy) return
    if (picking || index > 0) back()
    else requestClose()
  }
  const title = NEW_BOT_STEP_LABELS[step]

  const pickComputer = (next: string) => {
    if (busy || next === nodeId) return
    setPinned(true)
    setEdited(true)
    setNodeId(next)
  }

  const pickRow = (slots: BotModelSlotKey[], pick: BotModelPick) => {
    setRows((before) => before && { ...before, ...Object.fromEntries(slots.map((slot) => [slot, pick])) })
    setPicking(undefined)
    setModelError(undefined)
    setEdited(true)
  }
  const changeSandbox = (next: NewBotSandbox) => { setSandbox(next); setEdited(true) }

  return (
    <>
    <Sheet
      open={open}
      title="New bot"
      onClose={requestClose}
      onBack={goBack}
      swipeToClose
      dismissible={!busy}
      footer={
        <div className="bot-new__foot">
          {(index > 0 || picking) && <Button variant="ghost" disabled={busy} onClick={back}>Back</Button>}
          <Button variant="primary" disabled={!canGo} onClick={primary}>
            {last ? (busy ? <><Spinner size={14} /> Creating…</> : 'Create bot') : 'Next'}
          </Button>
        </div>
      }
    >
      <form className="bot-new" aria-busy={busy} data-step={step} onSubmit={(event) => { event.preventDefault(); primary() }}>
        <div className="bot-new__progress">
          <ol className="bot-new__dots" aria-label={`Step ${index + 1} of ${steps.length}: ${title}`}>
            {steps.map((entry, at) => (
              <li key={entry} className={at === index ? 'is-current' : at < index ? 'is-done' : undefined} aria-current={at === index ? 'step' : undefined} title={NEW_BOT_STEP_LABELS[entry]} />
            ))}
          </ol>
          <h3 className="bot-new__step-title">{title}</h3>
        </div>

        {step === 'look' && <BotLookPicker look={look} onChange={setLook} existingLooks={existing.map((bot) => bot.look)} />}

        {step === 'about' && <>
          <label htmlFor="bot-new-name">Name</label>
          <input id="bot-new-name" maxLength={60} value={name} placeholder="Optional. Leave it empty and it names itself." onChange={(event) => setName(event.target.value)} />
          <label htmlFor="bot-new-text">What should it do?</label>
          <textarea id="bot-new-text" maxLength={500} value={description} placeholder="For example: every morning, tell me which emails need a reply." onChange={(event) => setDescription(event.target.value)} />
          <p className="bot-new__hint">Change anything later by asking it.</p>
        </>}

        {step === 'computer' && <>
          <p className="bot-new__hint">The bot lives on this computer and does its work there.</p>
          {listed.length ? (
            <div className="m-list bot-new__computers" role="radiogroup" aria-label="Computer the new bot runs on">
              {listed.map((entry) => (
                <ListRow
                  key={entry.nodeId}
                  role="radio"
                  aria-checked={entry.nodeId === nodeId}
                  leading={<span className="m-row__icon"><Monitor /><StatusDot state={entry.offline ? 'offline' : 'online'} /></span>}
                  title={entry.name}
                  detail={hostDetail(entry)}
                  trailing={entry.nodeId === nodeId ? <Check size={18} /> : entry.host === 'checking' && !entry.offline ? <Spinner size={14} /> : undefined}
                  // One that didn't answer is asked again with a tap.
                  disabled={busy || !(canPickHost(entry) || (entry.host === 'unknown' && !entry.offline))}
                  onClick={() => {
                    const bots = computers.find((item) => item.nodeId === entry.nodeId)?.bots
                    if (entry.host === 'unknown' && bots?.newBotHost) probe(entry.nodeId, bots, true)
                    else pickComputer(entry.nodeId)
                  }}
                />
              ))}
            </div>
          ) : (
            <Notice tone="info">None of your computers makes bots for this phone now. Open Mousse on a computer and turn on Share bots with other devices (Settings, Devices).</Notice>
          )}
          {row && !ready && !row.offline && row.host === 'needsFull' && <Notice tone="info">Give this phone Full access to bots on {row.name} to make a bot there.</Notice>}
        </>}

        {step === 'models' && <NewBotModels
          choices={choices}
          error={choicesNow && 'error' in choicesNow ? choicesNow.error : undefined}
          rows={rows}
          picking={picking}
          onPicking={setPicking}
          onPick={pickRow}
          onRetry={loadChoices}
          computerName={computer?.name}
        />}

        {step === 'sandbox' && <>
          <p className="bot-new__hint">On {computer?.name}. Change it later in About.</p>
          <div className="bot-new__setting">
            <span>{BOT_SANDBOX_SWITCH}</span>
            <PermissionSwitch label={BOT_SANDBOX_SWITCH} checked={sandbox.sandbox === 'on'} disabled={busy} onChange={(on) => changeSandbox({ ...sandbox, sandbox: on ? 'on' : 'off' })} />
          </div>
          {sandbox.sandbox === 'off' && <p className="bot-new__hint">{BOT_SANDBOX_OFF_TIP}</p>}
          <span className="bot-new__label">Network</span>
          <Segmented<BotSandboxNetworkKind>
            label="Network"
            value={sandbox.network.kind}
            disabled={busy || sandbox.sandbox === 'off'}
            options={BOT_SANDBOX_NETWORK_KINDS.map((kind) => ({ value: kind, label: BOT_SANDBOX_NETWORK_NAMES[kind] }))}
            onChange={(kind) => changeSandbox({ ...sandbox, network: { kind } })}
          />
          <p className="bot-new__hint">{sandbox.sandbox === 'off' ? 'Applies when the sandbox is on.' : BOT_SANDBOX_NETWORK_TIPS[sandbox.network.kind]}</p>
        </>}

        {step === 'devices' && <>
          <p className="bot-new__hint">{computer?.name} and this phone always reach it. Change it later in About.</p>
          <div className="bot-new__setting is-locked">
            <span><Smartphone size={16} aria-hidden /> This phone</span>
            <PermissionSwitch label="This phone" checked disabled onChange={() => undefined} />
          </div>
          {choices?.devices.map((device) => (
            <div key={device.node} className="bot-new__setting">
              <span>
                {device.kind === 'phone' ? <Smartphone size={16} aria-hidden /> : <Monitor size={16} aria-hidden />} {device.name}
                {device.botsOff && <small>Bots are off for it on {computer?.name}, so it reaches none of them.</small>}
              </span>
              <PermissionSwitch
                label={device.name}
                checked={devices.includes(device.node)}
                disabled={busy}
                onChange={(on) => {
                  setEdited(true)
                  setDevices((before) => (on ? [...before.filter((id) => id !== device.node), device.node] : before.filter((id) => id !== device.node)))
                }}
              />
            </div>
          ))}
        </>}

        {step === 'review' && <NewBotReview
          look={look}
          name={name.trim()}
          description={description.trim()}
          computerName={computer?.name}
          choices={choices}
          rows={rows}
          sandbox={sandbox}
          devices={devices}
          onStep={goTo}
        />}

        {last && !ready && nodeId && <Notice tone="info">
          {computer?.name ?? 'The computer picked'} can’t take a new bot now. Create bot waits until it can, or{' '}
          <button type="button" className="bot-new__retry" onClick={() => goTo('computer')}>pick another computer</button>.
        </Notice>}
        {/* Models says it itself; past it, a failed read of the computer's choices shows here too, with Try again. */}
        {step !== 'models' && step !== 'computer' && choicesNow && 'error' in choicesNow && <Notice>
          {choicesNow.error} <button type="button" className="bot-new__retry" onClick={loadChoices}>Try again</button>
        </Notice>}
        {modelError && <Notice>{modelError}</Notice>}
        {error && <Notice>{error}</Notice>}
      </form>
    </Sheet>
    <Sheet open={open && discarding} title="Discard this new bot?" onClose={() => setDiscarding(false)}>
      <p className="m-sheet__lead">What you picked and wrote here is lost.</p>
      <div className="m-sheet__actions">
        <Button variant="danger" onClick={discard}>Discard</Button>
        <Button variant="ghost" onClick={() => setDiscarding(false)}>Keep editing</Button>
      </div>
    </Sheet>
    </>
  )
}

/** Models: Talk and Work (each work level apart when they differ), each opening its models, then its levels. */
function NewBotModels({ choices, error, rows, picking, onPicking, onPick, onRetry, computerName }: {
  choices: NewBotChoices | null | undefined
  error?: string
  rows: BotModelRows | undefined
  picking: Picking | undefined
  onPicking(picking: Picking | undefined): void
  onPick(slots: BotModelSlotKey[], pick: BotModelPick): void
  onRetry(): void
  computerName?: string
}) {
  if (error) {
    return <Notice>{error} <button type="button" className="bot-new__retry" onClick={onRetry}>Try again</button></Notice>
  }
  if (choices === undefined || (choices?.entries.length && !rows)) return <p className="bot-new__hint"><Spinner size={14} /> Reading the models on {computerName ?? 'the computer'}…</p>
  if (!choices || !rows) return <p className="bot-new__hint">Mousse picks its models on {computerName ?? 'the computer'}.</p>
  const entries = choices.entries
  if (picking) {
    const now = rows[picking.slots[0]!]
    if (picking.entry && picking.model) {
      return <BotEffortOptions entry={picking.entry} model={picking.model} current={now}
        onPick={(level) => onPick(picking.slots, { instanceId: picking.entry!.instanceId, model: picking.model!.id, effort: level })} />
    }
    return <BotModelOptions label={`${picking.label} model`} entries={entries} current={now} onPick={(entry, model) => {
      if (model.efforts.length) onPicking({ ...picking, entry, model })
      else onPick(picking.slots, { instanceId: entry.instanceId, model: model.id })
    }} />
  }
  return <>
    <p className="bot-new__hint">The models on {computerName ?? 'its computer'}. Talk answers you; Work does its tasks.</p>
    <div className="m-thread-settings bot-runs-on">
      {runsOnRows(rows).map((row) => {
        const pick = rows[row.slots[0]!]
        const entry = entries.find((item) => item.instanceId === pick.instanceId)
        return <SettingRow
          key={row.key}
          label={row.label}
          value={pickText(entries, pick)}
          icon={entry?.providerId ? <ProviderIcon providerId={entry.providerId} size={24} /> : <Sparkles size={24} />}
          onClick={() => onPicking({ label: row.label, slots: row.slots })}
        />
      })}
    </div>
  </>
}

/** Review: everything Create bot sends, each line opening its step. */
function NewBotReview({ look, name, description, computerName, choices, rows, sandbox, devices, onStep }: {
  look: KnownBotLook
  name: string
  description: string
  computerName?: string
  choices: NewBotChoices | null | undefined
  rows: BotModelRows | undefined
  sandbox: NewBotSandbox
  devices: readonly string[]
  onStep(step: NewBotStep): void
}) {
  const entries = choices?.entries ?? []
  const named = choices?.devices.filter((device) => devices.includes(device.node)).map((device) => device.name) ?? []
  const lines: Array<{ step: NewBotStep; term: string; value: string }> = [
    { step: 'about', term: 'Name', value: name || 'It names itself' },
    { step: 'about', term: 'What it does', value: description || 'Not written yet' },
    { step: 'computer', term: 'Computer', value: computerName ?? 'None picked' },
    ...(rows && entries.length ? runsOnRows(rows).map((row) => ({ step: 'models' as const, term: row.label, value: pickText(entries, rows[row.slots[0]!]) })) : []),
    ...(choices?.sandbox ? [{ step: 'sandbox' as const, term: 'Sandbox', value: sandbox.sandbox === 'on' ? `On · ${BOT_SANDBOX_NETWORK_NAMES[sandbox.network.kind]}` : 'Off' }] : []),
    ...(choices?.devices.length ? [{ step: 'devices' as const, term: 'Devices', value: ['This phone', ...named].join(', ') }] : []),
  ]
  return <>
    <div className="bot-new__review-face"><BotFace look={look} state="idle" size={72} view="head" still /></div>
    <ul className="bot-new__review" aria-label="New bot">
      {lines.map((line) => (
        <li key={`${line.step}-${line.term}`}>
          <button type="button" className="bot-new__review-row" aria-label={`${line.term}: ${line.value}. Change`} onClick={() => onStep(line.step)}>
            <span className="bot-new__review-term">{line.term}</span>
            <span className="bot-new__review-value">{line.value}</span>
          </button>
        </li>
      ))}
    </ul>
    <p className="bot-new__hint">Change anything later by asking it.</p>
  </>
}
