import './bots.css'

/** The line above the first message of a day in a bot chat or a Group's channel: "Today", "Yesterday", "3 Nov". */
export function DayLine({ day }: { day: string }) {
  return <div className="bot-day" role="separator" aria-label={day}><span>{day}</span></div>
}
