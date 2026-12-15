import { describe, expect, it } from 'vitest'
import { channelName, validName, visibleChannels, type GroupSummary } from '../src/ui/groups/contract'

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
})
