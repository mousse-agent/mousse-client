// The preview of a video, reel or post linked in a message a person sends, after the desktop's
// src/renderer/components/LinkPreview.tsx: a card in the sent bubble, and a slim one with × above the text being written.
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react'
import Facebook01Icon from '@hugeicons/core-free-icons/Facebook01Icon'
import InstagramIcon from '@hugeicons/core-free-icons/InstagramIcon'
import YoutubeIcon from '@hugeicons/core-free-icons/YoutubeIcon'
import { LINK_PREVIEW_DOMAINS, previewLength, previewLinkIn, previewShape, textBesidePreview, type LinkPreview, type LinkPreviewSite, type PreviewLink } from '../../connection/linkPreview'
import type { LinkPreviewsApi } from '../../connection/linkPreviews'
import { X } from '../components/icons'
import { openLink } from '../timeline/actions'
import './linkPreview.css'

/** What reads previews for the messages below it: the connected computer. Without one, a link stays a link. */
export const LinkPreviewsContext = createContext<LinkPreviewsApi | undefined>(undefined)

/** Previews kept in memory, by address, for every chat: each is of a public post. */
const KEPT = 60
/** After this a link that had no preview is asked about again, when it is next shown. */
const NONE_MS = 10 * 60_000
/** A link being typed is asked about once it stays the same this long, never letter by letter. */
const SETTLES_MS = 400

const known = new Map<string, { preview: LinkPreview | null; at: number }>()
const reading = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function keep(address: string, preview: LinkPreview | null) {
  known.delete(address)
  known.set(address, { preview, at: Date.now() })
  if (known.size > KEPT) known.delete(known.keys().next().value!)
  listeners.forEach((listener) => listener())
}

function read(api: LinkPreviewsApi, address: string): Promise<void> {
  const had = known.get(address)
  if (had && (had.preview || Date.now() - had.at < NONE_MS)) return Promise.resolve()
  let work = reading.get(address)
  if (!work) {
    work = api.read(address).then((preview) => keep(address, preview)).finally(() => reading.delete(address))
    reading.set(address, work)
  }
  return work
}

/** The preview of `link`: undefined while it is read, null when there is none (or no computer to ask). */
function useLinkPreview(link: PreviewLink | null): LinkPreview | null | undefined {
  const api = useContext(LinkPreviewsContext)
  const address = link?.address
  const state = useSyncExternalStore(subscribe, () => (address ? known.get(address) : undefined))
  // The computer could not be asked (the link to it dropped): the address shows, until a new session asks again.
  const [failed, setFailed] = useState<LinkPreviewsApi>()
  useEffect(() => {
    if (!api || !address) return undefined
    let current = true
    read(api, address).catch(() => { if (current) setFailed(api) })
    return () => { current = false }
  }, [api, address])
  if (!address) return null
  if (state) return state.preview
  return api && failed !== api ? undefined : null
}

const ICONS: Readonly<Record<LinkPreviewSite, IconSvgElement>> = { youtube: YoutubeIcon, instagram: InstagramIcon, facebook: Facebook01Icon }
const imageUrl = ({ mime, data }: NonNullable<LinkPreview['image']>) => `data:${mime};base64,${data}`

function PlayMark() {
  return (
    <span className="m-link-preview__play" aria-hidden="true">
      <svg viewBox="0 0 24 24"><path d="M8 5.2v13.6a.8.8 0 0 0 1.22.68l10.9-6.8a.8.8 0 0 0 0-1.36L9.22 4.52A.8.8 0 0 0 8 5.2z" fill="currentColor" /></svg>
    </span>
  )
}

function LinkPreviewCard({ link, preview }: { link: PreviewLink; preview: LinkPreview | undefined }) {
  const image = preview?.image
  // On the picture, or beside the author when there is none.
  const length = preview?.seconds === undefined ? undefined : previewLength(preview.seconds)
  const byline = [preview?.author, image ? undefined : length].filter(Boolean).join(' · ')
  const domain = LINK_PREVIEW_DOMAINS[link.site]
  return (
    <a
      className="m-link-preview"
      href={link.url}
      aria-label={preview ? `${preview.title}, ${domain}` : link.url}
      aria-busy={!preview || undefined}
      data-tall={link.tall || undefined}
      onClick={(event) => {
        event.preventDefault()
        void openLink(link.url)
      }}
    >
      {(image || !preview) && (
        <span className="m-link-preview__picture" style={{ aspectRatio: previewShape(link, image) }}>
          {image && <img src={imageUrl(image)} alt="" draggable={false} />}
          {image && preview.video && <PlayMark />}
          {image && length && <span className="m-link-preview__length">{length}</span>}
        </span>
      )}
      <span className="m-link-preview__words">
        {preview && <span className="m-link-preview__title">{preview.title}</span>}
        {byline && <span className="m-link-preview__author">{byline}</span>}
        <span className="m-link-preview__site"><HugeiconsIcon icon={ICONS[link.site]} size={15} strokeWidth={1.6} aria-hidden />{domain}</span>
      </span>
    </a>
  )
}

/**
 * What a message a person sent shows for its linked video, reel or post: the preview (`card`), and the `words` beside
 * it, without an address that stands apart from them. The message keeps its text. A link without a preview stays in the
 * words as a link.
 */
export function useLinkCard(text: string): { card?: ReactNode; words: string } {
  const link = useMemo(() => previewLinkIn(text), [text])
  const preview = useLinkPreview(link)
  if (!link || preview === null) return { words: text }
  return { card: <LinkPreviewCard link={link} preview={preview} />, words: textBesidePreview(text, link) }
}

/** The preview the message being written will show, and whether it was dismissed: the message then goes without one. */
export function useDraftLink(text: string): { strip?: ReactNode; dismissed: boolean; sent(): void } {
  const offered = useContext(LinkPreviewsContext) !== undefined
  const link = useMemo(() => (offered ? previewLinkIn(text) : null), [offered, text])
  const address = link?.address
  const [dismissed, setDismissed] = useState<string>()
  const [settled, setSettled] = useState<string>()
  useEffect(() => {
    if (!address) return setSettled(undefined)
    const timer = setTimeout(() => setSettled(address), SETTLES_MS)
    return () => clearTimeout(timer)
  }, [address])
  const shown = link && address === settled && address !== dismissed ? link : null
  const preview = useLinkPreview(shown)
  return {
    dismissed: address !== undefined && address === dismissed,
    sent: () => setDismissed(undefined),
    ...(shown && preview ? { strip: <DraftPreview link={shown} preview={preview} onDismiss={() => setDismissed(shown.address)} /> } : {}),
  }
}

function DraftPreview({ link, preview, onDismiss }: { link: PreviewLink; preview: LinkPreview; onDismiss(): void }) {
  const domain = LINK_PREVIEW_DOMAINS[link.site]
  return (
    <div className="m-draft-preview" role="group" aria-label={`Link preview: ${preview.title}`}>
      {preview.image && (
        <span className="m-link-preview__picture">
          <img src={imageUrl(preview.image)} alt="" draggable={false} />
          {preview.video && <PlayMark />}
        </span>
      )}
      <span className="m-link-preview__words">
        <span className="m-link-preview__title">{preview.title}</span>
        <span className="m-link-preview__author">{preview.author ? `${preview.author} · ${domain}` : domain}</span>
      </span>
      {/* The keyboard stays up: the press must not take the focus from the text. */}
      <button type="button" className="m-draft-preview__close" aria-label="Remove preview" onPointerDown={(event) => event.preventDefault()} onClick={onDismiss}><X size={18} /></button>
    </div>
  )
}
