// The language of a model that comes as a download per language: its row on the Voice page, and the sheet to pick one in.
// A language that is not on the computer is downloaded there first, and then used.
import { useState } from 'react'
import { everyLocalModel, type SpeechKind, type SpeechLanguage, type SpeechOptions } from '../../connection/speech'
import { Check, Download, Languages } from '../components/icons'
import { SearchField } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { formatModelSize } from '../speech/SpeechModelSheet'
import { Row, Tile } from './parts'
import { familyInUse } from './speechNames'
import type { SpeechSetup, SpeechSetupView } from './speechSetup'

export function LanguageRow({ kind, options, view, setup }: { kind: SpeechKind; options: SpeechOptions; view: SpeechSetupView; setup: SpeechSetup }) {
  const [open, setOpen] = useState(false)
  const [find, setFind] = useState('')
  const model = familyInUse(options)
  if (!model?.languages) return null
  const used = options.selection?.modelId
  const share = ({ id }: SpeechLanguage): string => `${Math.floor((view.downloads.get(id) ?? 0) * 100)}%`
  const coming = model.languages.filter(({ id }) => view.downloads.has(id)).at(-1)
  const searched = model.languages.length > 12
  const words = find.trim().toLowerCase()
  // The one in use first, then the ones that are there, then the rest by name.
  const rank = ({ id, state }: SpeechLanguage): number => (id === used ? 0 : state.status === 'downloaded' ? 1 : 2)
  const list = model.languages.filter(({ language }) => language.toLowerCase().includes(words)).sort((a, b) => rank(a) - rank(b) || a.language.localeCompare(b.language))
  const close = () => { setOpen(false); setFind('') }
  const pick = (picked: SpeechLanguage) => {
    close()
    if (picked.id !== used) void setup.useLanguage(kind, everyLocalModel([model]).find(({ id }) => id === picked.id)!)
  }
  return (
    <>
      <Row
        lead={<Tile icon={Languages} hue={2} />}
        name="Language"
        value={coming ? `${coming.language} ${share(coming)}` : model.languages.find(({ id }) => id === used)?.language}
        menu
        expanded={open}
        onClick={() => setOpen(true)}
      />
      <Sheet open={open} title="Language" onClose={close} swipeToClose>
        {searched && <SearchField value={find} onChange={setFind} placeholder="Search languages" />}
        <ul className="s-models" aria-label="Languages" data-searched={searched || undefined}>
          {list.map((entry) => (
            <li key={entry.id} className="s-model s-model--language" data-ready={entry.state.status === 'downloaded' || undefined} data-used={entry.id === used || undefined}>
              <button type="button" className="s-model__pick" aria-current={entry.id === used || undefined} onClick={() => pick(entry)}>
                <span className="s-model__name">{entry.language}</span>
              </button>
              <span className="s-model__cell">{view.downloads.has(entry.id) ? share(entry) : entry.state.status !== 'downloaded' && entry.bytes > 0 && formatModelSize(entry.bytes)}</span>
              <span className="s-model__end" aria-hidden="true">{entry.id === used ? <Check size={18} strokeWidth={2.4} /> : entry.state.status !== 'downloaded' && <Download size={18} />}</span>
            </li>
          ))}
        </ul>
        {list.length === 0 && <p className="s-note" role="status">No match</p>}
      </Sheet>
    </>
  )
}
