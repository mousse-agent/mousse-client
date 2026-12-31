// The one bar above a message box, in the box's own shape: what waits on the person, what is read aloud, what runs. It
// shows the one that matters most now (`BOX_RANK`) with its button, and how many more there are; a tap on that opens
// them all as rows of the same card, over the conversation, so nothing there moves. Toasts take its place while they
// show (toast/ToastHost.tsx). Whatever a screen puts here is a `BoxRow`: one look, one order, never a pile of cards.
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import '../theme/box-bar.css'
import { useBackLayer } from '../state/backLayers'
import { toastFloorMoved } from '../toast/ToastHost'
import { ChevronDown, ChevronUp, CircleAlert, Loader2, WifiOff, X } from './icons'

/** What comes first: what failed or waits on the person, then what they listen to, then what runs by itself. */
export const BOX_RANK = { failed: 0, approval: 1, held: 2, asks: 3, link: 4, reading: 5, catchingUp: 6, work: 7, done: 8 } as const

export interface BoxBarItem {
  key: string
  /** From `BOX_RANK`; items of one rank keep the order they came in. */
  rank: number
  /** A `BoxRow`. It stays mounted while it is out of sight, so what it is doing goes on. */
  row: ReactNode
  /** While the bar is closed and this one leads, a line that speaks for `count` rows takes its place. */
  closed?: { words: string; icon: ReactNode; count: number }
}

/** What the bar tells the row it draws. */
interface RowPlace {
  /** The bar is closed, or this is the row that stays in it: the button that opens and closes the bar is on it. */
  toggle?: ReactNode
  /** All of a row's buttons show: the bar is open, or has nothing more to open. */
  whole: boolean
  /** A tap on a row's words leads somewhere: the open bar goes out of the way. */
  close?(): void
}

const RowContext = createContext<RowPlace>({ whole: true })

/** Whether a row shows all it has, or only its first button. */
export const useWholeRow = (): boolean => useContext(RowContext).whole

export function BoxBar({ items }: { items: readonly (BoxBarItem | false | undefined)[] }) {
  const rows = items.filter((item): item is BoxBarItem => !!item).sort((a, b) => a.rank - b.rank)
  const lead = rows[0]
  const [open, setOpen] = useState(false)
  const canOpen = rows.length > 1 || !!lead?.closed
  const expanded = open && canOpen
  const bar = useRef<HTMLElement>(null)
  const [height, setHeight] = useState<number>()
  const cardId = useId()
  const close = useCallback(() => setOpen(false), [])
  // Nothing left to list: the next thing does not find the bar open.
  useEffect(() => { if (!canOpen) setOpen(false) }, [canOpen])
  const onTop = useRef<() => boolean>(() => false)
  onTop.current = useBackLayer(expanded, close)
  useEffect(() => {
    if (!expanded) return undefined
    const elsewhere = (event: PointerEvent) => {
      const { target } = event
      // A sheet opened from a row is over the bar, not elsewhere.
      if (target instanceof Element && !bar.current?.contains(target) && !target.closest('.m-sheet')) close()
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && onTop.current()) close() }
    document.addEventListener('pointerdown', elsewhere, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', elsewhere, true)
      document.removeEventListener('keydown', escape)
    }
  }, [expanded, close])
  // Toasts lie over the closed bar and above the open one.
  useLayoutEffect(() => { toastFloorMoved() }, [expanded])
  if (!lead) return null

  const spoken = !expanded ? lead.closed : undefined
  const others = rows.length - (spoken?.count ?? 1)
  const flip = () => {
    // Open, it lies over the conversation: its place in the page keeps the height it had closed.
    if (!expanded) setHeight(bar.current?.offsetHeight || undefined)
    setOpen(!expanded)
  }
  const toggle = canOpen && (
    <button type="button" className="m-box-bar__toggle" aria-expanded={expanded} aria-controls={cardId}
      aria-label={expanded ? 'Show less' : others > 0 ? `Show ${others} more` : 'Show all'} onClick={flip}>
      {!expanded && others > 0 && <span>+{others}</span>}
      {expanded ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
    </button>
  )
  return (
    <section ref={bar} className="m-box-bar" aria-label="Above the message box" data-open={expanded || undefined} style={expanded ? { height } : undefined}>
      {/* The first row is at the foot of the card, where the closed bar has it; the rest open above it. */}
      <div id={cardId} className="m-box-bar__card">
        {spoken && (
          <div className="m-box-bar__row" data-lead="">
            <RowContext.Provider value={{ toggle, whole: false }}>
              <BoxRow icon={spoken.icon} title={spoken.words} onOpen={flip} />
            </RowContext.Provider>
          </div>
        )}
        {rows.map((item, index) => {
          const leads = index === 0
          return (
            <div key={item.key} className="m-box-bar__row" data-lead={leads ? '' : undefined} hidden={!expanded && (!leads || !!spoken)}>
              <RowContext.Provider value={{ whole: expanded || !canOpen, close, ...(leads ? { toggle } : {}) }}>{item.row}</RowContext.Provider>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export type BoxTone = 'accent' | 'warning' | 'danger' | 'success' | 'quiet'

export interface BoxRowProps {
  /** An icon of 16, shown in a tinted circle, or a mark of its own (`bare`). */
  icon: ReactNode
  bare?: boolean
  tone?: BoxTone
  title: ReactNode
  /** One quieter line under the title. */
  detail?: ReactNode
  /** What the row is, for screen readers. */
  label?: string
  /** Its words are news: said when they come (`alert` for what failed). */
  news?: 'status' | 'alert'
  /** A tap on the words. */
  onOpen?(): void
  /** What that tap does, in a word or two, as a button's label at the end of the words. */
  go?: string
  /** The name of that tap, when it is not the words themselves. */
  openLabel?: string
  /** Its buttons (`BoxAction`). */
  children?: ReactNode
  /** For tests, on its words. */
  testId?: string
}

/** One thing in the bar: a mark, its words, and its buttons at the end. */
export function BoxRow({ icon, bare, tone = 'accent', title, detail, label, news, onOpen, go, openLabel, children, testId }: BoxRowProps) {
  const { toggle, close } = useContext(RowContext)
  const words = (
    <>
      <span className="m-box-row__mark" data-bare={bare || undefined} aria-hidden>{icon}</span>
      <span className="m-box-row__text" {...(news && !onOpen ? { role: news } : {})}>
        <span className="m-box-row__title">{title}</span>
        {detail && <span className="m-box-row__detail">{detail}</span>}
      </span>
      {go && <span className="m-box-row__go">{go}</span>}
    </>
  )
  return (
    <div className="m-box-row" data-tone={tone} {...(label ? { role: 'group', 'aria-label': label } : {})}>
      {onOpen
        ? <button type="button" className="m-box-row__words" data-testid={testId} {...(openLabel ? { 'aria-label': openLabel } : {})} onClick={() => { close?.(); onOpen() }}>{words}</button>
        : <div className="m-box-row__words" data-testid={testId}>{words}</div>}
      {children}
      {toggle}
    </div>
  )
}

/** A button of a row: its words, or an icon named by `label`. */
export function BoxAction({ children, label, primary, busy, disabled, title, onClick }: {
  children: ReactNode
  label?: string
  primary?: boolean
  busy?: boolean
  disabled?: boolean
  title?: string
  onClick(): void
}) {
  return (
    <button type="button" className={`m-box-row__action${primary ? ' is-primary' : ''}${label ? ' is-icon' : ''}`} {...(label ? { 'aria-label': label } : {})}
      {...(title ? { title } : {})} disabled={disabled} aria-busy={busy || undefined} onClick={onClick}>
      {children}
    </button>
  )
}

/**
 * Something that failed and needs the person to act (a message that did not send): first in the bar until they close it
 * or act. Passing errors are toasts (toast/toastStore.ts).
 */
export function failedItem(key: string, words: string, onDismiss: () => void, action?: ReactNode): BoxBarItem {
  return {
    key, rank: BOX_RANK.failed,
    row: (
      <BoxRow tone="danger" icon={<CircleAlert size={16} />} title={words} news="alert">
        {action}
        <BoxAction label="Dismiss" onClick={onDismiss}><X size={18} aria-hidden /></BoxAction>
      </BoxRow>
    ),
  }
}

/** The conversation is behind its computer: catching up by itself, or stopped with a `problem`. */
export function linkItem(behind: boolean, problem: string | undefined, onRetry: () => void): BoxBarItem | undefined {
  if (!behind && !problem) return undefined
  return {
    key: 'link', rank: problem ? BOX_RANK.link : BOX_RANK.catchingUp,
    row: (
      <BoxRow tone={problem ? 'warning' : 'quiet'} icon={problem ? <WifiOff size={16} /> : <Loader2 size={16} className="m-sb-spin" />} title={problem ?? 'Catching up…'} news="status">
        <BoxAction onClick={onRetry}>Retry</BoxAction>
      </BoxRow>
    ),
  }
}
