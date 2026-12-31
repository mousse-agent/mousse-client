import { createContext, useContext, useEffect, type CSSProperties, type ReactNode } from 'react'
import { checkPictures, type PeopleOfGroup } from './groupPictures'

/** Who is in the Group on screen: their pictures, and the looks of its bots. */
export const GroupPeople = createContext<PeopleOfGroup | undefined>(undefined)
export function PeopleOf({ group, children }: { group?: PeopleOfGroup; children: ReactNode }) {
  useEffect(() => { if (group) checkPictures(group) }, [group])
  return <GroupPeople.Provider value={group}>{children}</GroupPeople.Provider>
}

/** What opens the card of somebody in the Group on screen, by their ID. Nobody has one where a screen gives none. */
export const CardOf = createContext<((id: string) => (() => void) | undefined) | undefined>(undefined)

/**
 * A picture, name or chip of somebody in the Group: a press opens their card. Who left has none, and can't be pressed.
 * Never a `button`: a finger that rests on one of these holds its message, and a chip's name is among its words.
 */
export function Who({ id, face, className = '', style, onOpen, children }: {
  id: string
  /** The picture beside a name that does the same: for a finger only. */
  face?: boolean
  className?: string
  style?: CSSProperties
  onOpen?(): void
  children: ReactNode
}) {
  const card = useContext(CardOf)?.(id)
  if (!card) return <span className={className} style={style}>{children}</span>
  const open = () => { onOpen?.(); card() }
  return (
    <span className={`mg-who ${className}`} style={style} onClick={open}
      {...(face ? { 'aria-hidden': true } : {
        role: 'button', tabIndex: 0, 'aria-haspopup': 'dialog',
        onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open() } },
      })}>
      {children}
    </span>
  )
}
