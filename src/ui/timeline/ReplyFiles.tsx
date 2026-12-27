// Files a reply hands the person (Mousse's `files_attach`), as cards under the reply, after the desktop's
// components/handedFiles/HandedFileChips.tsx: an icon by type, the name, the size, and one action. A tap fetches the
// file from the thread's computer by the reply and the file's id (`thread.handedFile`, in pieces, with progress) and
// opens it: in the app where it can show it (lib/openedFile.ts), anything else with the app the system picks (an .apk in
// the package installer), or the share sheet. Each card says when its file changed since, is gone, or can only be had on the
// computer (`thread.handedFileStates`).
import { useContext, useEffect, useRef, useState } from 'react'
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react'
import AndroidIcon from '@hugeicons/core-free-icons/AndroidIcon'
import ArrowRight01Icon from '@hugeicons/core-free-icons/ArrowRight01Icon'
import Cancel01Icon from '@hugeicons/core-free-icons/Cancel01Icon'
import Doc01Icon from '@hugeicons/core-free-icons/Doc01Icon'
import Download04Icon from '@hugeicons/core-free-icons/Download04Icon'
import File01Icon from '@hugeicons/core-free-icons/File01Icon'
import File02Icon from '@hugeicons/core-free-icons/File02Icon'
import FileZipIcon from '@hugeicons/core-free-icons/FileZipIcon'
import Image01Icon from '@hugeicons/core-free-icons/Image01Icon'
import LinkSquare02Icon from '@hugeicons/core-free-icons/LinkSquare02Icon'
import MusicNote01Icon from '@hugeicons/core-free-icons/MusicNote01Icon'
import Pdf01Icon from '@hugeicons/core-free-icons/Pdf01Icon'
import Share08Icon from '@hugeicons/core-free-icons/Share08Icon'
import Video01Icon from '@hugeicons/core-free-icons/Video01Icon'
import type { HandedFileRef, HandedFileState } from '../../connection/handedFiles'
import {
  extensionOf,
  fetchReplyFile,
  fileSizeText,
  mayFetchAgain,
  openReplyFile,
  replyFileFailureLine,
  shareReplyFile,
  shownAddress,
  stopReplyFile,
  useReplyFile,
  type ReplyFileLoad,
} from '../lib/replyFiles'
import { showFileHere, shownKindOf } from '../lib/openedFile'
import { AppletCard } from './AppletCard'
import { ImageLightbox } from './ImageLightbox'
import { ThreadPicturesContext, type ThreadPictureSource } from './replyImageSources'
import './replyFiles.css'

const Glyph = ({ icon, size }: { icon: IconSvgElement; size: number }) => (
  <HugeiconsIcon icon={icon} size={size} strokeWidth={size >= 20 ? 1.75 : 1.5} aria-hidden data-icon-library="hugeicons" className="mousse-icon" />
)

const VIDEO = new Set(['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi'])
const AUDIO = new Set(['mp3', 'm4a', 'wav', 'ogg', 'flac', 'aac'])
const ARCHIVE = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'xz'])

/** The card's icon: by the type the computer gave, then by the name for what it calls `other`. */
export function fileIconOf(file: Pick<HandedFileRef, 'name' | 'type'>): IconSvgElement {
  if (file.type === 'image') return Image01Icon
  if (file.type === 'pdf') return Pdf01Icon
  if (file.type === 'text') return File02Icon
  if (file.type === 'document') return Doc01Icon
  const extension = extensionOf(file.name)
  if (extension === 'apk' || extension === 'aab') return AndroidIcon
  if (VIDEO.has(extension)) return Video01Icon
  if (AUDIO.has(extension)) return MusicNote01Icon
  if (ARCHIVE.has(extension)) return FileZipIcon
  return File01Icon
}

/** How long a reply's file states are taken as current: a list scrolled back and forth asks once. */
const STATES_FRESH_MS = 30_000
const knownStates = new Map<string, { at: number; states: Promise<Map<string, HandedFileState>> }>()

/** Forgets what was read of every reply's file states (tests). */
export function forgetReplyFileStates(): void {
  knownStates.clear()
}

/** What each file of a reply is now; read after the cards are drawn, never holding them up. A failed read says nothing. */
function useFileStates(source: ThreadPictureSource | undefined, messageId: string): Map<string, HandedFileState> {
  const [states, setStates] = useState<Map<string, HandedFileState>>(() => new Map())
  useEffect(() => {
    const read = source?.handedFileStates
    if (!read) return
    let live = true
    const key = `${source.prefix}${messageId}`
    let held = knownStates.get(key)
    if (!held || Date.now() - held.at > STATES_FRESH_MS) {
      const states = read(messageId)
      held = { at: Date.now(), states }
      knownStates.set(key, held)
      states.catch(() => {
        if (knownStates.get(key)?.states === states) knownStates.delete(key)
      })
    }
    held.states.then((value) => live && setStates(value), () => undefined)
    return () => {
      live = false
    }
  }, [source, messageId])
  return states
}

/** The files a reply hands over, as cards under it. */
export function ReplyFiles({ files, messageId }: { files: readonly HandedFileRef[]; messageId: string }) {
  const source = useContext(ThreadPicturesContext)
  const states = useFileStates(source, messageId)
  const [viewing, setViewing] = useState<{ src: string; name: string }>()
  if (!files.length) return null
  return (
    <div className="m-tl-files" role="list" aria-label={files.length === 1 ? 'Attached file' : 'Attached files'}>
      {files.map((file) => file.type === 'applet' ? (
        <ReaderApplet key={file.id} file={file} source={source} messageId={messageId} />
      ) : (
        <ReplyFileCard key={file.id} file={file} source={source} messageId={messageId} state={states.get(file.id)} onView={(src) => setViewing({ src, name: file.name })} />
      ))}
      {viewing && <ImageLightbox src={viewing.src} name={viewing.name} onClose={() => setViewing(undefined)} />}
    </div>
  )
}

function ReaderApplet({ file, source, messageId }: { file: HandedFileRef; source: ThreadPictureSource | undefined; messageId: string }) {
  const [, appletId = '', revisionId = ''] = file.id.split(':')
  const read = source?.readerApplet
  return (
    <AppletCard
      sourceKey={`${source?.prefix ?? ''}${file.id}`}
      applet={{ appletId, revisionId, title: file.name, description: '' }}
      loadSource={read && (() => read(messageId, file.id))}
    />
  )
}

function ReplyFileCard({ file, source, messageId, state, onView }: {
  file: HandedFileRef
  source: ThreadPictureSource | undefined
  messageId: string
  state: HandedFileState | undefined
  onView: (src: string) => void
}) {
  const key = `${source?.prefix ?? 'none\n'}file\n${messageId}\n${file.id}`
  const load = useReplyFile(key)
  const computer = source?.computer ?? 'the computer'
  const read = source?.handedFile
  const [problem, setProblem] = useState<string>()
  const live = useRef(true)
  useEffect(() => () => {
    live.current = false
  }, [])

  /** Shown in the app where it can be; anything else opens with the system, or the share sheet. */
  async function open(ready: Extract<ReplyFileLoad, { step: 'ready' }>) {
    setProblem(undefined)
    const picture = file.type === 'image' && ready.mimeType.startsWith('image/') ? shownAddress(ready) : undefined
    if (picture) return onView(picture)
    if (showFileHere(file.name, ready)) return
    try {
      await openReplyFile(file.name, ready)
    } catch (error) {
      if (live.current) setProblem(error instanceof Error && error.message ? error.message : 'This file couldn’t be opened on this phone.')
    }
  }

  async function act() {
    if (load.step === 'reading') return stopReplyFile(key)
    if (load.step === 'ready') return open(load)
    if (!read) return
    setProblem(undefined)
    const end = await fetchReplyFile(key, file, (sink, signal) => read(messageId, file, sink, signal))
    if (end.step === 'ready' && live.current) await open(end)
  }

  const size = file.size ? fileSizeText(file.size) : 'File'
  const icon = <span className="m-tl-file__icon"><Glyph icon={fileIconOf(file)} size={24} /></span>
  // Can't be had from here: its name, its size and why, with no action.
  const blocked = !read ? `Get it on ${computer}` : state === 'gone' ? `No longer on ${computer}` : state === 'unavailable' ? `Get it on ${computer}` : undefined
  if (blocked && load.step !== 'ready') {
    return (
      <div role="listitem" className="m-tl-file is-blocked" title={file.caption}>
        {icon}
        <span className="m-tl-file__text">
          <span className="m-tl-file__name">{file.name}</span>
          <span className="m-tl-file__meta">
            {size} · <span className="m-tl-file__why">{blocked}</span>
          </span>
        </span>
      </div>
    )
  }

  const percent = load.step === 'reading' ? Math.min(100, Math.floor((load.received / Math.max(1, load.size)) * 100)) : 0
  const failed = load.step === 'failed' ? load.reason : undefined
  const label =
    load.step === 'reading' ? `Stop getting ${file.name}, ${percent}%`
    : load.step === 'ready' ? `Open ${file.name}`
    : failed && mayFetchAgain(failed) ? `Get ${file.name} again, ${size}`
    : `Get ${file.name}, ${size}`
  const action =
    load.step === 'reading' ? Cancel01Icon
    : load.step === 'ready' ? (shownKindOf(file.name, load) ? ArrowRight01Icon : LinkSquare02Icon)
    : Download04Icon
  const note = load.step === 'reading' ? `${percent}%` : state === 'changed' ? 'Changed since' : file.caption
  const why = problem ?? (failed && failed !== 'cancelled' ? replyFileFailureLine(failed, computer) : undefined)
  return (
    <div role="listitem" className={`m-tl-file${load.step === 'reading' ? ' is-reading' : ''}${why ? ' is-failed' : ''}`}>
      <button type="button" className="m-tl-file__main" aria-label={label} aria-busy={load.step === 'reading' || undefined} onClick={() => void act()}>
        {icon}
        <span className="m-tl-file__text">
          <span className="m-tl-file__name">{file.name}</span>
          <span className="m-tl-file__meta">
            {size}
            {note && <> · {note}</>}
            {why && <> · <span className="m-tl-file__why">{why}</span></>}
          </span>
        </span>
        <span className="m-tl-file__action"><Glyph icon={action} size={20} /></span>
        {load.step === 'reading' && (
          <span className="m-tl-file__bar" role="progressbar" aria-label={`Getting ${file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span style={{ width: `${percent}%` }} />
          </span>
        )}
      </button>
      {load.step === 'ready' && (
        <button
          type="button"
          className="m-tl-file__share"
          aria-label={`Share ${file.name}`}
          onClick={() => void shareReplyFile(file.name, load).catch((error: unknown) => setProblem(error instanceof Error ? error.message : 'This file couldn’t be shared.'))}
        >
          <Glyph icon={Share08Icon} size={20} />
        </button>
      )}
    </div>
  )
}
