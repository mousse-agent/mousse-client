import { useEffect, useId, useRef, useState } from 'react'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { validName } from './contract'
import { Portrait, Switch } from './Roster'
import { type CreationProps, useGroupCreation } from './useGroupCreation'

const titles = {
  draft: 'Create a new Group', link: 'Connect your server', review: 'Confirm your server',
  signIn: 'Sign in to create your Group', check: 'Creating your Group', consent: 'Add agents to your Group?',
}

export function CreateGroupSheet(props: CreationProps) {
  const { session, directory } = props
  const { projects = [], agents = [], pending } = session
  const flow = useGroupCreation(props)
  const { step, busy, error, field, candidate, server, back, dismiss } = flow
  const [name, setName] = useState('')
  const [project, setProject] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const nameField = useRef<HTMLInputElement>(null)
  const selfHost = useRef<HTMLButtonElement>(null)
  const action = useRef<HTMLButtonElement>(null)
  const previous = useRef(step)
  const destinationId = useId()
  const writable = directory.canWrite()
  const blocked = busy || !writable
  const longHost = server && server.host.length > 64
  const submitLabel = server ? 'Create on ' + server.host : 'Create Group'
  const canGoBack = step === 'link' || step === 'review' || step === 'signIn'
  const invalid = !validName(name)
  const chosen = (ids: string[]) => ids.map(id => agents.find(agent => agent.id === id))
  const unavailable = (ids: string[]) => chosen(ids).some(agent => !agent?.available)
  const consentIds = pending?.request.agentIds ?? []

  useEffect(() => {
    const returnToLink = step === 'draft' && previous.current === 'link'
    const focus = returnToLink ? selfHost.current : nameField.current ?? field.current ?? action.current
    focus?.focus()
    previous.current = step
  }, [step, field])

  function submit() {
    if (blocked) return
    if (invalid) return nameField.current?.focus()
    if (!unavailable(selected)) void flow.create(name, project, selected)
  }

  return (
    <Sheet open title={titles[step]} onClose={dismiss} onBack={canGoBack ? back : dismiss}>
      <div className="mg-sheet mg-stack">
        {canGoBack && <Button className="mg-back" variant="ghost" onClick={back}>Back</Button>}
        {step === 'draft' && (
          <form className="mg-stack" onSubmit={event => { event.preventDefault(); submit() }}>
            <Field label="Group name">
              <input className="m-input" ref={nameField} aria-label="Group name" aria-invalid={!!name && invalid}
                placeholder="Design team" value={name} disabled={busy} onChange={event => setName(event.target.value)} />
            </Field>
            {name && invalid && <p role="alert">Use 1 to 120 characters without control characters.</p>}
            {projects.length > 0 && (
              <Field label="Project" hint="Optional, on this device">
                <select className="m-input" value={project} disabled={busy} onChange={event => setProject(event.target.value)}>
                  <option value="">No project</option>
                  {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
            )}
            {agents.length > 0 && (
              <section aria-label="Agents">
                <h3>Agents <small>{selected.length} of {agents.length}</small></h3>
                <div className="mg-card">
                  {agents.map(agent => {
                    const checked = selected.includes(agent.id)
                    return (
                      <Switch key={agent.id} label={agent.name} checked={checked} disabled={busy || (!agent.available && !checked)}
                        toggle={() => setSelected(checked ? selected.filter(id => id !== agent.id) : [...selected, agent.id])}>
                        <Portrait name={agent.name} />
                        <span className="mg-name">{agent.name}{!agent.available && <small>Offline</small>}</span>
                      </Switch>
                    )
                  })}
                </div>
                <p>Optional. You’ll confirm access after creating the Group.</p>
              </section>
            )}
            <p>Everyone in this Group joins #general automatically.</p>
            {server && (
              <div className="mg-card mg-row mg-destination">
                <strong id={destinationId}>{server.host}</strong>
                <Button disabled={busy} onClick={flow.chooseServer}>Change server</Button>
              </div>
            )}
            <p>Messages are stored on {server ? 'this server' : 'Mousse servers'}. Operators can read them.</p>
            <div className={server ? 'mg-save mg-server-actions' : 'mg-save'}>
              {!server && (
                <button className="mg-selfhost" type="button" ref={selfHost} disabled={busy} onClick={flow.chooseServer}>
                  selfhost your spaces
                </button>
              )}
              <Button type="submit" variant="primary" disabled={blocked || invalid || unavailable(selected)}
                aria-describedby={longHost ? destinationId : undefined}>
                {longHost ? 'Create on this server' : submitLabel}
              </Button>
            </div>
          </form>
        )}
        {step === 'link' && <p>Paste the server link from your administrator. You’ll review the server before connecting.</p>}
        {step === 'signIn' && (
          <>
            <p>If you approve the link in your browser, this phone will get full access to every computer on your account.</p>
            <Button variant="primary" disabled={blocked} onClick={() => void flow.signIn(false)}>Continue in browser</Button>
          </>
        )}
        {(step === 'link' || step === 'signIn') && (
          <form key={step} className="mg-stack" autoComplete="off" onSubmit={event => {
            event.preventDefault()
            if (step === 'link') void flow.review()
            else void flow.signIn(true)
          }}>
            <Field label={step === 'link' ? 'Server link' : 'Paste code'}>
              <input className="m-input" ref={field} type="password" autoComplete="off" spellCheck={false}
                autoCapitalize="none" maxLength={4096} disabled={busy} />
            </Field>
            <Button type="submit" disabled={blocked}>{step === 'link' ? 'Review server' : 'Use code'}</Button>
          </form>
        )}
        {step === 'review' && candidate && (
          <>
            <div className="mg-card mg-stack mg-server">
              <strong>{candidate.host}</strong>
              <p>Verified key</p>
              <code>{candidate.fingerprint}</code>
            </div>
            <p>You can create Groups here. Server operators can read messages.</p>
            <Button ref={action} variant="primary" disabled={blocked} onClick={() => void flow.connect()}>Connect</Button>
          </>
        )}
        {step === 'check' && pending && (
          <>
            <strong>{pending.request.name}</strong>
            <p>{pending.host ?? 'Mousse servers'}. You can close this sheet and check again from Groups.</p>
            <Button ref={action} variant="primary" disabled={blocked} onClick={() => void flow.check()}>Check status</Button>
          </>
        )}
        {step === 'consent' && (
          <>
            <p>Everyone in this Group can ask these agents to work. They can read messages in #general.</p>
            <strong>{chosen(consentIds).map(agent => agent?.name ?? 'Unavailable agent').join(', ')}</strong>
            <p>Your Group is ready even if you skip this step.</p>
            <Button ref={action} disabled={blocked} onClick={() => void flow.consent(false)}>Not now</Button>
            <Button variant="primary" disabled={blocked || unavailable(consentIds)} onClick={() => void flow.consent(true)}>Add agents</Button>
          </>
        )}
        {error && <Notice>{error}</Notice>}
        <p role="status">{busy ? 'Working…' : !writable ? 'Reconnect to continue.' : ''}</p>
        {directory.status === 'failed' && <Button onClick={directory.refresh}>Try loading Groups again</Button>}
      </div>
    </Sheet>
  )
}
