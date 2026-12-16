// The account email, scrambled and blurred until the eye is tapped. Shown again it stays only while the screen is up:
// leaving the screen (it unmounts) or the app (it goes to the background) hides it again.
import { useEffect, useState } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { maskEmail } from '../../plus/profile'
import { Eye, EyeOff } from './icons'

export function HiddenEmail({ email }: { email: string }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!shown) return
    const hide = () => setShown(false)
    const onVisibility = () => { if (document.visibilityState === 'hidden') hide() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', hide)
    let gone = false
    let handle: { remove(): Promise<void> } | undefined
    void Promise.resolve()
      .then(() => CapacitorApp.addListener('appStateChange', ({ isActive }) => { if (!isActive) hide() }))
      .then((h) => { if (gone) void h.remove(); else handle = h }, () => undefined)
    return () => {
      gone = true
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', hide)
      void handle?.remove()
    }
  }, [shown])
  return (
    <span className="m-email">
      {shown
        ? <span className="m-email__text" data-testid="account-email">{email}</span>
        : (
            <span className="m-email__text m-email__text--hidden" data-testid="account-email" aria-label="Email hidden">
              <span aria-hidden="true">{maskEmail(email)}</span>
            </span>
          )}
      <button
        type="button"
        className="m-email__toggle"
        aria-pressed={shown}
        aria-label={shown ? 'Hide email' : 'Show email'}
        onClick={() => setShown((now) => !now)}
        data-testid="account-email-toggle"
      >
        {shown ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </span>
  )
}
