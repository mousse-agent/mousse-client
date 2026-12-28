import { describe, expect, it, vi } from 'vitest'
import type { GroupPermissionMethod } from '../src/ui/groups/groupPermissions'
import { privateClient, privatelyOffered } from '../src/ui/groups/privateClient'

const NATIVE = ['channels', 'list', 'start', 'open', 'history', 'send', 'people', 'preview', 'status'].map(one => `groups.private.${one}`)

/** The phone's client as its authors describe it: Club with two channels, and one private conversation under a message of #dev. */
function client() {
  const audience = (version = 1) => ({
    version, everyone: false, laterReadEarlier: false, bots: [{ botId: 'scout', name: 'Scout' }],
    readers: [{ memberId: 'jo', name: 'Jo', why: 'you' }, { memberId: 'sam', name: 'Sam', why: 'group_owner' }],
  })
  const row = { groupId: 'club', channelId: 'dev', conversationId: 'c1', startedBy: 'jo', under: 'm1', audience: audience(), head: '2', count: 2, unread: 1, floor: '0', sealedUnder: 'k1',
    repliers: [{ memberId: 'jo' }, { memberId: 'sam', botId: 'scout' }], last: { memberId: 'sam', botId: 'scout', text: 'the words' } }
  const state = {
    channels: { groupId: 'club', memberId: 'jo', ownerId: 'sam', channelIds: ['dev', 'ops'] } as Record<string, unknown>,
    rows: { dev: [row], ops: [] } as Record<string, any[]>, extra: {} as Record<string, unknown>,
    page: { conversationId: 'c1', audienceVersion: 1, excludedThrough: '0', page: { groupId: 'club', channelId: 'dev', head: '2', floor: '0', messages: [{ messageId: 'p1', sequence: '1', memberId: 'jo', text: 'Hi' }, { messageId: 'p2', sequence: '2', memberId: 'sam', botId: 'scout', text: 'Hello' }] } } as any,
    done: new Map<string, any>(), lose: 'none' as 'none' | 'before' | 'after', whileRead: () => {}, preview: audience(), edits: [] as unknown[],
  }
  const asked: { method: string; input: any }[] = []
  const send = vi.fn(async (method: string, input: any): Promise<any> => {
    asked.push({ method, input })
    const what = method.replace('groups.private.', '')
    if (what === 'channels') return structuredClone(state.channels)
    if (what === 'list') return structuredClone({ conversations: state.rows[input.channelId], ...state.extra })
    if (what === 'preview') return structuredClone(state.preview)
    if (what === 'status') return structuredClone(state.done.get(input.opId) ?? null)
    if (what === 'open' || what === 'history') { const page = structuredClone(state.page); state.whileRead(); return page }
    if (what.startsWith('drafts.')) return { edits: structuredClone(state.edits) }
    if (state.lose === 'before') throw { code: 'unavailable' }
    const opId = input.opId ?? input.clientMessageId, conversationId = input.conversationId ?? 'c2'
    if (what === 'start') state.rows.dev!.push({ ...structuredClone(row), conversationId, under: input.under, repliers: [{ memberId: 'jo' }], count: 1, head: '1', unread: 0, last: undefined })
    if (what === 'people') state.rows.dev![0].audience = { ...audience(2), readers: [...audience().readers, { memberId: 'kim', name: 'Kim', why: 'chosen' }] }
    state.done.set(opId, { intent: { kind: what, input: structuredClone(input) }, conversationId,
      ...(what === 'people' ? {} : { receipt: { groupId: 'club', channelId: 'dev', clientMessageId: opId, messageId: 'new', sequence: '3' } }) })
    if (state.lose === 'after') throw { code: 'timeout' }
    return structuredClone(state.done.get(opId))
  })
  return { state, asked, times: (what: string) => asked.filter(one => one.method === `groups.private.${what}`).length, ...privateClient(send as never) }
}
const place = { groupId: 'club', conversationId: 'c1' }
const words = { clientMessageId: 'op1', text: 'Hi', mentions: ['scout'], audienceVersion: 1 }
const starting = { groupId: 'club', channelId: 'dev', under: 'm9', memberIds: [], botIds: ['scout'], ...words }
const code = (value: string) => ({ code: value })

describe('what is offered', () => {
  const offers = (group: string[], { built = NATIVE, watched = true } = {}) => privatelyOffered(group, built, watched)
  it('is all of it or nothing: each of the nine calls, from the build and from the Group', () => {
    expect(NATIVE.length).toBe(9)
    expect(offers(NATIVE)('groups.private.list')).toBe(true)
    for (const gone of NATIVE) {
      const others = NATIVE.filter(one => one !== gone)
      expect(offers(others)('groups.private.list'), gone).toBe(false)
      expect(offers(NATIVE, { built: others })('groups.private.open'), gone).toBe(false)
    }
  })
  it('is nothing without a live watch', () => expect(offers(NATIVE, { watched: false })('groups.private.list')).toBe(false))
  it('says nothing of drafts, or of other calls', () => {
    expect(offers([])('groups.private.drafts.list')).toBe(true)
    expect(offers([])('groups.roles.list')).toBe(true)
  })
})

describe('the list', () => {
  it('asks each channel the client names, once, and gives the counts as they are', async () => {
    const one = client()
    const { conversations } = await one.request('groups.private.list', { groupId: 'club' }) as { conversations: any[] }
    expect(one.asked.map(({ method, input }) => [method, input.channelId])).toEqual([['groups.private.channels', undefined], ['groups.private.list', 'dev'], ['groups.private.list', 'ops']])
    expect(conversations).toMatchObject([{ conversationId: 'c1', count: 2, unread: 1, repliers: [{ memberId: 'jo' }, { memberId: 'sam', botId: 'scout' }] }])
  })
  it('passes on neither the last words nor anything the contract does not name', async () => {
    const answer = await client().request('groups.private.list', { groupId: 'club', channelId: 'dev' })
    expect(JSON.stringify(answer)).not.toMatch(/the words|floor|sealedUnder/)
  })
  it.each([
    ['only a part', (s: any) => { s.extra = { partial: true } }],
    ['more to come', (s: any) => { s.extra = { next: 'x' } }],
    ['another channel', (s: any) => { s.rows.dev[0].channelId = 'ops' }],
    ['another Group', (s: any) => { s.channels.groupId = 'other' }],
    ['the same one twice', (s: any) => { s.rows.dev.push(s.rows.dev[0]) }],
    ['readers without the person', (s: any) => { s.rows.dev[0].audience.readers.shift() }],
    ['readers without the Group’s owner', (s: any) => { s.rows.dev[0].audience.readers.pop() }],
    ['readers not confirmed', (s: any) => { s.rows.dev[0].audience.unconfirmed = true }],
    ['more unread than there are', (s: any) => { s.rows.dev[0].unread = 3 }],
    ['more than were ever sent', (s: any) => { s.rows.dev[0].count = 3 }],
    ['a floor above the head', (s: any) => { s.rows.dev[0].floor = '3' }],
    ['no word of where the reading starts', (s: any) => { delete s.rows.dev[0].floor }],
  ])('is no answer with %s', async (_, spoil) => {
    const one = client()
    spoil(one.state)
    await expect(one.request('groups.private.list', { groupId: 'club', channelId: 'dev' })).rejects.toEqual(code('cannot_check'))
  })
  it('does not ask for a channel the client does not name', async () => {
    const one = client()
    await expect(one.request('groups.private.list', { groupId: 'club', channelId: 'secret' })).rejects.toEqual(code('not_available'))
    expect(one.times('list')).toBe(0)
  })
})

describe('reading one', () => {
  it('gives the page', async () => {
    expect(await client().request('groups.private.open', place)).toMatchObject({ channelId: 'dev', head: '2', messages: [{ messageId: 'p1' }, { messageId: 'p2' }] })
  })
  it('only its mark of what is unread may change meanwhile', async () => {
    const one = client()
    one.state.whileRead = () => { one.state.rows.dev![0].unread = 0 }
    await expect(one.request('groups.private.open', place)).resolves.toBeTruthy()
  })
  it('shows nothing when the person was taken out while it was read', async () => {
    const one = client()
    one.state.whileRead = () => { one.state.rows.dev = [] }
    await expect(one.request('groups.private.open', place)).rejects.toEqual(code('not_available'))
  })
  it.each([
    ['read for other readers', (s: any) => { s.page.audienceVersion = 2 }],
    ['of another conversation', (s: any) => { s.page.conversationId = 'c9' }],
    ['with what was said before the person came', (s: any) => { s.page.excludedThrough = '1' }],
    ['from below where the list says the reading starts', (s: any) => { s.rows.dev[0] = { ...s.rows.dev[0], floor: '1', count: 1, unread: 0 } }],
    ['when the floor fell meanwhile', (s: any) => { s.page.page.floor = '1'; s.page.page.messages.shift(); s.rows.dev[0] = { ...s.rows.dev[0], floor: '1', count: 1, unread: 0 }; s.whileRead = () => { s.rows.dev[0].floor = '0' } }],
    ['with a message from before the person came, under a floor that rose', (s: any) => { s.page.excludedThrough = '1'; s.page.page.floor = '1'; s.whileRead = () => { s.rows.dev[0].floor = '1' } }],
    ['with the channel’s own message in it', (s: any) => { s.page.page.messages[0].messageId = 'm1' }],
    ['of another channel', (s: any) => { s.page.page.channelId = 'ops' }],
    ['behind what the list says', (s: any) => { s.page.page.head = '1' }],
    ['with readers that changed meanwhile', (s: any) => { s.whileRead = () => { s.rows.dev[0].audience.version = 2 } }],
  ])('shows nothing %s', async (_, spoil) => {
    const one = client()
    spoil(one.state)
    await expect(one.request('groups.private.open', place)).rejects.toEqual(code('cannot_check'))
  })
})

describe('earlier messages this device cannot decrypt', () => {
  it('are skipped with a floor that rose while it was read, the count still the server’s', async () => {
    const one = client()
    one.state.page.page.floor = '1'
    one.state.page.page.messages.shift()
    one.state.whileRead = () => { one.state.rows.dev![0].floor = '1' }
    expect(await one.request('groups.private.open', place)).toMatchObject({ floor: '1', messages: [{ messageId: 'p2' }] })
  })
  it('may leave an empty page above every message counted', async () => {
    const one = client()
    one.state.page.page.floor = '2'
    one.state.page.page.messages = []
    one.state.whileRead = () => { one.state.rows.dev![0].floor = '2' }
    expect(await one.request('groups.private.open', place)).toMatchObject({ floor: '2', messages: [] })
  })
  it('are listed with a count above what the floor leaves', async () => {
    const one = client()
    one.state.rows.dev![0].floor = '1'
    expect((await one.request('groups.private.list', { groupId: 'club', channelId: 'dev' }) as any).conversations[0]).toMatchObject({ count: 2 })
  })
})

describe('a change', () => {
  it('starts one, and gives it as it is now', async () => {
    const one = client()
    expect(await one.request('groups.private.start', starting)).toMatchObject({ conversation: { conversationId: 'c2', under: 'm9' }, receipt: { messageId: 'new' } })
  })
  it('sends nothing when the readers are others', async () => {
    const one = client()
    one.state.preview.version = 2
    await expect(one.request('groups.private.start', starting)).rejects.toEqual(code('readers_changed'))
    one.state.rows.dev![0].audience.version = 2
    await expect(one.request('groups.private.send', { ...place, ...words })).rejects.toEqual(code('readers_changed'))
    expect(one.times('start') + one.times('send')).toBe(0)
  })
  it('finds what was made when its answer is lost, and never sends twice', async () => {
    const one = client()
    one.state.lose = 'after'
    await expect(one.request('groups.private.send', { ...place, ...words })).resolves.toMatchObject({ messageId: 'new' })
    await expect(one.request('groups.private.send', { ...place, ...words })).resolves.toMatchObject({ messageId: 'new' })
    expect(one.times('send')).toBe(1)
  })
  it('stays unknown when nothing came of it that can be seen', async () => {
    const one = client()
    one.state.lose = 'before'
    await expect(one.request('groups.private.send', { ...place, ...words })).rejects.toEqual(code('unavailable'))
    one.state.lose = 'none'
    await expect(one.request('groups.private.send', { ...place, ...words })).resolves.toMatchObject({ messageId: 'new' })
  })
  it('refuses an ID that was used for other words', async () => {
    const one = client()
    await one.request('groups.private.send', { ...place, ...words })
    await expect(one.request('groups.private.send', { ...place, ...words, text: 'Other' })).rejects.toEqual(code('id_conflict'))
  })
  it('never says that a message was not sent once it was', async () => {
    const one = client()
    await one.request('groups.private.start', starting)
    one.state.rows.dev = []
    await expect(one.request('groups.private.start', starting)).rejects.toEqual(code('unknown'))
    expect(one.times('start')).toBe(1)
  })
  it('adds people, and gives the readers as they are then', async () => {
    const one = client()
    const answer = await one.request('groups.private.people', { ...place, opId: 'op2', audienceVersion: 1, memberIds: ['kim'], botIds: [] })
    expect(answer).toMatchObject({ version: 2, readers: [{ memberId: 'jo' }, { memberId: 'sam' }, { memberId: 'kim' }] })
  })
})

describe('drafts', () => {
  const channel = { groupId: 'club', channelId: 'dev' }
  const draft = (text: string) => ({ locked: true, text, mentions: [], memberIds: [], botIds: ['scout'], audienceVersion: 1 })
  const edit = (opId: string, replaces: string | null, text?: string) => ({ ...channel, opId, replaces, draft: text === undefined ? null : draft(text) })
  it('are what the edits leave, both versions of two devices too', async () => {
    const one = client()
    one.state.edits = [edit('a', null, 'one'), edit('b', 'a', 'phone'), edit('c', 'a', 'desktop'), edit('d', null, 'gone'), edit('e', 'd')]
    expect(await one.request('groups.private.drafts.list', channel)).toMatchObject({ drafts: [{ id: 'b' }, { id: 'c' }] })
  })
  it('are unknown when an edit replaces one that is not there', async () => {
    const one = client()
    one.state.edits = [edit('b', 'a', 'phone')]
    await expect(one.request('groups.private.drafts.list', channel)).rejects.toEqual(code('cannot_check'))
  })
  it('are not saved until the client gives the edit back', async () => {
    await expect(client().request('groups.private.drafts.save', edit('a', null, 'one'))).rejects.toEqual(code('cannot_check'))
  })
})
