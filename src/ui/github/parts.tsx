// Small parts of a pull request's or issue's page.
import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { isIssue, type GitHubPage } from '../../connection/github'
import { fullDate, shownName } from '../../github/activityLogic'
import type { IssueLabel } from '../../github/issues'
import { issueBadge, pullRequestBadge, type PullRequestCheckRowTone } from '../../github/panelLogic'
import { avatarAddress } from '../../github/text'
import { Check, ChevronDown, CircleAlert, CircleCheck, CircleMinus, CircleX, Clock, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type IconComponent } from '../components/icons'
import { ListRow, Spinner } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { agoWords } from '../usage/usage'

/** By login, where GitHub serves the photo of someone on the page. */
export const PhotosContext = createContext<Record<string, string>>({})

export function Avatar({ name, size = 24 }: { name: string; size?: number }) {
  const photo = avatarAddress(useContext(PhotosContext)[name])
  const [broken, setBroken] = useState(false)
  return (
    <span className="m-gh-avatar" style={{ width: size, height: size, fontSize: size * 0.45 }} aria-hidden="true">
      {photo && !broken ? <img src={photo} alt="" loading="lazy" onError={() => setBroken(true)} /> : shownName(name).slice(0, 1).toUpperCase()}
    </span>
  )
}

export function LabelChip({ label }: { label: Pick<IssueLabel, 'name' | 'color'> }) {
  const color = /^[0-9a-f]{6}$/i.test(label.color) ? `#${label.color}` : undefined
  return <span className="m-gh-label" style={color ? { '--label': color } as CSSProperties : undefined}>{label.name}</span>
}

const STATE_ICONS: Record<string, IconComponent> = { Open: GitPullRequest, Draft: GitPullRequestDraft, Merged: GitMerge, Closed: GitPullRequestClosed }

export function StateChip({ page }: { page: GitHubPage }) {
  const { label, tone } = isIssue(page) ? issueBadge(page) : pullRequestBadge(page)
  const Icon = isIssue(page) ? (page.state === 'open' ? CircleAlert : CircleCheck) : STATE_ICONS[label]!
  return <span className="m-gh-state" data-tone={tone}><Icon size={14} strokeWidth={2} aria-hidden="true" />{label}</span>
}

const CHECK_ICONS = { failing: CircleX, waiting: Clock, passing: CircleCheck, skipped: CircleMinus }

export function CheckIcon({ tone, size = 17 }: { tone: PullRequestCheckRowTone; size?: number }) {
  if (tone === 'pending') return <Spinner size={size} />
  const Icon = CHECK_ICONS[tone]
  return <Icon size={size} strokeWidth={1.8} className="m-gh-check-icon" data-tone={tone} aria-hidden="true" />
}

export function Ago({ at }: { at: string | null | undefined }) {
  const time = at ? Date.parse(at) : NaN
  return Number.isFinite(time) ? <time dateTime={at!} title={fullDate(at)}>{agoWords(time)}</time> : null
}

/** Content cut to a height with the rest a tap away. Only one that is well past it is cut; pictures that load later count. */
export function Clip({ height, more, children }: { height: number; more: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const inner = box.current?.firstElementChild
    if (!inner || open) return undefined
    const measure = () => setLong(inner.getBoundingClientRect().height > height * 1.3)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const watch = new ResizeObserver(measure)
    watch.observe(inner)
    return () => watch.disconnect()
  }, [height, open])
  const cut = long && !open
  return (
    <>
      <div ref={box} className="m-gh-clip" data-cut={cut || undefined} style={cut ? { maxHeight: height } : undefined}><div>{children}</div></div>
      {cut && <button type="button" className="m-gh-more" onClick={() => setOpen(true)}>{more}<ChevronDown size={16} aria-hidden="true" /></button>}
    </>
  )
}

export interface MenuItem {
  icon: IconComponent
  label: string
  detail?: string
  danger?: boolean
  checked?: boolean
  onPick(): void
}

/** A sheet of things to do. It closes first, so what is picked can open one of its own. */
export function MenuSheet({ open, title, items, onClose, children }: { open: boolean; title: string; items: MenuItem[]; onClose(): void; children?: ReactNode }) {
  return (
    <Sheet open={open} title={title} onClose={onClose} swipeToClose>
      {children}
      <div className="m-list m-gh-menu">
        {items.map(({ icon: Icon, label, detail, danger, checked, onPick }) => (
          <ListRow key={label} leading={<Icon size={20} aria-hidden="true" />} title={label} detail={detail} data-danger={danger || undefined} trailing={checked ? <Check size={18} aria-label="On" /> : undefined} onClick={() => { onClose(); onPick() }} />
        ))}
      </div>
    </Sheet>
  )
}
