import { createContext, useState, type ReactNode } from 'react'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { Users } from '../components/icons'
import { SearchField } from '../components/primitives'
import { chatColor } from '../sidebar/model'
import type { GroupInfo } from './contract'
import { groupBotLook } from './groupLooks'
import { Who } from './GroupWho'

/** Who is in the Group on screen, for lists that name them without their looks. */
export const GroupPeople = createContext<Pick<GroupInfo, 'members' | 'bots'> | undefined>(undefined)

export function Portrait({ name, group = false, children }: { name: string; group?: boolean; children?: ReactNode }) {
  return (
    <span aria-hidden="true" className={`m-chat-avatar m-chat-color-${chatColor(name)}${group ? ' is-group' : ''}`}>
      {children ?? [...name][0]?.toUpperCase()}
    </span>
  )
}

/** A bot, wherever a Group draws one: always a face, never a letter. */
export function GroupBotFace({ bot, size = 32, className }: { bot: { botId: string; look?: string }; size?: number; className?: string }) {
  return <LazyBotFace look={groupBotLook(bot)} state="idle" size={size} view="head" still className={className} />
}

export function Switch({ label, checked, disabled, toggle, children }: {
  label: string
  checked: boolean
  disabled?: boolean
  toggle(): void
  children?: ReactNode
}) {
  return (
    <button type="button" className="mg-row" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={toggle}>
      {children ?? <span className="mg-name">{label}</span>}
      <span className="mg-track" aria-hidden="true" />
    </button>
  )
}

export function roster(group: GroupInfo) {
  const owners = new Map(group.members.map(m => [m.memberId, m.name]))
  return {
    people: group.members.map(m => ({
      id: m.memberId, name: m.name, detail: m.role, self: m.memberId === group.myMemberId,
    })),
    bots: group.bots.map(b => {
      // Only what is known. Groups servers send online: false for every bot until they see the bots' runners, so
      // false says nothing: a bot that answers its mentions is not Offline.
      const status = b.inactive || b.active === false ? 'Inactive' : b.online ? 'Online' : undefined
      return {
        id: b.botId, name: b.name, look: b.look, detail: [status, owners.get(b.ownerMemberId)].filter(Boolean).join(' · '), self: false,
      }
    }),
  }
}

type Entry = { id: string; name: string; detail: string; self: boolean; /** Of a bot. */ look?: string; /** `detail` is names, shown as they are. */ plain?: boolean }
type Selection = { ids: string[]; set(ids: string[]): void }

export function Roster({ title, hint, entries, selection, actions }: {
  title: 'People' | 'Bots' | 'Roles'
  hint?: string
  entries: Entry[]
  selection?: Selection
  actions?(id: string): ReactNode
}) {
  const [query, setQuery] = useState('')
  const matches = entries.filter(entry => entry.name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <section aria-label={title}>
      <h3>{`${title} · ${selection ? `${selection.ids.length} of ` : ''}${entries.length}`}</h3>
      {hint && <p>{hint}</p>}
      {selection && entries.length > 0 && (
        <SearchField placeholder={`Search ${title.toLowerCase()}`} value={query} onChange={setQuery} />
      )}
      <div className="mg-card">
        {matches.length === 0 && <p>{entries.length ? 'No matches' : `No ${title.toLowerCase()}`}</p>}
        {matches.map(({ id, name, detail, self, look, plain }) => {
          const content = (
            <>
              {title === 'Bots' ? <GroupBotFace bot={{ botId: id, look }} /> : title === 'Roles' ? <Portrait name={name} group><Users size={18} /></Portrait> : <Portrait name={name} />}
              <span className="mg-name"><span className="mg-name__text">{name}{self && ' (you)'}</span><small className={plain ? 'mg-plain' : undefined}>{detail}</small></span>
            </>
          )
          if (!selection) return <div key={id} className="mg-row"><Who id={id} className="mg-row__who">{content}</Who>{actions?.(id)}</div>
          const checked = selection.ids.includes(id)
          return (
            <Switch key={id} label={`${name}${self ? ' (you)' : ''} · ${detail}`} checked={checked} disabled={self}
              toggle={() => selection.set(checked ? selection.ids.filter(value => value !== id) : [...selection.ids, id])}>
              {content}
            </Switch>
          )
        })}
      </div>
    </section>
  )
}

export function totals(people: number, bots: number) {
  return `${people} ${people === 1 ? 'person' : 'people'}` + (bots ? ` · ${bots} ${bots === 1 ? 'bot' : 'bots'}` : '')
}
