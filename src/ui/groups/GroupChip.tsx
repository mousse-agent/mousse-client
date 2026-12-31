import { createContext, useContext, useMemo, type CSSProperties, type ReactNode } from 'react'
import { BOT_COLOUR_HEX } from '../bots/look'
import { chatColor } from '../sidebar/model'
import type { GroupInfo, MessageNames } from './contract'
import { groupBotLook } from './groupLooks'
import { groupNames, namesIn, nameable, splitNames, type GroupNames } from './groupNames'
import { Who } from './GroupWho'
import { PersonFace } from './PersonFace'
import { GroupBotFace } from './Roster'

type People = Pick<GroupInfo, 'members' | 'bots'>

/** How somebody is drawn where words name them: with their face, a bot in its own colour and a person in that of their name. */
export function namedLook(id: string, { members, bots }: People) {
  const bot = bots.find(b => b.botId === id), name = (bot ?? members.find(m => m.memberId === id))?.name
  return name === undefined ? undefined : {
    name,
    style: { '--tag-colour': bot ? BOT_COLOUR_HEX[groupBotLook(bot).colour] : `var(--hue-${chatColor(name) + 1})` } as CSSProperties,
    face: (size: number) => (bot ? <GroupBotFace bot={bot} size={size} /> : <PersonFace id={id} name={name} />),
  }
}

/** Whom a message of the Group names, in its sentence: a press on a person or a bot opens their card. Whoever reads it is "You". */
export function GroupChip({ id, people, me, size = 16 }: { id: string; people: People; me?: string; size?: number }) {
  if (id === 'channel' || id === 'here') return <span className="mg-tag is-everyone">@{id}</span>
  const { name, style, face } = namedLook(id, people)!
  if (id === me) return <Who id={id} className="mg-tag is-me"><span className="mg-tag__at">@{name}</span><span className="mg-tag__you" aria-hidden>@You</span></Who>
  return (
    <Who id={id} className="mg-tag" style={style}>
      <span className="mg-tag__face" aria-hidden="true">{face(size)}</span>
      <span className="mg-tag__at">@</span>
      <span className="mg-tag__name">{name}</span>
    </Who>
  )
}

const NamedContext = createContext<{ names: GroupNames; people: People; me: string } | undefined>(undefined)

/** Words, with the chip of each bot and person that the message names in place of their `@name`. */
export function Names({ words }: { words: string }) {
  const named = useContext(NamedContext)
  if (!named) return <>{words}</>
  return <>{splitNames(words, named.names).map((piece, index) => (typeof piece === 'string' ? piece : <GroupChip key={index} id={piece.id} people={named.people} me={named.me} />))}</>
}

/**
 * A message's words with whom it names. One whose name is not in them comes after them; one who is not in the Group any
 * more has no chip.
 */
export function Named({ text, by, people: { members, bots, myMemberId: me }, children }: { text: string; by: MessageNames; people: People & Pick<GroupInfo, 'myMemberId'>; children: ReactNode }) {
  const key = namesIn(by).join()
  const named = useMemo(() => {
    if (!key) return undefined
    const names = groupNames(text, key.split(','), nameable({ members, bots }))
    return names && { names, people: { members, bots }, me }
  }, [text, key, members, bots, me])
  return (
    <NamedContext.Provider value={named}>
      {children}
      {!!named?.names.after.length && <span className="mg-mentions" data-not-words>{named.names.after.map(id => <GroupChip key={id} id={id} people={named.people} me={named.me} />)}</span>}
    </NamedContext.Provider>
  )
}
