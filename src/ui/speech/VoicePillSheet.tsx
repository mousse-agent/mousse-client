import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { usePillQuestion } from './backgroundVoice'

/** Asked once, before the first voice chat on Android: show the floating pill over other apps, or the notification alone. */
export function VoicePillSheet() {
  const answer = usePillQuestion()
  return (
    <Sheet
      open={!!answer}
      title="Voice chat in other apps"
      onClose={() => answer?.(false)}
      footer={(
        <div className="m-voice-pill-ask__actions">
          <Button variant="secondary" onClick={() => answer?.(false)}>Notification only</Button>
          <Button variant="primary" onClick={() => answer?.(true)}>Show the pill</Button>
        </div>
      )}
    >
      <div className="m-voice-pill-ask">
        <p>Voice chat goes on when you leave Mousse or lock your phone, and a notification shows it.</p>
        <p>It can also show a small pill over other apps, with Mute and End. Android asks you to allow that: turn on Mousse in the list.</p>
        <p>You can change this in Settings under Voice.</p>
      </div>
    </Sheet>
  )
}
