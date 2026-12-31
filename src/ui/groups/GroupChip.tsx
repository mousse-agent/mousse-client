import { createContext, useContext, useMemo, type CSSProperties, type ReactNode } from 'react'
import { BOT_COLOUR_HEX } from '../bots/look'
import { chatColor } from '../sidebar/model'
import type { GroupInfo } from './contract'
import { groupBotLook } from './groupLooks'
import { groupNames, splitNames, type GroupNames } from './groupNames'
import { GroupBotFace, Portrait } from './Roster'

type People = Pick<GroupInfo, 'members' | 'bots'>

/** A person or bot that a message names, in its sentence. Nothing for one who is not in the Group any more. */
export function GroupChip({ id, people }: { id: string; people: People }) {
  const bot = people.bots.find(b => b.botId === id)
  const name = (bot ?? people.members.find(m => m.memberId === id))?.name
  if (name === undefined) return null
  const colour = bot ? BOT_COLOUR_HEX[groupBotLook(bot).colour] : `var(--hue-${chatColor(name) + 1})`
  return (
    <span className="mg-tag" style={{ '--tag-colour': colour } as CSSProperties}>
      <span className="mg-tag__face" aria-hidden="true">{bot ? <GroupBotFace bot={bot} size={16} /> : <Portrait name={name} />}</span>
      <span className="mg-tag__at">@</span>
      <span className="mg-tag__name">{name}</span>
    </span>
  )
}

const NamedContext = createContext<{ names: GroupNames; people: People } | undefined>(undefined)

/** Words, with the chip of each bot and person that the message names in place of their `@name`. */
export function Names({ words }: { words: string }) {
  const named = useContext(NamedContext)
  if (!named) return <>{words}</>
  return <>{splitNames(words, named.names).map((piece, index) => (typeof piece === 'string' ? piece : <GroupChip key={index} id={piece.id} people={named.people} />))}</>
}

/** A message's words with whom it names. One whose name is not in them comes after them. */
export function Named({ text, ids, people: { members, bots }, children }: { text: string; ids: readonly string[]; people: People; children: ReactNode }) {
  const key = ids.join()
  const named = useMemo(() => {
    const names = groupNames(text, key.split(','), [...bots.map(b => ({ id: b.botId, name: b.name })), ...members.map(m => ({ id: m.memberId, name: m.name }))])
    return names && { names, people: { members, bots } }
  }, [text, key, members, bots])
  return (
    <NamedContext.Provider value={named}>
      {children}
      {!!named?.names.after.length && <span className="mg-mentions" data-not-words>{named.names.after.map(id => <GroupChip key={id} id={id} people={named.people} />)}</span>}
    </NamedContext.Provider>
  )
}
