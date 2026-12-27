import { useState, useSyncExternalStore } from 'react'
import { Sheet } from '../components/Sheet'
import { Button, Notice } from '../components/primitives'
import { NOT_REMOVED, removeUnsent } from './ChannelChat'
import { isRefusal } from './problems'
import { placeOf, unsentOf, type Unsent, type UnsentMessages as Kept } from './unsent'
import type { Directory } from './useGroups'

/**
 * The person's own messages whose channel is not theirs any more, after they left or lost the Group or signed in again.
 * They are never sent anywhere else, so all there is to do is copy or remove them. One of a Group that only can't be
 * reached now waits in its channel.
 */
export function UnsentMessages({ directory }: { directory: Directory }) {
  const kept = unsentOf(directory.session.request)
  return kept && directory.status === 'ready' ? <Unreachable kept={kept} directory={directory} /> : null
}

function Unreachable({ kept, directory }: { kept: Kept; directory: Directory }) {
  const [open, setOpen] = useState(false)
  const [stuck, setStuck] = useState(false)
  const all = useSyncExternalStore(kept.subscribe, () => kept.messages)
  const unreadable = useSyncExternalStore(kept.subscribe, () => kept.unreadable)
  const away = (message: Unsent) => directory.groups.some(({ groupId, unreachable }) =>
    groupId === message.input.groupId && !!unreachable && !isRefusal(unreachable))
  const messages = all.filter(message => !placeOf(message, directory.groups) && !away(message))
  const count = messages.length + unreadable.length
  if (!count) return null
  const remove = (gone: Promise<boolean>) => void gone.then(ok => setStuck(!ok))
  return (
    <>
      <button className="mg-link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span>Unsent messages</span><small>{count}</small>
      </button>
      {open && (
        <Sheet open title="Unsent messages" onClose={() => setOpen(false)}>
          <div className="mg-sheet mg-unsent">
            {stuck && <Notice tone="error">{NOT_REMOVED}</Notice>}
            <ul>
              {messages.map(message => (
                <li key={message.input.clientMessageId}>
                  <small>{message.groupName} · #{message.channelName}</small>
                  <p dir="auto">{message.input.text}</p>
                  <Button onClick={() => void navigator.clipboard?.writeText(message.input.text).catch(() => undefined)}>Copy</Button>
                  <Button variant="ghost" onClick={() => remove(removeUnsent(kept, message))}>Remove</Button>
                </li>
              ))}
              {unreadable.map(id => (
                <li key={id}>
                  <p>A message can’t be read right now. Restart the phone, then look again.</p>
                  <Button variant="ghost" onClick={() => remove(kept.remove(id).then(() => true, () => false))}>Remove</Button>
                </li>
              ))}
            </ul>
          </div>
        </Sheet>
      )}
    </>
  )
}
