import { useSyncExternalStore, type ReactNode } from 'react'
import { sendModeWhileReplying, setSendModeWhileReplying, subscribeSendMode } from '../lib/composerPrefs'
import { SwitchRow, Tile } from '../settings/parts'
import { showToast } from '../toast/toastStore'
import { MessageSquare } from './icons'

/**
 * Where a message sent while the agent replies goes, for every thread on this phone: on, it joins the reply (steer);
 * off, it waits for the reply to end (queue). Settings and a thread's list of panels both show it; a change in one shows
 * in the other and in any open composer at once. A toast says what it does now, as the name alone can't.
 */
export function SteerRow({ lead = <Tile icon={MessageSquare} hue={5} /> }: { lead?: ReactNode }) {
  const mode = useSyncExternalStore(subscribeSendMode, sendModeWhileReplying, sendModeWhileReplying)
  return (
    <SwitchRow
      lead={lead}
      name="Steer replies"
      on={mode === 'steer'}
      onChange={(on) => {
        setSendModeWhileReplying(on ? 'steer' : 'queue')
        showToast({ key: 'steer', message: on ? 'New messages join the reply' : 'New messages wait for the reply' })
      }}
    />
  )
}
