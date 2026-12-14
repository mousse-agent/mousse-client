import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Browser } from '@capacitor/browser'
import { errorMessage } from '../hooks/useAsync'
import { isPlausibleEmail, plusLinkPageUrl, plusLinkResult, type PlusLinkClient, type PlusLinkVia } from '../../plus/plusLink'
import { Button, Field, MousseLogo, Notice, Spinner } from '../components/primitives'
import { Mail } from '../components/icons'
import { GoogleMark } from '../components/GoogleMark'
import '../theme/pairing.css'

export async function openInSystemBrowser(url: string): Promise<void> {
  await Browser.open({ url, presentationStyle: 'popover' })
}

export interface PlusSignInScreenProps {
  /** The engine's Plus link calls; undefined where this build has none. */
  plus?: PlusLinkClient
  /** Why Plus is missing when `plus` is undefined: the web build, or an app build without it. */
  unavailable?: 'web' | 'build'
  /** True while the engine is still asked whether it has Plus: the buttons wait, with no notice yet. */
  checking?: boolean
  onSignedIn(): void
  /** Opens pairing with a computer or a self-hosted relay. Hidden when there is none (the web). */
  onUseRelay?(): void
  /** Replaces the system browser; tests pass their own. */
  openUrl?: (url: string) => Promise<void>
}

type Step =
  | { kind: 'idle' }
  | { kind: 'starting'; via: 'email' | 'google' }
  | { kind: 'waiting'; userCode: string; pageUrl: string }
  | { kind: 'ended'; result: 'denied' | 'expired' | 'failed'; message?: string }

const ENDED_TEXT = {
  denied: 'Sign-in was declined in the browser.',
  expired: 'The sign-in code expired.',
  failed: 'Sign-in could not start.',
} as const

export function PlusSignInScreen({ plus, unavailable = 'build', checking = false, onSignedIn, onUseRelay, openUrl = openInSystemBrowser }: PlusSignInScreenProps) {
  const [email, setEmail] = useState('')
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const [browserError, setBrowserError] = useState<string>()
  const runRef = useRef(0)
  const signedInRef = useRef(onSignedIn)
  signedInRef.current = onSignedIn

  // Stop polling when the screen goes away.
  useEffect(() => () => { runRef.current++ }, [])

  async function start(via: PlusLinkVia) {
    if (!plus) return
    const run = ++runRef.current
    setBrowserError(undefined)
    setStep({ kind: 'starting', via: 'email' in via ? 'email' : 'google' })
    let pageUrl: string
    let userCode: string
    let pollMs: number
    try {
      const link = await plus.start()
      pageUrl = plusLinkPageUrl(link.verifyUrl, link.userCode, via)
      userCode = link.userCode
      pollMs = Math.max(250, link.pollMs || 0)
    } catch (cause) {
      if (run === runRef.current) setStep({ kind: 'ended', result: 'failed', message: errorMessage(cause) })
      return
    }
    if (run !== runRef.current) return
    setStep({ kind: 'waiting', userCode, pageUrl })
    try {
      await openUrl(pageUrl)
    } catch (cause) {
      // The code stays on screen: it can be typed on the page from any browser.
      if (run === runRef.current) setBrowserError(errorMessage(cause))
    }
    while (run === runRef.current) {
      await new Promise((resolve) => setTimeout(resolve, pollMs))
      if (run !== runRef.current) return
      let result
      try {
        result = plusLinkResult(await plus.status())
      } catch {
        continue // A failed read is retried at the next tick; the engine keeps polling Plus.
      }
      if (run !== runRef.current || !result) continue
      runRef.current++
      if (result === 'approved') signedInRef.current()
      else setStep({ kind: 'ended', result })
      return
    }
  }

  async function cancel() {
    runRef.current++
    setStep({ kind: 'idle' })
    setBrowserError(undefined)
    try { await plus?.cancel() } catch { /* the link may have just ended */ }
  }

  function onSubmitEmail(event: FormEvent) {
    event.preventDefault()
    if (!isPlausibleEmail(email)) return
    void start({ email: email.trim() })
  }

  const disabled = !plus || step.kind === 'starting'

  return (
    <main className="m-screen m-pair m-plus">
      <div className="m-pair__panel">
        <div className="m-pair__brand">
          <MousseLogo size={30} />
          <h1>Sign in to Mousse</h1>
          <p>Mousse Plus reaches your computers from anywhere.</p>
        </div>

        {step.kind === 'waiting' ? (
          <section className="m-pair__progress" aria-live="polite" data-phase="plus-waiting">
            <Spinner size={22} />
            <p className="m-pair__status">Finish in your browser</p>
            <p className="m-plus__hint">If the page doesn’t show it, enter this code:</p>
            <p className="m-plus__code" aria-label={`Sign-in code ${step.userCode}`}>{step.userCode}</p>
            {browserError && <Notice>{`The browser could not be opened. ${browserError}`}</Notice>}
            <Button block onClick={() => void openUrl(step.pageUrl).then(() => setBrowserError(undefined), (cause) => setBrowserError(errorMessage(cause)))}>Open browser again</Button>
            <Button block variant="ghost" onClick={() => void cancel()}>Cancel</Button>
          </section>
        ) : step.kind === 'ended' ? (
          <section className="m-pair__progress" aria-live="polite" data-phase="plus-ended">
            <p className="m-pair__status">{ENDED_TEXT[step.result]}</p>
            {step.message && <Notice>{step.message}</Notice>}
            <Button block variant="primary" onClick={() => setStep({ kind: 'idle' })}>Try again</Button>
          </section>
        ) : (
          <>
            {!plus && !checking && (
              <Notice tone="info">
                {unavailable === 'web'
                  ? 'Mousse Plus sign-in is available in the Mousse app for Android and iOS.'
                  : 'Mousse Plus sign-in isn’t in this version of the app yet. Use a self-hosted relay for now.'}
              </Notice>
            )}
            <form className="m-form" onSubmit={onSubmitEmail} noValidate>
              <Field label="Email">
                <div className="m-input-wrap">
                  <Mail size={17} />
                  <input
                    className="m-input m-plus__email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="you@example.com"
                    disabled={!plus}
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </div>
              </Field>
              <Button type="submit" variant="primary" block busy={step.kind === 'starting' && step.via === 'email'} disabled={disabled || !isPlausibleEmail(email)}>
                Continue with email
              </Button>
            </form>

            <div className="m-divider" role="separator"><span>or</span></div>

            <Button block icon={<GoogleMark />} busy={step.kind === 'starting' && step.via === 'google'} disabled={disabled}
              onClick={() => void start({ provider: 'google' })}>
              Continue with Google
            </Button>
          </>
        )}

        {onUseRelay && step.kind !== 'waiting' && (
          <button type="button" className="m-plus__relay" onClick={onUseRelay}>Use a self-hosted relay</button>
        )}
      </div>
    </main>
  )
}
