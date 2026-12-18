import { useEffect, useRef, useState } from 'react'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { operationId, validName, type Input, type JoinState, type Reply, type Request } from './contract'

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

/** Forget unfinished joins, between tests. */
export function forgetJoins() {
  for (const id of attempts.keys()) remember(id)
  attempts.clear()
}

const failures: Record<string, string> = {
  expired: 'This invite has expired. Ask for a new link.',
  closed: 'The Group closed this request.',
  trust_failed: 'This link does not point to a trusted Spaces server.',
  unsupported: 'This phone cannot join that kind of Group yet.',
}

export function JoinGroupSheet({ profileId, request, close, joined }: {
  profileId: string; request: Request; close(): void; joined(groupId: string, channelId?: string): void
}) {
  const [attempt, setAttempt] = useState(() => saved(profileId))
  const [link, setLink] = useState(attempt?.locator ?? '')
  const [name, setName] = useState(attempt?.displayName ?? '')
  const [preview, setPreview] = useState<Reply<'groups.join.preview'>>()
  const [state, setState] = useState<JoinState>()
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])

  function track(next?: Saved) {
    remember(profileId, next)
    setAttempt(next)
  }

  async function run<T>(work: () => Promise<T>, done: (value: T) => void) {
    setBusy(true)
    setError('')
    try {
      const value = await work()
      if (live.current) done(value)
    } catch (reason) {
      if (!live.current) return
      const code = (reason as { code?: string })?.code ?? ''
      if (attempt || code === 'uncertain' || code === 'timeout' || code === 'unavailable') setUncertain(true)
      setError(failures[code] ?? 'Could not reach the Group. Check its status before trying again.')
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

  const status = (operation = attempt) => operation && run(() => request('groups.join.status', { operationId: operation.operationId }), settle)
  const send = (input: Attempt) => run(() => request('groups.join', input), settle)

  // A saved join reports where it stands before anything else is offered.
  const checked = useRef(false)
  useEffect(() => {
    if (!checked.current && attempt) { checked.current = true; void status() }
  })

  function ask() {
    const displayName = validName(name)
    if (!displayName || !link.trim()) return
    const input = { operationId: attempt?.operationId ?? operationId(), locator: link.trim(), displayName }
    checked.current = true
    track(input)
    void send(input)
  }

  // Apply again repeats the journaled join exactly. Only `retry` allows it.
  function applyAgain() {
    if (!attempt?.locator || !attempt.displayName || state?.state !== 'retry') return
    void send({ operationId: attempt.operationId, locator: attempt.locator, displayName: attempt.displayName })
  }

  let body
  if (state?.state === 'pending') {
    body = (
      <>
        <p>Your request is waiting for an admin. Check that they see the same code:</p>
        <strong className="mg-code">{state.comparison}</strong>
        <Button disabled={busy} onClick={() => void status()}>Check status</Button>
      </>
    )
  } else if (state?.state === 'retry') {
    body = (
      <>
        <p>The Group has no record of this request.</p>
        {!attempt?.locator && (
          <Field label="Invite link">
            <input className="m-input" aria-label="Invite link" value={link} onChange={e => {
              setLink(e.target.value)
              if (attempt) track({ ...attempt, locator: e.target.value.trim() || undefined })
            }} />
          </Field>
        )}
        <Button disabled={busy || !attempt?.locator} onClick={applyAgain}>Apply again</Button>
      </>
    )
  } else if (uncertain || (attempt && !state)) {
    body = <Button disabled={busy} onClick={() => void status()}>Check status</Button>
  } else if (!preview) {
    body = (
      <>
        <Field label="Invite link">
          <input className="m-input" aria-label="Invite link" value={link} onChange={e => setLink(e.target.value)} />
        </Field>
        <Button disabled={busy || !link.trim()} onClick={() => void run(() => request('groups.join.preview', { locator: link.trim() }), setPreview)}>Continue</Button>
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
        <Button disabled={busy || !validName(name)} onClick={ask}>Ask to join</Button>
      </>
    )
  }

  return (
    <Sheet open title="Join a Group" onClose={close} dismissible={!busy}>
      <div className="mg-sheet mg-stack">
        {error && <Notice>{error}</Notice>}
        {body}
      </div>
    </Sheet>
  )
}
