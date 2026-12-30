// The preview of a video, reel or post linked in a message a person sends, after the desktop's
// src/renderer/components/LinkPreview.tsx: a card in the sent bubble, and a slim one with × above the text being written.
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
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

/** The sites' own marks. Filled or plain shapes: with a curved outline icon here, the phone's WebView (124) drew the header and the composer in the wrong places. */
const MARKS: Readonly<Record<LinkPreviewSite, ReactNode>> = {
  youtube: <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />,
  instagram: <><rect x="2" y="2" width="20" height="20" rx="6" fill="none" stroke="currentColor" strokeWidth="2" /><circle cx="12" cy="12" r="4.6" fill="none" stroke="currentColor" strokeWidth="2" /><circle cx="17.6" cy="6.4" r="1.4" /></>,
  facebook: <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />,
}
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
        <span className="m-link-preview__site"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">{MARKS[link.site]}</svg>{domain}</span>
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
