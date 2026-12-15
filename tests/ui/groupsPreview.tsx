import { createRoot } from 'react-dom/client'
import '../../src/ui/theme/fonts.css'
import '../../src/ui/theme/tokens.css'
import '../../src/ui/theme/app.css'
import '../../src/ui/sidebar/sidebar.css'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasPreview } from './atlasPreview'

const { session } = atlasPreview()
const source = { session: async () => session, listen: async () => () => {} }

function Preview() {
  const directory = useGroups(true, source)
  return directory && <GroupsTree directory={directory} />
}

if (location.search.includes('light')) document.documentElement.dataset.theme = 'light'
createRoot(document.getElementById('groups')!).render(<Preview />)
