// A small menu beside the row that opened it, drawn over the page: a list of choices, or anything else (`children`, the
// accent's colours). A tap outside, Back and Escape close it, and the focus goes back to what opened it.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useBackLayer } from '../state/backLayers'
import { Check } from '../components/icons'
import type { Choice } from './parts'

/** Kept free between the menu and the edges of the screen. */
const EDGE = 10

export interface PopMenuProps {
  open: boolean
  label: string
  anchor: RefObject<HTMLElement>
  onClose(): void
  choices?: Choice[]
  picked?: string
  onPick?(id: string): void
  /** Lines its left edge up with what opened it, not its right. */
  start?: boolean
  children?: ReactNode
}

export function PopMenu(props: PopMenuProps) {
  return props.open ? createPortal(<OpenMenu {...props} />, document.body) : null
}

const ITEMS = '[role="menuitemradio"], [role="radio"]'

function OpenMenu({ label, anchor, onClose, choices, picked, onPick, start = false, children }: PopMenuProps) {
  const box = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ top: number; left: number; maxHeight: number }>()
  const onTop = useBackLayer(true, onClose)

  // Under the row, or over it where there is more room; never past the edges of the screen.
  useLayoutEffect(() => {
    const row = anchor.current?.getBoundingClientRect()
    const menu = box.current
    if (!row || !menu) return
    const height = menu.scrollHeight + 2
    const width = menu.offsetWidth
    const under = window.innerHeight - EDGE - row.bottom
    const over = row.top - EDGE
    const below = height <= under || under >= over
    const maxHeight = Math.min(360, Math.max(120, below ? under : over))
    const shown = Math.min(height, maxHeight)
    setPlace({
      top: below ? row.bottom - 2 : Math.max(EDGE, row.top + 2 - shown),
      left: Math.max(EDGE, Math.min(start ? row.left : row.right - width, window.innerWidth - EDGE - width)),
      maxHeight,
    })
  }, [anchor, start])

  useEffect(() => {
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const menu = box.current
    const now = menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>(ITEMS)
    now?.focus({ preventScroll: true })
    now?.scrollIntoView?.({ block: 'nearest' })
    // Turned, folded or resized: it would stand in the wrong place.
    const close = () => onClose()
    const onEscape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && onTop()) { event.stopPropagation(); onClose() } }
    window.addEventListener('resize', close)
    document.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('resize', close)
      document.removeEventListener('keydown', onEscape)
      back?.focus({ preventScroll: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Tab') { event.preventDefault(); onClose(); return }
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
    if (!step && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const items = [...(box.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (at + step + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <div className="s-veil" onClick={onClose}>
      <div
        ref={box}
        className="s-menu"
        role={children ? 'dialog' : 'menu'}
        aria-label={label}
        style={place ? { top: place.top, left: place.left, maxHeight: place.maxHeight } : { visibility: 'hidden' }}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        {children ?? choices?.map(({ id, name, detail, icon: Icon }) => (
          <button key={id} type="button" role="menuitemradio" aria-checked={id === picked} className="s-menu__item" onClick={() => { onClose(); onPick?.(id) }}>
            {Icon && <Icon size={17} />}
            <span className="s-menu__text">
              <span className="s-menu__name">{name}</span>
              {detail && <span className="s-menu__detail">{detail}</span>}
            </span>
            {id === picked && <Check size={17} strokeWidth={2.2} className="s-menu__tick" />}
          </button>
        ))}
      </div>
    </div>
  )
}
