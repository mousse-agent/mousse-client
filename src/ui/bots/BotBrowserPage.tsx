// A bot's own browser on the phone: the same Browser screen as a thread's (`BrowserPanel`), fed by the bot's browser
// (`SessionBotBrowsers`). A computer that doesn't offer it says so calmly. One that couldn't be asked (the link dropped,
// the read timed out) is asked again quietly, as `docs/connection.md` says, and offers Retry only once that fails.
import { useCallback, useEffect, useState } from 'react'
import type { ComputerBots, ListBot } from '../../connection/bots'
import { QUIET_RECONNECT_MS } from '../../connection/computerStore'
import { ChevronLeft, Globe } from '../components/icons'
import { Button, IconButton, Spinner, TopBar } from '../components/primitives'
import { BrowserPanel } from '../screens/ThreadPanelViews'

/** How long between quiet tries of a capability read that failed. */
export const OFFER_RETRY_MS = 5_000

export function botBrowserUnavailableText(computerName: string, botName: string): string {
  return `Update Mousse on ${computerName} to see ${botName}’s browser from the phone.`
}

export function botBrowserUnreachableText(computerName: string): string {
  return `Couldn’t reach ${computerName} to open the browser.`
}

type Offer = { kind: 'asking' } | { kind: 'offered' } | { kind: 'not-offered' } | { kind: 'failed' }

/** Whether the computer offers this browser; a failed read is tried again quietly for a while, then waits for Retry. */
function useOffer(bots: ComputerBots): { offer: Offer; retry(): void } {
  const browsers = bots.browsers
  const [offer, setOffer] = useState<Offer>({ kind: 'asking' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!browsers) {
      setOffer({ kind: 'not-offered' })
      return undefined
    }
    let current = true
    let timer: number | undefined
    const started = Date.now()
    setOffer({ kind: 'asking' })
    const ask = () => {
      browsers.offered().then(
        (yes) => { if (current) setOffer({ kind: yes ? 'offered' : 'not-offered' }) },
        () => {
          if (!current) return
          if (Date.now() - started + OFFER_RETRY_MS > QUIET_RECONNECT_MS) setOffer({ kind: 'failed' })
          else timer = window.setTimeout(ask, OFFER_RETRY_MS)
        },
      )
    }
    ask()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [browsers, attempt])
  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  return { offer, retry }
}

export function BotBrowserPage({ bot, bots, computerName, onClose }: { bot: ListBot; bots: ComputerBots; computerName: string; onClose(): void }) {
  const { offer, retry } = useOffer(bots)
  const back = <IconButton label="Back to chat" onClick={onClose}><ChevronLeft size={22} /></IconButton>
  const page = (body: JSX.Element) => (
    <div className="m-thread-page" role="region" aria-label={`${bot.name}: Browser`}>
      <div className="m-screen m-panel">
        <TopBar leading={back} title="Browser" subtitle={bot.name} />
        {body}
      </div>
    </div>
  )
  if (offer.kind === 'offered' && bots.browsers) {
    return (
      <div className="m-thread-page" role="region" aria-label={`${bot.name}: Browser`}>
        {/* One bot's browser per screen: another bot's starts afresh, never with this one's control. */}
        <BrowserPanel key={bot.id} panels={bots.browsers} threadId={bot.id} threadTitle={bot.name} computerName={computerName} bar={{ leading: back, trailing: null }} />
      </div>
    )
  }
  if (offer.kind === 'asking') return page(<div className="m-loading m-loading--late"><Spinner label="Loading the browser" /></div>)
  if (offer.kind === 'failed') {
    return page(
      <div className="m-files__state" role="status">
        <Globe size={28} aria-hidden="true" />
        <p>{botBrowserUnreachableText(computerName)}</p>
        <Button onClick={retry}>Retry</Button>
      </div>,
    )
  }
  return page(<div className="m-files__state"><Globe size={28} aria-hidden="true" /><p>{botBrowserUnavailableText(computerName, bot.name)}</p></div>)
}
