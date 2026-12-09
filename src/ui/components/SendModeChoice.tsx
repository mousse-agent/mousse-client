import { useSyncExternalStore } from 'react'
import { sendModeWhileReplying, setSendModeWhileReplying, subscribeSendMode, type SendMode } from '../lib/composerPrefs'
import { Segmented } from './primitives'

/**
 * Queue or Steer: where a message sent while the agent replies goes, for every thread on this phone. Settings › Messages
 * and a thread's list of panels both show it; a change in one shows in the other and in any open composer at once.
 */
export function SendModeChoice({ label }: { label: string }) {
  const mode = useSyncExternalStore(subscribeSendMode, sendModeWhileReplying, sendModeWhileReplying)
  return (
    <Segmented<SendMode>
      label={label}
      value={mode}
      onChange={setSendModeWhileReplying}
      options={[{ value: 'queue', label: 'Queue' }, { value: 'steer', label: 'Steer' }]}
    />
  )
}
