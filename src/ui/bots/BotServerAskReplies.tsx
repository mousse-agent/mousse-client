// A server ask as quick replies under the bot's bubble, after mousse/src/renderer/components/bots/BotServerAskReplies.tsx:
// the bot's reason, then Open in browser (a free port on the bot's computer), Open on port N (the port it asked for,
// else the same as inside) or Don't allow. Both opens answer the card on the bot's computer (`bots.sandbox.forward`
// with the ask's id); Don't allow is the ask's Not now. The bot runs on another computer than this phone, so an
// address opened for the browser is one to open there.
import { useState } from 'react'
import { openedServerUrl, type BotAskCard, type BotOpenedServer } from '../../connection/bots'
import { BOT_SERVER_OPEN_BROWSER, botServerOpenOnPort, serverAskHostPort } from './botAsks'

export function BotServerAskReplies({ ask, onOpen, onDecline }: {
  ask: BotAskCard & { server: NonNullable<BotAskCard['server']> }
  /** Opens its server to the browser or a port on its computer: what opened, or why it was refused. */
  onOpen?(to: 'browser' | number): Promise<{ opened?: BotOpenedServer; refused?: string }>
  /** Don't allow: the ask's Not now (`bots.asks.answer`). */
  onDecline(): Promise<unknown> | void
}) {
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<{ text: string; bad: boolean } | undefined>()
  const { reason } = ask.server
  const hostPort = serverAskHostPort(ask.server)
  const open = async (to: 'browser' | number) => {
    if (!onOpen) return
    setBusy(true)
    setSaid(undefined)
    try {
      const result = await onOpen(to)
      if (result.refused) setSaid({ text: result.refused, bad: true })
      // Its address is on the bot's computer: a browser there reaches it, not this phone's.
      else if (result.opened && to === 'browser') setSaid({ text: `Open ${openedServerUrl(result.opened)} on its computer.`, bad: false })
    } finally {
      setBusy(false)
    }
  }
  const decline = async () => {
    setBusy(true)
    try { await onDecline() } finally { setBusy(false) }
  }
  const off = onOpen ? undefined : 'Update Mousse on the computer to open servers from your phone.'
  return (
    <div className="bot-ask-replies bot-server-ask">
      {reason && <p className="bot-file-ask__note">{reason}</p>}
      <div className="bot-ask-buttons" role="group" aria-label={`Answer: ${ask.title}`}>
        <button type="button" className="is-primary" disabled={busy || !onOpen} title={off} onClick={() => void open('browser')}>{BOT_SERVER_OPEN_BROWSER}</button>
        <button type="button" disabled={busy || !onOpen} title={off ?? `Opens it at 127.0.0.1:${hostPort} on its computer`} onClick={() => void open(hostPort)}>{botServerOpenOnPort(hostPort)}</button>
        <button type="button" disabled={busy} onClick={() => void decline()}>Don't allow</button>
      </div>
      {off && <p className="bot-ask-refusal" role="note">{off}</p>}
      {said && <p className={said.bad ? 'bot-file-ask__refused' : 'bot-file-ask__note'} role={said.bad ? 'alert' : 'status'}>{said.text}</p>}
    </div>
  )
}
