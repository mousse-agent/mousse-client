import { describe, expect, it } from 'vitest'
import type { BotRights } from '../src/ui/groups/contract'
import { changeOf, formOf } from '../src/ui/groups/holders'
import { checkedAnswer, labelled } from '../src/ui/groups/permissionAnswers'
import { projected } from './fixtures/personalRightsAnswer'

const at = { groupId: 'atlas', botId: 'notes' }
/** Jo's own bot as the computer saved it: an answer for the Design role, one calendar on, one off. */
const saved: BotRights = {
  ...at, version: 4, personal: true, set: true, about: 'Knows my calendar.', groupOwner: 'lee', agreements: [], canEdit: true, privateAnswers: [{ kind: 'person', memberId: 'jo' }],
  skills: [{ id: 'print', name: 'Print prices', on: true }, { id: 'travel', name: 'Travel plans', on: false }],
  abilities: [
    { abilityId: 'answer', name: 'Answer questions', about: 'Reply.', kind: 'answer', version: 1, to: [{ kind: 'role', roleId: 'design' }] },
    { abilityId: 'free_busy', name: 'See when I’m free', about: 'Free and busy.', kind: 'read', version: 1, to: [],
      scope: [{ id: 'work', name: 'Work', on: true, tool: { name: 'Example Calendar', digest: 'd1' } }, { id: 'home', name: 'Home', on: false }] },
  ],
}
const read = (raw: unknown) => checkedAnswer('groups.rights.read', at, raw)
/** What the computer offers now, as its `groups.phone.personal.list` template says it. */
const template = { skills: saved.skills.map(one => ({ ...one, on: false })), abilities: saved.abilities.map(one => ({ ...one, to: [] })) }

describe('one’s own bot as the client gives it', () => {
  it('is an answer: what it can do and who holds it as the client said, each by its ID', () => {
    const rights = read(projected(saved))
    expect(rights).toMatchObject({ unnamed: true, version: 4, canEdit: true, privateAnswers: [{ kind: 'person', memberId: 'jo' }], skills: [{ id: 'print', name: 'print', on: true }, { id: 'travel', name: 'travel', on: false }] })
    expect(rights.abilities).toEqual([
      { abilityId: 'answer', name: 'answer', about: '', kind: 'answer', version: 1, to: [{ kind: 'role', roleId: 'design' }] },
      { abilityId: 'free_busy', name: 'free_busy', about: '', kind: 'read', version: 1, to: [],
        scope: [{ id: 'work', name: 'work', on: true, tool: { name: '', digest: 'd1' } }, { id: 'home', name: 'home', on: false }] },
    ])
    // So is what a save answers with.
    expect(checkedAnswer('groups.rights.save', { ...at, opId: 'o1', expectedVersion: 4, ...changeOf(formOf(saved), true), rolesVersion: 3 }, projected(saved))).toEqual(rights)
  })

  it('saves exactly what was saved, with no names and the same calendar pin', () => {
    expect(changeOf(formOf(read(projected(saved))), true)).toEqual(changeOf(formOf(saved), true))
    expect(changeOf(formOf(labelled(read(projected(saved)), [template])), true)).toEqual(changeOf(formOf(saved), true))
  })

  it('is none with a calendar on and no tool, a tool for nothing it covers, or a tool twice', () => {
    const raw = projected(saved) as { abilities: Record<string, unknown>[] }
    const busy = (change: (ability: Record<string, unknown>) => void) => { const one = structuredClone(raw); change(one.abilities[1]!); return one }
    for (const wrong of [busy(one => { one.tools = [] }), busy(one => { one.tools = [{ id: 'work', digest: 'd1' }, { id: 'club', digest: 'd2' }] }),
      busy(one => { one.tools = [{ id: 'work', digest: 'd1' }, { id: 'work', digest: 'd1' }] }), busy(one => { delete one.scope })]) {
      expect(() => read(wrong)).toThrow(expect.objectContaining({ code: 'cannot_check' }))
    }
  })

  it('still checks holders and who may change it', () => {
    // Someone who may not change it is never told who holds it.
    expect(() => read({ ...projected(saved), canEdit: false })).toThrow(expect.objectContaining({ code: 'cannot_check' }))
    const own = read({ ...projected({ ...saved, abilities: saved.abilities.map(one => ({ ...one, to: [] })), privateAnswers: [] }), canEdit: false })
    expect(own).toMatchObject({ canEdit: false, unnamed: true })
    expect(() => read({ ...projected(saved), botId: 'scout' })).toThrow(expect.objectContaining({ code: 'cannot_check' }))
    expect(() => read({ ...projected(saved), abilities: [{ abilityId: 'answer', kind: 'answer', version: 1, to: [{ kind: 'somebody' }] }] })).toThrow(expect.objectContaining({ code: 'cannot_check' }))
  })
})

describe('the names from the bot’s computer', () => {
  const rights = () => read(projected(saved))

  it('name what the client gave by ID, and change nothing else', () => {
    const shown = labelled(rights(), [template])
    expect(shown.nameless).toBe(false)
    expect(shown.skills).toEqual([{ id: 'print', name: 'Print prices', on: true }, { id: 'travel', name: 'Travel plans', on: false }])
    expect(shown.abilities[0]).toEqual({ ...saved.abilities[0] })
    expect(shown.abilities[1]!.scope).toEqual([{ id: 'work', name: 'Work', on: true, tool: { name: 'Example Calendar', digest: 'd1' } }, { id: 'home', name: 'Home', on: false }])
  })

  it('leave by its ID whatever the computer has no name for, and add nothing it has and the bot has not', () => {
    const stale = {
      skills: [template.skills[0]!, { id: 'new', name: 'New skill', on: false }],
      abilities: [template.abilities[0]!, { abilityId: 'create_event', name: 'Create an event', about: '', kind: 'act' as const, version: 1, to: [] }],
    }
    const shown = labelled(rights(), [stale])
    expect(shown.nameless).toBe(true)
    expect(shown.skills.map(one => [one.id, one.name])).toEqual([['print', 'Print prices'], ['travel', 'travel']])
    expect(shown.abilities.map(one => [one.abilityId, one.name, one.to])).toEqual([['answer', 'Answer questions', [{ kind: 'role', roleId: 'design' }]], ['free_busy', 'free_busy', []]])
  })

  it('without any computer, are none, and the sheet says so', () => {
    const shown = labelled(rights(), [])
    expect(shown.nameless).toBe(true)
    expect(shown.skills.map(one => one.name)).toEqual(['print', 'travel'])
  })

  it('count only where every computer agrees, and a tool’s own words only for the tool it was allowed with', () => {
    const other = structuredClone(template)
    other.skills[0]!.name = 'Prices'
    other.abilities[1]!.scope![0]!.tool!.digest = 'd9'
    const shown = labelled(rights(), [template, other])
    expect(shown.skills[0]!.name).toBe('print')
    expect(shown.abilities[1]!.scope![0]).toEqual({ id: 'work', name: 'work', on: true, tool: { name: '', digest: 'd1' } })
    const moved = labelled(rights(), [other])
    expect(moved.abilities[1]!.scope![0]).toEqual({ id: 'work', name: 'Work', on: true, tool: { name: '', digest: 'd1' } })
  })
})
