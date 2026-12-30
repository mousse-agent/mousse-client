import { describe, expect, it } from 'vitest'
import { channelName, NAME_REFUSED, nameRule, ROLE_NAME_LIMIT, validName, visibleChannels, type GroupSummary } from '../src/ui/groups/contract'
import { permissionTrouble } from '../src/ui/groups/permissionCalls'

describe('Group projections', () => {
  it('keeps general first and sorts only the channels returned for this member', () => {
    const channels = ['Zulu', 'general', 'Atlas'].map((name, i) => ({
      name, channelId: String(i), isGeneral: i === 1, unread: i,
    }))
    expect(visibleChannels({ channels }).map(c => c.name)).toEqual(['general', 'Atlas', 'Zulu'])
    expect(channels[0].name).toBe('Zulu')
  })

  it('normalizes before checking scalar length, reserved names and visible collisions', () => {
    const channels: GroupSummary['channels'] = [{ name: 'Café', channelId: 'c', isGeneral: false, unread: 0 }]
    expect(channelName(' Cafe\u0301 ', channels)).toBeNull()
    expect(channelName(' Cafe\u0301 ', channels, 'c')).toBe('Café')
    expect(channelName(' GeNERal ', channels)).toBeNull()
    for (const name of ['', ' ', 'a\u0085b', '\ud800', '🚲'.repeat(121)]) expect(validName(name)).toBeNull()
    expect(validName('🚲'.repeat(120))).toBeTruthy()
  })

  it('keeps the old limits until this phone has long names, and only those', () => {
    // Before the opt-in: 120 characters, 64 for a role.
    expect(validName('n'.repeat(121))).toBeNull()
    expect(validName('n'.repeat(65), false, ROLE_NAME_LIMIT)).toBeNull()
    expect(validName('n'.repeat(64), false, ROLE_NAME_LIMIT)).toBe('n'.repeat(64))
    expect(nameRule()).toBe('Use 1 to 120 characters without control characters.')
    // After it: any length, also 5,000 bytes that are not ASCII, and a role of 1,000 characters.
    const long = 'n'.repeat(5000)
    expect(validName(long, true)).toBe(long)
    const wide = 'é'.repeat(2500)
    expect(new TextEncoder().encode(wide).length).toBe(5000)
    expect(validName(wide, true)).toBe(wide)
    expect(validName('🚲'.repeat(1250), true)).toBe('🚲'.repeat(1250))
    expect(channelName(long, [], undefined, true)).toBe(long)
    expect(validName('r'.repeat(1000), true, ROLE_NAME_LIMIT)).toBe('r'.repeat(1000))
    expect(nameRule(true)).toBe('Use a name without control characters.')
    // Never empty, never only spaces, never a control character, whatever the length.
    for (const name of ['', ' ', '\t \n', 'a\u0085b', 'a\u0007b', '\ud800', 'n'.repeat(4999) + '\u0000']) {
      expect(validName(name, true)).toBeNull()
    }
    expect(validName(`  ${long}  `, true)).toBe(long)
  })

  it('says in plain words that a server without long names refused the name', () => {
    expect(permissionTrouble({ code: 'invalid_name' })).toBe(NAME_REFUSED)
    expect(permissionTrouble({ code: 'name_unavailable' })).toBe('Choose a different name.')
  })
})
