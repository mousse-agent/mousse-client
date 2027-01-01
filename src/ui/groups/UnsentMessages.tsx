import { useState, useSyncExternalStore } from 'react'
import { ChevronRight } from '../components/icons'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { isLost, onSend, outbox } from './ChannelChat'
import { changes, lostEdits, subscribeChanges } from './messageChanges'

/** What this person wrote in channels that are not theirs any more, or gone. */
const stranded = () => [...new Set([...outbox.slots(), ...changes.slots()])].flatMap(slot => {
  const [groupId, channelId] = slot.split('/') as [string, string]
  if (!isLost(groupId, channelId)) return []
  return [
    ...outbox.list(slot).filter(one => one.state === 'failed').map(({ input: { clientMessageId: id, text }, from, maybe }) => ({ id, from, text, maybe, remove: () => outbox.remove(slot, id) })),
    // The words of an edit that was not saved.
    ...lostEdits(slot).map(({ input: { opId: id, text }, from }) => ({ id, from, text, maybe: undefined, remove: () => changes.discard(slot, id) })),
  ].filter(one => one.text)
})
const subscribe = (listener: () => void) => {
  const stops = [onSend(listener), subscribeChanges(listener)]
  return () => { for (const stop of stops) stop() }
}

/** Under the Groups: messages that have no channel left to stand in. They go nowhere else, so they are there to copy or remove. */
export function UnsentMessages() {
  const [open, setOpen] = useState(false)
  useSyncExternalStore(subscribe, () => stranded().map(one => one.id).join())
  const all = stranded()
  if (!all.length) return null
  return (
    <>
      <button className="mg-link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span>Unsent messages</span><small className="mg-off">{all.length}</small><ChevronRight size={18} aria-hidden />
      </button>
      {open && (
        <Sheet open title="Unsent messages" onClose={() => setOpen(false)}>
          <div className="mg-sheet mg-stack">
            {all.map(({ id, from, text, maybe, remove }) => <Stranded key={id} where={`${from.group} · #${from.channel}`} text={text} maybe={maybe} onRemove={() => {
              if (all.length === 1) setOpen(false)
              remove()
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
      <p dir="auto">{text}</p>
      {maybe && <small>This message may have been sent.</small>}
      <div className="mg-actions">
        <Button onClick={() => { void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false)) }}>{copied ? 'Copied' : 'Copy'}</Button>
        <Button variant="ghost" onClick={onRemove}>Remove</Button>
      </div>
    </section>
  )
}
