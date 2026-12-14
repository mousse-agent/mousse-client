import { useState, type FormEvent } from 'react'
import { useConnection } from '../hooks/connection'
import { errorMessage } from '../hooks/useAsync'
import { Button, Field, MousseLogo, Notice } from '../components/primitives'
import { Lock, Mail } from '../components/icons'
import { GoogleMark } from '../components/GoogleMark'

type Pending = 'password' | 'google'

export function SignInScreen() {
  const connection = useConnection()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState<Pending>()
  const [error, setError] = useState<string>()

  async function run(kind: Pending, action: () => Promise<void>) {
    setPending(kind)
    setError(undefined)
    try { await action() } catch (cause) { setError(errorMessage(cause)) } finally { setPending(undefined) }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    void run('password', () => connection.signInWithPassword(email.trim(), password))
  }

  return (
    <main className="m-screen m-signin">
      <div className="m-signin__panel">
        <div className="m-signin__brand">
          <MousseLogo size={30} />
          <h1>Sign in to Mousse</h1>
          <p>Use your Mousse ID to reach the computers on your account.</p>
        </div>

        <Button block icon={<GoogleMark />} busy={pending === 'google'} disabled={!!pending}
          onClick={() => void run('google', () => connection.signInWithGoogle())}>
          Continue with Google
        </Button>

        <div className="m-divider" role="separator"><span>or</span></div>

        <form className="m-form" onSubmit={onSubmit} noValidate>
          <Field label="Email">
            <div className="m-input-wrap">
              <Mail size={17} />
              <input
                className="m-input"
                type="email"
                autoComplete="username"
                inputMode="email"
                autoCapitalize="none"
                spellCheck={false}
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
          </Field>

          <Field label="Password">
            <div className="m-input-wrap">
              <Lock size={17} />
              <input
                className="m-input"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          </Field>

          {error && <Notice>{error}</Notice>}

          <Button type="submit" variant="primary" block busy={pending === 'password'}
            disabled={!email.trim() || !password || pending === 'google'}>
            Sign in
          </Button>
        </form>

        <div className="m-signin__footer">
          <span>New to Mousse?</span>
          <Button variant="ghost" onClick={() => void connection.openSignUp()}>Create account</Button>
        </div>
      </div>
    </main>
  )
}
