// A bot's own browser on the phone: the same Browser screen as a thread's (`BrowserPanel`), fed by the bot's browser
// (`SessionBotBrowsers`). A computer that doesn't offer it says so calmly.
import { useEffect, useState } from 'react'
import type { ComputerBots, ListBot } from '../../connection/bots'
import { ChevronLeft, Globe } from '../components/icons'
import { IconButton, Spinner, TopBar } from '../components/primitives'
import { BrowserPanel } from '../screens/ThreadPanelViews'

export function botBrowserUnavailableText(computerName: string, botName: string): string {
  return `Update Mousse on ${computerName} to see ${botName}’s browser from the phone.`
}

export function BotBrowserPage({ bot, bots, computerName, onClose }: { bot: ListBot; bots: ComputerBots; computerName: string; onClose(): void }) {
  const browsers = bots.browsers
  const [offered, setOffered] = useState<boolean>()
  useEffect(() => {
    let current = true
    if (!browsers) return setOffered(false)
    browsers.offered().then((yes) => current && setOffered(yes), () => current && setOffered(false))
    return () => { current = false }
  }, [browsers])
  const back = <IconButton label="Back to chat" onClick={onClose}><ChevronLeft size={22} /></IconButton>
  if (browsers && offered === undefined) {
    return (
      <div className="m-thread-page" role="region" aria-label={`${bot.name}: Browser`}>
        <div className="m-screen m-panel">
          <TopBar leading={back} title="Browser" subtitle={bot.name} />
          <div className="m-loading m-loading--late"><Spinner label="Loading the browser" /></div>
        </div>
      </div>
    )
  }
  if (browsers && offered) {
    return (
      <div className="m-thread-page" role="region" aria-label={`${bot.name}: Browser`}>
        <BrowserPanel panels={browsers} threadId={bot.id} threadTitle={bot.name} computerName={computerName} bar={{ leading: back, trailing: null }} />
      </div>
    )
  }
  return (
    <div className="m-thread-page" role="region" aria-label={`${bot.name}: Browser`}>
      <div className="m-screen m-panel">
        <TopBar leading={back} title="Browser" subtitle={bot.name} />
        <div className="m-files__state"><Globe size={28} aria-hidden="true" /><p>{botBrowserUnavailableText(computerName, bot.name)}</p></div>
      </div>
    </div>
  )
}
