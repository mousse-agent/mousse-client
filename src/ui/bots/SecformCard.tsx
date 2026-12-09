// The form `/secform` opens in a bot's chat, ported from mousse/src/renderer/components/secrets/SecformCard.tsx: named
// secret fields, when they expire, who may use them and whether each is used once. It sits above the composer, as the
// desktop's sits in the dock above its composer.
//
// Values live only in this card's state, gone when it closes, and are sent once to the bot's computer. They never go
// into the composer or its draft, the chat, its saved copy or an error the card shows.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { DEFAULT_SECFORM_EXPIRY, SECFORM_EXPIRIES, SECFORM_MAX_FIELDS, withoutValues, type SecformExpiry, type SecformValue } from '../../connection/botSecrets'
import { Eye, EyeOff, Loader2, Lock, Monitor, Plus, X } from '../components/icons'
import { Segmented } from '../components/primitives'
import { PermissionSwitch } from './BotAboutSections'
import { cleanSecretName, isKeyName, secformExpiryLabel, secretValueProblem, type SecformField } from './secform'

export interface SecformSave {
  fields: SecformValue[]
  expiry: SecformExpiry
  singleUse: boolean
}

export interface SecformCardProps {
  /** The fields `/secform` opened with (`parseSecform`). */
  fields: readonly SecformField[]
  /** The bot the secrets are for: the only one who may use them. */
  botName: string
  /** The computer that keeps the secrets. */
  storedOn?: string
  /** Save securely. Rejects with a message to show; the typed values are cleared once it resolves. */
  onSave(save: SecformSave): Promise<void>
  onCancel(): void
}

interface Row extends SecformField {
  key: number
  value: string
  shown: boolean
}

const BLANK: SecformField = { label: '', name: '', masked: true }

/** What a field's value box says while empty: a plain field names what to type, a masked one asks for the secret. */
function valuePlaceholder(row: Pick<Row, 'masked' | 'label'>): string {
  return row.masked ? 'Paste or type the secret' : `Type the ${row.label ? row.label.toLowerCase() : 'value'}`
}

const errorText = (error: unknown): string => (error instanceof Error && error.message ? error.message : 'That did not work. Try again.')

export function SecformCard({ fields, botName, storedOn, onSave, onCancel }: SecformCardProps) {
  const nextKey = useRef(0)
  const makeRow = (field: SecformField): Row => ({ ...field, key: nextKey.current++, value: '', shown: false })
  const [rows, setRows] = useState<Row[]>(() => (fields.length ? fields : [BLANK]).map(makeRow))
  const [expiry, setExpiry] = useState<SecformExpiry>(DEFAULT_SECFORM_EXPIRY)
  const [singleUse, setSingleUse] = useState(false)
  const [busy, setBusy] = useState(false)
  /** Set at once on a tap, before `busy` draws, so a quick second tap sends nothing. */
  const sending = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const firstEmpty = useRef<HTMLInputElement>(null)
  const ids = useId()
  const titleId = `${ids}-title`

  // The first box to fill takes the focus when the form opens.
  useEffect(() => {
    firstEmpty.current?.focus({ preventScroll: true })
  }, [])

  const update = (key: number, change: Partial<Row>): void => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)))
  const remove = (key: number): void => setRows((current) => (current.length > 1 ? current.filter((row) => row.key !== key) : current))
  const add = (): void => setRows((current) => (current.length >= SECFORM_MAX_FIELDS ? current : [...current, makeRow(BLANK)]))
  const forget = (): void => setRows((current) => current.map((row) => ({ ...row, value: '', shown: false })))

  const complete = rows.length > 0 && rows.every((row) => cleanSecretName(row.name) && row.value)

  const save = async (): Promise<void> => {
    if (sending.current) return
    const names = rows.map((row) => cleanSecretName(row.name))
    if (names.some((name) => !isKeyName(name))) return setError('Name each secret with a word like GITHUB_TOKEN.')
    const twice = names.find((name, index) => names.indexOf(name) !== index)
    if (twice) return setError(`${twice} is named twice.`)
    for (const [index, row] of rows.entries()) {
      const problem = secretValueProblem(row.value)
      if (problem) return setError(rows.length > 1 ? `${names[index]}: ${problem}` : problem)
    }
    sending.current = true
    setBusy(true)
    setError(null)
    const values = rows.map((row) => row.value)
    try {
      await onSave({
        fields: rows.map((row, index) => ({ name: names[index]!, ...(row.label ? { label: row.label } : {}), value: row.value })),
        expiry,
        singleUse,
      })
      forget()
    } catch (failure) {
      // Never a value on screen: words that would repeat one say something plainer.
      setError(errorText(withoutValues(failure, values)))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const cancel = (): void => {
    forget()
    onCancel()
  }

  // Enter in a box saves, as the desktop's form does; a keyboard's own Enter while composing is its own.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (complete && !busy) void save()
  }

  const named = rows.some((row) => row.label)
  let focusTaken = false
  return (
    <section className="bot-secform" role="group" aria-labelledby={titleId} data-testid="secform-card">
      <header className="bot-secform__header">
        <Lock size={15} aria-hidden />
        <h3 id={titleId}>{rows.length === 1 ? 'Share a secret' : 'Share secrets'}</h3>
      </header>
      <div className="bot-secform__fields">
        {rows.map((row) => {
          const takeFocus = !focusTaken && (!row.name || !row.value)
          if (takeFocus) focusTaken = true
          const valueId = `${ids}-value-${row.key}`
          return (
            <div key={row.key} className="bot-secform__field">
              {named && row.label && <label className="bot-secform__label" htmlFor={valueId}>{row.label}</label>}
              <div className="bot-secform__row">
                <input
                  ref={takeFocus && !row.name ? firstEmpty : undefined}
                  className="bot-secform__name"
                  value={row.name}
                  onChange={(event) => update(row.key, { name: event.target.value })}
                  onBlur={() => update(row.key, { name: cleanSecretName(row.name) })}
                  onKeyDown={onKeyDown}
                  aria-label="Name"
                  placeholder="NAME"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  disabled={busy}
                />
                <div className="bot-secform__value">
                  <input
                    id={valueId}
                    ref={takeFocus && row.name ? firstEmpty : undefined}
                    type={!row.masked || row.shown ? 'text' : 'password'}
                    value={row.value}
                    onChange={(event) => update(row.key, { value: event.target.value })}
                    onKeyDown={onKeyDown}
                    aria-label={row.label || cleanSecretName(row.name) || 'Secret'}
                    placeholder={valuePlaceholder(row)}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-private="true"
                    disabled={busy}
                  />
                  {row.masked && (
                    <button
                      type="button"
                      className="bot-secform__icon"
                      onClick={() => update(row.key, { shown: !row.shown })}
                      aria-label={row.shown ? 'Hide the secret' : 'Show the secret'}
                      aria-pressed={row.shown}
                    >
                      {row.shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                    </button>
                  )}
                </div>
                {rows.length > 1 && (
                  <button type="button" className="bot-secform__icon" onClick={() => remove(row.key)} aria-label={`Remove ${cleanSecretName(row.name) || 'this field'}`} disabled={busy}>
                    <X size={16} aria-hidden />
                  </button>
                )}
              </div>
            </div>
          )
        })}
        {rows.length < SECFORM_MAX_FIELDS && (
          <button type="button" className="bot-secform__add" onClick={add} disabled={busy}>
            <Plus size={15} aria-hidden />
            Add field
          </button>
        )}
      </div>
      <div className="bot-secform__options">
        <div className="bot-secform__option is-expiry">
          <span>Expires</span>
          <Segmented<SecformExpiry>
            label="Expires"
            value={expiry}
            onChange={(value) => { if (!busy) setExpiry(value) }}
            options={SECFORM_EXPIRIES.map((value) => ({ value, label: secformExpiryLabel(value) }))}
          />
        </div>
        <div className="bot-secform__option">
          <span>Who can use it</span>
          <span className="bot-secform__who">{botName} only</span>
        </div>
        <div className="bot-secform__option">
          <span>
            Single use
            <small>Deleted after its first use</small>
          </span>
          <PermissionSwitch label="Single use" checked={singleUse} disabled={busy} onChange={setSingleUse} />
        </div>
      </div>
      {storedOn && (
        <p className="bot-secform__stored">
          <Monitor size={14} aria-hidden />
          Stored on {storedOn}
        </p>
      )}
      {error && <p className="bot-secform__error" role="alert">{error}</p>}
      <footer className="bot-secform__footer">
        <button type="button" className="bot-secform__cancel" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <button type="button" className="bot-secform__save" disabled={busy || !complete} onClick={() => void save()}>
          {busy && <Loader2 size={14} className="m-sb-spin" aria-hidden />}
          Save securely
        </button>
      </footer>
    </section>
  )
}
