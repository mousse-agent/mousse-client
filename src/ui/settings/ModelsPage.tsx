// Settings › Voice › Listening or Speaking: every model a computer can use for it, its own and online ones, to pick,
// download and delete there. A tap on a row does the next thing: gets a model that is not there, or uses one that is.
import { useEffect, useState, type ReactNode } from 'react'
import { everyLocalModel, type LocalModelState, type SpeechChoice, type SpeechKind, type SpeechLocalModel, type SpeechOptions } from '../../connection/speech'
import { ConnectionNotice } from '../components/ConnectionNotice'
import { Check, Download, Globe, Monitor, Plus, Trash2, X } from '../components/icons'
import { SearchField, Spinner } from '../components/primitives'
import { hasProviderMark, ProviderIcon } from '../components/providerIcons'
import { formatModelSize } from '../speech/SpeechModelSheet'
import { KeySheet } from './OnlineProviders'
import { SettingsPage } from './parts'
import { modelLanguages } from './speechNames'
import { connectable } from './speechProviders'
import { isSelected, type SpeechSetup } from './speechSetup'
import { useSpeechComputers } from './VoicePage'
import { useSpeechSetup } from './useSpeechSetup'

export interface ModelRow {
  key: string
  name: string
  /** Where it runs: the computer itself, or an online provider. */
  source: string
  sourceName?: string
  language: { text: string; count: number }
  bytes: number
  ready: boolean
  used: boolean
  choice: SpeechChoice
  local?: SpeechLocalModel
}

export type SortBy = 'name' | 'language' | 'size'
const HERE = 'here'
/** Providers that pass the words on to whoever made the model. */
const RESELLERS = new Set(['speech-openrouter', 'openrouter', 'speech-vercel', 'vercel'])

export function modelRows(options: SpeechOptions): ModelRow[] {
  const chosen = options.runsElsewhere ? null : options.selection
  const local = options.local.map((model): ModelRow => {
    // Of a model that comes per language, the one in use is the row's.
    const used = model.languages?.find(({ id }) => isSelected(chosen, { source: 'local', modelId: id })) ?? model
    const choice: SpeechChoice = { source: 'local', modelId: used.id }
    const ready = used.state.status === 'downloaded'
    return { key: `here:${model.languages ? model.label : model.id}`, name: model.label, source: HERE, language: modelLanguages(model.description), bytes: model.bytes, ready, used: ready && isSelected(chosen, choice), choice, local: { ...model, id: used.id, state: used.state } }
  })
  const online = [...options.providers, ...(options.onlyWhenPicked ?? [])].map((model): ModelRow => {
    const choice: SpeechChoice = { source: 'provider', providerId: model.providerId, modelId: model.modelId }
    return { key: `${model.providerId}:${model.modelId}`, name: model.label, source: model.providerId, sourceName: model.providerLabel, language: { text: '', count: 0 }, bytes: 0, ready: true, used: isSelected(chosen, choice), choice }
  })
  return [...local, ...online]
}

/**
 * `rows` with `words` in the name or the provider. Of a model that comes per language, the languages found are rows of
 * their own, so that a tap is about that language.
 */
export function findRows(rows: ModelRow[], words: string): ModelRow[] {
  return rows.flatMap((row) => {
    if (`${row.name} ${row.sourceName ?? ''}`.toLowerCase().includes(words)) return [row]
    return everyLocalModel(row.local?.languages ? [row.local] : []).filter(({ label }) => label.toLowerCase().includes(words)).map((local): ModelRow => {
      const ready = local.state.status === 'downloaded'
      return { ...row, key: `here:${local.id}`, name: local.label, language: { text: '', count: 1 }, bytes: local.bytes, ready, used: row.used && local.id === row.local!.id, choice: { source: 'local', modelId: local.id }, local }
    })
  })
}

/** The one in use first, then what is ready, then the rest as the computer lists them; or by one column. */
export function sortRows(rows: ModelRow[], sort?: { by: SortBy; down: boolean }): ModelRow[] {
  if (!sort) return [...rows].sort((a, b) => Number(b.used) - Number(a.used) || Number(b.ready) - Number(a.ready))
  const way = sort.down ? -1 : 1
  return [...rows].sort((a, b) => way * (sort.by === 'name' ? a.name.localeCompare(b.name) : sort.by === 'size' ? a.bytes - b.bytes : a.language.count - b.language.count || a.language.text.localeCompare(b.language.text)))
}

export function ModelsPage({ nodeId, kind }: { nodeId: string; kind: SpeechKind }) {
  const { computers, known } = useSpeechComputers()
  const computer = computers.find((device) => device.nodeId === nodeId)
  const title = kind === 'dictation' ? 'Listening' : 'Speaking'
  if (!computer) return <SettingsPage title={title}>{known && <p className="s-note">This phone can’t change that computer.</p>}</SettingsPage>
  return <SettingsPage title={title}><Models key={`${nodeId}:${kind}`} nodeId={nodeId} name={computer.name} kind={kind} /></SettingsPage>
}

function Models({ nodeId, name, kind }: { nodeId: string; name: string; kind: SpeechKind }) {
  const { view, setup, link, retry } = useSpeechSetup(nodeId)
  const options = view[kind]
  const [find, setFind] = useState('')
  const [picked, setPicked] = useState<string>()
  const [sort, setSort] = useState<{ by: SortBy; down: boolean }>()
  const [sure, setSure] = useState<string>()
  const [adding, setAdding] = useState(false)
  // A tap anywhere else takes the question back.
  useEffect(() => {
    if (!sure) return undefined
    const away = (event: Event) => { if (!(event.target instanceof Element && event.target.closest('[data-sure]'))) setSure(undefined) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [sure])

  if (!options || !setup) {
    return (
      <>
        <ConnectionNotice name={name} view={link} onRetry={retry} />
        {view.problem ? <p className="s-note" role="status">{view.problem}</p> : link.link === 'open' && <div className="m-loading m-loading--late" role="status"><Spinner size={16} /> Loading models</div>}
      </>
    )
  }

  const rows = modelRows(options)
  const online = [...new Map(rows.filter((row) => row.source !== HERE).map((row) => [row.source, row.sourceName ?? row.source]))]
  const source = picked && (picked === HERE || online.some(([id]) => id === picked)) ? picked : rows.find((row) => row.used)?.source ?? HERE
  const words = find.trim().toLowerCase()
  const list = sortRows(words ? findRows(rows, words) : rows.filter((row) => row.source === source), sort)
  const canAdd = !!view.connections && connectable(view.connections, kind).length > 0
  const hasSizes = list.some((row) => row.local)
  const provider = !words && source !== HERE ? online.find(([id]) => id === source)?.[1] : undefined
  const head = (by: SortBy, text: string, end = false) => (
    <button
      type="button"
      className="s-models__sort"
      data-end={end || undefined}
      aria-label={`Sort by ${by}`}
      aria-pressed={sort?.by === by}
      onClick={() => setSort((now) => (now?.by !== by ? { by, down: false } : now.down ? undefined : { by, down: true }))}
    >{text}{sort?.by === by && (sort.down ? ' ↓' : ' ↑')}</button>
  )
  return (
    <>
      <ConnectionNotice name={name} view={link} onRetry={retry} />
      {rows.length > 8 && <SearchField value={find} onChange={setFind} placeholder="Search models" />}
      {(online.length > 0 || canAdd) && (
        <div className="s-chips">
          <div className="s-chips__set" role="radiogroup" aria-label="Where it runs">
          <SourceChip name={name} icon={<Monitor size={16} />} count={rows.filter((row) => row.source === HERE).length} on={!words && source === HERE} onClick={() => { setFind(''); setPicked(HERE) }} />
          {online.map(([id, label]) => (
            <SourceChip key={id} name={label} icon={hasProviderMark(id) ? <ProviderIcon providerId={id} size={16} /> : <Globe size={16} />} count={rows.filter((row) => row.source === id).length} on={!words && source === id} onClick={() => { setFind(''); setPicked(id) }} />
          ))}
          </div>
          {canAdd && <button type="button" className="m-chip s-chip--add" aria-label="Add API key" onClick={() => setAdding(true)}><Plus size={15} />Key</button>}
        </div>
      )}
      {canAdd && <KeySheet open={adding} setup={setup} computerName={name} providers={connectable(view.connections!, kind)} onClose={() => setAdding(false)} onSaved={(id) => { setFind(''); setPicked(id) }} />}
      {provider && <p className="s-note"><Globe size={15} />{kind === 'dictation' ? 'Your voice goes to' : 'Replies go to'} {provider}{RESELLERS.has(source) ? ' and the model’s maker' : ''}</p>}
      <section aria-label="Models">
        <div className="s-models__head">{head('name', 'Model')}{hasSizes ? head('language', 'Lang', true) : <span />}{hasSizes ? head('size', 'Size', true) : <span />}<span /></div>
        <ul className="s-models">
          {list.map((row) => (
            <Model
              key={row.key}
              row={row}
              setup={setup}
              kind={kind}
              done={row.local && view.downloads.get(row.local.id)}
              // Found by its name, an online model says itself who gets the words: no note above the list does.
              tag={words && row.sourceName ? `${kind === 'dictation' ? 'Voice' : 'Text'} goes to ${row.sourceName}` : row.local?.recommended && !options.selection ? 'Recommended' : undefined}
              sure={sure === row.key}
              onAsk={() => setSure(row.key)}
              onAnswered={() => setSure(undefined)}
            />
          ))}
        </ul>
        {list.length === 0 && <p className="s-note" role="status">{words ? 'No match' : 'No models'}</p>}
      </section>
    </>
  )
}

function SourceChip({ name, icon, count, on, onClick }: { name: string; icon: ReactNode; count: number; on: boolean; onClick(): void }) {
  return <button type="button" role="radio" aria-checked={on} aria-label={`${name}, ${count}`} className="m-chip" onClick={onClick}>{icon}{name}<span className="s-count">{count}</span></button>
}

const failed = (state: LocalModelState | undefined): string | undefined => (state?.status === 'error' ? state.message : undefined)

function Model({ row, setup, kind, done, tag, sure, onAsk, onAnswered }: {
  row: ModelRow
  setup: SpeechSetup
  kind: SpeechKind
  /** The share downloaded, while it downloads. */
  done?: number
  tag?: string
  sure: boolean
  onAsk(): void
  onAnswered(): void
}) {
  const { local, name, ready, used } = row
  const busy = done !== undefined
  const problem = busy ? undefined : failed(local?.state)
  const percent = Math.floor((done ?? 0) * 100)
  const act = () => {
    if (busy || used) return
    if (ready) void setup.choose(kind, row.choice, name)
    else if (local) setup.download(kind, local)
  }
  return (
    <li className="s-model" data-ready={ready || undefined} data-used={used || undefined}>
      <button type="button" className="s-model__pick" aria-current={used || undefined} aria-label={used ? `${name}, in use` : ready ? `Use ${name}` : busy ? `${name}, downloading` : `Download ${name}`} onClick={act}>
        <span className="s-model__name">{name}</span>
        {problem ? <span className="s-model__tag" data-tone="danger">{problem}</span> : tag && <span className="s-model__tag">{tag}</span>}
      </button>
      <span className="s-model__cell">{row.language.text}</span>
      {sure && local ? (
        <button type="button" className="s-model__sure" data-sure="" autoFocus onClick={() => { onAnswered(); void setup.remove(kind, local) }}>Delete</button>
      ) : (
        <>
          <span className="s-model__cell">
            {busy
              ? <span className="s-bar" role="progressbar" aria-label={`Downloading ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></span>
              : local && formatModelSize(local.bytes)}
          </span>
          {busy && local ? <button type="button" className="s-model__end" aria-label={`Cancel downloading ${name}`} onClick={() => void setup.cancel(kind, local)}><X size={18} /></button>
            : used ? <span className="s-model__end" role="img" aria-label="In use"><Check size={18} strokeWidth={2.4} /></span>
            : local && ready ? <button type="button" className="s-model__end" aria-label={`Delete ${name}`} onClick={onAsk}><Trash2 size={18} /></button>
            : local ? <span className="s-model__end" aria-hidden="true"><Download size={18} /></span>
            : <span />}
        </>
      )}
    </li>
  )
}
