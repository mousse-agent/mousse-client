import { useEffect, useRef, useState } from 'react'
import { Button, Field, Notice } from '../components/primitives'
import { operationId, type Request } from './contract'
import { LINK_FIELD } from './linkField'

/** One for each profile. The ID outlives a restart. The link stays in memory, and is asked for again. */
type Saved = { operationId: string; locator?: string }
const adds = new Map<string, Saved>()
const storageKey = (profileId: string) => 'mousse.groups.device.' + profileId

/** This phone was being added to a Group its person is in, and it isn't known yet that it was. */
export function savedPhoneAdd(profileId: string): Saved | undefined {
  const known = adds.get(profileId)
  if (known) return known
  try {
    const id: unknown = localStorage.getItem(storageKey(profileId))
    if (typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) {
      const saved = { operationId: id }
      adds.set(profileId, saved)
      return saved
    }
  } catch { /* Nothing saved. */ }
}
function remember(profileId: string, saved?: Saved) {
  if (saved) adds.set(profileId, saved)
  else adds.delete(profileId)
  try {
    if (saved) localStorage.setItem(storageKey(profileId), saved.operationId)
    else localStorage.removeItem(storageKey(profileId))
  } catch { /* In memory only. */ }
}
/** Drops what an app restart drops, between tests. */
export function forgetPhoneAddsInMemoryOnly() { adds.clear() }

/** What ends it. After any other failure it may have gone through, and the same call is made again. */
const ENDS: Record<string, string> = {
  expired: 'This link has expired. Make a new one on your computer.',
  existing: 'This phone is in that Group already.',
  access_denied: 'This phone was not added. Its request was turned down, or it was removed.',
  // A link brings no server the phone has not used before: it ends here, and nothing else is sent.
  trust_failed: 'This phone doesn’t know this server, or its identity changed. Nothing was sent.',
  unsupported: 'This phone cannot be added to that Group.',
  invalid_request: 'This link cannot be read. Make a new one on your computer.',
}

/**
 * Makes this phone one more device of its person in a Group they are in already. A device of theirs that is in it says yes,
 * after comparing the code. Each step is the same call under the same ID, so a lost answer adds no second device. It is
 * nothing to do with pairing the phone with a computer, and gives no access to one.
 */
export function AddThisPhone({ profileId, request, link, host, added, stop }: {
  profileId: string; request: Request
  /** The link that was just read, and where it leads. Without one, an add from before is gone on with. */
  link?: string; host?: string
  added(groupId: string): void
  /** Back to another link. What was asked for runs out by itself. */
  stop(): void
}) {
  const [saved, setSaved] = useState(() => (link ? undefined : savedPhoneAdd(profileId)))
  const [typed, setTyped] = useState('')
  const [pending, setPending] = useState<{ comparison: string; /** The one before ran out, and a yes to it adds nothing. */ anew?: true }>()
  const [ended, setEnded] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  // Once one is saved, only its own link goes on with it: one just read may be the wrong one, after `id_conflict`.
  const locator = saved ? saved.locator : link

  async function ask(input: { operationId: string; locator: string }) {
    // Typed in to go on with one from before: a wrong one says nothing of that.
    const typedIn = !!saved && !saved.locator
    remember(profileId, input)
    setSaved(input)
    setBusy(true)
    setError('')
    try {
      const answer = await request('groups.devices', { action: 'add', ...input })
      const { state, comparison, groupId } = answer
      if (answer.operationId !== input.operationId) throw { code: 'invalid_answer' }
      if (state === 'added' && typeof groupId === 'string' && groupId) {
        remember(profileId)
        if (live.current) added(groupId)
      } else if (state === 'pending' && typeof comparison === 'string' && /^[0-9a-f]{4,64}$/i.test(comparison)) {
        if (live.current) setPending(before => (before && before.comparison !== comparison ? { comparison, anew: true } : before ?? { comparison }))
      } else throw { code: 'invalid_answer' }
    } catch (reason) {
      const code = (reason as { code?: string } | null)?.code ?? ''
      if (code === 'id_conflict' || (typedIn && (code === 'invalid_request' || code === 'trust_failed'))) {
        // Another link under this ID: nothing was sent.
        const again = { operationId: input.operationId }
        remember(profileId, again)
        if (!live.current) return
        setSaved(again)
        setTyped('')
        setError('This is not the link you used before. Paste that one.')
      } else if (Object.hasOwn(ENDS, code)) {
        remember(profileId)
        if (live.current) setEnded(ENDS[code]!)
      } else if (live.current) setError('Could not reach the Group. Check again.')
    } finally {
      if (live.current) setBusy(false)
    }
  }

  if (ended) return <><Notice>{ended}</Notice><Button variant="ghost" onClick={stop}>Use another link</Button></>
  return (
    <>
      {error && <Notice>{error}</Notice>}
      {!saved ? (
        <>
          <p>Add this phone to your Group on</p>
          <strong>{host}</strong>
          <p>It becomes one more device of yours there. Private messages from before stay on your other devices.</p>
          <Button variant="primary" disabled={busy || !locator} onClick={() => void ask({ operationId: operationId(), locator: locator! })}>Add this phone</Button>
        </>
      ) : !locator ? (
        <>
          <p>Paste the link again to go on with adding this phone.</p>
          <Field label="Link"><input className="m-input" {...LINK_FIELD} aria-label="Link" value={typed} onChange={event => setTyped(event.target.value)} /></Field>
          <Button disabled={busy || !typed.trim()} onClick={() => void ask({ operationId: saved.operationId, locator: typed.trim() })}>Continue</Button>
        </>
      ) : (
        <>
          {pending && (
            <>
              {pending.anew && <Notice tone="info">The last code ran out, so there is a new one.</Notice>}
              <p>On your computer, open the Group’s settings and find Your devices. Press Add only if it shows this code:</p>
              <strong className="mg-code">{pending.comparison.toUpperCase().match(/.{1,4}/g)?.join(' ')}</strong>
            </>
          )}
          <Button disabled={busy} onClick={() => void ask({ operationId: saved.operationId, locator })}>Check status</Button>
        </>
      )}
      {saved && <Button variant="ghost" disabled={busy} onClick={() => { remember(profileId); stop() }}>Use another link</Button>}
    </>
  )
}
