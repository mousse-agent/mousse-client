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
import { groupCreationPreview } from './groupCreationPreview'

// `?create=…`: making a Group. `?undated`: the sample conversation without times, as real Groups are.
// `?send=slow` or `?send=fail`: what becomes of a message sent.
const query = new URLSearchParams(location.search)
const mode = query.get('create')
const session = mode
  ? Object.assign(atlasPreview().session, groupCreationPreview(mode).session)
  : atlasChat({ dated: !query.has('undated'), send: (query.get('send') as SampleSend | null) ?? 'now' }).session
const source = { session: async () => session, listen: async () => () => {} }

function Preview() {
  const directory = useGroups(true, source)
  return directory && <GroupsTree directory={directory} />
}

if (location.search.includes('light')) document.documentElement.dataset.theme = 'light'
createRoot(document.getElementById('groups')!).render(<Preview />)
