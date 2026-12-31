import { useContext, useState } from 'react'
import { chatColor } from '../sidebar/model'
import { usePicture } from './groupPictures'
import { GroupPeople } from './GroupWho'

/** So long a letter is there before anybody sees it. */
const UNSEEN_MS = 100

/** A person, wherever a Group draws one: their picture, or their letter where they have none. */
export function PersonFace({ id, name, className = 'm-chat-avatar' }: { id: string; name: string; className?: string }) {
  const { url, ref } = usePicture(id, useContext(GroupPeople))
  const [since] = useState(() => performance.now())
  return (
    <span ref={ref} aria-hidden="true" className={`mg-face ${className} m-chat-color-${chatColor(name)}`}>
      {[...name][0]?.toUpperCase()}
      {url && <Picture url={url} since={since} />}
    </span>
  )
}

/** Drawn in the same frame when it is at hand. One that comes when the letter was seen already fades in over it. */
function Picture({ url, since }: { url: string; since: number }) {
  const [late] = useState(() => performance.now() - since > UNSEEN_MS)
  return <img className={late ? 'is-late' : undefined} src={url} alt="" decoding="sync" draggable={false} />
}
