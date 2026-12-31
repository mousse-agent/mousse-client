// The pieces every settings page is made of: a page with its bar, a group of rows, one row (a coloured tile, a name,
// what it is set to), a switch, a small menu, and the one glass card at the top of a page.
import { useId, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, type IconComponent } from '../components/icons'
import { Collapse } from '../components/Collapse'
import { IconButton, TopBar } from '../components/primitives'
import { TickKey } from '../components/TickKey'
import { useRouter } from '../state/router'
import { PopMenu } from './PopMenu'
import './settings.css'

export function SettingsPage({ title, trailing, children }: { title: string; trailing?: ReactNode; children: ReactNode }) {
  const router = useRouter()
  return (
    <main className="m-screen">
      <TopBar leading={<IconButton label="Back" onClick={router.pop}><ChevronLeft size={22} /></IconButton>} title={title} trailing={trailing} />
      <div className="m-scroll" data-overscroll=""><div className="m-content s-page">{children}</div></div>
    </main>
  )
}

/** Rows that belong together. `title` shows over them; `label` only names them to a screen reader. */
export function Group({ title, label, testId, children }: { title?: string; label?: string; testId?: string; children: ReactNode }) {
  const id = useId()
  return (
    <section className="s-group" data-testid={testId} {...(title ? { 'aria-labelledby': id } : { 'aria-label': label })}>
      {title && <h2 id={id} className="s-group__title">{title}</h2>}
      {children}
    </section>
  )
}

/** One of the desktop's six page colours, or none. */
export type Hue = 0 | 1 | 2 | 3 | 4 | 5 | 6

/** The coloured tile in front of a row. `dot` says whether what it stands for is there now. */
export function Tile({ icon: Icon, hue = 0, dot }: { icon: IconComponent; hue?: Hue; dot?: 'online' | 'offline' }) {
  return (
    <span className="s-tile" style={hue ? { '--tile': `var(--hue-${hue})` } as CSSProperties : undefined} aria-hidden="true">
      <Icon size={17} />
      {dot && <i className="s-tile__dot" data-on={dot === 'online' || undefined} />}
    </span>
  )
}

export interface RowProps {
  lead?: ReactNode
  name: ReactNode
  /** What it is set to, quieter, at the end. */
  value?: ReactNode
  /** Makes the row one button: it opens a page (an arrow to the right), or a menu (`menu`, an arrow down). */
  onClick?(): void
  menu?: boolean
  /** Shown in place of the arrow (a link that leaves the app), or null for a row that acts at once. */
  arrow?: ReactNode
  /** A control of its own at the end, beside the row's button. */
  end?: ReactNode
  /** More of it under the row: why a computer can't be opened, say. */
  below?: ReactNode
  /** `dim`: not there now. `danger`: takes something away. */
  tone?: 'dim' | 'danger'
  valueTone?: 'warning'
  label?: string
  expanded?: boolean
  testId?: string
  /** Keeps the name whole and shortens the value instead. */
  wholeName?: boolean
}

export function Row({ lead, name, value, onClick, menu = false, arrow, end, below, tone, valueTone, label, expanded, testId, wholeName = false }: RowProps) {
  const Arrow = menu ? ChevronDown : ChevronRight
  const mark = arrow === undefined ? <Arrow size={16} className="s-row__arrow" aria-hidden="true" /> : arrow
  const inside = (
    <>
      {lead}
      <span className="s-row__name">{name}</span>
      {value !== undefined && value !== null && value !== '' && <span className="s-row__value" data-tone={valueTone}>{value}</span>}
      {onClick && mark}
    </>
  )
  return (
    <div className="s-row" data-tone={tone} data-lead={lead ? '' : undefined} data-whole={wholeName || undefined}>
      <div className="s-row__line">
        {onClick
          ? <button type="button" className="s-row__main" data-testid={testId} aria-label={label} aria-haspopup={menu ? 'menu' : undefined} aria-expanded={menu ? !!expanded : undefined} onClick={onClick}>{inside}</button>
          : <div className="s-row__main" data-testid={testId}>{inside}</div>}
        {end}
      </div>
      {below}
    </div>
  )
}

/** A setting that is on or off: the whole row is the switch, with the desktop's tick key at its end. */
export function SwitchRow({ lead, name, on, onChange, below }: { lead?: ReactNode; name: string; on: boolean; onChange(on: boolean): void; below?: ReactNode }) {
  return (
    <div className="s-row" data-lead={lead ? '' : undefined}>
      <div className="s-row__line">
        <button type="button" role="switch" aria-checked={on} className="s-row__main" onClick={() => onChange(!on)}>
          {lead}
          <span className="s-row__name">{name}</span>
          <TickKey on={on} />
        </button>
      </div>
      {below}
    </div>
  )
}

export interface Choice {
  id: string
  name: string
  detail?: string
  icon?: IconComponent
}

/** A row that opens a small menu of choices beside it and shows the one picked. */
export function MenuRow({ lead, name, value, choices, picked, onPick, className }: {
  lead?: ReactNode
  name: string
  value: ReactNode
  choices: Choice[]
  picked: string
  onPick(id: string): void
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  return (
    <div ref={anchor} className={className ?? 's-menurow'}>
      <Row lead={lead} name={name} value={value} menu expanded={open} onClick={() => setOpen(true)} />
      <PopMenu open={open} label={name} anchor={anchor} choices={choices} picked={picked} onPick={onPick} onClose={() => setOpen(false)} />
    </div>
  )
}

/** More of the page behind one line: `label` opens and closes it. */
export function Fold({ label, start = false, children }: { label: string; start?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(start)
  const id = useId()
  return (
    <>
      <button type="button" className="s-fold" aria-expanded={open} aria-controls={id} onClick={() => setOpen((now) => !now)}>
        {label}<ChevronDown size={16} aria-hidden="true" />
      </button>
      <Collapse open={open}><div id={id}>{children}</div></Collapse>
    </>
  )
}
