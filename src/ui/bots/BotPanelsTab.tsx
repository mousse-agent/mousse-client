// The bot page's Panels tab: what the bot has open, its own. Its browser as a live preview card (a small picture that
// updates only while the tab is on screen), with Open page when the bot asked its owner to act there; and its files.
// A bot's terminals are not offered to another device (no bot row reaches them), so they aren't listed here.
//
// Reads that fail (the computer didn't answer in time) are not "unsupported": each is tried again quietly through the
// quiet window (`docs/connection.md`), then offers Retry; only an answer that says "not offered" hides a section.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotFolderEntry, BotFolderListing, ComputerBots, ListBot } from '../../connection/bots'
import { QUIET_RECONNECT_MS } from '../../connection/computerStore'
import type { BrowserPicture, LiveBrowser } from '../../connection/threadPanels'
import { ChevronLeft, ChevronRight, FileText, Folder, Globe } from '../components/icons'
import { Button } from '../components/primitives'
import { showFileHere } from '../lib/openedFile'
import { fetchReplyFile, openReplyFile, replyFileFailureLine } from '../lib/replyFiles'
import { storeBotFile, viewBotFile } from './saveBotFile'

/** The preview card's watch: small and slow, as a thumbnail needs. */
export const PANEL_PREVIEW_WATCH = { width: 480, fps: 2 } as const
export const PANELS_EMPTY_TEXT = 'This bot has nothing open right now.'
/** How long between quiet tries of a read that failed. */
export const PANEL_RETRY_MS = 5_000
/** How often the browser's state is read while its live view isn't offered on this link (the web build). */
export const PANEL_POLL_MS = 5_000
export const FILES_FAILED_TEXT = 'Couldn’t read this folder.'

/** What the card's chip says of the bot's browser. */
export function browserChip(live: LiveBrowser, bot: Pick<ListBot, 'needsOwner' | 'state'>): 'Needs you' | 'The bot uses it' | 'Live' {
  if (live.state?.asks || bot.needsOwner) return 'Needs you'
  if (live.state?.control === 'bot' && bot.state === 'working') return 'The bot uses it'
  return 'Live'
}

/** Whether the app is in front: a hidden page watches nothing. */
function usePageShown(): boolean {
  const [shown, setShown] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    const update = () => setShown(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return shown
}

/**
 * Runs `read`, and tries it again quietly while it fails, through the quiet window; then `failed` until `retry`.
 * `key` starts it over (another folder). The timer is cleared when the read is no longer wanted.
 */
function useQuietRead<T>(key: string, read: (() => Promise<T>) | undefined): { value?: T; valueKey?: string; failed: boolean; retry(): void } {
  const [state, setState] = useState<{ key: string; value?: T; failed: boolean }>({ key, failed: false })
  const [attempt, setAttempt] = useState(0)
  const latest = useRef(read)
  latest.current = read
  const wanted = Boolean(read)
  useEffect(() => {
    if (!wanted) return undefined
    let current = true
    let timer: number | undefined
    const started = Date.now()
    setState((now) => (now.key === key ? { ...now, failed: false } : { key, failed: false }))
    const run = () => {
      const reader = latest.current
      if (!reader) return
      reader().then(
        (value) => { if (current) setState({ key, value, failed: false }) },
        () => {
          if (!current) return
          if (Date.now() - started + PANEL_RETRY_MS <= QUIET_RECONNECT_MS) timer = window.setTimeout(run, PANEL_RETRY_MS)
          else setState((now) => ({ ...now, key, failed: true }))
        },
      )
    }
    run()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [key, wanted, attempt])
  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  return { ...('value' in state && state.key === key ? { value: state.value as T, valueKey: state.key } : {}), failed: state.key === key && state.failed, retry }
}

/**
 * The bot's browser, watched small and slow while the tab shows and the app is in front. Where this link has no live
 * view (the web build), its state is read every few seconds instead, as the full browser does.
 */
function usePreview(bots: ComputerBots, botId: string, shown: boolean): LiveBrowser | undefined {
  const [live, setLive] = useState<LiveBrowser>()
  const browsers = bots.browsers
  const offer = useQuietRead(`offer:${botId}`, browsers && shown ? () => browsers.offered() : undefined)
  const offered = offer.value === true
  useEffect(() => {
    if (!browsers || !shown || !offered) return undefined
    let current = true
    const watch = browsers.watchBrowser(botId, { ...PANEL_PREVIEW_WATCH }, (next) => { if (current) setLive(next) })
    return () => {
      current = false
      watch.stop()
    }
  }, [browsers, botId, shown, offered])
  const unsupported = live?.unsupported !== undefined
  useEffect(() => {
    if (!browsers || !shown || !unsupported) return undefined
    let current = true
    const read = () => void browsers.browser(botId).then((state) => { if (current) setLive((now) => ({ ...(now ?? { live: false }), state })) }, () => undefined)
    read()
    const timer = window.setInterval(read, PANEL_POLL_MS)
    return () => {
      current = false
      window.clearInterval(timer)
    }
  }, [browsers, botId, shown, unsupported])
  return offered ? live : undefined
}

/** A picture's address for an image, made and given up with it. */
function usePictureUrl(picture: BrowserPicture | undefined): string | undefined {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!picture || typeof URL.createObjectURL !== 'function') return setUrl(undefined)
    const made = URL.createObjectURL(new Blob([picture.bytes as BlobPart], { type: picture.type }))
    setUrl(made)
    return () => URL.revokeObjectURL(made)
  }, [picture])
  return url
}

const siteOf = (url: string | undefined): string => {
  if (!url) return ''
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function BrowserCard({ bot, live, onOpen }: { bot: ListBot; live: LiveBrowser; onOpen(): void }) {
  const url = usePictureUrl(live.picture)
  const chip = browserChip(live, bot)
  const needs = chip === 'Needs you'
  const title = live.state?.tab?.title || siteOf(live.state?.tab?.url) || 'Browser'
  const site = siteOf(live.state?.tab?.url)
  return (
    <section className="bot-panels__section" aria-label="Browser">
      <h3 className="bot-panels__heading">Browser</h3>
      <div className="bot-panels__browser" data-needs={needs || undefined}>
        <button type="button" className="bot-panels__preview" aria-label={`Open ${bot.name}’s browser: ${title}`} onClick={onOpen}>
          {url ? <img src={url} alt="" draggable={false} /> : <span className="bot-panels__wait" aria-hidden="true" />}
          <span className="bot-panels__chip" data-kind={needs ? 'needs' : chip === 'Live' ? 'live' : 'agent'}>{chip}</span>
        </button>
        <div className="bot-panels__body">
          <p className="bot-panels__title">{title}</p>
          {site && <p className="bot-panels__site"><Globe size={12} aria-hidden="true" /> {site}</p>}
          {live.state?.asks && <p className="bot-panels__ask">{`${bot.name} asks: ${live.state.asks}`}</p>}
          {needs && <Button variant="primary" block icon={<Globe size={16} aria-hidden="true" />} onClick={onOpen}>Open page</Button>}
        </div>
      </div>
    </section>
  )
}

/**
 * Opens a file of the bot's files folder on the phone, as the chat does: read page by page to the phone's disk where
 * the computer offers that (`filePieces`, up to 50 MiB), else whole. Resolves with why it couldn't, or nothing.
 */
async function openFolderFile(bots: ComputerBots, botId: string, computerName: string, place: string, entry: BotFolderEntry, still: () => boolean): Promise<string | undefined> {
  if (bots.filePieces) {
    const key = `panels\n${botId}\n${place}\n${entry.size ?? '?'}`
    const loaded = await fetchReplyFile(key, { name: entry.name, size: entry.size ?? 0 }, (sink, signal) => bots.filePieces!(botId, place, sink, signal))
    if (!still()) return undefined
    if (loaded.step === 'ready') {
      if (!showFileHere(entry.name, loaded)) await openReplyFile(entry.name, loaded)
      return undefined
    }
    if (loaded.step === 'failed') return `${replyFileFailureLine(loaded.reason, computerName)}.`
    return undefined
  }
  if (!bots.file) return 'This file can’t be opened from the phone.'
  const file = await bots.file(botId, place)
  if (!still()) return undefined
  await viewBotFile(await storeBotFile(entry.name, file))
  return undefined
}

/** The bot's files folder, a folder at a time; a tap on a file opens it on the phone. */
function FilesSection({ bot, bots, computerName, path, listing, failed, onPath, onRetry }: {
  bot: ListBot
  bots: ComputerBots
  computerName: string
  path: string
  /** The listing of `path`, once read; rows show only for the folder they were read for. */
  listing?: BotFolderListing
  failed: boolean
  onPath(path: string): void
  onRetry(): void
}) {
  const [opening, setOpening] = useState<string>()
  const [problem, setProblem] = useState<{ place: string; text: string }>()
  // Each open is tagged: only the latest, on a view still on screen, opens its file or says why it couldn't.
  const opens = useRef(0)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const open = async (entry: BotFolderEntry) => {
    const place = path ? `${path}/${entry.name}` : entry.name
    if (entry.kind === 'directory') return onPath(place)
    const tag = ++opens.current
    const still = () => mounted.current && tag === opens.current
    setOpening(place)
    setProblem(undefined)
    try {
      const why = await openFolderFile(bots, bot.id, computerName, place, entry, still)
      if (still() && why) setProblem({ place, text: why })
    } catch (error) {
      if (still()) setProblem({ place, text: error instanceof Error && error.message ? error.message : 'This file couldn’t be opened. Try again.' })
    } finally {
      if (still()) setOpening(undefined)
    }
  }
  const parent = path.split('/').slice(0, -1).join('/')
  return (
    <section className="bot-panels__section" aria-label="Files">
      <h3 className="bot-panels__heading">Files</h3>
      <ul className="bot-panels__rows">
        {path && (
          <li><button type="button" className="bot-panels__row" onClick={() => onPath(parent)}>
            <span className="bot-panels__row-icon" aria-hidden="true"><ChevronLeft size={18} /></span>
            <span className="bot-panels__row-name">{parent || 'Files'}</span>
          </button></li>
        )}
        {listing?.entries.map((entry) => {
          const place = path ? `${path}/${entry.name}` : entry.name
          return (
            <li key={entry.name}>
              <button type="button" className="bot-panels__row" aria-busy={opening === place || undefined} onClick={() => void open(entry)}>
                <span className="bot-panels__row-icon" aria-hidden="true">{entry.kind === 'directory' ? <Folder size={18} /> : <FileText size={18} />}</span>
                <span className="bot-panels__row-name">{entry.name}</span>
                {entry.kind === 'directory' && <ChevronRight size={16} aria-hidden="true" className="bot-panels__row-chev" />}
              </button>
              {problem?.place === place && <p className="bot-panels__problem" role="status">{problem.text}</p>}
            </li>
          )
        })}
      </ul>
      {failed && (
        <div className="bot-panels__failed" role="status">
          <p className="bot-about__empty">{FILES_FAILED_TEXT}</p>
          <Button onClick={onRetry}>Retry</Button>
        </div>
      )}
      {listing?.more && <p className="bot-about__empty">Some files aren’t listed here.</p>}
    </section>
  )
}

export function BotPanelsTab({ bot, bots, computerName = 'the computer', onOpenBrowser }: { bot: ListBot; bots: ComputerBots; computerName?: string; onOpenBrowser(): void }) {
  const shown = usePageShown()
  const live = usePreview(bots, bot.id, shown)
  const [path, setPath] = useState('')
  const folder = bots.folder
  const files = useQuietRead(`files:${bot.id}:${path}`, folder ? () => folder.call(bots, bot.id, path) : undefined)
  // The rows of a listing show only for the folder they were read for, never under another path.
  const read = files.valueKey === `files:${bot.id}:${path}`
  const listing = read ? files.value : undefined
  const browserOpen = Boolean(live?.state?.open && !live.state.windowed)
  // A computer that answered "not offered" hides the section; a read that failed keeps it, with Retry.
  const filesShown = path !== '' || files.failed || Boolean(listing && listing.entries.length > 0)
  const loadingFiles = folder !== undefined && !read && !files.failed
  return (
    <div className="bot-panels">
      {browserOpen && live && <BrowserCard bot={bot} live={live} onOpen={onOpenBrowser} />}
      {filesShown && (
        <FilesSection bot={bot} bots={bots} computerName={computerName} path={path} {...(listing ? { listing } : {})} failed={files.failed} onPath={setPath} onRetry={files.retry} />
      )}
      {!browserOpen && !filesShown && !loadingFiles && <p className="bot-about__empty">{PANELS_EMPTY_TEXT}</p>}
    </div>
  )
}
