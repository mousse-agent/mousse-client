// A web link's long-press menu in messages (replies, your own messages, bot chats): Copy link, Open and Share, as a
// phone's browser offers for a held link and the desktop's right-click does (mousse/src/main/contextMenu.ts). A tap still
// opens the link. One menu serves the whole app (LinkMenuHost, at its root), so a link in a long chat costs no more
// than its own handlers.
import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { Sheet } from '../components/Sheet'
import { Copy, ExternalLink, Share } from '../components/icons'
import { useLongPress, type LongPressHandlers } from '../hooks/useLongPress'
import { shareText } from '../lib/messageShare'
import { picksText } from '../lib/textPicking'
import { copyText } from '../timeline/actions'
import { showToast } from '../toast/toastStore'

export interface LinkMenuRequest {
  /** The link's address: a web page or a mail address (`mailto:`). */
  href: string
  /** Opens it as a tap on it does (the view's own opener, such as the Pull request panel, else the phone's browser). */
  open(): void
  /** The link the menu was opened from: when it leaves the screen (another thread opened), the menu closes with it. */
  owner?: object
}

interface MenuState {
  request?: LinkMenuRequest
  /** False while the sheet slides away, the request still drawn. */
  open: boolean
}

let state: MenuState = { open: false }
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function setState(next: MenuState): void {
  state = next
  for (const listener of listeners) listener()
}

export function openLinkMenu(request: LinkMenuRequest): void {
  setState({ request, open: true })
}

/** Closes the menu; with `owner`, only while it is that link's menu. */
export function closeLinkMenu(owner?: object): void {
  if (state.open && (owner === undefined || state.request?.owner === owner)) setState({ ...state, open: false })
}

/** How long "Link copied" stays: a quick confirmation, not something to read. */
const COPIED_TOAST_MS = 2_000

/** What the menu says about a link: a short name for its title, the address in full, and the text Copy puts down. */
export function describeLink(href: string): { name: string; address: string; copy: string; mail: boolean } {
  if (href.toLowerCase().startsWith('mailto:')) {
    const to = decodeSafely(href.slice('mailto:'.length).split('?', 1)[0]!, decodeURIComponent)
    return { name: to || 'Email', address: to || href, copy: to || href, mail: true }
  }
  let name = href
  try {
    name = new URL(href).host.replace(/^www\./, '') || href
  } catch {
    // Keep the address.
  }
  return { name, address: decodeSafely(href), copy: href, mail: false }
}

/** `text` decoded (a whole address by default; one part of it, such as a mail recipient, with `decodeURIComponent`). */
function decodeSafely(text: string, decode: (text: string) => string = decodeURI): string {
  try {
    return decode(text)
  } catch {
    return text
  }
}

/**
 * A press that belongs to something else stands aside: picking words (Select text, or text already selected) and
 * selecting messages, where a hold or a tap is about the message, not the link.
 */
function standsAside(link: Element): boolean {
  return picksText(link) || !!link.closest('.is-selecting')
}

/**
 * The press handlers for a web link: a long press (a right-click, the menu key, Shift+F10) opens its menu. The message
 * row's own long press already leaves links alone (MessageSelection.tsx), and the click of the lift is dropped, so a
 * hold never also opens the link.
 */
export function useLinkHold(href: string, open: () => void): LongPressHandlers {
  const latest = useRef({ href, open })
  latest.current = { href, open }
  /** The address the finger went down on: a live reply may change this link (a longer address) while it is held. */
  const pressed = useRef<string>(undefined)
  /** A press that can become a hold is down (the same pointers `useLongPress` times: primary, a mouse's main button). */
  const holding = useRef(false)
  /** This link, as the owner of the menu it opens. */
  const self = useRef({}).current
  // A menu left open when its link goes (another thread or screen came up) would act for a view no longer shown.
  useEffect(() => () => closeLinkMenu(self), [self])
  /** The link element the last press or key reached. */
  const node = useRef<Element | null>(null)
  const press = useLongPress(() => {
    const { href: now, open: opener } = latest.current
    // Not a link the finger chose: the hold ends with nothing opened.
    if (pressed.current !== undefined && pressed.current !== now) return
    // Messages selected, or words picked, while the finger rested: the press is theirs by now, and its lift taps the
    // message (selecting it) as a press that started then would.
    if (node.current && standsAside(node.current)) return false
    openLinkMenu({ href: now, open: opener, owner: self })
  })
  return {
    ...press,
    onPointerDown(event: PointerEvent<HTMLElement>) {
      node.current = event.currentTarget
      // Only a press that can become a hold records its address: a second finger or another mouse button is no press
      // of its own, so a hold already under way keeps the address it started on.
      if (event.isPrimary !== false && (event.pointerType !== 'mouse' || event.button === 0)) {
        pressed.current = href
        holding.current = true
      }
      if (!standsAside(event.currentTarget)) press.onPointerDown(event)
    },
    onPointerUp() {
      holding.current = false
      press.onPointerUp()
    },
    onPointerCancel() {
      holding.current = false
      press.onPointerCancel()
    },
    onPointerLeave() {
      holding.current = false
      press.onPointerLeave()
    },
    onContextMenu(event: MouseEvent<HTMLElement>) {
      node.current = event.currentTarget
      // Android sends this for its own long press, within the hold; on its own (a right-click) it acts on the link as
      // it is now, as the menu key does.
      if (!holding.current) pressed.current = undefined
      // The phone's text selection or the row's selection keep it while they are under way.
      if (!standsAside(event.currentTarget)) press.onContextMenu(event)
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      node.current = event.currentTarget
      // The menu key acts on the link as it is now; any other key leaves a held finger's address as it was.
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) pressed.current = undefined
      if (!standsAside(event.currentTarget)) press.onKeyDown(event)
    },
  }
}

/** The one link menu, drawn over every screen; mounted once at the app's root. */
export function LinkMenuHost() {
  const { request, open } = useSyncExternalStore(subscribe, () => state, () => state)
  if (!request) return null
  const link = describeLink(request.href)
  const run = (action: () => void) => () => {
    closeLinkMenu()
    action()
  }
  const actions = [
    {
      id: 'copy',
      title: link.mail ? 'Copy email address' : 'Copy link',
      icon: <Copy size={18} aria-hidden="true" />,
      run: () => {
        void copyText(link.copy).then((ok) => showToast(ok
          ? { key: 'copy', message: link.mail ? 'Email address copied' : 'Link copied', durationMs: COPIED_TOAST_MS }
          : { key: 'copy', tone: 'error', message: 'Could not copy' }))
      },
    },
    { id: 'open', title: 'Open', icon: <ExternalLink size={18} aria-hidden="true" />, run: () => request.open() },
    {
      id: 'share',
      title: 'Share',
      icon: <Share size={18} aria-hidden="true" />,
      run: () => {
        void shareText(link.copy).then((outcome) => {
          if (outcome === 'copied') showToast({ key: 'share', message: 'Sharing isn’t available here, so the link was copied' })
          else if (outcome === 'failed') showToast({ key: 'share', tone: 'error', message: 'Could not share' })
        })
      },
    },
  ]
  return (
    <Sheet open={open} title={link.name} onClose={() => closeLinkMenu()}>
      <p className="m-link-menu__address" title={link.address}>{link.address}</p>
      <div className="m-options" role="menu" aria-label="Link actions">
        {actions.map((action) => (
          <button key={action.id} type="button" role="menuitem" className="m-option" onClick={run(action.run)}>
            <span className="m-option__leading">{action.icon}</span>
            <span className="m-option__body"><span className="m-option__title">{action.title}</span></span>
          </button>
        ))}
      </div>
    </Sheet>
  )
}
