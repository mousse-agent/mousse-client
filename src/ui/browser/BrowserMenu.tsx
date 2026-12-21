// The Browser screen's ⋮ menu: what doesn't earn a place on the bar. A top row of icons (Back, Forward and Reload of the
// page, picture in picture, full screen), then rows: Desktop site, Restart view and Panels. Back, Forward and Reload are
// input of the hold: without control they are dimmed and point the person to the switch; where this phone can only
// watch they don't show. It floats under the ⋮ button over the page; a tap outside, Back or Escape closes it.
import { useEffect, useRef, type ReactNode } from 'react'
import type { BrowserInput } from '../../connection/browserInput'
import { ArrowLeft, ArrowRight, Check, LayoutGrid, Maximize, Minimize, Monitor, PictureInPicture, RefreshCw } from '../components/icons'
import { useBackLayer } from '../state/backLayers'

export interface BrowserMenuProps {
  open: boolean
  onClose(): void
  /** This phone holds the page: Back, Forward and Reload go to it. */
  held: boolean
  /** This phone can only watch the page: no Back, Forward or Reload. */
  readOnly: boolean
  /** Sends page navigation (`back`, `forward`, `reload`) while held. */
  send(input: BrowserInput): void
  /** Not held: points the person to the switch. */
  nudge(): void
  /** Picture in picture (Android, a live page); absent: not offered. */
  onPip?: () => void
  /** Full screen; absent: not offered. */
  fullscreen?: { on: boolean; toggle(): void }
  /** The page laid out twice as wide, for a site made for computers ("Desktop site"). */
  desktopSite?: { on: boolean; toggle(): void }
  /** Opens the view again (a new watch of the page). */
  onRestart?: () => void
  /** Shows the thread's other panels. */
  onPanels?: () => void
}

export function BrowserMenu({ open, onClose, held, readOnly, send, nudge, onPip, fullscreen, desktopSite, onRestart, onPanels }: BrowserMenuProps) {
  const menu = useRef<HTMLDivElement>(null)
  useBackLayer(open, onClose)
  useEffect(() => {
    if (!open) return
    // The first item takes the focus, as a menu's does.
    menu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus()
  }, [open])
  if (!open) return null
  // Every item closes the menu first: what it opens (a sheet, full screen) shows on its own.
  const then = (run: () => void) => () => { onClose(); run() }
  const nav = (input: BrowserInput) => then(() => (held ? send(input) : nudge()))
  const icon = (label: string, run: () => void, children: ReactNode, extra: Record<string, unknown> = {}) => (
    <button type="button" role="menuitem" className="m-browser__menu-icon" aria-label={label} title={label} onClick={run} {...extra}>{children}</button>
  )
  return (
    <div className="m-browser__menu-layer" onClick={onClose}>
      <div ref={menu} className="m-browser__menu" role="menu" aria-label="Browser menu" onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
        <div className="m-browser__menu-row" role="group" aria-label="Page">
          {!readOnly && icon('Back', nav({ kind: 'back' }), <ArrowLeft size={20} />, { 'data-dim': !held || undefined })}
          {!readOnly && icon('Forward', nav({ kind: 'forward' }), <ArrowRight size={20} />, { 'data-dim': !held || undefined })}
          {!readOnly && icon('Reload', nav({ kind: 'reload' }), <RefreshCw size={18} />, { 'data-dim': !held || undefined })}
          {onPip && icon('Picture in picture', then(onPip), <PictureInPicture size={20} />)}
          {fullscreen && icon(fullscreen.on ? 'Leave full screen' : 'Full screen', then(fullscreen.toggle), fullscreen.on ? <Minimize size={20} /> : <Maximize size={20} />)}
        </div>
        {desktopSite && (
          <button type="button" role="menuitemcheckbox" aria-checked={desktopSite.on} className="m-browser__menu-item" onClick={then(desktopSite.toggle)}>
            <Monitor size={18} aria-hidden="true" />
            <span>Desktop site</span>
            <span className="m-browser__menu-check" aria-hidden="true">{desktopSite.on && <Check size={16} />}</span>
          </button>
        )}
        {onRestart && (
          <button type="button" role="menuitem" className="m-browser__menu-item" onClick={then(onRestart)}>
            <RefreshCw size={18} aria-hidden="true" />
            <span>Restart view</span>
          </button>
        )}
        {onPanels && (
          <button type="button" role="menuitem" className="m-browser__menu-item" onClick={then(onPanels)}>
            <LayoutGrid size={18} aria-hidden="true" />
            <span>Panels</span>
          </button>
        )}
      </div>
    </div>
  )
}
