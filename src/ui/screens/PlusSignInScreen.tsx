// The first screen: sign in with Mousse Plus through the browser, or pair with a code instead. The browser opens the
// sign-in page (a Custom Tab on Android); after approval it comes back to the app link com.ryspa.mousse:/plus/return,
// whose code the native side hands to the engine. The engine tells how it ended (plusChanged), and this screen
// follows. Typing the code shown on the page is the fallback when the browser can't come back.
import { useEffect, useId, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Browser } from '@capacitor/browser'
import type { PlusStatus } from '../../net/engine/contract'
import { plusLinked } from '../../net/engine/contract'
import { plusUrl } from '../../plus/plusAddress'
import { plusErrorText, type PlusApi } from '../../plus/plusApi'
import { cleanCode, codeReady, initialSignIn, signInReducer, type SignInStep } from '../../plus/signIn'
import { Button, Field, IconButton, MousseLogo, Notice, Spinner, TopBar } from '../components/primitives'
import { ChevronLeft, ChevronRight, CircleCheck, Copy, ExternalLink, RefreshCw } from '../components/icons'
import { Collapse } from '../components/Collapse'
import { PlusAddressField } from '../components/PlusAddressField'
import '../theme/plus.css'

export interface PlusSignInScreenProps {
  api: PlusApi
  /** The status read at start: a sign-in still pending (the app restarted while the browser was open) resumes. */
  status?: PlusStatus | null
  /** Signed in: on into the app. */
  onDone(): void
  /** A sign-in started or ended: the app keeps this screen up while one runs. */
  onBusy?(busy: boolean): void
  /** Pair with a code instead (engine pairing); absent where pairing isn't offered. */
  onPair?(): void
  groupsEntry?: ReactNode
  /** Opened over another screen (Settings): the sign-in starts at once, and Back or Cancel leave. */
  autoStart?: boolean
  onClose?(): void
  /** Opens a page in the system browser; tests pass their own. */
  openBrowser?(url: string): Promise<void>
  /** Closes the browser opened for sign-in, where the platform can. */
  closeBrowser?(): Promise<void>
}

/** While waiting on screen, the engine's status is read again this often. */
const STATUS_POLL_MS = 2000

async function systemBrowser(url: string): Promise<void> {
  await Browser.open({ url })
}

async function closeSystemBrowser(): Promise<void> {
  await Browser.close().catch(() => undefined)
}

/** The host of a page, for a quiet line under a code (`dash.mousse.work/link`). */
function shortUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
  } catch {
    return url
  }
}

export function PlusSignInScreen({ api, status, onDone, onBusy, onPair, groupsEntry, autoStart = false, onClose, openBrowser = systemBrowser, closeBrowser = closeSystemBrowser }: PlusSignInScreenProps) {
  // A sign-in still pending resumes; opened from Settings, the screen starts on its way to the browser.
  const resuming = !!(status?.link && !plusLinked(status))
  const [state, dispatch] = useReducer(signInReducer, status ?? undefined, (current): SignInStep =>
    autoStart && !resuming ? { step: 'starting' } : initialSignIn(current))
  const [code, setCode] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [browserError, setBrowserError] = useState<string>()
  const advancedId = useId()
  const busyRef = useRef(onBusy)
  busyRef.current = onBusy
  const closeRef = useRef(closeBrowser)
  closeRef.current = closeBrowser

  const waiting = state.step === 'waiting' || state.step === 'starting'
  useEffect(() => { busyRef.current?.(waiting || state.step === 'linked') }, [waiting, state.step])

  // How the sign-in ended, from the engine.
  useEffect(() => api.onChanged((event) => {
    if (event.kind !== 'link') return
    dispatch({ type: 'link', state: event.state, ...(event.linkedAccount ? { email: event.linkedAccount } : {}) })
    if (event.state !== 'code_rejected') void closeRef.current().catch(() => undefined)
  }), [api])

  // The browser's code reached the engine (or didn't).
  useEffect(() => api.onReturn((event) => {
    dispatch(event.accepted ? { type: 'returned' } : { type: 'returned', error: plusErrorText(Object.assign(new Error(), { code: event.error })) })
  }), [api])

  // The engine may have finished while this screen wasn't listening: before it subscribed (a sign-in approved while
  // the app was starting) or while the page was away in the browser. Read its status (a local cache read) now, on
  // every return, and every 2 s while waiting on screen, so the screen never depends on catching one event.
  useEffect(() => {
    if (state.step !== 'waiting') return
    let live = true
    const check = () => {
      if (document.visibilityState !== 'visible') return
      void api.status().then((current) => {
        if (!live) return
        if (plusLinked(current)) dispatch({ type: 'link', state: 'approved', ...(current.linkedAccount ? { email: current.linkedAccount } : {}) })
        else if (!current.link && current.linkResult && current.linkResult !== 'approved') dispatch({ type: 'link', state: current.linkResult })
      }, () => undefined)
    }
    check()
    document.addEventListener('visibilitychange', check)
    const timer = setInterval(check, STATUS_POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [api, state.step])

  // A sign-in left waiting past its time has expired, whether or not the engine said so yet.
  const expiresAt = state.step === 'waiting' ? state.link.expiresAt : undefined
  useEffect(() => {
    if (!expiresAt) return
    const timer = setTimeout(() => dispatch({ type: 'timedOut' }), Math.max(0, expiresAt * 1000 - Date.now()))
    return () => clearTimeout(timer)
  }, [expiresAt])

  async function open(url: string) {
    setBrowserError(undefined)
    try {
      await openBrowser(url)
    } catch {
      setBrowserError('The browser could not be opened. Enter the code from the page instead.')
    }
  }

  // Each start is an attempt; Cancel, a new start or leaving the screen ends it, and a start still on its way then
  // changes nothing: no browser opens for it, and a sign-in it made after all is cancelled. A new start waits for the
  // one before it to settle, so that cleanup cancels on the Plus it started on, never the new sign-in.
  const attempt = useRef(0)
  // The Plus URL of the sign-in shown: the one resumed, or the one the last start opened.
  const attemptUrl = useRef<string | undefined>(status?.url)
  const mounted = useRef(false)
  const inflight = useRef<Promise<void>>()
  // Leaving the screen while a sign-in made here waits (Android's Back from Settings) cancels it, as Cancel does.
  const waitingNow = useRef(false)
  waitingNow.current = state.step === 'waiting'
  const apiRef = useRef(api)
  apiRef.current = api
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // React's development checks unmount and mount again at once: only a screen still gone a moment later left.
      setTimeout(() => {
        if (!mounted.current && waitingNow.current) void apiRef.current.linkCancel(attemptUrl.current).catch(() => undefined)
      }, 0)
    }
  }, [])

  function start(): Promise<void> {
    const mine = ++attempt.current
    const current = () => mine === attempt.current && mounted.current
    const previous = inflight.current
    dispatch({ type: 'start' })
    setCode('')
    setBrowserError(undefined)
    const run = (async () => {
      await previous
      if (!current()) return
      // Every call of this attempt names its Plus URL: a code the browser brings back for another sign-in may switch
      // the open one meanwhile, and then the call fails instead of reaching that one.
      const target = plusUrl()
      attemptUrl.current = target
      let link
      try {
        await api.open(target)
        if (!current()) return
        link = await api.linkStart(target)
      } catch (cause) {
        if (current()) dispatch({ type: 'startFailed', message: plusErrorText(cause) })
        return
      }
      if (!current()) {
        await api.linkCancel(target).catch(() => undefined)
        return
      }
      dispatch({ type: 'started', link })
      if (link.browserUrl) await open(link.browserUrl)
    })()
    inflight.current = run
    return run
  }

  async function cancel() {
    attempt.current++
    dispatch({ type: 'cancel' })
    setCode('')
    setBrowserError(undefined)
    onClose?.()
    await api.linkCancel(attemptUrl.current).catch(() => undefined)
    await closeBrowser().catch(() => undefined)
  }

  // Opened from Settings: straight to the browser (once, even when effects run twice).
  const autoStarted = useRef(false)
  useEffect(() => {
    if (!autoStart || resuming || autoStarted.current) return
    autoStarted.current = true
    void start()
    // Only on mount: a sign-in left later shows the screen it ended on.
  }, [])

  async function sendCode(event: FormEvent) {
    event.preventDefault()
    if (!codeReady(code)) return
    dispatch({ type: 'codeSent' })
    try {
      await api.linkCode(code, attemptUrl.current)
    } catch (cause) {
      dispatch({ type: 'codeFailed', message: plusErrorText(cause) })
    }
  }

  async function copyAndOpen(userCode: string, url: string) {
    await navigator.clipboard?.writeText(userCode).catch(() => undefined)
    await open(url)
  }

  if (state.step === 'welcome') {
    return (
      <main className="m-screen m-plus m-plus--welcome">
        <div className="m-plus__panel">
          <div className="m-plus__wordmark"><MousseLogo size={26} /><span>Mousse</span></div>
          <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={88} /></div>
          <div className="m-plus__text">
            <h1>Your computers, anywhere.</h1>
            <p>Open files, run commands and check on agents from your phone.</p>
          </div>
          <Button variant="primary" block onClick={() => void start()}>Sign in with Mousse ID</Button>
          {groupsEntry}
          {onPair && <button type="button" className="m-plus__link" onClick={onPair}>Pair with a code instead</button>}
        </div>
        <section className="m-plus__advanced">
          <button type="button" className="m-plus__fold" aria-expanded={advanced} aria-controls={advancedId} onClick={() => setAdvanced((value) => !value)}>
            <span>Advanced</span>
            <ChevronRight size={14} className="m-plus__chevron" aria-hidden="true" />
          </button>
          <Collapse open={advanced}>
            <div id={advancedId} className="m-plus__advanced-body"><PlusAddressField /></div>
          </Collapse>
        </section>
      </main>
    )
  }

  return (
    <main className="m-screen m-plus">
      <TopBar
        title="Mousse ID"
        leading={state.step === 'linked' ? undefined : <IconButton label="Back" onClick={() => void cancel()}><ChevronLeft size={22} /></IconButton>}
      />
      <div className="m-plus__body">
        <div className="m-plus__panel" aria-live="polite">
          <StepView
            state={state}
            code={code}
            browserError={browserError}
            onCode={(value) => setCode(cleanCode(value))}
            onSendCode={(event) => void sendCode(event)}
            onEnterCode={(openEntry) => dispatch({ type: 'enterCode', open: openEntry })}
            onOpenAgain={(url) => void open(url)}
            onCopyAndOpen={(userCode, url) => void copyAndOpen(userCode, url)}
            onRetry={() => void start()}
            onCancel={() => void cancel()}
            onDone={onDone}
          />
        </div>
      </div>
    </main>
  )
}

interface StepViewProps {
  state: Exclude<SignInStep, { step: 'welcome' }>
  code: string
  browserError?: string
  onCode(value: string): void
  onSendCode(event: FormEvent): void
  onEnterCode(open: boolean): void
  onOpenAgain(url: string): void
  onCopyAndOpen(userCode: string, url: string): void
  onRetry(): void
  onCancel(): void
  onDone(): void
}

function Heading({ title, text }: { title: string; text?: string }) {
  return (
    <div className="m-plus__text">
      <h2>{title}</h2>
      {text && <p>{text}</p>}
    </div>
  )
}

function StepView({ state, code, browserError, onCode, onSendCode, onEnterCode, onOpenAgain, onCopyAndOpen, onRetry, onCancel, onDone }: StepViewProps) {
  const cancel = <button type="button" className="m-plus__link m-plus__link--accent" onClick={onCancel}>Cancel</button>
  switch (state.step) {
    case 'starting':
      return (
        <>
          <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={64} /></div>
          <Heading title="Opening Mousse ID…" />
          <Spinner size={22} label="Starting sign-in" />
          {cancel}
        </>
      )
    case 'waiting': {
      const { link } = state
      if (!link.browserUrl) {
        // An older Mousse Plus with no return to the app: type the code on its website.
        return (
          <>
            <Heading title="Your sign-in code" text="Sign in on the website, then enter this code to link your phone." />
            <div className="m-plus__code" data-testid="plus-user-code">
              <span className="m-plus__code-value">{link.userCode}</span>
              <span className="m-plus__code-url">{shortUrl(link.verifyUrl)}</span>
            </div>
            {browserError && <Notice>{browserError}</Notice>}
            <Button variant="primary" block icon={<Copy size={18} />} onClick={() => onCopyAndOpen(link.userCode, link.verifyUrl)}>Copy code & open website</Button>
            {cancel}
          </>
        )
      }
      return (
        <>
          <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={64} /></div>
          <Heading title="Finish in your browser" text="Sign in and approve this phone. Mousse opens again when you’re done." />
          {!state.entering && <div className="m-plus__waiting"><Spinner size={18} /><span>Waiting for approval…</span></div>}
          {state.error && <Notice>{state.error}</Notice>}
          {browserError && <Notice>{browserError}</Notice>}
          {state.entering ? (
            <form className="m-form" onSubmit={onSendCode} noValidate>
              <Field label="Code from the page" hint="On the sign-in page, choose Show code.">
                <input
                  className="m-input m-plus__code-input"
                  aria-label="Code from the page"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  autoComplete="one-time-code"
                  spellCheck={false}
                  placeholder="ABCD-EFGH"
                  value={code}
                  onChange={(event) => onCode(event.target.value)}
                />
              </Field>
              <Button type="submit" variant="primary" block busy={state.submitting} disabled={!codeReady(code)}>Continue</Button>
              <button type="button" className="m-plus__link" onClick={() => onEnterCode(false)}>Back</button>
            </form>
          ) : (
            <>
              <Button block icon={<ExternalLink size={18} />} onClick={() => onOpenAgain(link.browserUrl!)}>Open the page again</Button>
              <button type="button" className="m-plus__link m-plus__link--accent" onClick={() => onEnterCode(true)}>Enter a code instead</button>
            </>
          )}
          {cancel}
        </>
      )
    }
    case 'expired':
      return (
        <>
          <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={64} /></div>
          <Heading title="Sign-in expired" text="This phone hasn’t been linked yet." />
          <Button variant="primary" block icon={<RefreshCw size={18} />} onClick={onRetry}>Start again</Button>
          {cancel}
        </>
      )
    case 'denied':
      return (
        <>
          <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={64} /></div>
          <Heading title="Sign-in declined" text="This phone wasn’t approved on the sign-in page." />
          <Button variant="primary" block icon={<RefreshCw size={18} />} onClick={onRetry}>Start again</Button>
          {cancel}
        </>
      )
    case 'failed':
      return (
        <>
          <div className="m-plus__hero" aria-hidden="true"><MousseLogo size={64} /></div>
          <Heading title="Couldn’t start sign-in" text={state.message} />
          <Button variant="primary" block icon={<RefreshCw size={18} />} onClick={onRetry}>Try again</Button>
          {cancel}
        </>
      )
    case 'linked':
      return (
        <>
          <div className="m-plus__done" aria-hidden="true"><CircleCheck size={44} /></div>
          {/* The email shows only in Settings › Account; the account appears by its Mousse ID once one is chosen. */}
          <Heading title="Signed in to Mousse ID" text="This phone is on your Mousse ID account." />
          <Button variant="primary" block onClick={onDone}>Continue</Button>
        </>
      )
  }
}
