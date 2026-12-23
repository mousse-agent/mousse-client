import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { TerminalAttachment, TerminalRow, ThreadTerminals } from '../../connection/terminals'
import { terminalMessage } from '../../connection/terminals'
import { useComputer } from '../hooks/connection'
import { ArrowUp, Plus, X } from '../components/icons'
import { Button, IconButton, Notice, Spinner, TopBar } from '../components/primitives'
import { TerminalText } from '../terminal/terminalText'

/** Keys a phone keyboard lacks, as the bytes a terminal expects. */
const KEYS: Array<{ label: string; name: string; data: string }> = [
  { label: 'Tab', name: 'Tab', data: '\t' },
  { label: 'Ctrl C', name: 'Control C', data: '\x03' },
  { label: 'Esc', name: 'Escape', data: '\x1b' },
  { label: '↑', name: 'Up arrow', data: '\x1b[A' },
  { label: '↓', name: 'Down arrow', data: '\x1b[B' },
  { label: '←', name: 'Left arrow', data: '\x1b[D' },
  { label: '→', name: 'Right arrow', data: '\x1b[C' },
]

type AttachState =
  | { kind: 'connecting' }
  | { kind: 'ready'; generation: number }
  | { kind: 'paused'; message: string; final: boolean }
  | { kind: 'exited' }

/** One terminal on screen: its output as plain lines, and where its connection is. */
function useAttachedTerminal(terminals: ThreadTerminals, threadId: string, ptyId: string) {
  const model = useRef(new TerminalText())
  const [text, setText] = useState('')
  const [state, setState] = useState<AttachState>({ kind: 'connecting' })
  const attachment = useRef<TerminalAttachment>()
  // An attach goes on over the next link by itself: a new session changes nothing here.
  const latest = useRef(terminals)
  latest.current = terminals

  useEffect(() => {
    model.current = new TerminalText()
    setText('')
    setState({ kind: 'connecting' })
    let frame = 0
    const show = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setText(model.current.toString())
      })
    }
    const attached = latest.current.attach(threadId, ptyId, (event) => {
      if (event.type === 'output') {
        if (event.reset) model.current.reset()
        model.current.write(event.text)
        show()
      } else if (event.type === 'ready') setState({ kind: 'ready', generation: event.generation })
      else if (event.type === 'connecting') setState({ kind: 'connecting' })
      else if (event.type === 'paused') setState({ kind: 'paused', message: event.message, final: event.final })
      else setState({ kind: 'exited' })
    })
    attachment.current = attached
    return () => {
      cancelAnimationFrame(frame)
      attached.stop()
      attachment.current = undefined
    }
  }, [threadId, ptyId])

  const generation = state.kind === 'ready' ? state.generation : 0
  const write = useCallback((data: string) => attachment.current?.write(generation, data) ?? false, [generation])
  const resize = useCallback((cols: number, rows: number) => attachment.current?.resize(generation, cols, rows) ?? false, [generation])
  return { text, state, write, resize }
}

function TerminalView({ terminals, threadId, row, closing }: { terminals: ThreadTerminals; threadId: string; row: TerminalRow; closing: boolean }) {
  const { text, state, write, resize } = useAttachedTerminal(terminals, threadId, row.id)
  const [draft, setDraft] = useState('')
  const screen = useRef<HTMLPreElement>(null)
  const measure = useRef<HTMLSpanElement>(null)
  const stick = useRef(true)
  const ready = !closing && state.kind === 'ready'

  // Follow the output while the reader is at the end.
  useLayoutEffect(() => {
    const element = screen.current
    if (element && stick.current) element.scrollTop = element.scrollHeight
  }, [text])

  // The terminal is as wide and tall as the screen shows, in characters; sent again whenever that changes.
  useEffect(() => {
    const element = screen.current
    const cell = measure.current
    if (!ready || !element || !cell) return undefined
    let last = ''
    const send = () => {
      const box = cell.getBoundingClientRect()
      if (!box.width || !box.height) return
      const style = getComputedStyle(element)
      const width = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      const height = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      const cols = Math.floor(width / (box.width / 10))
      const rows = Math.floor(height / box.height)
      const key = `${cols}x${rows}`
      if (cols < 2 || rows < 2 || key === last) return
      if (resize(cols, rows)) last = key
    }
    send()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(send)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ready, resize])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (ready && write(`${draft}\r`)) setDraft('')
  }

  return (
    <div className="m-terminal__body">
      <pre
        ref={screen}
        className="m-terminal__screen"
        role="log"
        aria-label={`${row.label} output`}
        aria-live="polite"
        tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget
          stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24
        }}
      >
        <span ref={measure} className="m-terminal__measure" aria-hidden="true">MMMMMMMMMM</span>
        {text}
      </pre>
      {state.kind === 'connecting' && <div className="m-terminal__status"><Spinner size={16} label={`Opening ${row.label}`} /><span>Opening…</span></div>}
      {state.kind === 'paused' && <Notice>{state.message}{state.final ? '' : ' Trying again…'}</Notice>}
      {state.kind === 'exited' && <Notice tone="info">Shell exited</Notice>}
      <div className="m-terminal__keys" role="toolbar" aria-label="Terminal keys">
        {KEYS.map((key) => (
          <button key={key.name} type="button" className="m-chip" aria-label={key.name} disabled={!ready} onClick={() => write(key.data)}>
            {key.label}
          </button>
        ))}
      </div>
      <form className="m-terminal__input" onSubmit={submit}>
        <input
          aria-label={`Type into ${row.label}`}
          placeholder={closing ? 'Closing…' : ready ? 'Type a command' : 'Not connected'}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="send"
          disabled={!ready}
        />
        <IconButton type="submit" label="Send to terminal" tone="accent" disabled={!ready}><ArrowUp size={18} /></IconButton>
      </form>
    </div>
  )
}

// The terminal to show when the Terminal panel next opens in a thread: one a quick action just opened (ActionsPanel.tsx).
const nextTerminals = new Map<string, string>()
const terminalKey = (nodeId: string, threadId: string) => `${nodeId}/${threadId}`
/** Shows `ptyId` the next time the thread's Terminal panel opens, in place of its first terminal. */
export const showTerminalNext = (nodeId: string, threadId: string, ptyId: string) => { nextTerminals.set(terminalKey(nodeId, threadId), ptyId) }

/**
 * A thread's terminals on its computer, as a panel of the thread's page (ThreadPanels.tsx): one open at a time, opened
 * and closed from the tabs. `leading` and `trailing` are the page's own buttons for its title bar.
 */
export function TerminalPanel({ nodeId, threadId, leading, trailing }: { nodeId: string; threadId: string; leading: ReactNode; trailing?: ReactNode }) {
  const { session, lists, link, error: linkError, store } = useComputer(nodeId)
  // While the link comes back the terminal stays as it is, with what was being typed.
  const terminals = (session ?? (link === 'connecting' ? store.latestSession() : undefined))?.terminals
  const thread = lists?.threads.find((entry) => entry.id === threadId)
  const chat = lists?.chats.find((entry) => entry.threadId === threadId)
  const [rows, setRows] = useState<TerminalRow[]>()
  const [selected, setSelected] = useState(() => nextTerminals.get(terminalKey(nodeId, threadId)))
  // Shown once: the panel opens on its first terminal again after this.
  useEffect(() => { nextTerminals.delete(terminalKey(nodeId, threadId)) }, [nodeId, threadId])
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  const [closing, setClosing] = useState<string[]>([])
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
  const add = terminals && <IconButton label="New terminal" onClick={() => void create()} disabled={busy}>{busy ? <Spinner size={18} /> : <Plus />}</IconButton>

  let body
  if (!session && link === 'removed') body = <Notice>This computer removed this phone.</Notice>
  else if (!session && (link === 'error' || link === 'closed')) {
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
      <TopBar leading={leading} title="Terminal" subtitle={chat?.name ?? thread?.title} trailing={<>{add}{trailing}</>} />
      {body ?? (
        <>
          <div className="m-terminal__tabs" role="tablist" aria-label="Terminals">
            {rows!.map((row) => (
              <span key={row.id} className="m-terminal__tab" data-active={row.id === active?.id || undefined}>
                <button type="button" role="tab" aria-selected={row.id === active?.id} onClick={() => setSelected(row.id)}>{row.label}</button>
                <button
                  type="button"
                  className="m-terminal__close"
                  aria-label={`${closing.includes(row.id) ? 'Closing' : 'Close'} ${row.label}`}
                  disabled={closing.includes(row.id)}
                  onClick={() => void close(row)}
                >
                  {closing.includes(row.id) ? <Spinner size={14} /> : <X size={14} />}
                </button>
              </span>
            ))}
          </div>
          {error && <Notice>{error}</Notice>}
          {active && <TerminalView key={active.id} terminals={terminals!} threadId={threadId} row={active} closing={closing.includes(active.id)} />}
        </>
      )}
    </div>
  )
}
