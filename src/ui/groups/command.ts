import { useEffect, useRef, useState } from 'react'
import { operationId, type Request } from './contract'

type Method = 'groups.pending.decide' | 'groups.leave' | 'groups.delete' | 'groups.devices'
type Frozen = { method: Method; input: { groupId: string; opId: string } & Record<string, unknown>; label?: string }

// Unfinished Group commands by slot. The opId is frozen until the command
// is confirmed, so a retry after a lost reply never runs it twice.
const frozen = new Map<string, Frozen>()

/** Unfinished commands whose slot starts with `prefix`, to recover after their screen is gone. */
export function unfinished(prefix: string) {
  return [...frozen].filter(([slot]) => slot.startsWith(prefix)).map(([slot, command]) => ({ slot, command }))
}

/** Forget every unfinished command, between tests. */
export function forgetCommands() { frozen.clear() }

export type Command = {
  pending?: Frozen
  busy: boolean
  /** Set when the outcome is unknown: retry only with the frozen command. */
  uncertain: boolean
  error: string
  start(method: Method, input: Record<string, unknown> & { groupId: string }, label?: string): void
  retry(): void
}

// A denied or expired lookup leaves the outcome unknown, like a lost reply.
// These answers come before the command is journaled, so nothing ran.
const settled = new Set(['invalid_request', 'conflict', 'stale_revision', 'unsupported', 'not_found'])

export function useCommand(slot: string, request: Request, done: (result: unknown, command: Frozen) => void, changed: () => void = () => {}): Command {
  const [pending, setPending] = useState(() => frozen.get(slot))
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(() => frozen.has(slot))
  const [error, setError] = useState('')
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])

  function freeze(next?: Frozen) {
    if (next) frozen.set(slot, next)
    else frozen.delete(slot)
    setPending(next)
  }

  async function run(command: Frozen) {
    setBusy(true)
    setError('')
    try {
      // After an unknown outcome, ask the journal first.
      if (uncertain) {
        const status = await request('groups.commands.status', { groupId: command.input.groupId, opId: command.input.opId })
          .catch((reason: { code?: string }) => {
            if (reason?.code === 'unknown_operation') return undefined
            throw reason
          })
        if (status?.state === 'committed') return finish(status.result, command)
      }
      const result = await (request as (m: Method, i: unknown) => Promise<unknown>)(command.method, command.input)
      finish(result, command)
    } catch (reason) {
      if (!live.current) return
      const code = (reason as { code?: string })?.code ?? ''
      if (settled.has(code)) {
        freeze(undefined)
        setUncertain(false)
        setError('The Group changed. Check it and try again.')
        changed()
      } else {
        setUncertain(true)
        setError('No confirmation yet. Try again to finish it.')
      }
    } finally {
      if (live.current) setBusy(false)
    }
  }

  function finish(result: unknown, command: Frozen) {
    frozen.delete(slot)
    if (!live.current) return
    setPending(undefined)
    setUncertain(false)
    done(result, command)
  }

  return {
    pending, busy, uncertain, error,
    start(method, input, label) {
      if (busy || pending) return
      const command = { method, input: { ...input, opId: operationId() }, label }
      freeze(command)
      void run(command)
    },
    retry() { if (pending && !busy) void run(pending) },
  }
}
