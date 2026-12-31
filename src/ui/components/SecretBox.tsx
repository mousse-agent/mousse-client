// The box a secret is typed or pasted into: masked, and never kept by the phone's keyboard or pictures of the app. Its
// look is `m-secret-sheet__*` in timeline.css.
import { useEffect, useRef } from 'react'
import { holdPrivateScreen, onAppHidden } from '../lib/privateScreen'
import { Eye, EyeOff } from './icons'

interface SecretBoxProps {
  value: string
  shown: boolean
  label: string
  placeholder: string
  disabled: boolean
  canReveal: boolean
  onChange(value: string): void
  onToggle(): void
  onSubmit(): void
  onLeave(): void
}

/** The masked box. While it is on screen, a sheet sliding away included, the window is secure; leaving the app empties it. */
export function SecretBox({ value, shown, label, placeholder, disabled, canReveal, onChange, onToggle, onSubmit, onLeave }: SecretBoxProps) {
  const leave = useRef(onLeave)
  leave.current = onLeave
  useEffect(() => holdPrivateScreen(), [])
  useEffect(() => onAppHidden(() => leave.current()), [])
  return (
    <form className="m-secret-sheet__field" onSubmit={(event) => { event.preventDefault(); onSubmit() }}>
      <input
        className="m-secret-sheet__input"
        type={shown ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-private="true"
        disabled={disabled}
      />
      {canReveal && (
        <button type="button" className="m-secret-sheet__eye" onClick={onToggle} aria-label={shown ? 'Hide the secret' : 'Show the secret'} aria-pressed={shown}>
          {shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
        </button>
      )}
    </form>
  )
}
