import { useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { operationId, type Input, type Reply, type Request } from './contract'

/** The preview's `changed`, and a review that answers with another key than the link has. The end: nothing goes around it. */
export const CHANGED = 'This server isn’t the one this phone knows under that address. Nothing was sent.'

/** What ends a review or a trust. Anything else may be tried again. */
const UNPROVEN = 'This server could not prove that it is the one in the link. Nothing was sent.'
const ENDS: Record<string, string> = {
  changed: CHANGED,
  trust_failed: UNPROVEN,
  // The same, in the words of a client from before the names were agreed.
  identity_changed: CHANGED,
  fingerprint_mismatch: UNPROVEN,
  trust_material_missing: 'This link doesn’t say enough about its server to check it. Ask for a new one.',
  blocked_address: 'This phone doesn’t connect to that address. Nothing was sent.',
  unknown_method: 'This phone can’t check a new server yet.',
  unsupported: 'This phone can’t check a new server yet.',
  not_supported: 'This phone can’t check a new server yet.',
}
const RAN_OUT = 'The check ran out. Check the server again.'

/** Read aloud and compared in fours. Not upper-cased: a fingerprint may be base64, where case counts. */
const grouped = (fingerprint: string) => fingerprint.match(/.{1,4}/g)?.join(' ') ?? fingerprint

/**
 * A link's server this phone does not know yet. It is checked first, which sends nothing of the person or the Group, then
 * trusted only on the person's own yes and the phone's confirmation. Trusting joins nothing: what comes after has a press
 * of its own. Never from the link alone, and never once the key differs from the link's or the check ran out.
 */
export function TrustServer({ request, locator, host, fingerprint, trusted, ended, cancel }: {
  request: Request
  /** The link and what its preview read from it, offline. */
  locator: string; host: string; fingerprint: string
  trusted(): void
  /** Nothing goes on with this link: say so. */
  ended(message: string): void
  cancel(): void
}) {
  const [review, setReview] = useState<Reply<'groups.server.review'>>()
  /** A trust whose answer is not known: only the same call goes again. */
  const [asked, setAsked] = useState<Input<'groups.server.trust'>>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  // Each step numbers its call: an answer to one before (a Cancel, a check again) changes nothing.
  const step = useRef(0)

  async function call<T>(work: () => Promise<T>, done: (value: T) => void, failed: (code: string) => void) {
    const mine = ++step.current
    setBusy(true)
    setError('')
    try {
      const value = await work()
      if (live.current && mine === step.current) done(value)
    } catch (reason) {
      if (live.current && mine === step.current) failed((reason as { code?: string } | null)?.code ?? '')
    } finally {
      if (live.current && mine === step.current) setBusy(false)
    }
  }

  function check() {
    setAsked(undefined)
    void call(() => request('groups.server.review', { locator }), answer => {
      if (typeof answer?.candidateId !== 'string' || !answer.candidateId || typeof answer.fingerprint !== 'string') {
        setError('Could not check that server. Try again.')
      } else if (answer.fingerprint.toLowerCase() !== fingerprint.toLowerCase() || answer.host !== host) ended(CHANGED)
      else setReview(answer)
    }, code => {
      if (code === 'expired') ended('This link has expired. Ask for a new one.')
      else if (Object.hasOwn(ENDS, code)) ended(ENDS[code]!)
      else setError('Could not reach that server. Try again.')
    })
  }

  function trust(input: Input<'groups.server.trust'>) {
    if (!review || !(Date.now() < review.expires)) {
      setReview(undefined)
      setAsked(undefined)
      setError(RAN_OUT)
      return
    }
    setAsked(input)
    void call(() => request('groups.server.trust', input), answer => {
      if (answer?.state === 'trusted') trusted()
      else setError('No confirmation yet. Try again to finish it.')
    }, code => {
      if (code === 'not_confirmed') {
        // Turned down on the phone: nothing was trusted, and a yes later is a call of its own.
        setAsked(undefined)
        setError('This server was not trusted. Nothing changed.')
      } else if (code === 'expired') {
        setReview(undefined)
        setAsked(undefined)
        setError(RAN_OUT)
      } else if (Object.hasOwn(ENDS, code)) ended(ENDS[code]!)
      else setError('No confirmation yet. Try again to finish it.')
    })
  }

  function stop() {
    step.current++
    cancel()
  }

  return (
    <>
      {error && <Notice>{error}</Notice>}
      {!review ? (
        <>
          <p>This phone doesn’t know this server yet</p>
          <strong>{host}</strong>
          <p>Checking it sends nothing about you or the Group.</p>
          <Button variant="primary" disabled={busy} onClick={check}>Check this server</Button>
        </>
      ) : (
        <>
          <strong>{review.host}</strong>
          {/* The digits are read aloud too: who can't see them compares them all the same. */}
          <p>Server fingerprint</p>
          <code className="mg-code">{grouped(review.fingerprint)}</code>
          <p>Compare it with what the person who runs the server gives you.</p>
          {review.network === 'private' && <p>This address is in a private network.</p>}
          <p>If you trust it, this server carries the Group’s messages for this phone.</p>
          {asked ? (
            <Button variant="primary" disabled={busy} onClick={() => trust(asked)}>Try again</Button>
          ) : (
            <Button variant="primary" disabled={busy}
              onClick={() => trust({ operationId: operationId(), candidateId: review.candidateId, fingerprint: review.fingerprint })}>
              Trust this server
            </Button>
          )}
        </>
      )}
      {/* Not while a yes is on its way: it may count already. */}
      <Button variant="ghost" disabled={busy && !!asked} onClick={stop}>Cancel</Button>
    </>
  )
}
