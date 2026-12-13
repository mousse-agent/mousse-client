import { useEffect, useState } from 'react'
import { Sheet } from '../components/Sheet'
import { Button } from '../components/primitives'
import { BUNDLED_CHANGELOG, releasesSince, whatsNew as launchWhatsNew, WHATS_NEW_HIGHLIGHTS, type ChangelogRelease, type WhatsNew, type WhatsNewState } from '../lib/changelog'
import { useRouter } from '../state/router'
import { ChangelogList } from './ChangelogList'

/**
 * Once, on the first launch after an update: what changed in every version since the one last used on this phone, up
 * to 8 lines per version, and "See all changes" for the full list. Closing it (the close button, Back, a swipe down or
 * a tap outside) remembers this version, so it never shows again for it.
 */
export function WhatsNewSheet({ whatsNew = launchWhatsNew(), changelog = BUNDLED_CHANGELOG }: { whatsNew?: WhatsNew | null; changelog?: readonly ChangelogRelease[] }) {
  const router = useRouter()
  const [shown, setShown] = useState<{ state: WhatsNewState; releases: ChangelogRelease[] } | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let live = true
    whatsNew?.get().then((state) => {
      if (!live || !state) return
      const releases = releasesSince(changelog, state.since, state.current)
      if (!releases.length) return
      setShown({ state, releases })
      setOpen(true)
    }, () => undefined)
    return () => {
      live = false
    }
  }, [whatsNew, changelog])
  if (!shown) return null
  const close = () => {
    setOpen(false)
    void whatsNew?.dismiss()
  }
  return (
    <Sheet
      open={open}
      title="What's new in Mousse"
      onClose={close}
      swipeToClose
      footer={<Button block onClick={() => { close(); router.push({ name: 'changelog' }) }}>See all changes</Button>}
    >
      <p className="m-whats-new__since">Changes since {shown.state.since}</p>
      <ChangelogList releases={shown.releases} limit={WHATS_NEW_HIGHLIGHTS} />
    </Sheet>
  )
}
