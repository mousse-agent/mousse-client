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

/** The app's own list and channels, with the replies opening over the channel. */
export function GroupsWithReplies({ directory, sample: { group, replies } }: { directory: Directory; sample: Sample }) {
  const { count, people, also } = useSyncExternalStore(replies.watch, replies.state)
  const [open, setOpen] = useState(false)
  const nameOf = (memberId: string) => group.members.find(member => member.memberId === memberId)?.name ?? 'Former member'
  // Where the channel was being read: a reply also sent there moves it to its newest message while it is out of sight.
  const reading = useRef<{ top: number; atEnd: boolean }>()
  function show(from: HTMLElement) {
    const box = channelTimeline()
    if (box) reading.current = { top: box.scrollTop, atEnd: box.scrollHeight - box.scrollTop - box.clientHeight < 24 }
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
          ? <><Reply size={14} aria-hidden /><span>Reply to {nameOf(replies.parent.memberId)}: {replies.parent.text}</span></>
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
