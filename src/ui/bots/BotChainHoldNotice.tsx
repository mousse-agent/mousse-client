// What a bot holds past the limit between bots, as a row of the bar above its message box (components/BoxBar.tsx), after
// mousse/src/renderer/components/bots/BotChainHoldNotice.tsx: nothing waiting is sent or set until the owner answers
// here. Continue sends what waits and lets the bots go on; Stop drops it and the bot is told.
import { useEffect, useState } from 'react'
import type { BotChainHold } from '../../connection/bots'
import { BoxAction, BoxRow, useWholeRow } from '../components/BoxBar'
import { CircleAlert, MessagesSquare, X } from '../components/icons'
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
  const whole = useWholeRow()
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
  const what = chainHoldWhat(hold) || `${hold.held} waiting`
  const blocked = busy !== null || !onAnswer
  return (
    <BoxRow
      label="Bot messages held"
      tone={error ? 'danger' : 'warning'}
      icon={error ? <CircleAlert size={16} /> : <MessagesSquare size={16} />}
      title={error ?? 'Bots paused'}
      detail={error ? undefined : onAnswer ? what : 'Update Mousse on the computer to answer this from your phone.'}
      news={error ? 'alert' : 'status'}
      full
    >
      <BoxAction primary title={`${botName} kept going with other bots without you. This sends what waits and lets them go on`} disabled={blocked} busy={busy === 'continue'} onClick={() => void answer('continue')}>
        {busy === 'continue' ? 'Continuing…' : 'Continue'}
      </BoxAction>
      {/* With more in the closed bar, its words need the room: Stop is a tap further, in the open one. */}
      {(whole || busy === 'stop') && (
        <BoxAction title={`Drop what waits; ${botName} is told`} disabled={blocked} busy={busy === 'stop'} onClick={() => void answer('stop')}>
          {busy === 'stop' ? 'Stopping…' : 'Stop'}
        </BoxAction>
      )}
      {error && <BoxAction label="Dismiss" onClick={() => setError(null)}><X size={16} aria-hidden /></BoxAction>}
    </BoxRow>
  )
}
