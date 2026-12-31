// The form `/secform` opens in a bot's chat or a thread, ported from mousse/src/renderer/components/secrets/SecformCard.tsx: named
// secret fields, when they expire, who may use them and whether each is used once. It sits above the composer, as the
// desktop's sits in the dock above its composer.
//
// Values live only in this card's boxes while they are typed. Save securely empties the boxes and masks them again
// before anything is sent: what a Send again needs is kept apart, never drawn, until the share is settled, cancelled or
// the app is left. Leaving the app (the page hidden, the app switcher) empties everything, and while the card is open
// the app hides itself from screenshots and the app switcher (`holdPrivateScreen`). iOS can't keep screenshots out,
// so there a masked value has no Show. Values never go into the composer
// or its draft, the chat, its saved copy or an error the card shows.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import {
  DEFAULT_SECFORM_EXPIRY,
  SECFORM_EXPIRIES,
  SECFORM_MAX_FIELDS,
  SECRET_SHARE_TOO_LARGE,
  SecretShareUncertainError,
  newSecretShareRequestId,
  secretShareFits,
  secretShareForm,
  withoutValues,
  type BotSecretShare,
  type SecformExpiry,
  type SecretShareForm,
} from '../../connection/botSecrets'
import { Eye, EyeOff, Loader2, Lock, Monitor, Plus, X } from '../components/icons'
import { Segmented } from '../components/primitives'
import { holdPrivateScreen, onAppHidden, revealAllowed } from '../lib/privateScreen'
import { PermissionSwitch } from './BotAboutSections'
import { cleanSecretName, isKeyName, secformExpiryLabel, secretValueProblem, type SecformField } from './secform'
import './bots.css'

/** One press of Save securely: every time it is sent it is request `requestId`, so the computer keeps it once. */
export interface SecformSubmission {
  requestId: string
  share: BotSecretShare
}

/** A submission without its values: enough to ask the computer for its answer. */
export interface SecformSent {
  requestId: string
  form: SecretShareForm
}

export interface SecformCardProps {
  /** The fields `/secform` opened with (`parseSecform`). */
  fields: readonly SecformField[]
  /** Who may use the secrets: "Nova only", "This thread". */
  usableBy: string
  /** The computer that keeps the secrets. */
  storedOn?: string
  /**
   * Sends a submission. Resolves once the computer kept it (the form then closes). Rejects with
   * `SecretShareUncertainError` when it may have been kept, or with words to show when it was refused.
   */
  onSave(submission: SecformSubmission): Promise<void>
  /**
   * After a lost answer whose values are gone: asks the computer for the submission's answer by its id. True once kept
   * (the form then closes), false when it was refused; rejects with `SecretShareUncertainError` while the computer
   * can't account for it.
   */
  onCheck(sent: SecformSent): Promise<boolean>
  onCancel(): void
}

interface Row extends SecformField {
  key: number
  value: string
  shown: boolean
}

/** Typing; sending a submission; or its answer was lost, so it may have been kept. */
type Phase = 'editing' | 'sending' | 'uncertain'

const BLANK: SecformField = { label: '', name: '', masked: true }

/** What a field's value box says while empty: a plain field names what to type, a masked one asks for the secret. */
function valuePlaceholder(row: Pick<Row, 'masked' | 'label'>): string {
  return row.masked ? 'Paste or type the secret' : `Type the ${row.label ? row.label.toLowerCase() : 'value'}`
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

const errorText = (error: unknown): string => (error instanceof Error && error.message ? error.message : 'That did not work. Try again.')

export function SecformCard({ fields, usableBy, storedOn, onSave, onCheck, onCancel }: SecformCardProps) {
  const nextKey = useRef(0)
  const makeRow = (field: SecformField): Row => ({ ...field, key: nextKey.current++, value: '', shown: false })
  const [rows, setRows] = useState<Row[]>(() => (fields.length ? fields : [BLANK]).map(makeRow))
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const [expiry, setExpiry] = useState<SecformExpiry>(DEFAULT_SECFORM_EXPIRY)
  const [singleUse, setSingleUse] = useState(false)
  const [phase, setPhase] = useState<Phase>('editing')
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  /** Set at once on a tap, before the phase draws, so a quick second tap sends nothing. */
  const sending = useRef(false)
  /** The submission a Send again sends, values and all: never drawn, dropped once settled or when the app is left. */
  const pending = useRef<SecformSubmission | null>(null)
  /** Whether `pending` holds one, for the buttons. */
  const [held, setHeld] = useState(false)
  /** The last submission without its values, for Check again. */
  const sent = useRef<SecformSent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const firstEmpty = useRef<HTMLInputElement>(null)
  const ids = useId()
  const titleId = `${ids}-title`
  const where = storedOn ?? 'the computer'
  const busy = phase !== 'editing'
  // Where the app can't keep screenshots out (iOS), a masked value is never shown.
  const reveal = revealAllowed()

  // The first box to fill takes the focus when the form opens.
  useEffect(() => {
    firstEmpty.current?.focus({ preventScroll: true })
  }, [])

  // While the form is open the app hides itself from screenshots and the app switcher; what it holds goes when it closes.
  useEffect(() => {
    const release = holdPrivateScreen()
    return () => {
      release()
      pending.current = null
    }
  }, [])

  const hold = (submission: SecformSubmission | null): void => {
    pending.current = submission
    setHeld(submission !== null)
  }

  const update = (key: number, change: Partial<Row>): void => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)))
  const remove = (key: number): void => setRows((current) => (current.length > 1 ? current.filter((row) => row.key !== key) : current))
  const add = (): void => setRows((current) => (current.length >= SECFORM_MAX_FIELDS ? current : [...current, makeRow(BLANK)]))
  /** Empties every box and masks it again. */
  const emptyBoxes = (): void => setRows((current) => current.map((row) => ({ ...row, value: '', shown: false })))

  // Leaving the app empties the form: the boxes, and what a Send again would have sent.
  const leave = useCallback(() => {
    const typed = rowsRef.current.some((row) => row.value)
    setRows((current) => current.map((row) => ({ ...row, value: '', shown: false })))
    const kept = pending.current !== null
    pending.current = null
    setHeld(false)
    // A send on its way says itself how it ended; one whose answer was lost can now only be checked.
    if (phaseRef.current === 'sending') return
    if (kept) setError(`This may not have reached ${where}. Check again before you type the secrets again.`)
    else if (typed) setError('Cleared when you left Mousse. Type the secrets again.')
  }, [where])
  useEffect(() => onAppHidden(leave), [leave])

  const complete = rows.length > 0 && rows.every((row) => cleanSecretName(row.name) && row.value)

  /** Sends a submission (again): its answer closes the form, says why it was refused, or says it may have been kept. */
  const send = async (submission: SecformSubmission): Promise<void> => {
    if (sending.current) return
    sending.current = true
    setPhase('sending')
    setError(null)
    try {
      await onSave(submission)
      hold(null)
      sent.current = null
    } catch (failure) {
      if (failure instanceof SecretShareUncertainError) {
        setPhase('uncertain')
        setError(pending.current
          ? `This may not have reached ${where}. Send again: it is shared only once.`
          : `This may not have reached ${where}. Check again before you type the secrets again.`)
        return
      }
      // Refused: nothing was kept. The values go; the names stay, to type them again.
      hold(null)
      sent.current = null
      setPhase('editing')
      // Never a value on screen: words that would repeat one say something plainer.
      setError(errorText(withoutValues(failure, submission.share.fields.map((field) => field.value))))
    } finally {
      sending.current = false
    }
  }

  const save = (): void => {
    if (sending.current || phase !== 'editing') return
    const names = rows.map((row) => cleanSecretName(row.name))
    if (names.some((name) => !isKeyName(name))) return setError('Name each secret with a word like GITHUB_TOKEN.')
    const twice = names.find((name, index) => names.indexOf(name) !== index)
    if (twice) return setError(`${twice} is named twice.`)
    for (const [index, row] of rows.entries()) {
      const problem = secretValueProblem(row.value)
      if (problem) return setError(rows.length > 1 ? `${names[index]}: ${problem}` : problem)
    }
    const share: BotSecretShare = {
      fields: rows.map((row, index) => ({ name: names[index]!, ...(row.label ? { label: row.label } : {}), value: row.value })),
      expiry,
      singleUse,
    }
    if (!secretShareFits(share)) return setError(SECRET_SHARE_TOO_LARGE)
    const submission: SecformSubmission = { requestId: newSecretShareRequestId(), share }
    hold(submission)
    sent.current = { requestId: submission.requestId, form: secretShareForm(share) }
    // The boxes are emptied and masked before anything is sent: a stalled or refused send leaves nothing to read.
    setRows((current) => current.map((row, index) => ({ ...row, name: names[index]!, value: '', shown: false })))
    void send(submission)
  }

  const sendAgain = (): void => {
    if (pending.current) void send(pending.current)
  }

  const checkAgain = async (): Promise<void> => {
    const last = sent.current
    if (!last || sending.current) return
    sending.current = true
    setPhase('sending')
    setError(null)
    try {
      if (await onCheck(last)) return
      sent.current = null
      setPhase('editing')
      setError('It was not shared. Type the secrets again.')
    } catch (failure) {
      setPhase('uncertain')
      setError(failure instanceof SecretShareUncertainError
        ? `${capital(where)} can't tell yet whether it was shared. Check again in a moment.`
        : `${errorText(failure)} Check again in a moment.`)
    } finally {
      sending.current = false
    }
  }

  const cancel = (): void => {
    hold(null)
    sent.current = null
    emptyBoxes()
    onCancel()
  }

  // Enter in a box saves, as the desktop's form does; a keyboard's own Enter while composing is its own.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (complete && phase === 'editing') save()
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
                  {row.masked && reveal && (
                    <button
                      type="button"
                      className="bot-secform__icon"
                      onClick={() => update(row.key, { shown: !row.shown })}
                      aria-label={row.shown ? 'Hide the secret' : 'Show the secret'}
                      aria-pressed={row.shown}
                      disabled={busy}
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
          <span className="bot-secform__who">{usableBy}</span>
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
        <button type="button" className="bot-secform__cancel" disabled={phase === 'sending'} onClick={cancel}>
          Cancel
        </button>
        {phase === 'uncertain' ? (
          <button type="button" className="bot-secform__save" onClick={held ? sendAgain : () => void checkAgain()}>
            {held ? 'Send again' : 'Check again'}
          </button>
        ) : (
          <button type="button" className="bot-secform__save" disabled={busy || !complete} onClick={save}>
            {phase === 'sending' && <Loader2 size={14} className="m-sb-spin" aria-hidden />}
            Save securely
          </button>
        )}
      </footer>
    </section>
  )
}
