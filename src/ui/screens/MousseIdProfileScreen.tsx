// The Mousse ID profile: a username and a picture, which the phone shows wherever the account appears (the email shows
// only in Settings › Account, and over Your computers while there is no Mousse ID to show). Right after a sign-in with no username yet it is "Choose your Mousse ID", with a
// suggestion from the email; from Settings it edits the current one. The username is checked as it is typed: by the
// rule here, then with Plus. The picture is one of the defaults or one uploaded from the photo picker.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import type { AvatarDefault, PlusProfile, UsernameCheck } from '../../net/engine/contract'
import type { PlusApi } from '../../plus/plusApi'
import {
  availabilityText,
  cleanUsername,
  pictureUrl,
  profileErrorText,
  usernameProblem,
} from '../../plus/profile'
import { prepareAvatar } from '../../plus/avatarImage'
import { usePlus } from '../hooks/plus'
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
  /**
   * The Plus URL of the account being edited: each write names it, so one that lands after Mousse ID switched to
   * another address fails instead of changing another account.
   */
  url?: string
  /** Each profile Plus answered to a write, even after the screen has closed: the app shows it at once. */
  onSaved?(profile: PlusProfile): void
  /** Saved: leave the screen. Not called once the screen has closed. */
  onDone(profile: PlusProfile): void
  /** `choose`: Not now. `edit`: Back. */
  onLeave(): void
}

export function MousseIdProfileScreen({ api, profile, mode, suggestion, url, onSaved, onDone, onLeave }: MousseIdProfileScreenProps) {
  // The username Plus has: the profile's, or the one a save stored though its picture then failed.
  const [current, setCurrent] = useState(profile?.username ?? '')
  const [name, setName] = useState(current || suggestion || '')
  const [check, setCheck] = useState<NameCheck | undefined>()
  const [defaults, setDefaults] = useState<AvatarDefault[]>()
  const [picture, setPicture] = useState<Picture>({ kind: 'current' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  // The Plus address whose pictures this screen may load (`pictureUrl`): the one being edited.
  const plus = usePlus()
  const address = url ?? plus.status?.url
  // Only the newest photo picked counts, however long making the earlier ones small takes.
  const picking = useRef(0)
  // A picked photo is being made small: it shows as busy, and nothing saves until it is ready (or refused).
  const [preparing, setPreparing] = useState(false)
  const fieldId = useId()
  const statusId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  // A save that finishes after Back, Not now or Android Back changes no screen.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useBackLayer(true, onLeave)

  // The defaults grid: only pictures served from the Plus address.
  useEffect(() => {
    let live = true
    api.avatarDefaults?.().then(
      (list) => { if (live) setDefaults(list.filter((option) => pictureUrl(option.url, address))) },
      () => { if (live) setDefaults([]) },
    )
    return () => { live = false }
  }, [api, address])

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

  // The default the account has now, by its URL (no picture of its own is `lilac`'s); none for an uploaded one.
  const currentDefault = profile?.avatarUrl ? defaults?.find((option) => option.url === profile.avatarUrl)?.id : undefined

  const answer = check?.name === name && check.state === 'answered' ? check.answer : undefined
  const refused = !!answer && !answer.available
  const suggested = answer && !answer.available && answer.suggestion && !usernameProblem(answer.suggestion) ? answer.suggestion : undefined
  const nameChanged = name !== current
  const changed = nameChanged || picture.kind !== 'current'
  const canSave = !saving && !preparing && !problem && !refused && (mode === 'choose' ? !!name : changed)

  // A photo from the picker, made small here before anything goes up (`prepareAvatar`); only one the phone can't
  // decode is refused.
  async function pick(file: File | undefined) {
    if (!file) return
    const mine = ++picking.current
    setError(undefined)
    setPreparing(true)
    let small: Blob
    try {
      small = await prepareAvatar(file)
    } catch (cause) {
      if (mounted.current && mine === picking.current) {
        setPreparing(false)
        setError(profileErrorText(cause, 'picture'))
      }
      return
    }
    if (!mounted.current || mine !== picking.current) return
    setPreparing(false)
    setPicture({ kind: 'upload', file: small, url: URL.createObjectURL(small) })
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!canSave || !api.setProfile) return
    setSaving(true)
    setError(undefined)
    let next = profile
    let nameSaved = false
    // What the call that failed was saving, so its refusal speaks of the name or of the picture.
    let step: 'name' | 'picture' = 'name'
    try {
      // The name (with a default picture, in the same write) first: a name Plus refuses then changes nothing.
      const change = {
        ...(nameChanged ? { username: name } : {}),
        ...(picture.kind === 'default' ? { defaultId: picture.id } : {}),
      }
      if (Object.keys(change).length) {
        step = nameChanged ? 'name' : 'picture'
        next = await api.setProfile(change, url)
        nameSaved = nameChanged
        onSaved?.(next)
      }
      if (picture.kind === 'upload' && api.uploadAvatar) {
        // Left meanwhile (Back, a sign-out): the rest of the save is dropped, so no picture lands on an account this
        // screen no longer shows.
        if (!mounted.current) return
        step = 'picture'
        // A URL off the Plus address is not loaded: the stand-in shows no picture until a read brings one.
        const avatarUrl = pictureUrl(await api.uploadAvatar(picture.file, url), address)
        const base = next ?? profile
        if (base) next = { ...base, avatarUrl }
        // The upload took: a read after it only brings the profile up to date, and its failure is not the upload's.
        if (api.profile) {
          try {
            next = await api.profile(url)
          } catch {
            /* The uploaded picture's URL stands. */
          }
        }
        if (next) onSaved?.(next)
      } else if (!Object.keys(change).length && api.profile) {
        next = await api.profile(url)
      }
    } catch (cause) {
      if (!mounted.current) return
      if (nameSaved) {
        // Plus has the new name; only the picture is left to save, which Save tries again.
        setCurrent(name)
        setError(`Your Mousse ID is saved, but not the picture. ${profileErrorText(cause, 'picture')}`)
      } else {
        setError(profileErrorText(cause, step))
      }
      setSaving(false)
      return
    }
    if (next && mounted.current) onDone(next)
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
          <div className="m-profile__preview" aria-busy={preparing || undefined}>
            <ProfileAvatar profile={shown} size={88} plusUrl={address} {...(picture.kind === 'upload' ? { preview: picture.url } : {})} />
            {preparing && <span className="m-profile__preparing"><Spinner size={28} label="Preparing the photo" /></span>}
          </div>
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
                  const chosen = picture.kind === 'current' ? option.id === currentDefault : picture.kind === 'default' && picture.id === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={chosen}
                      aria-label={`Picture ${option.id}`}
                      className={`m-profile__option${chosen ? ' m-profile__option--chosen' : ''}`}
                      // The account's own default again is no change.
                      onClick={() => setPicture(option.id === currentDefault ? { kind: 'current' } : { kind: 'default', id: option.id, url: option.url })}
                    >
                      <img src={option.url} alt="" draggable={false} />
                    </button>
                  )
                })}
              </div>
            )}
            <Button
              block
              icon={<ImageIcon size={18} aria-hidden="true" />}
              aria-pressed={picture.kind === 'upload'}
              onClick={() => fileInput.current?.click()}
            >
              {picture.kind === 'upload' ? 'Choose another photo' : 'Upload a photo'}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              hidden
              data-testid="avatar-file"
              onChange={(event) => {
                void pick(event.target.files?.[0])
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
