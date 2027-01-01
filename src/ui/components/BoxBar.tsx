// The one bar above a message box, in the box's own shape: what waits on the person, what is read aloud, what runs. It
// shows the one that matters most now (`BOX_RANK`) with its button, and how many more there are; a tap on that opens
// them all as rows of the same card, over the conversation, so nothing there moves. Toasts take its place while they
// show (toast/ToastHost.tsx). Whatever a screen puts here is a `BoxRow`: one look, one order, never a pile of cards.
// What only runs can be swiped out of the way, to either side: it is a small bubble there, over the conversation, until
// a tap brings its row back.
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import '../theme/box-bar.css'
import { useSwipeAside } from '../hooks/useSwipeAside'
import { putWorkAside, showWorkRow, useWorkBubble, type BubbleSide } from '../lib/workBubble'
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
  /** A swipe puts the row aside (lib/workBubble.ts) as a bubble with this mark in it. `label` names what it stands for. */
  bubble?: { mark: ReactNode; label: string }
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

/** A swiped row moves alone in the card, or takes the card along when the card has nothing else. */
const swiped = (row: HTMLElement): HTMLElement => (row.parentElement?.childElementCount === 1 ? row.parentElement : row)

export function BoxBar({ items, label = 'Above the message box' }: { items: readonly (BoxBarItem | false | undefined)[]; label?: string }) {
  const { aside, side } = useWorkBubble()
  const all = items.filter((item): item is BoxBarItem => !!item)
  const away = aside ? all.find((item) => item.bubble) : undefined
  const rows = all.filter((item) => item !== away).sort((a, b) => a.rank - b.rank)
  const lead = rows[0]
  const [open, setOpen] = useState(false)
  const canOpen = rows.length > 1 || !!lead?.closed
  const expanded = open && canOpen
  const bar = useRef<HTMLElement>(null)
  const [height, setHeight] = useState<number>()
  const cardId = useId()
  /** Focus was in the bar when it opened or closed. */
  const focused = useRef(false)
  const close = useCallback(() => {
    focused.current = !!bar.current?.contains(document.activeElement)
    setOpen(false)
  }, [])
  // Nothing left to list: the next thing does not find the bar open.
  useEffect(() => { if (!canOpen) setOpen(false) }, [canOpen])
  const openList = () => {
    // Open, it lies over the conversation: its place in the page keeps the height it had closed.
    setHeight(bar.current?.offsetHeight || undefined)
    setOpen(true)
  }
  const onTop = useRef<() => boolean>(() => false)
  onTop.current = useBackLayer(expanded, close)
  useEffect(() => {
    if (!expanded) return undefined
    const elsewhere = (event: PointerEvent) => {
      const { target } = event
      // A sheet opened from a row is over the bar, not elsewhere, and so is a toast.
      if (target instanceof Element && !bar.current?.contains(target) && !target.closest('.m-sheet, .m-toaster')) close()
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && onTop.current()) close() }
    document.addEventListener('pointerdown', elsewhere, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', elsewhere, true)
      document.removeEventListener('keydown', escape)
    }
  }, [expanded, close])
  // The row that had focus can be out of sight now, and its button gone: the bar's own button takes it. A sheet that
  // the row opened gives focus back there when it closes.
  useLayoutEffect(() => {
    if (!focused.current) return
    focused.current = false
    const now = document.activeElement
    if (!now || !bar.current?.contains(now) || now.closest('[hidden]')) bar.current?.querySelector<HTMLElement>('.m-box-bar__toggle')?.focus({ preventScroll: true })
  }, [expanded])
  // Toasts lie over the closed bar and above the open one, however tall it is.
  const listed = expanded ? rows.map((item) => item.key).join('\n') : ''
  useLayoutEffect(() => { toastFloorMoved() }, [listed])
  // The open list hides the bubble: it closes, so what was put aside is seen where it went.
  const shrink = (to?: BubbleSide) => {
    setOpen(false)
    putWorkAside(to)
  }
  const swipe = useSwipeAside(rows.some((item) => item.bubble) ? rows.map((item) => item.key).join('\n') : '', swiped, shrink)
  const bubble = away?.bubble && (
    // A tap leaves the focus where it is, so a keyboard that is up stays up.
    <button type="button" className="m-box-bubble" data-side={side} aria-label={`Show ${away.bubble.label}`} onPointerDown={(event) => event.preventDefault()}
      onClick={({ currentTarget }) => swap(currentTarget, () => {
        showWorkRow()
        // Its row comes back where it is seen, also when something else leads.
        if (lead && lead.rank <= away.rank) openList()
      }, '.m-box-bar__row[data-swipe]:not([hidden]) button, .m-box-bar__toggle')}>
      <span className="m-box-bubble__face">{away.bubble.mark}</span>
    </button>
  )
  // The same place in both, so the bubble stays as it is while rows come and go.
  if (!lead) return <>{bubble}{null}</>

  const spoken = !expanded ? lead.closed : undefined
  const others = rows.length - (spoken?.count ?? 1)
  const flip = () => {
    focused.current = !!bar.current?.contains(document.activeElement)
    if (expanded) setOpen(false)
    else openList()
  }
  const toggle = canOpen && (
    <button type="button" className="m-box-bar__toggle" aria-expanded={expanded} aria-controls={cardId}
      aria-label={expanded ? 'Show less' : others > 0 ? `Show ${others} more` : 'Show all'} onClick={flip}>
      {!expanded && others > 0 && <span>+{others}</span>}
      {expanded ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
    </button>
  )
  return <>
    {bubble}
    <section ref={bar} className="m-box-bar" aria-label={label} data-open={expanded || undefined} style={expanded ? { height } : undefined}>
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
            <div key={item.key} className="m-box-bar__row" data-lead={leads ? '' : undefined} hidden={!expanded && (!leads || !!spoken)}
              {...(item.bubble ? { 'data-swipe': '', 'data-no-page-swipe': '', ...swipe } : {})}>
              <RowContext.Provider value={{ whole: expanded || !canOpen, close, ...(leads ? { toggle } : {}) }}>{item.row}</RowContext.Provider>
              {/* The swipe, for a keyboard or a screen reader. */}
              {item.bubble && <button type="button" className="m-box-bar__aside" onClick={({ currentTarget }) => swap(currentTarget, () => shrink(), '.m-box-bubble')}>Shrink to a bubble</button>}
            </div>
          )
        })}
      </div>
    </section>
  </>
}

/**
 * Leaves room for the bubble at the end of `conversation` while there is one (`on`: there is work), so the last words
 * stay clear of it, and keeps a view that follows the end there (`land`). A component of its own, which draws nothing:
 * putting the work aside never draws the conversation again.
 */
export function BubbleRoom({ on, conversation, land }: { on: boolean; conversation: RefObject<HTMLElement>; land(): void }) {
  const shown = useWorkBubble().aside && on
  useLayoutEffect(() => {
    const view = conversation.current
    view?.toggleAttribute('data-work-bubble', shown)
    land()
    // The message box can go and leave the conversation (access lost): its room goes too.
    return () => view?.removeAttribute('data-work-bubble')
  }, [shown, conversation, land])
  return null
}

/** Makes a change that takes `pressed` away; the focus, when it was there, goes to what comes in its place. */
function swap(pressed: HTMLElement, change: () => void, next: string): void {
  const area = pressed.closest('.m-thread__composer'), focused = pressed === document.activeElement
  flushSync(change)
  if (focused) area?.querySelector<HTMLElement>(next)?.focus({ preventScroll: true })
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
  /** Nowhere else has its words whole: they are never cut short, but for the detail while more waits in a closed bar. */
  full?: boolean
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
export function BoxRow({ icon, bare, tone = 'accent', title, detail, label, news, full, onOpen, go, openLabel, children, testId }: BoxRowProps) {
  const { toggle, whole, close } = useContext(RowContext)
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
    // A button's words are its name, not news: the row says them then.
    <div className="m-box-row" data-tone={tone} data-full={full ? (whole ? 'all' : 'title') : undefined}
      {...(news && onOpen ? { role: news } : label ? { role: 'group' } : {})} {...(label ? { 'aria-label': label } : {})}>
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
      <BoxRow tone="danger" icon={<CircleAlert size={16} />} title={words} news="alert" full>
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
      <BoxRow tone={problem ? 'warning' : 'quiet'} icon={problem ? <WifiOff size={16} /> : <Loader2 size={16} className="m-sb-spin" />} title={problem ?? 'Catching up…'} news="status" full>
        <BoxAction onClick={onRetry}>Retry</BoxAction>
      </BoxRow>
    ),
  }
}
