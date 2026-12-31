import { joinNames } from './audience'
import type { BotRights, BotRightsChange, GroupInfo, GroupRole, RightHolder } from './contract'

type Names = { group: Pick<GroupInfo, 'members'>; roles: readonly GroupRole[] }

/** Whose bot it is: one's own, somebody else's, or the Group's. */
export type Whose = 'mine' | 'theirs' | 'group'

/** Who may use something, in a few words. Somebody no longer known is said so, never left out. */
export function holderWords(to: readonly RightHolder[], { group, roles }: Names, whose: Whose): string {
  if (!to.length) return { mine: 'Only me', theirs: 'Only its owner', group: 'Nobody yet' }[whose]
  if (to.some(holder => holder.kind === 'everyone')) return 'Everyone'
  return joinNames(to.map(holder => (holder.kind === 'role'
    ? roles.find(role => role.roleId === holder.roleId)?.name ?? 'A removed role'
    : holder.kind === 'person' ? group.members.find(m => m.memberId === holder.memberId)?.name ?? 'Former member' : 'Everyone')))
}
export const isEveryone = (to: readonly RightHolder[]) => to.some(holder => holder.kind === 'everyone')

/** What a bot's sheet lets one change. */
export type Form = Pick<BotRights, 'about' | 'skills' | 'abilities' | 'privateAnswers'>
export const formOf = ({ about, skills, abilities, privateAnswers }: Form): Form => ({ about, skills, abilities, ...(privateAnswers ? { privateAnswers } : {}) })

/** Those that work through a tool set up for Group work. */
export const CALENDARS: ReadonlySet<string> = new Set(['free_busy', 'create_event'])

/** A bot that is not added yet: whatever it could do starts at Only me, its private notes at Nobody, and no calendar is chosen. */
export const startOf = (template: Form, about: string): Form => ({
  ...formOf(template), about,
  abilities: template.abilities.map(one => ({
    ...one, to: [], ...(one.alone === undefined ? {} : { alone: false }),
    ...(one.scope && CALENDARS.has(one.abilityId) ? { scope: one.scope.map(item => ({ ...item, on: false })) } : {}),
  })),
  ...(template.privateAnswers ? { privateAnswers: [] } : {}),
})

const same = (a: RightHolder, b: RightHolder) => a.kind === b.kind
  && (a.kind === 'everyone' || (a.kind === 'role' ? a.roleId === (b as typeof a).roleId : a.memberId === (b as typeof a).memberId))

/** What the service takes, counted as it counts. It refuses the whole change for more, with an error and no end to it. */
const ABOUT_MAX = 2000, CHOSEN_MAX = 256
const UNSENDABLE = /[\u0000\p{Cs}]/gu
/** What is written, without what can't be sent: a NUL, or half of a character. The field shows it so, too. */
export const cleanAbout = (text: string) => text.replace(UNSENDABLE, '')
const aboutOf = (about: string, personal: boolean) => (personal ? about.trim() : about)
/**
 * Why what the bot helps with can't be sent as it is on screen. `uncapped`: every device of the owner takes a personal
 * bot's longer text (`botText`), asked anew at each save. Only then does the length of a personal bot's go unchecked.
 */
export function aboutTrouble(about: string, personal: boolean, uncapped = false): string | undefined {
  const sent = aboutOf(about, personal)
  if (sent.length > ABOUT_MAX && !(personal && uncapped)) return `This text is too long. Use at most ${ABOUT_MAX.toLocaleString('en-US')} characters.`
  return cleanAbout(sent) === sent ? undefined : 'This text has a character that can’t be sent. Write it again.'
}

/**
 * Why this can't be saved: somebody new would be given what covers nothing, or more is chosen than the service takes.
 * Taking away is never held back, whatever else in the sheet doesn't work now. `said`: the sheet as it was read, for a
 * bot that is here already.
 */
export function unfinished({ skills, abilities }: Form, said?: Form, uncapped = false): string | undefined {
  // `uncapped`: a personal bot whose owner's devices all take more skills. What a calendar covers keeps its cap.
  if (!uncapped && skills.filter(skill => skill.on).length > CHOSEN_MAX) return `Choose at most ${CHOSEN_MAX} skills.`
  const much = abilities.find(({ scope }) => (scope?.filter(one => one.on).length ?? 0) > CHOSEN_MAX)
  if (much) return `Choose at most ${CHOSEN_MAX} things that “${much.name}” covers.`
  const empty = abilities.find(({ abilityId, to, scope }) => {
    const before = said?.abilities.find(one => one.abilityId === abilityId)?.to ?? []
    // A calendar ability that names no calendars covers none.
    return (scope ? !scope.some(one => one.on) : CALENDARS.has(abilityId)) && to.some(holder => !before.some(one => same(one, holder)))
  })
  return empty && `Choose what “${empty.name}” covers.`
}

/**
 * What is being changed, with the calendars and skills there are now: a tool can go or change meanwhile. A yes holds only
 * for the tool that was on screen when it was given. New ones are as they were read.
 */
export function live(form: Form, said: Form): Form {
  return {
    ...form,
    skills: said.skills.map(now => ({ ...now, on: form.skills.find(one => one.id === now.id)?.on ?? now.on })),
    abilities: said.abilities.map(now => {
      const mine = form.abilities.find(one => one.abilityId === now.abilityId)
      if (!mine) return now
      return {
        ...now, to: mine.to, ...(mine.alone === undefined ? {} : { alone: mine.alone }),
        ...(now.scope ? { scope: now.scope.map(item => {
          const chosen = mine.scope?.find(one => one.id === item.id)
          if (!chosen) return item
          if (!chosen.on) return { ...item, on: false }
          return chosen.tool?.digest === item.tool?.digest ? { ...item, on: true, ...(chosen.tool ? { tool: chosen.tool } : {}) } : item
        }) } : {}),
      }
    }),
  }
}

/**
 * Whether two readings say the same, whichever version of the Group each is from. Which calendars there are to choose, and
 * how their tools are, is not somebody's change (`live`).
 */
export function alike(a: Form, b: Form): boolean {
  const said = (form: Form) => {
    const { abilities, ...rest } = formOf(form)
    return JSON.stringify([rest, abilities.map(({ abilityId, version, to, alone, scope }) => [abilityId, version, to, alone, scope?.filter(one => one.on).map(one => one.id)])])
  }
  return said(a) === said(b)
}

/**
 * Without whoever left, and without roles that were removed, while this was open: the service takes no change that names
 * them. Whoever the service itself names (`said`) stays. `roles`: undefined while they are not known.
 */
export function asShown(form: Form, group: Pick<GroupInfo, 'members'>, roles: readonly GroupRole[] | undefined, said?: Form): Form {
  const here = (to: RightHolder[], before: RightHolder[] = []) => to.filter(holder => holder.kind === 'everyone' || before.some(one => same(one, holder))
    || (holder.kind === 'role' ? !roles || roles.some(role => role.roleId === holder.roleId) : group.members.some(member => member.memberId === holder.memberId)))
  return {
    ...form,
    abilities: form.abilities.map(one => ({ ...one, to: here(one.to, said?.abilities.find(before => before.abilityId === one.abilityId)?.to) })),
    ...(form.privateAnswers ? { privateAnswers: here(form.privateAnswers, said?.privateAnswers) } : {}),
  }
}

/** What is sent for it. */
export const changeOf = ({ about, skills, abilities, privateAnswers }: Form, personal: boolean): Omit<BotRightsChange, 'groupId' | 'botId' | 'rolesVersion'> => ({
  about: aboutOf(about, personal),
  skills: skills.filter(skill => skill.on).map(skill => skill.id),
  abilities: abilities.map(({ abilityId, version, to, scope, alone }) => ({
    abilityId, version, to,
    ...(scope ? { scope: scope.filter(one => one.on).map(one => one.id) } : {}),
    // A yes names the tool exactly as it is shown. One that is gone or changed is kept without a yes: it stays off.
    ...(scope && CALENDARS.has(abilityId) ? { tools: scope.flatMap(one => (one.on && one.tool && !one.tool.changed ? [{ id: one.id, digest: one.tool.digest }] : [])) } : {}),
    ...(alone === undefined ? {} : { alone }),
  })),
  ...(privateAnswers ? { privateAnswers } : {}),
})
