// Thread and bot links in messages and from outside the app: a chip with the target's title and status that opens
// it in the app, or says why it can't open here. Launch URLs (`mousse://thread/…`, `mousse://bot/…`) come through
// Capacitor's appUrlOpen; the scheme is registered in AndroidManifest.xml and Info.plist.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { App as CapacitorApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { useComputers, useComputerViews } from '../hooks/connection'
import { useRouter } from '../state/router'
import { threadComputers } from '../lib/newThread'
import { appComputerPins } from '../../connection/computerProofPort'
import { parseMousseLink, type MousseLink } from '../lib/mousseLinks'
import { launchReady, linkedThreadTitle, linkTarget, threadOnComputer, type LinkNotice, type LinkSource, type LinkTarget } from '../lib/linkTargets'
import { Sheet } from '../components/Sheet'
import { Button } from '../components/primitives'
import { Bot, Lock, MessageSquare, Monitor } from '../components/icons'
import { copyText } from '../timeline/actions'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { BOT_COLOUR_HEX, type BotColour } from '../bots/look'

export interface LinksValue {
  target(link: MousseLink, label: string | undefined, from: string | undefined): LinkTarget
  open(link: MousseLink, label: string | undefined, from: string | undefined): void
  /** The title of the thread a link names, when this phone knows it. */
  threadTitle(link: MousseLink, from: string | undefined): string | undefined
  /** Opens a thread on the computer it names (a subagent's thread there), or says why it can't open here. */
  openOn(computer: { node: string; name: string; computer?: string }, threadId: string, href: string): void
}

let launchUrlTaken = false

/**
 * The URL that started the app, once per app run. Capacitor keeps answering getLaunchUrl with it, so a provider
 * mounted again (signing back in) must not open it a second time.
 */
export async function takeLaunchUrlOnce(read: () => Promise<{ url: string } | undefined>): Promise<string | undefined> {
  if (launchUrlTaken) return undefined
  launchUrlTaken = true
  return (await read())?.url
}

/** Exported for tests that render messages without the whole app. */
export const LinksContext = createContext<LinksValue | null>(null)
/** The computer whose thread or bot chat shows the message: an unqualified link names a thread there. */
export const LinkOrigin = createContext<string | undefined>(undefined)

/** How long a link opened from outside the app waits for the computers' lists before it decides. */
const LAUNCH_WAIT_MS = 6_000

export function MousseLinksProvider({ children }: { children: ReactNode }) {
  const router = useRouter()
  const computers = useComputers()
  const enrolled = useMemo(() => threadComputers(computers.data ?? []), [computers.data])
  // Only watch: the home screen connects the computers that are online.
  const entries = useMemo(() => enrolled.map((computer) => ({ nodeId: computer.nodeId, connect: false })), [enrolled])
  const views = useComputerViews(entries)
  // The computer ids the computers proved, or said: links that name one are placed again when one is read or learned.
  const pins = appComputerPins()
  const pinsVersion = useSyncExternalStore(useCallback((listener: () => void) => pins.subscribe(listener), [pins]), () => pins.snapshot())
  useEffect(() => void pins.load(), [pins])
  const sources = useMemo<LinkSource[]>(() => enrolled.flatMap((computer) => {
    const view = views.get(computer.nodeId)
    if (view?.link === 'removed') return []
    const offline = !computer.online || view?.link === 'error' || view?.link === 'closed'
    const known = pins.knownAs(computer.nodeId)
    return [{ nodeId: computer.nodeId, name: computer.name, offline, current: view?.listsState === 'live', ...(view?.lists ? { lists: view.lists } : {}), ...(known ? { computer: known } : {}) }]
  }), [enrolled, views, pins, pinsVersion])
  const [notice, setNotice] = useState<LinkNotice & { href: string }>()
  const [copied, setCopied] = useState(false)

  const target = useCallback((link: MousseLink, label: string | undefined, from: string | undefined) => linkTarget(link, label, from, sources), [sources])
  const threadTitle = useCallback((link: MousseLink, from: string | undefined) => linkedThreadTitle(link, from, sources), [sources])
  const go = useCallback((to: LinkTarget['open'], href: string) => {
    if ('route' in to) {
      setNotice(undefined)
      router.push(to.route)
    }
    else {
      setCopied(false)
      setNotice({ ...to.notice, href })
    }
  }, [router])
  const open = useCallback((link: MousseLink, label: string | undefined, from: string | undefined) => go(linkTarget(link, label, from, sources).open, link.href), [sources, go])
  const openOn = useCallback((computer: { node: string; name: string; computer?: string }, threadId: string, href: string) => go(threadOnComputer(computer, threadId, sources), href), [sources, go])

  // A link opened from outside the app may come before the computers' lists: hold it until they are read.
  const [launched, setLaunched] = useState<{ link: MousseLink; at: number }>()
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    const take = (url: string | undefined) => {
      const link = parseMousseLink(url)
      if (link) setLaunched({ link, at: Date.now() })
    }
    void takeLaunchUrlOnce(() => CapacitorApp.getLaunchUrl()).then(take, () => undefined)
    const handle = CapacitorApp.addListener('appUrlOpen', ({ url }) => take(url))
    return () => { void handle.then((listener) => listener.remove()) }
  }, [])
  const ready = !!launched && launchReady(launched.link, sources, computers.data !== undefined, pins.ready)
  const pending = useRef(launched)
  pending.current = launched
  useEffect(() => {
    if (!launched) return
    const decide = () => {
      if (pending.current !== launched) return
      setLaunched(undefined)
      open(launched.link, undefined, undefined)
    }
    if (ready) return decide()
    const timer = setTimeout(decide, Math.max(0, launched.at + LAUNCH_WAIT_MS - Date.now()))
    return () => clearTimeout(timer)
  }, [launched, ready, open])

  const value = useMemo(() => ({ target, open, threadTitle, openOn }), [target, open, threadTitle, openOn])
  const close = useCallback(() => setNotice(undefined), [])
  return (
    <LinksContext.Provider value={value}>
      {children}
      <Sheet
        open={!!notice}
        title={notice?.title ?? ''}
        onClose={close}
        footer={notice && (
          <Button onClick={() => { void copyText(notice.href).then((ok) => setCopied(ok)) }}>{copied ? 'Copied' : 'Copy link'}</Button>
        )}
      >
        {notice && <p className="m-link-notice">{notice.text}</p>}
      </Sheet>
    </LinksContext.Provider>
  )
}

const ICONS = { thread: MessageSquare, bot: Bot, lock: Lock, computer: Monitor }

/** A thread or bot link in a message, as a chip; plain text outside the links provider. */
export function MousseLinkChip({ link, label, fallback }: { link: MousseLink; label?: string; fallback: ReactNode }) {
  const links = useContext(LinksContext)
  const from = useContext(LinkOrigin)
  if (!links) return <>{fallback}</>
  const look = links.target(link, label, from)
  const Icon = ICONS[look.icon]
  const kind = link.kind === 'thread' ? 'Thread' : 'Bot'
  // A bot this phone knows shows its face and its name in its colour, like the desktop's tag; no @.
  const face = link.kind === 'bot' ? look.look : undefined
  const tint = face ? BOT_COLOUR_HEX[face.colour as BotColour] : undefined
  return (
    <button
      type="button"
      className="m-link-chip"
      data-bot={face ? '' : undefined}
      style={tint ? ({ '--m-chip-tint': tint } as CSSProperties) : undefined}
      data-tone={look.tone}
      data-quiet={look.quiet || undefined}
      aria-label={`${kind}: ${look.label}${look.status ? `, ${look.status}` : ''}`}
      title={link.href}
      onClick={() => links.open(link, label, from)}
    >
      {face ? <LazyBotFace look={face} state="idle" size={18} view="head" className="m-link-chip__face" still /> : <Icon size={13} aria-hidden="true" />}
      <span className="m-link-chip__label">{!face && link.kind === 'bot' && look.icon === 'bot' && look.label !== 'A bot' ? `@${look.label}` : look.label}</span>
      {look.status && <span className="m-link-chip__status">{look.status}</span>}
    </button>
  )
}
