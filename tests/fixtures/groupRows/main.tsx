// Who reacted to a message, and one's own devices in a Group, for the layout test in tests/ui/groupRowsLayout.test.ts.
// `?people=30` reacted, the first of them with eight emoji (`&name=…` is what they are called); `?replies` shows messages
// with a line that opens replies under or over their words; without either the devices show.
import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/fonts.css'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'
import '../../../src/ui/sidebar/sidebar.css'
import '../../../src/ui/groups/groups.css'
import type { GroupInfo, Message, Request } from '../../../src/ui/groups/contract'
import { MessageSelectionContext, useMessageSelection } from '../../../src/ui/components/MessageSelection'
import { GroupMessages } from '../../../src/ui/groups/GroupMessages'
import { ReactedSheet } from '../../../src/ui/groups/MessageReactions'
import { RepliesLine, ReplyTo } from '../../../src/ui/groups/Replies'
import { YourDevices } from '../../../src/ui/groups/YourDevices'

const query = new URLSearchParams(location.search), count = Number(query.get('people'))
const NAMES = ['Priya', 'Sam', 'Scarlett Stone', 'Lee', 'Kim', 'Mina', 'Noor', 'Alexander Montgomery', 'Ada', 'Tom'], EMOJI = ['👍', '❤️', '😂', '🎉', '🙏', '👀', '🔥', '✅']
const members = Array.from({ length: count }, (_, i) => ({ memberId: `p${i}`, name: i ? NAMES[i % NAMES.length]! : query.get('name') ?? 'Jo', role: 'member' as const }))
const reactions = EMOJI.map((emoji, n) => ({ emoji, memberIds: members.flatMap(({ memberId }, i) => (!i || i % 8 === n || (n === 1 && i % 3 === 0) ? [memberId] : [])) }))
const devices = [{ deviceId: '891d6e7a00000000', current: false, revoked: false, addedAt: 1798000000 }, { deviceId: '37bf2b3900000000', current: true, revoked: false, addedAt: 1798600000 }]
const nothing = () => {}

/** "ask" has replies, "also" is a reply that stands in the channel. Each opening of the replies is one more in `data-opened`. */
const messages = [['ask', 'Which poster?'], ['also', 'The blue one'], ['last', 'Fine']].map(([messageId, text], i) => ({ messageId, text, memberId: `p${i}`, sequence: `${i + 1}`, committed: 1_798_000_000_000 + i }) as Message)
const eligible = new Set(messages.map(({ messageId }) => messageId))
function Replied() {
  const selection = useMessageSelection('g', eligible), group = { myMemberId: 'p9', members: messages.map(({ memberId }, i) => ({ memberId, name: NAMES[i]!, role: 'member' })), bots: [] } as unknown as GroupInfo
  useEffect(() => { addEventListener('let-go', selection.clear); return () => removeEventListener('let-go', selection.clear) }, [selection.clear])
  const open = () => { document.body.dataset.opened = String(Number(document.body.dataset.opened ?? 0) + 1) }
  return (
    <MessageSelectionContext.Provider value={{ selection, eligible, reply: nothing }}>
      <div className="mg-chat" style={{ padding: '60px 16px' }}>
        <GroupMessages messages={messages} people={group} about={({ messageId }) => messageId === 'also' && <ReplyTo parent={messages[0]} group={group} open={open} />}
          replies={({ messageId }) => messageId === 'ask' && <RepliesLine replies={{ count: 2, writers: [{ memberId: 'p1' }, { memberId: 'p2' }] } as never} sending={0} failed={0} group={group} open={open} />} />
      </div>
    </MessageSelectionContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(query.has('replies') ? <Replied /> : count
  ? <ReactedSheet held={{ message: { messageId: 'm' } as Message, emoji: '❤️' }} people={{ myMemberId: query.has('name') ? '' : 'p0', members }} reactions={{ of: () => reactions }} onClose={nothing} />
  : <div className="mg-sheet" style={{ padding: 16 }}><YourDevices profileId="p" group={{ groupId: 'g', revision: '1' } as GroupInfo} request={(async () => ({ groupId: 'g', devices })) as unknown as Request} gone={nothing} /></div>)
