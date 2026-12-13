import { IconButton, TopBar } from '../components/primitives'
import { ChevronLeft } from '../components/icons'
import { BUNDLED_CHANGELOG, type ChangelogRelease } from '../lib/changelog'
import { useRouter } from '../state/router'
import { ChangelogList } from './ChangelogList'

/** Every version's changes, newest first, from the changelog bundled with this build. */
export function ChangelogScreen({ changelog = BUNDLED_CHANGELOG }: { changelog?: readonly ChangelogRelease[] }) {
  const router = useRouter()
  return (
    <main className="m-screen">
      <TopBar leading={<IconButton label="Back" onClick={router.pop}><ChevronLeft size={22} /></IconButton>} title="Changelog" />
      <div className="m-scroll" data-overscroll=""><div className="m-content m-changelog-screen">
        {changelog.length
          ? <ChangelogList releases={changelog} />
          : <p className="m-changelog__empty">This build has no changelog.</p>}
      </div></div>
    </main>
  )
}
