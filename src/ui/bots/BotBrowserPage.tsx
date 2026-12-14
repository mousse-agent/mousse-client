// A bot's own browser on the phone: the same Browser screen as a thread's (`BrowserPanel`), fed by the bot's browser
// through the store's shared connection layer: its reads wait for the link while it reconnects quietly, as every bot
// read does (`docs/connection.md`), and a real outage shows as the store says it, with `ConnectionNotice`. A computer
// that answers and doesn't offer the browser says so calmly.
import { useEffect, useState } from 'react'
import type { ComputerBots, ListBot } from '../../connection/bots'
import type { ComputerView } from '../../connection/computerStore'
import { ConnectionNotice } from '../components/ConnectionNotice'
import { ChevronLeft, Globe } from '../components/icons'
import { IconButton, Spinner, TopBar } from '../components/primitives'
import { BrowserPanel } from '../screens/ThreadPanelViews'

export function botBrowserUnavailableText(computerName: string, botName: string): string {
  return `Update Mousse on ${computerName} to see ${botName}’s browser from the phone.`
}

type Offer = 'asking' | 'offered' | 'not-offered' | 'failed'

/**
 * Whether the computer offers this browser. The read waits for the link while it reconnects; one that failed is asked
 * again once the link is open again (the store's own retry, or the notice's).
 */
function useOffer(bots: ComputerBots, link: ComputerView['link']): Offer {
  const browsers = bots.browsers
  const [offer, setOffer] = useState<Offer>('asking')
  const open = link === 'open'
  useEffect(() => {
    if (!browsers) {
      setOffer('not-offered')
      return undefined
    }
    let current = true
    setOffer((now) => (now === 'offered' || now === 'not-offered' ? now : 'asking'))
    browsers.offered().then(
      (yes) => { if (current) setOffer(yes ? 'offered' : 'not-offered') },
      // Once offered, the browser stays on screen through a dropped link (its own watch reconnects quietly); only a
      // first read that never answered is a failure.
      () => { if (current) setOffer((now) => (now === 'offered' ? now : 'failed')) },
    )
    return () => { current = false }
  }, [browsers, open])
  return offer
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
  const offer = useOffer(bots, view.link)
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
          : <div className="m-loading m-loading--late"><Spinner label="Loading the browser" /></div>}
      </div>
    </div>
  )
}
