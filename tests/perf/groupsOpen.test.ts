import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginGroupsOpen, groupsOpenReport, markGroupsOpen, resetGroupsOpenTraces } from '../../src/perf/groupsOpen'

describe('Groups open timings', () => {
  let clock = 0
  beforeEach(() => {
    resetGroupsOpenTraces()
    clock = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })
  afterEach(() => vi.restoreAllMocks())

  it('records each step once, in ms since the open, under a short id only', () => {
    markGroupsOpen('chat', 'channel-0123456789', 'saved')
    expect(groupsOpenReport()).toEqual([])
    beginGroupsOpen('chat', 'channel-0123456789')
    clock += 4
    markGroupsOpen('chat', 'channel-0123456789', 'saved')
    clock += 800
    markGroupsOpen('chat', 'channel-0123456789', 'details')
    // A later saved draw, or a second live page, keeps the first time.
    markGroupsOpen('chat', 'channel-0123456789', 'saved')
    clock += 500
    markGroupsOpen('chat', 'channel-0123456789', 'messages')
    markGroupsOpen('chat', 'channel-0123456789', 'messages')
    clock += 2
    markGroupsOpen('chat', 'channel-0123456789', 'watch')
    expect(groupsOpenReport()).toEqual(['js groups.chat channel- saved=4ms details=804ms messages=1304ms watch=1306ms'])
  })

  it('keeps chats and Group info apart, and marks only the latest open of each', () => {
    beginGroupsOpen('info', 'group-abcdefgh')
    beginGroupsOpen('chat', 'group-abcdefgh')
    clock += 10
    markGroupsOpen('info', 'group-abcdefgh', 'details')
    beginGroupsOpen('info', 'group-abcdefgh')
    clock += 5
    markGroupsOpen('info', 'group-abcdefgh', 'watch')
    expect(groupsOpenReport()).toEqual([
      'js groups.info group-ab details=10ms',
      'js groups.chat group-ab',
      'js groups.info group-ab watch=5ms',
    ])
  })

  it('keeps only the last ten opens', () => {
    for (let i = 0; i < 25; i++) beginGroupsOpen('chat', `c${String(i).padStart(2, '0')}`)
    const report = groupsOpenReport()
    expect(report).toHaveLength(10)
    expect(report[0]).toBe('js groups.chat c15')
    expect(report[9]).toBe('js groups.chat c24')
  })
})
