// A bot's own browser on the phone: the same Browser screen as a thread's (`BrowserPanel`), fed by the bot's browser
// through the store's shared connection layer: its reads wait for the link while it reconnects quietly, as every bot
// read does (`docs/connection.md`), and a real outage shows as the store says it, with `ConnectionNotice`. A computer
// that answers and doesn't offer the browser says so calmly.
import { useCallback, useEffect, useRef, useState } from 'react'
import { QUIET_RECONNECT_MS } from '../../connection/computerStore'
import type { ComputerBots, ListBot } from '../../connection/bots'
import type { ComputerView } from '../../connection/computerStore'
import { ConnectionNotice } from '../components/ConnectionNotice'
import { ChevronLeft, Globe } from '../components/icons'
import { Button, IconButton, Spinner, TopBar } from '../components/primitives'
import { BrowserPanel } from '../screens/ThreadPanelViews'

export function botBrowserUnavailableText(computerName: string, botName: string): string {
  return `Update Mousse on ${computerName} to see ${botName}’s browser from the phone.`
}

type Offer = 'asking' | 'offered' | 'not-offered' | 'failed'

/** How long between quiet tries of a first check that failed while the link stayed open (a read that timed out). */
export const OFFER_RETRY_MS = 5_000

export function botBrowserCheckFailedText(computerName: string): string {
  return `Couldn’t check the browser on ${computerName}.`
}

/**
 * Whether the computer offers this browser. The read waits for the link while it reconnects; one that failed is asked
 * again once the link is open again (the store's own retry, or the notice's). A first read that failed while the link
 * stayed open (it timed out) is tried again quietly through the quiet window, then waits for Retry.
 */
function useOffer(bots: ComputerBots, link: ComputerView['link']): { offer: Offer; retry(): void } {
  const browsers = bots.browsers
  const [offer, setOffer] = useState<Offer>('asking')
  const [attempt, setAttempt] = useState(0)
  const open = link === 'open'
  const openNow = useRef(open)
  openNow.current = open
  useEffect(() => {
    if (!browsers) {
      setOffer('not-offered')
      return undefined
    }
    let current = true
    let timer: number | undefined
    const started = Date.now()
    setOffer((now) => (now === 'offered' || now === 'not-offered' ? now : 'asking'))
    const ask = () => {
      browsers.offered().then(
        (yes) => { if (current) setOffer(yes ? 'offered' : 'not-offered') },
        // Once offered, the browser stays on screen through a dropped link (its own watch reconnects quietly); only a
        // first read that never answered is a failure.
        () => {
          if (!current) return
          // The link is still open, so nothing else will ask again: try quietly for a while, then wait for Retry.
          if (openNow.current && Date.now() - started + OFFER_RETRY_MS <= QUIET_RECONNECT_MS) {
            timer = window.setTimeout(ask, OFFER_RETRY_MS)
            return
          }
          setOffer((now) => (now === 'offered' ? now : 'failed'))
        },
      )
    }
    ask()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [browsers, open, attempt])
  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  return { offer, retry }
}

export function BotBrowserPage({ bot, bots, computerName, view, onRetry, onClose }: {
  bot: ListBot
  bots: ComputerBots
  computerName: string
  /** The computer's link as the store tells it. */
  view: Pick<ComputerView, 'link' | 'error' | 'reconnecting'>
  /** Tries the link again now (the store's). */
  onRetry(): void
  onClose(): void
}) {
  const { offer, retry } = useOffer(bots, view.link)
  const back = <IconButton label="Back to chat" onClick={onClose}><ChevronLeft size={22} /></IconButton>
  if (offer === 'offered' && bots.browsers) {
    return (
      <div className="m-thread-page" role="region" aria-label={`${bot.name}: Browser`}>
        {/* A real outage shows beside the page, which keeps its last picture. */}
        <ConnectionNotice name={computerName} view={view} onRetry={onRetry} />
        {/* One bot's browser per screen: another bot's starts afresh, never with this one's control. */}
        <BrowserPanel key={bot.id} panels={bots.browsers} threadId={bot.id} threadTitle={bot.name} computerName={computerName} bar={{ leading: back, trailing: null }} />
      </div>
    )
  }
  return (
    <div className="m-thread-page" role="region" aria-label={`${bot.name}: Browser`}>
      <div className="m-screen m-panel">
        <TopBar leading={back} title="Browser" subtitle={bot.name} />
        <ConnectionNotice name={computerName} view={view} onRetry={onRetry} />
        {offer === 'not-offered'
          ? <div className="m-files__state"><Globe size={28} aria-hidden="true" /><p>{botBrowserUnavailableText(computerName, bot.name)}</p></div>
          : offer === 'failed' && view.link === 'open'
            ? <div className="m-files__state" role="status"><Globe size={28} aria-hidden="true" /><p>{botBrowserCheckFailedText(computerName)}</p><Button onClick={retry}>Retry</Button></div>
            : <div className="m-loading m-loading--late"><Spinner label="Loading the browser" /></div>}
      </div>
    </div>
  )
}
