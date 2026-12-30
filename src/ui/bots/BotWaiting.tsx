// What a bot asked and its owner has not answered, above the message box (docs/plans/bot-asks-one-thing.md in the
// desktop repo): one question in its own words with its likeliest answer, and the others in a list that opens over it.
// While one of them is on screen in the chat, only the line that opens the list shows. A tap on a question closes the
// list and shows it in the chat, with what it is about and all its answers.
import { useEffect, useState } from 'react'
import type { WaitingItem } from './botChatShape'
import { ChevronDown, ChevronUp } from '../components/icons'

export function BotWaiting({ items, asking, onAnswer, onShow }: {
  /** Those not on screen in the chat, the first one first. */
  items: readonly WaitingItem[]
  /** One of them is on screen in the chat, with its answers. */
  asking: boolean
  /** Sends an item's likeliest answer; true once it went through. */
  onAnswer(item: WaitingItem): Promise<boolean>
  onShow(item: WaitingItem): void
}) {
  const [open, setOpen] = useState(false)
  // Nothing left to list: the next question doesn't find the list open.
  useEffect(() => { if (!items.length) setOpen(false) }, [items.length])
  const first = items[0]
  if (!first) return null
  const show = (item: WaitingItem) => {
    setOpen(false)
    onShow(item)
  }
  const more = items.length - 1
  return (
    <section className="bot-waiting" aria-label="Waiting for you">
      {open || asking ? (
        <button type="button" className="bot-waiting__line" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>{items.length} {asking ? 'more waiting for you' : 'waiting for you'}</span>
          {open ? <ChevronDown size={16} aria-hidden /> : <ChevronUp size={16} aria-hidden />}
        </button>
      ) : (
        <Row key={first.id} item={first} onAnswer={onAnswer} onShow={show}>
          {more > 0 && (
            <button type="button" className="bot-waiting__more" aria-expanded={false} aria-label={`${more} more waiting for you`} onClick={() => setOpen(true)}>
              +{more}<ChevronUp size={14} aria-hidden />
            </button>
          )}
        </Row>
      )}
      {open && <div className="bot-waiting__rows">{items.map((item) => <Row key={item.id} item={item} onAnswer={onAnswer} onShow={show} />)}</div>}
    </section>
  )
}

function Row({ item, onAnswer, onShow, children }: { item: WaitingItem; onAnswer(item: WaitingItem): Promise<boolean>; onShow(item: WaitingItem): void; children?: React.ReactNode }) {
  const [sending, setSending] = useState(false)
  return (
    <div className="bot-waiting__row">
      <button type="button" className="bot-waiting__ask" onClick={() => onShow(item)}>{item.words}</button>
      {item.answer && (
        <button type="button" className="bot-waiting__answer" disabled={sending} onClick={() => {
          setSending(true)
          // One that went through goes once the question comes back answered.
          void onAnswer(item).then((sent) => { if (!sent) setSending(false) }, () => setSending(false))
        }}>{item.answer}</button>
      )}
      {children}
    </div>
  )
}
