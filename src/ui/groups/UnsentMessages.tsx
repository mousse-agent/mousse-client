import { useState, useSyncExternalStore } from 'react'
import { ChevronRight } from '../components/icons'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { isLost, onSend, outbox } from './ChannelChat'

/** What this person wrote in channels that are not theirs any more, or gone. */
const stranded = () => outbox.slots().flatMap(slot => {
  const [groupId, channelId] = slot.split('/') as [string, string]
  return isLost(groupId, channelId) ? outbox.list(slot).filter(one => one.state === 'failed' && one.input.text).map(one => ({ slot, one })) : []
})

/** Under the Groups: messages that have no channel left to stand in. They go nowhere else, so they are there to copy or remove. */
export function UnsentMessages() {
  const [open, setOpen] = useState(false)
  useSyncExternalStore(onSend, () => stranded().map(({ one }) => one.input.clientMessageId).join())
  const all = stranded()
  if (!all.length) return null
  return (
    <>
      <button className="mg-link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span>Unsent messages</span><small className="mg-plain">{all.length}</small><ChevronRight size={16} aria-hidden />
      </button>
      {open && (
        <Sheet open title="Unsent messages" onClose={() => setOpen(false)}>
          <div className="mg-sheet mg-stack">
            {all.map(({ slot, one: { input, from, maybe } }) => <Stranded key={input.clientMessageId} where={`${from.group} · #${from.channel}`} text={input.text} maybe={maybe} onRemove={() => {
              if (all.length === 1) setOpen(false)
              outbox.remove(slot, input.clientMessageId)
            }} />)}
          </div>
        </Sheet>
      )}
    </>
  )
}

function Stranded({ where, text, maybe, onRemove }: { where: string; text: string; maybe?: boolean; onRemove(): void }) {
  const [copied, setCopied] = useState(false)
  return (
    <section className="mg-card mg-stack mg-unsent">
      <small>{where}</small>
      <blockquote dir="auto">{text}</blockquote>
      {maybe && <small>This message may have been sent.</small>}
      <div className="mg-actions">
        <Button onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false)) }}>{copied ? 'Copied' : 'Copy'}</Button>
        <Button variant="ghost" onClick={onRemove}>Remove</Button>
      </div>
    </section>
  )
}
