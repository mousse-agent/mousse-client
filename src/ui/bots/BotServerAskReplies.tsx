// A server ask as quick replies under the bot's bubble, after mousse/src/renderer/components/bots/BotServerAskReplies.tsx:
// the bot's reason, then Open in browser (a free port on the bot's computer), Open on port N (the port it asked for,
// else the same as inside) or Don't allow. Both opens answer the card on the bot's computer (`bots.sandbox.forward`
// with the ask's id); Don't allow is the ask's Not now. The bot runs on another computer than this phone, so an
// address opened for the browser is one to open there: the chat keeps it in its transcript (BotChat), as the bot's
// computer may settle this card, and so take these replies away, before it answers with the address.
import { useState } from 'react'
import type { BotAskCard, BotOpenedServer } from '../../connection/bots'
import { BOT_SERVER_OPEN_BROWSER, botServerOpenOnPort, serverAskHostPort } from './botAsks'

export function BotServerAskReplies({ ask, onOpen, onDecline }: {
  ask: BotAskCard & { server: NonNullable<BotAskCard['server']> }
  /** Opens its server to the browser or a port on its computer: what opened, or why it was refused. */
  onOpen?(to: 'browser' | number): Promise<{ opened?: BotOpenedServer; refused?: string }>
  /** Don't allow: the ask's Not now (`bots.asks.answer`). */
  onDecline(): Promise<unknown> | void
}) {
  const [busy, setBusy] = useState(false)
  const [refused, setRefused] = useState<string | undefined>()
  const { reason } = ask.server
  const hostPort = serverAskHostPort(ask.server)
  const open = async (to: 'browser' | number) => {
    if (!onOpen) return
    setBusy(true)
    setRefused(undefined)
    try {
      setRefused((await onOpen(to)).refused)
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
      {refused && <p className="bot-file-ask__refused" role="alert">{refused}</p>}
    </div>
  )
}
