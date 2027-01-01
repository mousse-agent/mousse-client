import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import { GROUP_PERMISSION_METHODS, type GroupInfo, type Session } from '../../src/ui/groups/contract'
import { GroupSheet } from '../../src/ui/groups/GroupSheet'
import { nativeGroups } from '../../src/ui/groups/native'
import type { Directory } from '../../src/ui/groups/useGroups'
import { wholePage } from './whole'

// The app's own way to the phone's engine, with what it can do today: say who can read a channel, or not even that.
const engine = vi.hoisted(() => ({ audienceV1: true, asked: [] as string[], answer: (_method: string, _input: unknown): unknown => undefined }))
const plugin = vi.hoisted(() => ({
  hostedSession: async () => ({ profileId: 'p', sessionId: 'linked', pending: null, audienceV1: engine.audienceV1 }),
  hostedRequest: async ({ method, inputJson }: { method: string; inputJson: string }) => {
    engine.asked.push(method)
    return engine.answer(method, JSON.parse(inputJson))
  },
  addListener: async () => ({ remove: async () => {} }), removeAllListeners: async () => {},
  hostedWatch: async () => ({}), hostedUnwatch: async () => {},
}))
vi.mock('@capacitor/core', async original => ({
  ...await original<typeof import('@capacitor/core')>(),
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android' },
  registerPlugin: () => plugin,
}))

const group: GroupInfo = {
  groupId: 'club', name: 'Club', revision: '8', myMemberId: 'jo', role: 'owner', membersCanAddChannels: true, membersCanInvite: true, retentionDays: 30,
  members: [{ memberId: 'jo', name: 'Jo', role: 'owner' }, { memberId: 'sam', name: 'Sam', role: 'member' }],
  bots: [{ botId: 'scout', name: 'Scout', ownerMemberId: 'sam', online: true }],
  channels: [{ channelId: 'd', name: 'design', isGeneral: false, unread: 0 }],
}
const channel = { ...group.channels[0]!, groupId: 'club', revision: '8', memberIds: ['jo', 'sam'], botIds: ['scout'], canManage: true, adminsOnly: false, muted: false }
const place = { groupId: 'club', channelId: 'd' }

beforeEach(() => {
  Object.assign(engine, { audienceV1: true, asked: [], answer: (method: string, input: { clientMessageId?: string }) => {
    if (method === 'groups.info') return group
    if (method === 'groups.channels.info') return channel
    if (method === 'groups.open') return wholePage({ ...place, messages: [{ messageId: 'm1', sequence: '1', memberId: 'sam', text: 'Hello Jo' }] })
    if (method === 'groups.audience') return { ...place, revision: '8', open: false, bots: [{ botId: 'scout', name: 'Scout', ownerMemberId: 'sam' }],
      readers: [{ memberId: 'jo', name: 'Jo', because: ['member'] }, { memberId: 'sam', name: 'Sam', because: ['member', 'botOwner'] }] }
    if (method === 'groups.send') return { ...place, clientMessageId: input.clientMessageId, messageId: 'm2', sequence: '2' }
    throw Object.assign(new Error(), { code: 'unsupported' })
  } })
})
afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
})

async function directory(more: object = {}): Promise<Directory> {
  const session = (await nativeGroups(true)!.session()) as Session
  return { session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group], status: 'ready', current: () => true, canWrite: () => false,
    refresh: () => {}, revalidate: async () => undefined, ...more } as Directory
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
/** No private or permission call but the audience of a channel ever reached the engine. */
const nothingElse = () => expect(engine.asked.filter(method => (GROUP_PERMISSION_METHODS as readonly string[]).includes(method) && method !== 'groups.audience')).toEqual([])

describe('with what the phone’s engine can do today', () => {
  it.each([true, false])('a channel shows no lock, private conversation, request or approval (readers known: %s)', async audienceV1 => {
    engine.audienceV1 = audienceV1
    render(<ChannelScreen directory={await directory()} summary={group} target={place} show={() => {}} reload={() => {}} />)
    await screen.findByText('Hello Jo')
    await settle()
    // Who can read it is in the channel's info, not over its chat.
    expect(screen.queryByText(/an read/)).toBeNull()
    expect(screen.queryByRole('button', { name: /private/i })).toBeNull()
    expect(screen.queryByRole('region', { name: /needs your OK/ })).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: /^Select message/ })[0]!)
    expect(screen.getByRole('button', { name: 'Copy' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Ask privately' })).toBeNull()
    nothingElse()
    expect(engine.asked.includes('groups.audience')).toBe(false)
  })

  it.each([true, false])('a channel’s info says who can read it where the engine can (readers known: %s)', async audienceV1 => {
    engine.audienceV1 = audienceV1
    render(<GroupSheet directory={await directory()} summary={group} target={place} create={vi.fn()} show={() => {}} reload={() => {}} />)
    await screen.findByRole('switch', { name: 'Mute notifications' })
    await settle()
    if (audienceV1) expect(screen.getByRole('button', { name: /Can read/ }).textContent).toBe('Can read: you, Scout and Sam, and people added later')
    else expect(screen.queryByText(/an read/)).toBeNull()
    nothingElse()
    expect(engine.asked.includes('groups.audience')).toBe(audienceV1)
  })

  it('still sends to the channel as before, with the picked bot', async () => {
    const sent: unknown[] = []
    const answer = engine.answer
    engine.answer = (method, input) => { if (method === 'groups.send') sent.push(input); return answer(method, input) }
    render(<ChannelScreen directory={await directory()} summary={group} target={place} show={() => {}} reload={() => {}} />)
    const box = await screen.findByRole('textbox', { name: 'Message' })
    fireEvent.change(box, { target: { value: '@', selectionStart: 1 } })
    fireEvent.click(await screen.findByRole('option', { name: /Tag Scout/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(sent).toEqual([expect.objectContaining({ text: '@Scout', mentions: ['scout'] })]))
    nothingElse()
  })

  it('Group info has no roles, bot sheets or adding a bot', async () => {
    render(<GroupSheet directory={await directory()} summary={group} target={{ groupId: 'club' }} create={vi.fn()} show={() => {}} reload={() => {}} />)
    await screen.findByText('Members can add channels')
    await settle()
    for (const name of ['Roles', 'What bots can do']) expect(screen.queryByRole('region', { name })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add your bot' })).toBeNull()
    nothingElse()
  })
})
