import { useEffect } from 'react'
import { ChevronLeft } from '../components/icons'
import { IconButton, TopBar } from '../components/primitives'
import { useBackLayer } from '../state/backLayers'
import { GroupsTree } from './GroupsTree'
import type { Directory } from './useGroups'

export function GroupsScreen({ directory, onBack }: { directory: Directory; onBack(): void }) {
  const onTop = useBackLayer(true, onBack)
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && onTop()) onBack()
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [onBack, onTop])

  return (
    <main className="m-screen">
      <TopBar title="Groups" leading={
        <IconButton label="Back to start" autoFocus onClick={onBack}><ChevronLeft size={22} /></IconButton>
      } />
      <div className="m-scroll" data-overscroll="">
        <div className="m-content">
          <GroupsTree directory={directory} />
        </div>
      </div>
    </main>
  )
}
