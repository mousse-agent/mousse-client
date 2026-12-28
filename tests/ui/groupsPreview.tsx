import { createRoot } from 'react-dom/client'
import '../../src/ui/theme/fonts.css'
import '../../src/ui/theme/tokens.css'
import '../../src/ui/theme/app.css'
import '../../src/ui/theme/timeline.css'
import '../../src/ui/sidebar/sidebar.css'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasChat, type SampleSend } from './atlasChat'
import { atlasPreview } from './atlasPreview'
import { GroupsWithReplies } from './atlasReplies'
import { groupCreationPreview } from './groupCreationPreview'

// `?create=…`: making a Group. `?undated`: the sample conversation without times, as real Groups are.
// Sam's question in #design has replies to try. `?send=slow` or `?send=fail`: what becomes of a message sent.
// `?readers=told`, `yes` (read once, and not told of changes) or `unknown`: what the Group says of who can read a channel.
const query = new URLSearchParams(location.search)
const mode = query.get('create')
const sample = mode ? undefined : atlasChat({ dated: !query.has('undated'), send: (query.get('send') as SampleSend | null) ?? 'now',
  readers: (query.get('readers') as 'yes' | 'told' | 'unknown' | null) ?? undefined })
const created = mode ? Object.assign(atlasPreview().session, groupCreationPreview(mode).session) : undefined
const source = sample?.source ?? { session: async () => created, listen: async () => () => {} }

function Preview() {
  const directory = useGroups(true, source)
  if (!directory) return null
  return sample ? <GroupsWithReplies directory={directory} sample={sample} /> : <GroupsTree directory={directory} />
}

if (location.search.includes('light')) document.documentElement.dataset.theme = 'light'
createRoot(document.getElementById('groups')!).render(<Preview />)
