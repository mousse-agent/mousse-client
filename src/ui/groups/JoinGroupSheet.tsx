import { useEffect, useRef, useState } from 'react'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { AddThisPhone, savedPhoneAdd } from './AddThisPhone'
import { NAME_REFUSED, operationId, validName, type Input, type JoinState, type Reply, type Request } from './contract'
import { LINK_FIELD } from './linkField'
import { CHANGED, TrustServer } from './TrustServer'

type Attempt = Input<'groups.join'>
type Saved = Partial<Attempt> & { operationId: string }

// One join per profile. The operation ID is saved so the status survives a
// restart; the invite link stays in memory and is asked for again if needed.
const attempts = new Map<string, Saved>()
const storageKey = (profileId: string) => 'mousse.groups.join.' + profileId

function saved(profileId: string): Saved | undefined {
  const known = attempts.get(profileId)
  if (known) return known
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(profileId)) ?? 'null')
    if (typeof value?.operationId === 'string' && /^[0-9a-f]{32}$/.test(value.operationId)) {
      const restored: Saved = { operationId: value.operationId as string, displayName: typeof value.displayName === 'string' ? value.displayName : undefined }
      attempts.set(profileId, restored)
      return restored
    }
  } catch { /* Nothing saved. */ }
}

function remember(profileId: string, attempt?: Saved) {
  if (attempt) attempts.set(profileId, attempt)
  else attempts.delete(profileId)
  try {
    if (attempt) localStorage.setItem(storageKey(profileId), JSON.stringify({ operationId: attempt.operationId, displayName: attempt.displayName }))
    else localStorage.removeItem(storageKey(profileId))
  } catch { /* In-memory only. */ }
}

/** Drop the in-memory link as an app restart does, between tests. */
export function forgetJoinsInMemoryOnly() { attempts.clear() }

/** Forget unfinished joins, between tests. */
export function forgetJoins() {
  for (const id of attempts.keys()) remember(id)
  attempts.clear()
}

const failures: Record<string, string> = {
  expired: 'This invite has expired. Ask for a new link.',
  closed: 'The Group closed this request.',
  // A link brings no server the phone has not used before: it ends here, and nothing else is sent.
  trust_failed: 'This phone doesn’t know this server, or its identity changed. Nothing was sent.',
  blocked_address: 'This server’s address leads somewhere this phone was not told to trust, so Mousse did not connect. Try another network, then check again.',
  unsupported: 'This phone cannot join that kind of Group yet.',
  invalid_name: NAME_REFUSED,
}

export function JoinGroupSheet({ profileId, request, close, joined, longNames = false }: {
  profileId: string; request: Request; close(): void; joined(groupId: string, channelId?: string): void; longNames?: boolean
}) {
  const [attempt, setAttempt] = useState(() => saved(profileId))
  const [link, setLink] = useState(attempt?.locator ?? '')
  const [name, setName] = useState(attempt?.displayName ?? '')
  const [preview, setPreview] = useState<Reply<'groups.join.preview'>>()
  /** The person trusted the preview's server here. Only then does a `new` one go on. */
  const [trusted, setTrusted] = useState(false)
  // A preview answers for the link it read: one typed since makes it stale.
  const linkNow = useRef(link)
  linkNow.current = link
  const [state, setState] = useState<JoinState>()
  const [uncertain, setUncertain] = useState(() => !!attempt)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])
  // An add of this phone from before goes on, unless there is a join to finish first.
  const [adding, setAdding] = useState(() => !attempt && !!savedPhoneAdd(profileId))
  const device = !attempt && (adding || preview?.kind === 'device')

  function track(next?: Saved) {
    remember(profileId, next)
    setAttempt(next)
  }

  // `ambiguous`: the call may have reached the Group, so only a status check may follow.
  async function run<T>(work: () => Promise<T>, done: (value: T) => void, ambiguous: boolean) {
    setBusy(true)
    setError('')
    try {
      const value = await work()
      if (live.current) done(value)
    } catch (reason) {
      if (!live.current) return
      const code = (reason as { code?: string })?.code ?? ''
      if (ambiguous && code === 'id_conflict' && attempt) {
        // Another link under this operation ID: nothing was sent. Ask for the original link.
        track({ operationId: attempt.operationId, displayName: attempt.displayName })
        setLink('')
        setUncertain(false)
        setError('This is not the link you used before. Paste the original invite link.')
        return
      }
      if (ambiguous && code === 'unknown_operation') {
        // Nothing was journaled: the same operation ID may ask again.
        setState(undefined)
        setUncertain(false)
        return
      }
      if (ambiguous) {
        setState(undefined)
        setUncertain(true)
      }
      setError(failures[code] ?? (ambiguous ? 'Could not reach the Group. Check its status before trying again.' : 'Could not read this invite.'))
    } finally {
      if (live.current) setBusy(false)
    }
  }

  function settle(next: JoinState) {
    setUncertain(false)
    setState(next)
    if (next.state === 'joined') {
      track(undefined)
      joined(next.groupId, next.channelId)
    } else if (next.state === 'cancelled' || next.state === 'failed') {
      track(undefined)
      if (next.state === 'failed') setError(failures[next.errorCode] ?? 'The join did not finish.')
    }
  }

  const status = (operation = attempt) => operation && run(() => request('groups.join.status', { operationId: operation.operationId }), settle, true)
  const send = (input: Attempt) => run(() => request('groups.join', input), settle, true)

  // A saved join reports where it stands before anything else is offered.
  const checked = useRef(false)
  useEffect(() => {
    if (!checked.current && attempt) { checked.current = true; void status() }
  })

  function ask() {
    const displayName = validName(name, longNames)
    if (!displayName || !link.trim()) return
    const input = { operationId: attempt?.operationId ?? operationId(), locator: link.trim(), displayName }
    checked.current = true
    track(input)
    void send(input)
  }

  // Apply again repeats the journaled join exactly. Only `retry` allows it.
  function applyAgain() {
    const locator = attempt?.locator ?? link.trim()
    if (!attempt || !locator || !attempt.displayName || state?.state !== 'retry' || uncertain) return
    const input = { operationId: attempt.operationId, locator, displayName: attempt.displayName }
    track(input)
    void send(input)
  }

  function read() {
    const locator = link.trim()
    void run(() => request('groups.join.preview', { locator }), next => {
      if (linkNow.current.trim() !== locator) return
      // Nothing goes around a server that is not the one this phone knows.
      if (next.trust === 'changed') return setError(CHANGED)
      // A word this app does not know is no yes.
      if (next.trust !== undefined && next.trust !== 'known' && next.trust !== 'new') return setError('Could not read this invite.')
      setTrusted(false)
      setPreview(next)
    }, false)
  }
  const backToLink = (message = '') => {
    setPreview(undefined)
    setTrusted(false)
    setError(message)
  }

  let body
  if (!attempt && !adding && preview?.trust === 'new' && !trusted) {
    body = <TrustServer key={link.trim()} request={request} locator={link.trim()} host={preview.host} fingerprint={preview.fingerprint}
      trusted={() => setTrusted(true)} ended={backToLink} cancel={() => backToLink()} />
  } else if (device) {
    body = <AddThisPhone profileId={profileId} request={request} added={joined} stop={() => { setAdding(false); backToLink(); setLink('') }} {...(preview ? { link: link.trim(), host: preview.host } : {})} />
  } else if (state?.state === 'pending') {
    body = (
      <>
        <p>Your request is waiting for an admin. Check that they see the same code:</p>
        <strong className="mg-code">{state.comparison}</strong>
        <Button disabled={busy} onClick={() => void status()}>Check status</Button>
      </>
    )
  } else if (uncertain) {
    body = <Button disabled={busy} onClick={() => void status()}>Check status</Button>
  } else if (state?.state === 'retry') {
    body = (
      <>
        <p>The Group has no record of this request.</p>
        {!attempt?.locator && (
          <Field label="Invite link">
            <input className="m-input" {...LINK_FIELD} aria-label="Invite link" value={link} onChange={e => setLink(e.target.value)} />
          </Field>
        )}
        <Button disabled={busy || !(attempt?.locator ?? link.trim())} onClick={applyAgain}>Apply again</Button>
      </>
    )
  } else if (!preview) {
    body = (
      <>
        <Field label="Invite link">
          <input className="m-input" {...LINK_FIELD} aria-label="Invite link" value={link} onChange={e => setLink(e.target.value)} />
        </Field>
        <Button disabled={busy || !link.trim()} onClick={read}>Continue</Button>
      </>
    )
  } else {
    body = (
      <>
        <p>Join a Group on</p>
        <strong>{preview.host}</strong>
        <Field label="Your name in this Group">
          <input className="m-input" aria-label="Your name in this Group" value={name} onChange={e => setName(e.target.value)} />
        </Field>
        <Button disabled={busy || !validName(name, longNames)} onClick={ask}>Ask to join</Button>
      </>
    )
  }

  return (
    <Sheet open title={device ? 'Add this phone' : 'Join a Group'} onClose={close} dismissible={!busy}>
      <div className="mg-sheet mg-stack">
        {error && <Notice>{error}</Notice>}
        {body}
      </div>
    </Sheet>
  )
}
