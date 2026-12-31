import { createRoot } from 'react-dom/client'
import '../../src/ui/theme/fonts.css'
import '../../src/ui/theme/tokens.css'
import '../../src/ui/theme/app.css'
import '../../src/ui/theme/timeline.css'
import '../../src/ui/sidebar/sidebar.css'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasChat, type SampleSend } from './atlasChat'
import { sampleFiles } from './sampleFiles'
import { atlasPreview } from './atlasPreview'
import { asked, atlasPrivate } from './atlasPrivate'
import { atlasPermissions } from './atlasPermissions'
import { GroupsWithReplies } from './atlasReplies'
import { groupCreationPreview } from './groupCreationPreview'

// `?create=…`: making a Group. `?undated`: the sample conversation without times, as real Groups are.
// Sam's question in #design has replies to try. `?send=slow` or `?send=fail`: what becomes of a message sent.
// `?reactions`: people reacted to some messages, and one can too.
// `?files`: messages have pictures and files, and one can send some. `?upload=slow` or `fail`.
// `?readers=told`, `yes` (read once, and not told of changes) or `unknown`: what the Group says of who can read a channel.
const query = new URLSearchParams(location.search)
const mode = query.get('create')
const sample = mode ? undefined : atlasChat({ dated: !query.has('undated'), send: (query.get('send') as SampleSend | null) ?? 'now',
  readers: (query.get('readers') as 'yes' | 'told' | 'unknown' | null) ?? undefined, reactions: query.has('reactions'), files: query.has('files') ? await sampleFiles() : undefined })
if (sample) sample.sending.upload = (query.get('upload') as SampleSend | null) ?? 'now'
// `?private`: private conversations and where requests stand, by made-up answers. `?private=<notice>`: that one alone.
if (sample && query.has('private')) {
  const secret = atlasPrivate(sample)
  const { requests } = secret
  // `&branches`: more private conversations, with bots of different looks and more authors than there is room for.
  if (query.has('branches')) {
    secret.group.bots.forEach((bot, i) => { bot.look = ['v1|teal|glasses|mousse|round|dark', 'v1|orange|none|mouse|pill|dark'][i] })
    const say = (memberId: string, text: string, botId?: string) => ({ memberId, text, ...(botId ? { botId } : {}) })
    secret.add('p2', 'd-5', ['scout'], ['lee'], [say('jo', 'Which one is cheaper to print?'), say('sam', 'The boats, by 6 euros.', 'scout'), say('sam', 'Then the boats.'), say('lee', 'Fine by me.'), say('kim', 'And quicker.', 'notes')])
    requests.push(asked({ messageId: 'd-9', notice: 'waiting_for_owner', owner: 'sam', can: ['cancel'] }))
  }
  // `&draft`: something private was written on another device.
  if (query.has('draft')) secret.drafts.push({ id: 'far', draft: { locked: true, text: 'Which printer was cheaper in spring?', mentions: [], memberIds: [], botIds: ['scout'], audienceVersion: 0 } })
  // `&permissions`: roles, rights and an approval too (`=changed`, `=today`).
  if (query.has('permissions')) {
    const { cards, card, bots } = atlasPermissions(secret)
    const how = query.get('permissions')
    if (how === 'joined') bots.get('notes')!.agreements = [{ agreementId: 'g', kind: 'joined_role', memberId: 'kim', roleId: 'design', abilityIds: ['free'] }]
    else if (how === 'member') { const scout = bots.get('scout')!; Object.assign(scout, { canEdit: false, abilities: scout.abilities.slice(0, 2).map(one => ({ ...one, to: [] })) }) }
    else if (how) cards.push({ ...card, botName: 'Notes', ...(how === 'changed' ? { changed: ['readers'] } : how === 'today' ? { state: 'today', until: Date.now() + 3.6e6 } : {}) })
  }
  const one = query.get('private')
  const confirm = (as: 'asker' | 'resource_owner', ability: string, input: { label: string; value: string }[]) => ({
    digest: 'x', ability, input, receivers: [{ memberId: 'sam', name: 'Sam', why: 'bot_owner' as const }, { memberId: 'lee', name: 'Lee', why: 'group_owner' as const }], toBotId: 'notes', expires: Date.now() + 1e6, as })
  if (one === 'confirm_passing_on') requests.push(asked({ notice: one, can: ['confirm'], confirm: confirm('asker', 'See when I’m free', [{ label: 'From', value: 'Thu 31 Dec, 9:00' }, { label: 'To', value: 'Fri 1 Jan, 18:00' }]) }))
  else if (one) requests.push(asked({ notice: one as never, owner: 'sam', opens: 'p1', can: one === 'other_reader_not_allowed' ? ['ask_privately'] : ['cancel'] }))
}
const created = mode ? Object.assign(atlasPreview().session, groupCreationPreview(mode).session) : undefined
const source = sample?.source ?? { session: async () => created, listen: async () => () => {} }

function Preview() {
  const directory = useGroups(true, source)
  if (!directory) return null
  return sample ? <GroupsWithReplies directory={directory} sample={sample} /> : <GroupsTree directory={directory} />
}

if (location.search.includes('light')) document.documentElement.dataset.theme = 'light'
createRoot(document.getElementById('groups')!).render(<Preview />)
