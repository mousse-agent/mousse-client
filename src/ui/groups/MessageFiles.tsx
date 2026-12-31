// The files of a channel's message, under its words: pictures in place, which open over the whole screen, and a line for
// each other file, which reads and opens it. One written here shows its files the same way while they go up.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { attachmentIconOf, AttachmentTile } from '../components/AttachmentTile'
import { Download, RefreshCw, X } from '../components/icons'
import { Spinner } from '../components/primitives'
import { UploadMark } from '../components/UploadMark'
import { openDraftFile } from '../lib/openDraftFile'
import { showFileHere } from '../lib/openedFile'
import { pictureActions } from '../lib/pictureActions'
import { fetchReplyFile, fileSizeText, mayFetchAgain, openReplyFile, stopReplyFile, useReplyFile, type ReplyFileFailure, type ReplyFileLoad } from '../lib/replyFiles'
import { ImageGalleryContext, ImageLightbox, type GalleryImage } from '../timeline/ImageLightbox'
import type { Message, Request } from './contract'
import { fileKey, filesOf, handedFile, isPicture, mayComeLater, pictureOf, readAgain, readerOf, SHOWN_BY_ITSELF, subscribePictures, wantPicture, type FileAt } from './groupFiles'
import { goOn, mayGoOn, percentOf, removeFile, stepOf, subscribeUploads, type Upload } from './groupUploads'

/** What the files of a chat's messages need of it. */
export type RowFiles = {
  groupId: string; channelId: string; request: Request
  /** How many times the channel's server answered the chat: nothing is read before it did, and what failed is read again after it does. */
  answers: number
  /** Leave what is looked at where it is as a picture takes its room (`useKeptPlace`). */
  hold(): void
  keep(): void
}

/** A message can have thousands: so many are drawn, and more with each press. */
const AT_FIRST = 60
const AND_THEN = 500

/** The width of each picture for its height, once it was drawn: its room is known the next time. */
const shapes = new Map<string, number>()
/** A picture alone in its message has its own shape, within these: a longer one shows its middle. */
const shapeWithin = (shape: number) => Math.min(Math.max(shape, 0.6), 2.4)
const WIDEST = 280, HIGHEST = 320

/** Held, it is its message that is held: a real button would keep the press for itself. */
function tapped(open: () => void) {
  return {
    role: 'button', tabIndex: 0, onClick: open,
    onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open() } },
  }
}

function Frame({ name, url, known, alone, place, onOpen, onUndrawn, children }: {
  name: string; url?: string; /** What its shape is remembered by. */ known: string; alone: boolean; place?: Pick<RowFiles, 'hold' | 'keep'>
  onOpen?(): void; onUndrawn?(): void; children?: ReactNode
}) {
  const [shape, setShape] = useState(() => shapes.get(url ?? '') ?? shapes.get(known))
  const { keep } = place ?? {}
  useLayoutEffect(() => { if (shape) keep?.() }, [shape, keep])
  const ratio = shapeWithin(shape ?? 4 / 3)
  return (
    <div className="mg-picture" data-alone={alone || undefined} data-empty={!url || undefined} aria-label={onOpen ? `Open ${name}` : undefined} {...(onOpen ? tapped(onOpen) : {})}
      style={alone ? { aspectRatio: String(ratio), width: `min(100%, ${Math.round(Math.min(WIDEST, HIGHEST * ratio))}px)` } : undefined}>
      {url && <img src={url} alt={onOpen ? '' : name} draggable={false} decoding="async" data-shown={!!shape || undefined} onError={onUndrawn}
        onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
          const drawn = naturalWidth && naturalHeight ? naturalWidth / naturalHeight : 1
          shapes.set(url, drawn)
          shapes.set(known, drawn)
          if (drawn === shape) return
          place?.hold()
          setShape(drawn)
        }} />}
      {children}
    </div>
  )
}

/** Whether an element is near what shows of the chat. */
function useNear(): [(element: Element | null) => void, boolean] {
  const [element, setElement] = useState<Element | null>(null)
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!element || typeof IntersectionObserver === 'undefined') return
    const seen = new IntersectionObserver(entries => setNear(entries.at(-1)!.isIntersecting), { root: element.closest('.mg-chat__timeline'), rootMargin: '400px 0px' })
    seen.observe(element)
    return () => seen.disconnect()
  }, [element])
  return [setElement, near]
}

/** What is wrong with a picture or file, where reading it again gives the same. */
const wordsFor = (code: string) => code === 'gone' ? 'No longer there' : code === 'access_denied' ? 'You can’t open this any more' : 'This file is damaged'

function Picture({ at, alone, files, onOpen }: { at: FileAt; alone: boolean; files: RowFiles; onOpen(): void }) {
  const { file } = at, key = fileKey(at), { request, answers } = files
  const [box, near] = useNear()
  const [asked, setAsked] = useState(false)
  const [undrawn, setUndrawn] = useState(false)
  const { url, failed } = useSyncExternalStore(subscribePictures, () => pictureOf(key)) ?? {}
  // Read to be shared.
  const handed = useReplyFile(key).step === 'reading'
  const latest = useRef({ at, request })
  latest.current = { at, request }
  const large = Number(file.size) > SHOWN_BY_ITSELF && !asked && !url
  const wanted = near && answers > 0 && !large && !undrawn
  useEffect(() => { if (wanted) return wantPicture(latest.current.request, latest.current.at) }, [wanted, key])
  const later = !!failed && mayComeLater(failed)
  const again = () => readAgain(latest.current.request, latest.current.at)
  // The channel's server answers again.
  useEffect(() => { if (later) again() }, [answers])
  const { hold, keep } = files
  useLayoutEffect(() => { if (undrawn) keep() }, [undrawn, keep])
  if (undrawn) return <FileLine at={at} files={files} note="Can’t be shown" />
  return (
    <div ref={box} className="mg-picture__box" role="group" aria-label={file.name}>
      <Frame name={file.name} url={url} known={file.sha256} alone={alone} place={files} onUndrawn={() => { hold(); setUndrawn(true) }} {...(url ? { onOpen } : {})}>
        {!url && (handed ? <Spinner label={`Loading ${file.name}`} /> : large ? <button type="button" className="mg-picture__ask" onClick={() => setAsked(true)}>Show picture · {fileSizeText(Number(file.size))}</button>
          : later ? <button type="button" className="mg-picture__ask" onClick={again}>Couldn’t load it. Try again</button>
          : failed ? <span className="mg-picture__ask">{wordsFor(failed)}</span>
          : wanted && <Spinner label={`Loading ${file.name}`} />)}
      </Frame>
    </div>
  )
}

const REASONS: Partial<Record<ReplyFileFailure, string>> = { gone: wordsFor('gone'), denied: wordsFor('access_denied'), refused: wordsFor('') }

function Line({ name, size, note, problem, percent, action, label, onTap, children }: {
  name: string; size: number; note?: string; problem?: string; percent?: number; action?: ReactNode; label?: string; onTap?(): void; children?: ReactNode
}) {
  return (
    <div className="mg-file" aria-label={label} aria-busy={percent !== undefined || undefined} {...(onTap ? tapped(onTap) : {})}>
      <span className="mg-file__icon"><HugeiconsIcon icon={attachmentIconOf(name)} size={20} strokeWidth={1.5} aria-hidden /></span>
      <span className="mg-file__words">
        <span className="mg-file__name">{name}</span>
        <span className="mg-file__size">{fileSizeText(size)}{percent !== undefined && ` · ${percent}%`}{note && ` · ${note}`}{problem && <span role="alert"> · {problem}</span>}</span>
      </span>
      {action && <span className="mg-file__action" aria-hidden>{action}</span>}
      {children}
      {percent !== undefined && <span className="mg-file__bar" aria-hidden><span style={{ width: `${percent}%` }} /></span>}
    </div>
  )
}

function FileLine({ at, files, note }: { at: FileAt; files: RowFiles; note?: string }) {
  const { file } = at, key = fileKey(at), size = Number(file.size)
  const load = useReplyFile(key)
  const [problem, setProblem] = useState<string>()
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  /** In the app where it can show it; any other with the app the phone picks, or the share sheet to save it. */
  async function open(ready: Extract<ReplyFileLoad, { step: 'ready' }>) {
    if (!note && showFileHere(file.name, ready, `${at.groupId}/${at.channelId}`)) return
    await openReplyFile(file.name, ready).catch(() => { if (live.current) setProblem('This file couldn’t be opened on this phone') })
  }
  async function act() {
    setProblem(undefined)
    if (load.step === 'reading') return stopReplyFile(key)
    if (load.step === 'ready') return open(load)
    const end = await fetchReplyFile(key, { name: file.name, size }, readerOf(files.request, at))
    if (end.step === 'ready' && live.current) await open(end)
  }
  const percent = load.step === 'reading' ? Math.min(100, Math.floor(load.received / Math.max(1, size) * 100)) : undefined
  const failed = load.step === 'failed' && load.reason !== 'cancelled' ? load.reason : undefined
  const why = failed && (REASONS[failed] ?? 'Couldn’t load it')
  return (
    <Line name={file.name} size={size} note={note} problem={problem ?? why} percent={percent} onTap={() => void act()}
      label={percent !== undefined ? `Stop loading ${file.name}, ${percent}%` : failed && mayFetchAgain(failed) ? `Load ${file.name} again, ${fileSizeText(size)}` : `Open ${file.name}, ${fileSizeText(size)}`}
      action={percent !== undefined ? <X size={18} /> : failed && mayFetchAgain(failed) ? <RefreshCw size={18} /> : load.step !== 'ready' && <Download size={18} />} />
  )
}

/** Pictures first, then a line for each other file. */
function Files<T extends { type: string }>({ all, picture, line }: { all: readonly T[]; picture(one: T, alone: boolean): ReactNode; line(one: T): ReactNode }) {
  const [most, setMost] = useState(AT_FIRST)
  const shown = all.slice(0, most), pictures = shown.filter(isPicture), left = all.length - most
  return (
    <div className="mg-files" data-not-words>
      {pictures.length > 0 && <div className="mg-pictures">{pictures.map(one => picture(one, pictures.length === 1))}</div>}
      {shown.filter(one => !isPicture(one)).map(line)}
      {left > 0 && <button type="button" className="mg-files__more" onClick={() => setMost(most + AND_THEN)}>Show {Math.min(left, AND_THEN)} more</button>}
    </div>
  )
}

export function MessageFiles({ message, files }: { message: Message; files: RowFiles }) {
  const { groupId, channelId } = files, { messageId } = message
  const all = useMemo(() => filesOf(message).map(file => ({ groupId, channelId, messageId, file, type: file.type })), [message, groupId, channelId, messageId])
  const [open, setOpen] = useState<{ key: string; name: string; url: string }>()
  // The other pictures of the message that are here are a swipe away.
  const gallery = useMemo(() => (open ? all.filter(isPicture).flatMap(at => {
    const src = pictureOf(fileKey(at))?.url
    return src ? [{ src, name: at.file.name }] : []
  }) : []), [open, all])
  const { request } = files
  const actions = useMemo(() => pictureActions(async ({ src }) => {
    const at = all.find(one => pictureOf(fileKey(one))?.url === src)
    return at && handedFile(request, at)
  }), [all, request])
  if (!all.length) return null
  return (
    <>
      <Files all={all}
        picture={(at, alone) => <Picture key={at.file.index} at={at} alone={alone} files={files} onOpen={() => {
          const key = fileKey(at), url = pictureOf(key)?.url
          if (url) setOpen({ key, name: at.file.name, url })
        }} />}
        line={at => <FileLine key={at.file.index} at={at} files={files} />} />
      {open && <ImageGalleryContext.Provider value={gallery}><ImageLightbox src={open.url} name={open.name} actions={actions} onClose={() => setOpen(undefined)} /></ImageGalleryContext.Provider>}
    </>
  )
}

const useStep = (upload: Upload) => useSyncExternalStore(subscribeUploads, () => stepOf(upload))
const useUrl = (upload: Upload) => useSyncExternalStore(subscribeUploads, () => upload.url)

/** The files of a message on its way from here. `onStop`: ends that, while they still go up. */
export function SendingFiles({ files, onStop }: { files: readonly Upload[]; onStop?(): void }) {
  return <Files all={files} picture={(one, alone) => <SendingPicture key={one.id} upload={one} alone={alone} onStop={onStop} />} line={one => <SendingLine key={one.id} upload={one} onStop={onStop} />} />
}
const Stop = ({ name, onStop }: { name: string; onStop(): void }) => <button type="button" className="mg-file__stop" aria-label={`Stop sending ${name}`} onClick={onStop}><X size={18} /></button>

function SendingPicture({ upload, alone, onStop }: { upload: Upload; alone: boolean; onStop?(): void }) {
  const step = useStep(upload), url = useUrl(upload)
  // One that stopped is tried again by itself for as long as its message is on its way.
  const going = onStop && step.at !== 'done'
  return (
    <Frame name={upload.name} url={url} known={upload.id} alone={alone}>
      {going && <><UploadMark phase={{ kind: 'sending', percent: percentOf(upload) }} name={upload.name} /><Stop name={upload.name} onStop={onStop} /></>}
    </Frame>
  )
}
function SendingLine({ upload, onStop }: { upload: Upload; onStop?(): void }) {
  const step = useStep(upload)
  const going = onStop && step.at !== 'done'
  return (
    <Line name={upload.name} size={upload.size} {...(going ? { percent: percentOf(upload) } : {})}>
      {going && <Stop name={upload.name} onStop={onStop} />}
    </Line>
  )
}

/** The files in a channel's message box: how far each is, a tap to open it, and Remove. One that did not arrive says so under them, with Retry. */
export function BoxFiles({ slot, files }: { slot: string; files: readonly Upload[] }) {
  // Each on its own draws its progress; what there is to say of them is drawn here.
  useSyncExternalStore(subscribeUploads, () => files.map(one => (one.step.at === 'failed' ? one.id + one.step.code : '') + (one.located ? 'located' : '')).join())
  const [viewing, setViewing] = useState<GalleryImage>()
  const stopped = files.filter(one => one.step.at === 'failed'), located = files.filter(one => one.located)
  if (!files.length) return null
  const lost = stopped.find(one => !mayGoOn(one))
  const tried = stopped.filter(mayGoOn)
  return (
    <>
      <div className="m-composer__attachments" data-tiles>{files.map(upload => <BoxFile key={upload.id} slot={slot} upload={upload} onView={setViewing} />)}</div>
      {viewing && <ImageGalleryContext.Provider value={files.flatMap(one => (one.url ? [{ src: one.url, name: one.name }] : []))}><ImageLightbox src={viewing.src} name={viewing.name} onClose={() => setViewing(undefined)} /></ImageGalleryContext.Provider>}
      {lost && <p className="mg-not-sent mg-not-up" role="alert">{lost.name} can’t be read any more.</p>}
      {tried.length > 0 && <p className="mg-not-sent mg-not-up" role="alert">{tried.length === 1 ? tried[0]!.name : `${tried.length} files`} didn’t upload · <button type="button" onClick={() => goOn(tried)}>Retry</button></p>}
      {located.length > 0 && <p className="mg-not-sent mg-not-up" role="status">Mousse can’t take the location out of {located.length === 1 ? located[0]!.name : `${located.length} photos`}. Whoever reads this message may see where it was taken.</p>}
    </>
  )
}
function BoxFile({ slot, upload, onView }: { slot: string; upload: Upload; onView(picture: GalleryImage): void }) {
  const step = useStep(upload), url = useUrl(upload), { name } = upload, picture = isPicture(upload)
  return (
    <AttachmentTile kind={picture ? 'picture' : /^video\//.test(upload.type) ? 'video' : 'file'} name={name} src={url} {...(picture ? {} : { size: upload.size })}
      onOpen={picture && !url ? undefined : () => (url ? onView({ src: url, name }) : void openDraftFile(name, upload.picked))} onRemove={() => removeFile(slot, upload)}
      mark={step.at === 'waiting' ? <UploadMark phase={{ kind: 'waiting' }} name={name} />
        : step.at === 'sending' ? <UploadMark phase={{ kind: 'sending', percent: step.percent }} name={name} />
        : step.at === 'failed' && <UploadMark phase={{ kind: 'failed', ...(mayGoOn(upload) ? { onRetry: () => goOn([upload]) } : {}) }} name={name} />} />
  )
}
