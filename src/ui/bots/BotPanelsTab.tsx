// The bot page's Panels tab: what the bot has open, its own. Its browser as a live preview card (a small picture that
// updates only while the tab is on screen), with Open page when the bot asked its owner to act there; and its files.
// A bot's terminals are not offered to another device (no bot row reaches them), so they aren't listed here.
import { useEffect, useState } from 'react'
import type { BotFolderEntry, BotFolderListing, ComputerBots, ListBot } from '../../connection/bots'
import type { BrowserPicture, LiveBrowser } from '../../connection/threadPanels'
import { ChevronLeft, ChevronRight, FileText, Folder, Globe } from '../components/icons'
import { Button } from '../components/primitives'
import { openBotFile, storeBotFile } from './saveBotFile'

/** The preview card's watch: small and slow, as a thumbnail needs. */
export const PANEL_PREVIEW_WATCH = { width: 480, fps: 2 } as const
export const PANELS_EMPTY_TEXT = 'This bot has nothing open right now.'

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

/** The bot's browser, watched small and slow while the tab shows and the app is in front. */
function usePreview(bots: ComputerBots, botId: string, shown: boolean): LiveBrowser | undefined {
  const [live, setLive] = useState<LiveBrowser>()
  const browsers = bots.browsers
  useEffect(() => {
    if (!browsers || !shown) return undefined
    let current = true
    let watch: { stop(): void } | undefined
    void browsers.offered().then((offered) => {
      if (!current || !offered) return
      watch = browsers.watchBrowser(botId, { ...PANEL_PREVIEW_WATCH }, (next) => { if (current) setLive(next) })
    }, () => undefined)
    return () => {
      current = false
      watch?.stop()
    }
  }, [browsers, botId, shown])
  return live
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

/** The bot's files folder, a folder at a time; a tap on a file opens it on the phone. */
function FilesSection({ bot, bots, listing, path, onPath }: { bot: ListBot; bots: ComputerBots; listing: BotFolderListing; path: string; onPath(path: string): void }) {
  const [opening, setOpening] = useState<string>()
  const open = async (entry: BotFolderEntry) => {
    const place = path ? `${path}/${entry.name}` : entry.name
    if (entry.kind === 'directory') return onPath(place)
    if (!bots.file || opening) return
    setOpening(place)
    try {
      await openBotFile(await storeBotFile(entry.name, await bots.file(bot.id, place)))
    } catch {
      // Not readable from here: it stays in its folder on the computer.
    } finally {
      setOpening(undefined)
    }
  }
  return (
    <section className="bot-panels__section" aria-label="Files">
      <h3 className="bot-panels__heading">Files</h3>
      <ul className="bot-panels__rows">
        {path && (
          <li><button type="button" className="bot-panels__row" onClick={() => onPath(path.split('/').slice(0, -1).join('/'))}>
            <span className="bot-panels__row-icon" aria-hidden="true"><ChevronLeft size={18} /></span>
            <span className="bot-panels__row-name">{path.split('/').slice(0, -1).join('/') || 'Files'}</span>
          </button></li>
        )}
        {listing.entries.map((entry) => (
          <li key={entry.name}>
            <button type="button" className="bot-panels__row" aria-busy={opening === (path ? `${path}/${entry.name}` : entry.name) || undefined} onClick={() => void open(entry)}>
              <span className="bot-panels__row-icon" aria-hidden="true">{entry.kind === 'directory' ? <Folder size={18} /> : <FileText size={18} />}</span>
              <span className="bot-panels__row-name">{entry.name}</span>
              {entry.kind === 'directory' && <ChevronRight size={16} aria-hidden="true" className="bot-panels__row-chev" />}
            </button>
          </li>
        ))}
      </ul>
      {listing.more && <p className="bot-about__empty">Some files aren’t listed here.</p>}
    </section>
  )
}

export function BotPanelsTab({ bot, bots, onOpenBrowser }: { bot: ListBot; bots: ComputerBots; onOpenBrowser(): void }) {
  const shown = usePageShown()
  const live = usePreview(bots, bot.id, shown)
  const [path, setPath] = useState('')
  const [listing, setListing] = useState<BotFolderListing>()
  useEffect(() => {
    let current = true
    if (!bots.folder) return undefined
    bots.folder(bot.id, path).then((next) => { if (current) setListing(next) }, () => { if (current) setListing(undefined) })
    return () => { current = false }
  }, [bots, bot.id, path])
  const browserOpen = Boolean(live?.state?.open && !live.state.windowed)
  const filesShown = Boolean(listing && (listing.entries.length > 0 || path))
  return (
    <div className="bot-panels">
      {browserOpen && live && <BrowserCard bot={bot} live={live} onOpen={onOpenBrowser} />}
      {filesShown && listing && <FilesSection bot={bot} bots={bots} listing={listing} path={path} onPath={setPath} />}
      {!browserOpen && !filesShown && <p className="bot-about__empty">{PANELS_EMPTY_TEXT}</p>}
    </div>
  )
}
