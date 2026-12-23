import { useRef } from 'react'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { usePillQuestion, type PillQuestion } from './backgroundVoice'

/**
 * Asked once, before the first voice chat on Android: show the floating pill over other apps, or the notification
 * alone. Also what to do when the person comes back from Android's page and the pill is still not allowed, from there
 * and from Settings.
 */
export function VoicePillSheet() {
  const question = usePillQuestion()
  // The sheet keeps its words while it slides away.
  const last = useRef<PillQuestion | null>(null)
  if (question) last.current = question
  const blocked = last.current?.step === 'blocked'
  return (
    <Sheet
      open={!!question}
      title={blocked ? 'Android has not allowed the pill' : 'Voice chat in other apps'}
      onClose={() => question?.answer(false)}
      footer={(
        <div className="m-voice-pill-ask__actions">
          <Button variant="secondary" onClick={() => question?.answer(false)}>{blocked ? 'Not now' : 'Notification only'}</Button>
          <Button variant="primary" onClick={() => question?.answer(true)}>{blocked ? 'Open App info' : 'Show the pill'}</Button>
        </div>
      )}
    >
      <div className="m-voice-pill-ask">
        {blocked ? <Blocked restricted={!!last.current?.restricted} /> : (
          <>
            <p>Voice chat goes on when you leave Mousse or lock your phone, and a notification shows it.</p>
            <p>It can also show a small pill over other apps, with Mute and End. Android asks you to allow that: turn on Mousse in the list.</p>
            <p>You can change this in Settings under Voice.</p>
          </>
        )}
      </div>
    </Sheet>
  )
}

/**
 * The way to the switch from App info. Android adds "Allow restricted settings" to that page's menu only after the
 * locked switch was tapped once.
 */
function Blocked({ restricted }: { restricted: boolean }) {
  return (
    <>
      {restricted ? (
        <>
          <p>Mousse was not installed from an app store, so Android can keep this switch grey. To turn it on, open App info, then:</p>
          <ol>
            <li>Tap the three dots at the top, then “Allow restricted settings”.</li>
            <li>Scroll down to “Display over other apps” and turn it on.</li>
          </ol>
          <p>No three dots? Tap the grey switch under “Display over other apps” once, tap OK and go back. They show then.</p>
        </>
      ) : (
        <p>To turn it on, open App info, scroll down to “Display over other apps” and turn it on.</p>
      )}
      <p>Until then, voice chat shows only its notification.</p>
    </>
  )
}
