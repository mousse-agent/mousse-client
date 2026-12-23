// The mark of a message on its way, in bot chats and threads: a small clock beside the message's time, in the time's
// muted colour, as in a messaging app. No words, no dimming, no motion; it goes once the computer has the message.
import { Clock } from './icons'
import './sendingClock.css'

/** `label`: what a screen reader says, "Sending", or "Waiting to send" while the link is down. */
export function SendingClock({ label = 'Sending' }: { label?: string }) {
  return <Clock size={10} strokeWidth={1.5} className="m-sending-clock" role="img" aria-label={label} />
}
