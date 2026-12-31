// Who reacted to a message, and one's own devices in a Group, for the layout test in tests/ui/groupRowsLayout.test.ts.
// `?people=30` reacted, the first of them with eight emoji (`&name=…` is what they are called); without it the devices show.
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/fonts.css'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/sidebar/sidebar.css'
import '../../../src/ui/groups/groups.css'
import type { GroupInfo, Message, Request } from '../../../src/ui/groups/contract'
import { ReactedSheet } from '../../../src/ui/groups/MessageReactions'
import { YourDevices } from '../../../src/ui/groups/YourDevices'

const query = new URLSearchParams(location.search), count = Number(query.get('people'))
const NAMES = ['Priya', 'Sam', 'Scarlett Stone', 'Lee', 'Kim', 'Mina', 'Noor', 'Alexander Montgomery', 'Ada', 'Tom'], EMOJI = ['👍', '❤️', '😂', '🎉', '🙏', '👀', '🔥', '✅']
const members = Array.from({ length: count }, (_, i) => ({ memberId: `p${i}`, name: i ? NAMES[i % NAMES.length]! : query.get('name') ?? 'Jo', role: 'member' as const }))
const reactions = EMOJI.map((emoji, n) => ({ emoji, memberIds: members.flatMap(({ memberId }, i) => (!i || i % 8 === n || (n === 1 && i % 3 === 0) ? [memberId] : [])) }))
const devices = [{ deviceId: '891d6e7a00000000', current: false, revoked: false, addedAt: 1798000000 }, { deviceId: '37bf2b3900000000', current: true, revoked: false, addedAt: 1798600000 }]
const nothing = () => {}

createRoot(document.getElementById('root')!).render(count
  ? <ReactedSheet held={{ message: { messageId: 'm' } as Message, emoji: '❤️' }} people={{ myMemberId: query.has('name') ? '' : 'p0', members }} reactions={{ of: () => reactions }} onClose={nothing} />
  : <div className="mg-sheet" style={{ padding: 16 }}><YourDevices profileId="p" group={{ groupId: 'g', revision: '1' } as GroupInfo} request={(async () => ({ groupId: 'g', devices })) as unknown as Request} gone={nothing} /></div>)
