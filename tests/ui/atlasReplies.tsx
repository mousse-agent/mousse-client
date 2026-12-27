import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Reply } from '../../src/ui/components/icons'
import { ChannelChat } from '../../src/ui/groups/ChannelChat'
import { ChannelPage } from '../../src/ui/groups/ChannelPage'
import type { Message } from '../../src/ui/groups/contract'
import { UnderMessage } from '../../src/ui/groups/GroupMessages'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { Portrait, Switch } from '../../src/ui/groups/Roster'
import type { Directory } from '../../src/ui/groups/useGroups'
import type { atlasChat, SampleMessage } from './atlasChat'
import { design } from './atlas'
import './atlasReplies.css'

/**
 * Replies under a message, in the sample only: the app has none, and Spaces carries none. The pages, the messages, the
 * box and the sending are the app's own. Which message has replies, their count and "Also send to #design" are here.
 */

type Sample = ReturnType<typeof atlasChat>
const counted = (count: number) => (count === 1 ? '1 reply' : `${count} replies`)
const channelTimeline = () => document.querySelector<HTMLElement>('.mg-chat__timeline')
/** Where the channel is being read; at its end it follows new messages. */
function readingPlace() {
  const box = channelTimeline()
  return box ? { top: box.scrollTop, atEnd: box.scrollHeight - box.scrollTop - box.clientHeight < 24 } : undefined
}

/**
 * Comes with a reply's copy in the channel. The app's chat goes to any new message, so one that lands late would take the
 * reader away from where they are: this puts them back.
 */
function KeepPlace() {
  // Read while rendering: the copy is not on the page yet.
  const [place] = useState(readingPlace)
  const [landed, setLanded] = useState(false)
  // The second time comes after the chat went to its end, and before the screen is drawn.
  useLayoutEffect(() => {
    const box = channelTimeline()
    if (!landed) setLanded(true)
    else if (box && place && !place.atEnd) box.scrollTop = place.top
  }, [landed])
  return null
}

/** The app's own list and channels, with the replies opening over the channel. */
export function GroupsWithReplies({ directory, sample: { group, replies } }: { directory: Directory; sample: Sample }) {
  const { count, people, also } = useSyncExternalStore(replies.watch, replies.state)
  const [open, setOpen] = useState(false)
  const nameOf = (memberId: string) => group.members.find(member => member.memberId === memberId)?.name ?? 'Former member'
  // Where the channel was being read when the replies opened over it.
  const reading = useRef<ReturnType<typeof readingPlace>>()
  function show(from: HTMLElement) {
    reading.current = readingPlace()
    // Some phones do not focus a tapped button. The page gives the focus back to what had it.
    from.focus({ preventScroll: true })
    setOpen(true)
  }
  useLayoutEffect(() => {
    const box = channelTimeline()
    if (open || !box || !reading.current) return
    box.scrollTop = reading.current.atEnd ? box.scrollHeight : reading.current.top
    reading.current = undefined
  }, [open])

  function under(message: Message) {
    const reply = (message as SampleMessage).replyTo === replies.parent.messageId
    if (!reply && message.messageId !== replies.parent.messageId) return undefined
    return (
      <button type="button" className="sample-replies-link" aria-haspopup="dialog" onClick={event => show(event.currentTarget)}>
        {reply
          ? <><KeepPlace /><Reply size={14} aria-hidden /><span>Reply to {nameOf(replies.parent.memberId)}: {replies.parent.text}</span></>
          : <><span className="sample-replies-people">{people.slice(-3).map(id => <Portrait key={id} name={nameOf(id)} />)}</span><span>{counted(count)}</span></>}
      </button>
    )
  }
  const countLine = (message: Message): ReactNode =>
    message.messageId === replies.parent.messageId && <p className="sample-replies-count">{counted(count)}</p>
  const channel = { ...design(group), name: 'design' }
  return (
    <>
      <UnderMessage.Provider value={under}><GroupsTree directory={directory} /></UnderMessage.Provider>
      {open && (
        <ChannelPage title="Replies" subtitle={`#${channel.name}`} onBack={() => setOpen(false)}>
          <div className="mg-sheet mg-chat sample-replies">
            <UnderMessage.Provider value={countLine}>
              <ChannelChat group={group} channel={{ ...channel, channelId: replies.channelId }} request={directory.session.request} writable placeholder="Reply" />
            </UnderMessage.Provider>
            <div className="sample-replies-also">
              <Switch label={`Also send to #${channel.name}`} checked={also} toggle={() => replies.setAlso(!also)} />
            </div>
          </div>
        </ChannelPage>
      )}
    </>
  )
}
