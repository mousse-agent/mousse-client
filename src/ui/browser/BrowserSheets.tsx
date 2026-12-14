// The page's own questions, answered from the phone: its alert, confirm, prompt or leave-page dialog (the desktop
// refuses other input while one is open), and the list of a native dropdown the person's tap opened (a browser without
// a window never draws it). Both answer as input of the hold (`dialog`, `pick`).
import { useEffect, useRef, useState } from 'react'
import { Check } from '../components/icons'
import { Button, ListRow } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import type { BrowserDialog } from '../../connection/threadPanels'
import type { BrowserSelectPicker } from '../../connection/browserInput'

const DIALOG_TITLE: Record<BrowserDialog['type'], string> = {
  alert: 'The page says',
  confirm: 'The page asks',
  prompt: 'The page asks',
  beforeunload: 'Leave this page?',
}

/** The page's dialog, answered: OK or Cancel, with the text a prompt asks for. */
export function DialogSheet({ dialog, onAnswer }: { dialog: BrowserDialog | undefined; onAnswer(accept: boolean, text?: string): void }) {
  const [text, setText] = useState('')
  const message = dialog?.message
  const defaultPrompt = dialog?.defaultPrompt
  // The draft belongs to one opening of the dialog: kept while the sheet hides as an answer waits (a refusal shows it
  // again with what was typed), reset only for a new opening.
  const opening = dialog ? (dialog.instance !== undefined ? `#${dialog.instance}` : JSON.stringify([dialog.type, message, defaultPrompt])) : undefined
  const lastOpening = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (opening === undefined || opening === lastOpening.current) return
    lastOpening.current = opening
    setText(defaultPrompt ?? '')
  }, [opening, defaultPrompt])
  const shown = dialog
  const alert = shown?.type === 'alert'
  const leave = shown?.type === 'beforeunload'
  return (
    <Sheet
      open={Boolean(dialog)}
      title={shown ? DIALOG_TITLE[shown.type] : ''}
      onClose={() => onAnswer(false)}
      footer={(
        <div className="m-browser__sheet-actions">
          {!alert && <Button onClick={() => onAnswer(false)}>{leave ? 'Stay' : 'Cancel'}</Button>}
          <Button variant="primary" onClick={() => onAnswer(true, shown?.type === 'prompt' ? text : undefined)}>{leave ? 'Leave' : 'OK'}</Button>
        </div>
      )}
    >
      {shown?.message && <p className="m-browser__sheet-message">{shown.message}</p>}
      {shown?.type === 'prompt' && (
        <input className="m-input m-browser__sheet-input" aria-label="Answer" value={text} onChange={(event) => setText(event.target.value)} autoCapitalize="off" autoComplete="off" />
      )}
    </Sheet>
  )
}

/** A native dropdown's options; the choice goes back as `pick`. */
export function PickerSheet({ picker, onPick, onClose }: { picker: BrowserSelectPicker | undefined; onPick(index: number, label: string): void; onClose(): void }) {
  return (
    <Sheet open={Boolean(picker)} title="Choose" onClose={onClose}>
      <div className="m-list" aria-label="Options">
        {picker?.options.map((option) => (
          <ListRow
            key={option.index}
            title={option.label || ' '}
            {...(option.group ? { detail: option.group } : {})}
            {...(option.index === picker.selected ? { trailing: <Check size={18} /> } : {})}
            disabled={option.disabled === true}
            aria-pressed={option.index === picker.selected}
            onClick={() => onPick(option.index, option.label)}
          />
        ))}
      </div>
    </Sheet>
  )
}
