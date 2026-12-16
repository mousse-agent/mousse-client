// The Mousse ID profile: a username and a picture, which the phone shows wherever the account appears (the email shows
// only in Settings › Account). Right after a sign-in with no username yet it is "Choose your Mousse ID", with a
// suggestion from the email; from Settings it edits the current one. The username is checked as it is typed: by the
// rule here, then with Plus. The picture is one of the defaults or one uploaded from the photo picker.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import type { AvatarDefault, PlusProfile, UsernameCheck } from '../../net/engine/contract'
import type { PlusApi } from '../../plus/plusApi'
import {
  AVATAR_TYPES,
  availabilityText,
  avatarProblem,
  cleanUsername,
  profileErrorText,
  usernameProblem,
} from '../../plus/profile'
import { Button, IconButton, Notice, Spinner, TopBar } from '../components/primitives'
import { Check, ChevronLeft, Image as ImageIcon } from '../components/icons'
import { ProfileAvatar } from '../components/ProfileAvatar'
import { useBackLayer } from '../state/backLayers'
import '../theme/plus.css'

/** How long typing pauses before the name is checked with Plus. */
export const CHECK_AFTER_MS = 400

type Picture =
  | { kind: 'current' }
  | { kind: 'default'; id: string; url: string }
  | { kind: 'upload'; file: Blob; url: string }

type NameCheck =
  | { name: string; state: 'checking' }
  | { name: string; state: 'answered'; answer: UsernameCheck }
  | { name: string; state: 'unknown' }

export interface MousseIdProfileScreenProps {
  api: PlusApi
  profile: PlusProfile | null
  /** `choose`: right after a sign-in with no username. `edit`: from Settings. */
  mode: 'choose' | 'edit'
  /** A first username to offer (from the sign-in email), when there is none yet. */
  suggestion?: string
  onDone(profile: PlusProfile): void
  /** `choose`: Not now. `edit`: Back. */
  onLeave(): void
}

export function MousseIdProfileScreen({ api, profile, mode, suggestion, onDone, onLeave }: MousseIdProfileScreenProps) {
  const current = profile?.username ?? ''
  const [name, setName] = useState(current || suggestion || '')
  const [check, setCheck] = useState<NameCheck | undefined>()
  const [defaults, setDefaults] = useState<AvatarDefault[]>()
  const [picture, setPicture] = useState<Picture>({ kind: 'current' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const fieldId = useId()
  const statusId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  useBackLayer(true, onLeave)

  // The defaults grid.
  useEffect(() => {
    let live = true
    api.avatarDefaults?.().then((list) => { if (live) setDefaults(list) }, () => { if (live) setDefaults([]) })
    return () => { live = false }
  }, [api])

  // The username, checked with Plus a moment after typing stops (not when it breaks the rule, or is already this one's).
  const problem = usernameProblem(name)
  const own = name === current && !!current
  useEffect(() => {
    if (problem || own || !api.checkUsername) {
      setCheck(undefined)
      return
    }
    let live = true
    setCheck({ name, state: 'checking' })
    const timer = setTimeout(() => {
      api.checkUsername!(name).then(
        (answer) => { if (live) setCheck({ name, state: 'answered', answer }) },
        () => { if (live) setCheck({ name, state: 'unknown' }) },
      )
    }, CHECK_AFTER_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [api, name, problem, own])

  // An uploaded picture's preview goes with it.
  useEffect(() => () => { if (picture.kind === 'upload') URL.revokeObjectURL(picture.url) }, [picture])

  const shown = useMemo<Pick<PlusProfile, 'username' | 'avatarUrl'>>(() => ({
    username: name || current || null,
    avatarUrl: picture.kind === 'current' ? profile?.avatarUrl ?? null : picture.url,
  }), [name, current, picture, profile?.avatarUrl])

  const answer = check?.name === name && check.state === 'answered' ? check.answer : undefined
  const refused = !!answer && !answer.available
  const suggested = answer && !answer.available && answer.suggestion && !usernameProblem(answer.suggestion) ? answer.suggestion : undefined
  const nameChanged = name !== current
  const changed = nameChanged || picture.kind !== 'current'
  const canSave = !saving && !problem && !refused && (mode === 'choose' ? !!name : changed)

  function pick(file: File | undefined) {
    if (!file) return
    const why = avatarProblem(file)
    if (why) {
      setError(why)
      return
    }
    setError(undefined)
    setPicture({ kind: 'upload', file, url: URL.createObjectURL(file) })
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!canSave || !api.setProfile) return
    setSaving(true)
    setError(undefined)
    try {
      let next = profile
      if (picture.kind === 'upload' && api.uploadAvatar) await api.uploadAvatar(picture.file)
      const change = {
        ...(nameChanged ? { username: name } : {}),
        ...(picture.kind === 'default' ? { defaultId: picture.id } : {}),
      }
      if (Object.keys(change).length) next = await api.setProfile(change)
      else if (api.profile) next = await api.profile()
      if (next) onDone(next)
    } catch (cause) {
      setError(profileErrorText(cause))
      setSaving(false)
    }
  }

  let line: { text: string; tone: 'bad' | 'good' | 'quiet' } | undefined
  if (name && problem) line = { text: problem, tone: 'bad' }
  else if (own) line = { text: 'This is your Mousse ID.', tone: 'quiet' }
  else if (check?.name === name && check.state === 'checking') line = { text: 'Checking…', tone: 'quiet' }
  else if (answer) line = { text: availabilityText(answer), tone: answer.available ? 'good' : 'bad' }

  const choosing = mode === 'choose'
  return (
    <main className="m-screen m-plus">
      <TopBar
        title="Mousse ID"
        leading={choosing ? undefined : <IconButton label="Back" onClick={onLeave}><ChevronLeft size={22} /></IconButton>}
      />
      <div className="m-plus__body">
        <form className="m-plus__panel m-profile" onSubmit={(event) => void save(event)} noValidate>
          <div className="m-profile__preview"><ProfileAvatar profile={shown} size={88} /></div>
          <div className="m-plus__text">
            <h2>{choosing ? 'Choose your Mousse ID' : 'Your Mousse ID'}</h2>
            <p>Your computers and the people you share with see this name and picture.</p>
          </div>

          <div className="m-field">
            <label className="m-field__control" htmlFor={fieldId}>
              <span className="m-field__label">Mousse ID</span>
            </label>
            <input
              id={fieldId}
              className="m-input m-profile__name"
              value={name}
              onChange={(event) => setName(cleanUsername(event.target.value))}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              spellCheck={false}
              enterKeyHint="done"
              aria-describedby={statusId}
              aria-invalid={!!(name && (problem || refused)) || undefined}
            />
            <span id={statusId} className={`m-profile__check${line ? ` m-profile__check--${line.tone}` : ''}`} role="status" aria-live="polite">
              {line?.tone === 'good' && <Check size={14} aria-hidden="true" />}
              {line?.text ?? '3–24 lowercase letters, numbers, _ . or -, starting with a letter.'}
              {suggested && (
                <>
                  {' · '}
                  <button type="button" className="m-profile__suggestion" onClick={() => setName(suggested)}>Try {suggested}</button>
                </>
              )}
            </span>
          </div>

          <fieldset className="m-profile__pictures">
            <legend className="m-field__label">Picture</legend>
            {defaults === undefined ? (
              <Spinner size={18} label="Loading pictures" />
            ) : (
              <div className="m-profile__grid" role="radiogroup" aria-label="Pictures">
                {defaults.map((option) => {
                  const chosen = picture.kind === 'default' && picture.id === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={chosen}
                      aria-label={`Picture ${option.id}`}
                      className={`m-profile__option${chosen ? ' m-profile__option--chosen' : ''}`}
                      onClick={() => setPicture({ kind: 'default', id: option.id, url: option.url })}
                    >
                      <img src={option.url} alt="" draggable={false} />
                    </button>
                  )
                })}
                <button
                  type="button"
                  role="radio"
                  aria-checked={picture.kind === 'upload'}
                  className={`m-profile__option m-profile__option--upload${picture.kind === 'upload' ? ' m-profile__option--chosen' : ''}`}
                  onClick={() => fileInput.current?.click()}
                >
                  {picture.kind === 'upload' ? <img src={picture.url} alt="" draggable={false} /> : <ImageIcon size={20} aria-hidden="true" />}
                  <span>Upload</span>
                </button>
              </div>
            )}
            <input
              ref={fileInput}
              type="file"
              accept={AVATAR_TYPES.join(',')}
              hidden
              data-testid="avatar-file"
              onChange={(event) => {
                pick(event.target.files?.[0])
                event.target.value = ''
              }}
            />
          </fieldset>

          {error && <Notice>{error}</Notice>}
          <Button type="submit" variant="primary" block busy={saving} disabled={!canSave}>
            {choosing ? 'Continue' : 'Save'}
          </Button>
          {choosing && <button type="button" className="m-plus__link" onClick={onLeave}>Not now</button>}
        </form>
      </div>
    </main>
  )
}
