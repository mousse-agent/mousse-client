// The Browser screen's address bar: back, forward and reload, and the page's address, which a tap makes editable. Each
// is input of the hold (`navigate`, `back`, `forward`, `reload` in the desktop's `BrowserHumanInput`): without control
// the address stays read only and every button asks the person to take control, as a tap on the page does. Android's
// Back goes back in the page while this phone holds it and there is a page it went to before (the computer does not say
// whether the page can go back, so the bar counts the pages it saw while held); with none, Back leaves as usual.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { BrowserInput } from '../../connection/browserInput'
import { ChevronLeft, ChevronRight, RefreshCw } from '../components/icons'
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

/** The address as the bar shows it while not editing: the host and path, without the scheme. */
const shownAddress = (url: string): string => url.replace(/^https?:\/\//i, '')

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

export interface AddressBarProps {
  url: string
  loading: boolean
  /** This phone holds the browser: navigation goes to the page. */
  held: boolean
  /** Back goes to the page while held (off while full screen's Back leaves full screen first). */
  backActive: boolean
  send(input: BrowserInput): void
  /** Not held: say how to use the page. */
  hint(): void
  /** The pages seen while held, from an owner that outlives the bar (`useHeldHistory`). */
  history?: HeldHistory
  /** This phone may not use the page at all (view only, or no control here): the address only reads. */
  readOnly?: boolean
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

export function AddressBar({ url, loading, held, backActive, send, hint, history: shared, readOnly = false }: AddressBarProps) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(url)
  const [error, setError] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const own = useHeldHistory(held, url)
  const history = shared ?? own
  const [, setVersion] = useState(0)
  // Control ended while editing: the address is read only again.
  useEffect(() => { if (!held) { setEditing(false); setError(undefined) } }, [held])
  useEffect(() => { if (editing) input.current?.select() }, [editing])

  const act = (made: BrowserInput) => (held ? send(made) : hint())
  // Back while editing closes the editing; while held with a page before, goes back in the page.
  useBackLayer(editing, () => setEditing(false))
  useBackLayer(backActive && held && history.canGoBack && !editing, () => {
    history.back()
    setVersion((n) => n + 1)
    send({ kind: 'back' })
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const next = navigableUrl(text)
    if ('error' in next) return setError(next.error)
    setError(undefined)
    setEditing(false)
    act({ kind: 'navigate', url: next.url })
  }
  return (
    <div className="m-browser__address" data-held={held || undefined}>
      <div className="m-browser__address-row">
        {!readOnly && <button type="button" className="m-browser__nav" aria-label="Back" title="Back" onClick={() => act({ kind: 'back' })}><ChevronLeft size={18} /></button>}
        {!readOnly && <button type="button" className="m-browser__nav" aria-label="Forward" title="Forward" onClick={() => act({ kind: 'forward' })}><ChevronRight size={18} /></button>}
        {!readOnly && <button type="button" className="m-browser__nav" aria-label={loading ? 'Loading…' : 'Reload'} title="Reload" aria-busy={loading || undefined} data-loading={loading || undefined} onClick={() => act({ kind: 'reload' })}><RefreshCw size={16} /></button>}
        {readOnly ? (
          // This phone may only view the page: its address reads, and nothing here acts on it.
          <span className="m-browser__url" title={url}>{shownAddress(url)}</span>
        ) : editing ? (
          <form className="m-browser__url-form" onSubmit={submit}>
            <input
              ref={input}
              className="m-browser__url-input"
              aria-label="Address"
              // Text, with the URL keyboard: a bare "example.com" is fine here (the bar adds https://), which a url
              // field's own check would refuse.
              type="text"
              inputMode="url"
              enterKeyHint="go"
              autoCapitalize="off"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              value={text}
              onChange={(event) => { setText(event.target.value); setError(undefined) }}
              onBlur={() => { if (!error) setEditing(false) }}
            />
            <button type="submit" className="m-browser__go" onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}>Go</button>
          </form>
        ) : (
          <button
            type="button"
            className="m-browser__url"
            aria-label={`Address: ${url}`}
            title={url}
            onClick={() => {
              if (!held) return hint()
              setText(url)
              setError(undefined)
              setEditing(true)
            }}
          >
            {shownAddress(url)}
          </button>
        )}
      </div>
      {error && <p className="m-pr__meta m-browser__note" role="status">{error}</p>}
    </div>
  )
}
