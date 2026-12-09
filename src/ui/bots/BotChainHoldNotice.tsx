// What a bot holds past the limit between bots, as the notice over its chat's composer, after
// mousse/src/renderer/components/bots/BotChainHoldNotice.tsx: nothing waiting is sent or set until the owner answers
// here. Continue sends what waits and lets the bots go on; Stop drops it and the bot is told.
import { useEffect, useState } from 'react'
import type { BotChainHold } from '../../connection/bots'
import { MessagesSquare, X } from '../components/icons'
import { chainHoldWhat } from './botAsks'

type Answer = 'continue' | 'stop'

export function BotChainHoldNotice({ botName, hold, onAnswer }: {
  botName: string
  hold: BotChainHold
  /** Absent where the bot's computer takes no answer from this phone. */
  onAnswer?(answer: Answer): Promise<void>
}) {
  const [busy, setBusy] = useState<Answer | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Another batch starts clean.
  useEffect(() => { setBusy(null); setError(null) }, [hold.holdId])
  const answer = async (choice: Answer) => {
    if (!onAnswer || busy) return
    setBusy(choice)
    setError(null)
    try { await onAnswer(choice) }
    catch (failure) { setError(failure instanceof Error && failure.message ? failure.message : 'The held messages could not be changed.') }
    finally { setBusy(null) }
  }
  const line = `Bots paused · ${hold.held} waiting`
  const what = chainHoldWhat(hold)
  const tooltip = `${botName} kept going with other bots without you. Continue sends ${what} and lets them go on; Stop drops it and ${botName} is told.`
  const blocked = busy !== null || !onAnswer
  return (
    <div className="bot-chain-hold" data-tone={error ? 'error' : 'warning'} role={error ? 'alert' : 'status'} aria-label="Bot messages held" title={error ? `${line}. ${tooltip}` : tooltip}>
      {!error && <MessagesSquare size={15} aria-hidden />}
      <span className="bot-chain-hold__text">
        <strong>{error ?? line}</strong>
        {!error && what && <span>{what}</span>}
        {!onAnswer && <span>Update Mousse on the computer to answer this from your phone.</span>}
      </span>
      <span className="bot-chain-hold__actions">
        <button type="button" className="is-primary" title="Send what waits and let the bots go on" disabled={blocked} aria-busy={busy === 'continue' || undefined} onClick={() => void answer('continue')}>
          {busy === 'continue' ? 'Continuing…' : 'Continue'}
        </button>
        <button type="button" title={`Drop what waits; ${botName} is told`} disabled={blocked} aria-busy={busy === 'stop' || undefined} onClick={() => void answer('stop')}>
          {busy === 'stop' ? 'Stopping…' : 'Stop'}
        </button>
        {error && <button type="button" className="bot-chain-hold__dismiss" aria-label="Dismiss" onClick={() => setError(null)}><X size={14} aria-hidden /></button>}
      </span>
    </div>
  )
}
