import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { TerminalRow } from '../../connection/terminals'
import { terminalMessage, terminalTitle } from '../../connection/terminals'
import { useComputer } from '../hooks/connection'
import { ChevronDown, Plus, X } from '../components/icons'
import { Button, IconButton, Notice, Spinner } from '../components/primitives'
import { useBackLayer } from '../state/backLayers'
import { TerminalScreen } from '../terminal/TerminalScreen'
import '../theme/terminal.css'

// The terminal to show when the Terminal panel next opens in a thread: one a quick action just opened (ActionsPanel.tsx).
const nextTerminals = new Map<string, string>()
const terminalKey = (nodeId: string, threadId: string) => `${nodeId}/${threadId}`
/** Shows `ptyId` the next time the thread's Terminal panel opens, in place of its first terminal. */
export const showTerminalNext = (nodeId: string, threadId: string, ptyId: string) => { nextTerminals.set(terminalKey(nodeId, threadId), ptyId) }

/** How often the list is read again while it is on screen: nothing says that the computer opened or closed a terminal. */
export const TERMINALS_POLL_MS = 5_000

/** The program a terminal runs, or its label from a computer that doesn't say. */
const rowName = (row: TerminalRow) => row.program ?? row.label

/**
 * A thread's terminals on its computer, as a panel of the thread's page (ThreadPanels.tsx): one shown at a time. Its
 * title names the one shown and opens the list of them all, to go to another, close one or open a new one. `leading` and
 * `trailing` are the page's own buttons for its title bar.
 */
export function TerminalPanel({ nodeId, threadId, leading, trailing, onShowThread }: { nodeId: string; threadId: string; leading: ReactNode; trailing?: ReactNode; onShowThread(): void }) {
  const { session, link, unreachable, error: linkError, store } = useComputer(nodeId)
  // While the computer is out of reach the terminal stays as it is, with what was being typed. It says so itself.
  const terminals = (session ?? (unreachable ? store.latestSession() : undefined))?.terminals
  const [rows, setRows] = useState<TerminalRow[]>()
  const [selected, setSelected] = useState(() => nextTerminals.get(terminalKey(nodeId, threadId)))
  // Shown once: the panel opens on its first terminal again after this.
  useEffect(() => { nextTerminals.delete(terminalKey(nodeId, threadId)) }, [nodeId, threadId])
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const [closing, setClosing] = useState<string[]>([])
  const [listOpen, setListOpen] = useState(false)
  // The title each terminal's programs gave it, for those shown so far: newer than the list's.
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({})
  const [made, setMade] = useState<string>()
  // Keep the latest list useful for other tabs, even if a close finishes while it is in flight.
  const closedDuringList = useRef<Set<string>>()

  const load = useCallback(async ({ keepError = false, created }: { keepError?: boolean; created?: string } = {}) => {
    if (!terminals) return
    if (!keepError) setError(undefined)
    const closed = new Set<string>()
    closedDuringList.current = closed
    try {
      const rows = await terminals.list(threadId)
      if (closedDuringList.current !== closed) return
      const listed = rows.filter((entry) => !closed.has(entry.id))
      if (created && !closed.has(created) && !listed.some((entry) => entry.id === created)) {
        listed.push({ id: created, label: `Terminal ${rows.length + 1}` })
      }
      setRows(listed)
      setSelected((current) => (current && listed.some((entry) => entry.id === current) ? current : listed[0]?.id))
    } catch (failure) {
      if (!keepError && closedDuringList.current === closed) setError(terminalMessage(failure))
    } finally {
      if (closedDuringList.current === closed) closedDuringList.current = undefined
    }
  }, [terminals, threadId])
  useEffect(() => { void load() }, [load])

  const create = async () => {
    if (!terminals || busy) return
    setListOpen(false)
    setBusy(true)
    setError(undefined)
    let id: string
    try {
      id = await terminals.create(threadId)
    } catch (failure) {
      setError(terminalMessage(failure))
      setBusy(false)
      return
    }
    // The shell exists now: it is shown and selected even if reading the list again fails, so New terminal is not
    // pressed again for it.
    setRows((current) => (current?.some((entry) => entry.id === id) ? current : [...(current ?? []), { id, label: `Terminal ${(current?.length ?? 0) + 1}` }]))
    setSelected(id)
    setMade(id)
    await load({ created: id })
    setBusy(false)
  }

  const close = async (row: TerminalRow) => {
    if (!terminals || closing.includes(row.id)) return
    setClosing((ids) => [...ids, row.id])
    setError(undefined)
    try {
      await terminals.kill(threadId, row.id)
      closedDuringList.current?.add(row.id)
      setRows((current) => current?.filter((entry) => entry.id !== row.id))
    } catch (failure) {
      setError(terminalMessage(failure))
      // A lost reply may still mean the shell exited. Reconcile without replaying the close.
      void load({ keepError: true })
    } finally {
      setClosing((ids) => ids.filter((id) => id !== row.id))
    }
  }

  const active = rows?.find((entry) => entry.id === selected) ?? rows?.[0]
  const place = active ? rows!.indexOf(active) : -1
  const detailOf = (row: TerminalRow) => (row.detail === row.label ? row.detail : titles[row.id] || row.detail)
  const nameOf = (row: TerminalRow) => [rowName(row), detailOf(row)].filter(Boolean).join(', ')
  const pick = (id: string) => {
    setSelected(id)
    setListOpen(false)
  }
  const closeList = useCallback(() => setListOpen(false), [])
  useBackLayer(listOpen, closeList)
  // With no terminal left there is no list: it does not come back with the next one, nor take a Back press.
  const empty = rows?.length === 0
  useEffect(() => { if (empty) setListOpen(false) }, [empty])
  const opened = useCallback((id: string) => setMade((now) => (now === id ? undefined : now)), [])
  const refresh = useCallback(() => void load({ keepError: true }), [load])
  const known = rows !== undefined
  useEffect(() => {
    if (!known) return undefined
    // A list still on its way is waited for: on a slow link, none would ever arrive otherwise.
    const read = () => { if (document.visibilityState !== 'hidden' && !closedDuringList.current) refresh() }
    const timer = window.setInterval(read, TERMINALS_POLL_MS)
    document.addEventListener('visibilitychange', read)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', read)
    }
  }, [known, refresh])
  const setTitle = useCallback((id: string, title: string) => setTitles((now) => ({ ...now, [id]: terminalTitle(title) })), [])

  let body
  if (!session && link === 'removed') body = <Notice>This computer removed this phone.</Notice>
  else if (!session && !rows?.length && (link === 'error' || link === 'closed')) {
    body = (
      <div className="m-terminal__empty">
        <Notice>{linkError ? `Lost the connection to the computer: ${linkError}` : 'Lost the connection to the computer.'}</Notice>
        <Button onClick={() => store.retry()}>Try again</Button>
      </div>
    )
  } else if (!session && !rows?.length) body = <div className="m-loading"><Spinner label="Connecting" /><span>Connecting…</span></div>
  else if (!terminals) body = <Notice>This computer does not offer terminals to phones.</Notice>
  else if (!rows && !error) body = <div className="m-loading"><Spinner label="Loading terminals" /></div>
  else if (!rows?.length) {
    body = (
      <div className="m-terminal__empty">
        {error ? <Notice>{error}</Notice> : <p>No terminals open</p>}
        <div className="m-terminal__empty-actions">
          {error && <Button variant="ghost" onClick={() => void load()}>Try again</Button>}
          <Button variant="primary" busy={busy} onClick={() => void create()}>New terminal</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="m-screen m-terminal">
      <header className="m-terminal__bar">
        {leading}
        <h1>
          {active && !body ? (
            <button type="button" className="m-terminal__title" aria-label={`Open terminals: ${nameOf(active)}`} aria-expanded={listOpen} onClick={() => setListOpen((open) => !open)}>
              <b>{rowName(active)}</b>
              <small>{detailOf(active)}</small>
              {rows!.length > 1 && <small className="m-terminal__place">{place + 1} of {rows!.length}</small>}
              <ChevronDown size={15} />
            </button>
          ) : <span className="m-terminal__title"><b>Terminal</b></span>}
        </h1>
        {terminals && <IconButton label="New terminal" onClick={() => void create()} disabled={busy}>{busy ? <Spinner size={18} /> : <Plus />}</IconButton>}
        {trailing}
      </header>
      {body ?? (
        <>
          {error && <Notice>{error}</Notice>}
          <div className="m-terminal__stage">
            {active && (
              <TerminalScreen
                nodeId={nodeId}
                threadId={threadId}
                terminals={terminals!}
                row={active}
                name={rowName(active)}
                closing={closing.includes(active.id)}
                made={made}
                onOpened={opened}
                onTitle={setTitle}
                onChanged={refresh}
                {...(rows!.length > 1 ? { onStep: (step: -1 | 1) => pick(rows![(place + step + rows!.length) % rows!.length]!.id) } : {})}
                onShowThread={onShowThread}
              />
            )}
            {listOpen && (
              <div className="m-terminal__scrim" onClick={closeList}>
                <ul className="m-terminal__list" aria-label="Open terminals" onClick={(event) => event.stopPropagation()}>
                  {rows!.map((row) => {
                    const leaving = closing.includes(row.id)
                    return (
                      <li key={row.id} data-active={row.id === active?.id || undefined}>
                        <button type="button" className="m-terminal__row" aria-current={row.id === active?.id || undefined} aria-label={nameOf(row)} onClick={() => pick(row.id)}>
                          <i data-busy={row.busy || undefined} aria-hidden="true" />
                          <b>{rowName(row)}</b>
                          <small>{detailOf(row)}</small>
                        </button>
                        <button type="button" className="m-terminal__close" aria-label={`${leaving ? 'Closing' : 'Close'} ${nameOf(row)}`} disabled={leaving} onClick={() => void close(row)}>
                          {leaving ? <Spinner size={14} /> : <X size={15} />}
                        </button>
                      </li>
                    )
                  })}
                  <li>
                    <button type="button" className="m-terminal__row" disabled={busy} onClick={() => void create()}><Plus size={16} />New terminal</button>
                  </li>
                </ul>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
