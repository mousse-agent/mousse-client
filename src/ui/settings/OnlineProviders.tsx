// The online providers a computer can listen and speak with, on its Voice page, and the sheet that gives it a key for one.
// A key goes from the box straight to that computer and is kept only there: the phone never stores, shows or logs it.
import { useEffect, useRef, useState } from 'react'
import type { SpeechConnection } from '../../connection/speech'
import { Globe, Key } from '../components/icons'
import { Button } from '../components/primitives'
import { hasProviderMark, ProviderIcon } from '../components/providerIcons'
import { SecretBox } from '../components/SecretBox'
import { Sheet } from '../components/Sheet'
import { revealAllowed } from '../lib/privateScreen'
import { showToast } from '../toast/toastStore'
import { Group, Row, Tile } from './parts'
import { PopMenu } from './PopMenu'
import { connectable, keyProblem, type SpeechProvider } from './speechProviders'
import type { SpeechSetup, SpeechSetupView } from './speechSetup'

/** Said only of a provider that can't do both. */
const USES: Record<SpeechConnection['use'], string> = { listen: 'Listening only', speak: 'Speaking only', both: '' }

const mark = (id: string, size: number) => (hasProviderMark(id) ? <ProviderIcon providerId={id} size={size} /> : <Globe size={size} />)

export function OnlineProviders({ view, setup, computerName }: { view: SpeechSetupView; setup: SpeechSetup; computerName: string }) {
  const connections = view.connections ?? []
  const [adding, setAdding] = useState(false)
  const [replacing, setReplacing] = useState<SpeechConnection>()
  const free = connectable(connections)
  // Kept while its sheet slides away.
  const [last, setLast] = useState<SpeechConnection>()
  if (replacing && replacing !== last) setLast(replacing)
  return (
    <>
      <Group title="Online models">
        {connections.map((entry) => <Provider key={entry.id} entry={entry} view={view} setup={setup} onReplace={() => setReplacing(entry)} />)}
        {free.length > 0 && <Row lead={<Tile icon={Key} hue={4} />} name="Add API key" onClick={() => setAdding(true)} />}
      </Group>
      <KeySheet open={adding} setup={setup} computerName={computerName} providers={free} onClose={() => setAdding(false)} />
      {last && <KeySheet open={!!replacing} setup={setup} computerName={computerName} providers={[last]} replace onClose={() => setReplacing(undefined)} />}
    </>
  )
}

/** What the computer would stop doing without this provider. */
function usedFor({ dictation, readAloud }: SpeechSetupView, id: string): string | undefined {
  const uses = [dictation, readAloud].map((options) => !!options && !options.runsElsewhere && options.selection?.source === 'provider' && options.selection.providerId === id)
  return uses[0] && uses[1] ? 'Used for both now' : uses[0] ? 'Listening uses it' : uses[1] ? 'Speaking uses it' : undefined
}

function Provider({ entry, view, setup, onReplace }: { entry: SpeechConnection; view: SpeechSetupView; setup: SpeechSetup; onReplace(): void }) {
  const [open, setOpen] = useState(false)
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  // A tap anywhere else takes the question back.
  useEffect(() => {
    if (!sure) return undefined
    const away = (event: Event) => { if (!(event.target instanceof Element && event.target.closest('[data-sure]'))) setSure(false) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [sure])
  const lead = <span className="s-tile" aria-hidden="true">{mark(entry.id, 17)}</span>
  // A key of Providers on the computer serves chats too: it is changed there.
  if (!entry.own) return <Row lead={lead} name={entry.label} value="From Providers" />
  const disconnect = async () => {
    setSure(false)
    setBusy(true)
    const problem = await setup.setKey(entry.id, null, false)
    setBusy(false)
    if (problem) showToast({ key: 'speech-setup', tone: 'error', message: problem })
  }
  return (
    <div ref={anchor} className="s-menurow">
      {sure || busy
        ? <Row lead={lead} name={entry.label} value={usedFor(view, entry.id)} valueTone="warning" end={<button type="button" className="s-model__sure" data-sure="" autoFocus disabled={busy} onClick={() => void disconnect()}>{busy ? 'Disconnecting' : 'Disconnect'}</button>} />
        : <Row lead={lead} name={entry.label} value={USES[entry.use]} menu expanded={open} onClick={() => setOpen(true)} />}
      <PopMenu
        open={open}
        label={entry.label}
        anchor={anchor}
        choices={[{ id: 'replace', name: 'Replace key' }, { id: 'disconnect', name: 'Disconnect' }]}
        onPick={(id) => (id === 'replace' ? onReplace() : setSure(true))}
        onClose={() => setOpen(false)}
      />
    </div>
  )
}

export function KeySheet({ open, setup, computerName, providers, replace = false, onClose, onSaved }: {
  open: boolean
  setup: SpeechSetup
  computerName: string
  /** The ones to pick from; with `replace`, the one whose key changes. */
  providers: readonly Pick<SpeechProvider, 'id' | 'label'>[]
  replace?: boolean
  onClose(): void
  onSaved?(providerId: string): void
}) {
  const [picked, setPicked] = useState<string>()
  const [key, setKey] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [choices, setChoices] = useState(providers)
  // The one just connected stays in the list while the sheet slides away.
  if (open && !busy && choices !== providers && !same(choices, providers)) setChoices(providers)
  const provider = choices.find(({ id }) => id === picked) ?? (choices.length === 1 ? choices[0] : undefined)
  const canReveal = revealAllowed()
  const clear = () => {
    setKey('')
    setShown(false)
  }
  const close = () => {
    clear()
    setProblem(undefined)
    setPicked(undefined)
    onClose()
  }
  const save = async () => {
    if (!provider || busy) return
    const wrong = keyProblem(key)
    if (wrong) return setProblem(wrong)
    setBusy(true)
    setProblem(undefined)
    setShown(false)
    const failed = await setup.setKey(provider.id, key.trim(), replace)
    setBusy(false)
    if (failed) return setProblem(failed)
    close()
    showToast({ key: 'speech-setup', message: replace ? `${provider.label} key replaced` : `${provider.label} connected` })
    onSaved?.(provider.id)
  }
  return (
    <Sheet
      open={open}
      onClose={close}
      dismissible={!busy}
      swipeToClose
      title={replace && provider ? `New ${provider.label} key` : 'Add API key'}
      footer={<Button variant="primary" block busy={busy} disabled={!provider || !key} onClick={() => void save()}>Save</Button>}
    >
      <div className="s-key">
        {!replace && (
          <div className="s-key__choices" role="radiogroup" aria-label="Provider">
            {choices.map(({ id, label }) => (
              <button key={id} type="button" role="radio" aria-checked={provider?.id === id} disabled={busy} className="m-chip" onClick={() => { if (id !== provider?.id) { clear(); setProblem(undefined) } setPicked(id) }}>{mark(id, 16)}{label}</button>
            ))}
          </div>
        )}
        {provider && (
          <SecretBox
            key={provider.id}
            value={key}
            shown={shown && canReveal}
            label={`${provider.label} API key`}
            placeholder={`${provider.label} API key`}
            disabled={busy}
            canReveal={canReveal}
            onChange={(next) => { setKey(next); setProblem(undefined) }}
            onToggle={() => setShown((now) => !now)}
            onSubmit={() => void save()}
            onLeave={clear}
          />
        )}
        {problem && <p className="s-key__problem" role="alert">{problem}</p>}
        <p className="s-note">Kept on {computerName}, for speech only</p>
      </div>
    </Sheet>
  )
}

const same = (a: readonly { id: string }[], b: readonly { id: string }[]): boolean => a.length === b.length && a.every(({ id }, at) => id === b[at]?.id)
