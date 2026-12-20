// The Browser screen's address: a pill with the site's host and a status dot (green while live, amber while it
// reconnects, an eye where this phone can only watch), which a tap makes an editable address while this phone holds the
// page. Opening an address is input of the hold (`navigate` in the desktop's `BrowserHumanInput`). Without control a
// tap points the person to the switch, as a tap on the page does. Android's Back goes back in the page while this phone
// holds it and there is a page it went to before (the computer does not say whether the page can go back, so the screen
// counts the pages it saw while held); with none, Back leaves as usual.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Eye, X } from '../components/icons'
import { useBackLayer } from '../state/backLayers'

export const NOT_WEB_TEXT = 'Only web addresses (http or https) open here.'

/** The address to open for what the person typed: `https://` added without a scheme; anything but http(s) refused. */
export function navigableUrl(typed: string): { url: string } | { error: string } {
  const text = typed.trim()
  if (!text) return { error: NOT_WEB_TEXT }
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:/?#]+:\d/.test(text) ? text : `https://${text}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    return { error: NOT_WEB_TEXT }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { error: NOT_WEB_TEXT }
  if (!parsed.hostname) return { error: NOT_WEB_TEXT }
  return { url: parsed.href }
}

/** The address as the pill shows it while not editing: only the site's host, without `www.`. */
export function shownHost(url: string): string {
  if (!url) return 'New tab'
  try {
    const parsed = new URL(url)
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host) return parsed.host.replace(/^www\./i, '')
  } catch {
    // Not an address the phone can read: shown as it is.
  }
  return url.replace(/^https?:\/\//i, '')
}

/**
 * Pages this phone saw while it held the browser, newest last: Back goes to the one before while there is one. A page
 * reached by going back is taken off, so Back never sends the person in circles.
 */
export class HeldHistory {
  private pages: string[] = []
  private expected?: string

  /** Control started (`url` shown) or ended (undefined). */
  reset(url: string | undefined): void {
    this.pages = url ? [url] : []
    this.expected = undefined
  }

  /** The page shown now. */
  saw(url: string): void {
    if (this.pages.at(-1) === url) return
    if (this.expected === url) {
      this.expected = undefined
      return
    }
    if (this.pages.at(-2) === url) this.pages.pop()
    else this.pages.push(url)
  }

  get canGoBack(): boolean {
    return this.pages.length > 1
  }

  /** Going back: the page before is the one to expect. */
  back(): void {
    if (!this.canGoBack) return
    this.pages.pop()
    this.expected = this.pages.at(-1)
  }
}

/**
 * The pages seen while held, kept by an owner that stays on screen while the bar comes and goes (full screen hides
 * it): reset when the hold starts or ends, never when the bar unmounts.
 */
export function useHeldHistory(held: boolean, url: string | undefined): HeldHistory {
  const [history] = useState(() => new HeldHistory())
  const [, setVersion] = useState(0)
  useEffect(() => {
    history.reset(held ? url : undefined)
    setVersion((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held])
  useEffect(() => {
    if (!held || !url) return
    history.saw(url)
    setVersion((n) => n + 1)
  }, [url, held, history])
  return history
}

/**
 * What the dot before the host says: live, reconnecting, or neither (its label says why). `viewOnly`: why this phone can
 * only watch the page, shown as an eye in the dot's place (the status is still read out).
 */
export interface AddressStatus {
  kind: 'live' | 'reconnecting' | 'idle'
  label: string
  viewOnly?: string
}

export interface AddressPillProps {
  url: string
  status: AddressStatus
  /** This phone holds the page: a tap edits the address. */
  held: boolean
  /** This phone can only watch the page: a tap says so. */
  readOnly: boolean
  /** The address is being edited; the bar's other buttons step aside meanwhile. */
  editing: boolean
  onEditing(editing: boolean): void
  /** Opens a checked web address in the page. */
  navigate(url: string): void
  /** A tap while the page isn't this phone's: points the person to the switch. */
  nudge(): void
  /** Says a short note (view only, an address that won't open). */
  say(text: string, icon?: 'eye' | 'alert'): void
}

export const VIEW_ONLY_TOAST = 'View only'

/**
 * The address pill. While editing: the full address, selected, with the URL keyboard; its Go key opens it, ← cancels
 * and ✕ clears.
 */
export function AddressPill({ url, status, held, readOnly, editing, onEditing, navigate, nudge, say }: AddressPillProps) {
  const [text, setText] = useState(url)
  const [refused, setRefused] = useState(false)
  const statusId = useId()
  const input = useRef<HTMLInputElement>(null)
  // Control ended while editing: the address only reads again.
  useEffect(() => { if (!held && editing) onEditing(false) }, [held, editing, onEditing])
  useEffect(() => { if (editing) input.current?.select() }, [editing])
  // Back while editing closes the editing.
  useBackLayer(editing, () => onEditing(false))

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const next = navigableUrl(text)
    if ('error' in next) {
      setRefused(true)
      say(next.error, 'alert')
      return
    }
    setRefused(false)
    onEditing(false)
    navigate(next.url)
  }
  // Buttons beside the field keep its focus (and the keyboard up) when pressed.
  const keepFocus = { onPointerDown: (event: { preventDefault(): void }) => event.preventDefault(), onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() }
  if (editing && held) {
    return (
      <form className="m-browser__url-form" onSubmit={submit}>
        <button type="button" className="m-browser__url-cancel" aria-label="Cancel" title="Cancel" {...keepFocus} onClick={() => onEditing(false)}>
          <ArrowLeft size={20} />
        </button>
        <input
          ref={input}
          className="m-browser__url-input"
          aria-label="Address"
          // Text, with the URL keyboard: a bare "example.com" is fine here (https:// is added), which a url field's own
          // check would refuse. The keyboard's Go key opens it.
          type="text"
          inputMode="url"
          enterKeyHint="go"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => { setText(event.target.value); setRefused(false) }}
          onBlur={() => { if (!refused) onEditing(false) }}
        />
        {text && (
          <button type="button" className="m-browser__url-clear" aria-label="Clear" title="Clear" {...keepFocus} onClick={() => { setText(''); setRefused(false); input.current?.focus() }}>
            <X size={16} />
          </button>
        )}
      </form>
    )
  }
  return (
    <button
      type="button"
      className="m-browser__url"
      aria-label={`Address: ${url}`}
      title={url}
      aria-describedby={status.viewOnly !== undefined ? `${statusId} ${statusId}-view` : statusId}
      data-status={status.viewOnly !== undefined ? 'view-only' : status.kind}
      onClick={() => {
        if (readOnly) return say(VIEW_ONLY_TOAST, 'eye')
        if (!held) return nudge()
        setText(url)
        setRefused(false)
        onEditing(true)
      }}
    >
      {status.viewOnly !== undefined ? <Eye size={16} className="m-browser__url-eye" /> : <span className="m-browser__dot" data-state={status.kind} aria-hidden="true" />}
      <span className="m-browser__host">{shownHost(url)}</span>
      {/* What the dot or eye says, read after the address. */}
      <span id={statusId} className="m-sr-only">{status.label}</span>
      {status.viewOnly !== undefined && <span id={`${statusId}-view`} className="m-sr-only">{status.viewOnly}</span>}
    </button>
  )
}
