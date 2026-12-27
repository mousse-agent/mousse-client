// Group messages no server confirmed yet, across the end of the app, a sign-out and lost access. A made-up server and the
// phone's secure storage stay, and each `start` loads the app anew: nothing of its memory is left.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Changed, GroupInfo, GroupsSource, Message, Request, Send } from '../../src/ui/groups/contract'
import { atlas } from './atlas'

const phone = vi.hoisted(() => ({
  /** Secure storage, and all other places a value of the app can go to. */
  disk: new Map<string, string>(), plain: new Map<string, string>(),
  /** What happened, in order. */
  did: [] as string[],
  broken: { set: false, settle: false, remove: false, read: false },
  /** The next save waits until this ends. */
  slow: undefined as Promise<void> | undefined,
}))
vi.mock('@aparajita/capacitor-secure-storage', () => ({
  SecureStorage: {
    keys: async () => [...phone.disk.keys()],
    getKeyPrefix: async () => 'prefix_',
    getItem: async (key: string) => {
      if (phone.broken.read) throw new Error('locked')
      return phone.disk.get(key) ?? null
    },
    setItem: async (key: string, value: string) => {
      await phone.slow
      if (phone.broken.set) throw new Error('full')
      phone.disk.set(key, value)
      phone.did.push('saved')
    },
    removeItem: async (key: string) => {
      if (phone.broken.remove) throw new Error('locked')
      phone.disk.delete(key)
    },
  },
}))
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: phone.plain.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => { phone.plain.set(key, value) },
    remove: async ({ key }: { key: string }) => { phone.plain.delete(key) },
    keys: async () => ({ keys: [...phone.plain.keys()] }),
  },
}))
vi.mock('@capacitor/core', async original => {
  const real = await original<typeof import('@capacitor/core')>()
  return {
    ...real,
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => false, getPlatform: () => 'android', convertFileSrc: (path: string) => path },
    registerPlugin: (name: string, ...rest: [never]) => (name !== 'MousseStorage' ? real.registerPlugin(name, ...rest) : {
      settle: async ({ key }: { key: string }) => {
        if (phone.broken.settle || !phone.disk.has(key.replace('prefix_', ''))) throw new Error('storage_unavailable')
        phone.did.push('settled')
      },
    }),
  }
})

const PREFIX = 'mousse.groups.unsent.v1.'
const saved = () => [...phone.disk].filter(([key]) => key.startsWith(PREFIX)).map(([, text]) => JSON.parse(text) as { input: Send; held?: true })
/** As an earlier run of the app left one behind. */
function leave(text: string, more: { channelId?: string; order?: number; owner?: string; held?: true; maybe?: true; myMemberId?: string } = {}) {
  const { channelId = 'g', order = 1, owner = 'one', myMemberId = 'mina', ...rest } = more
  const clientMessageId = [...text].map(letter => letter.charCodeAt(0).toString(16)).join('').padEnd(32, '0').slice(0, 32)
  const input = { groupId: 'atlas', channelId, clientMessageId, createdAt: 1_700_000_000_000 + order, text, mentions: [] }
  phone.disk.set(`${PREFIX}${owner}.${clientMessageId}`, JSON.stringify({ input, myMemberId, groupName: 'Atlas', channelName: channelId === 'g' ? 'general' : 'plans', order, ...rest }))
  return input
}

/** The server and, as the Groups client of the phone, what it knows of its own sends. They outlive the app. */
function world() {
  const group = (): GroupInfo => ({ ...atlas(), channels: [
    { channelId: 'g', name: 'general', isGeneral: true, unread: 0 }, { channelId: 'p', name: 'plans', isGeneral: false, unread: 0 },
  ] })
  const state = {
    owner: 'one' as string | undefined, session: 's1', groups: [group()], adminsOnly: false, offline: false,
    taken: [] as (Message & { input: Send })[],
  }
  const sends: Send[] = []
  /** The next calls of a method, instead of the usual answer. */
  const next: Record<string, ((input: Send, usual: () => Promise<unknown>) => Promise<unknown>)[]> = {}
  function take(input: Send) {
    const known = state.taken.find(message => message.input.clientMessageId === input.clientMessageId)
    if (known && JSON.stringify(known.input) !== JSON.stringify(input)) throw { code: 'id_conflict' }
    const row = known ?? { messageId: `m-${input.clientMessageId}`, sequence: String(state.taken.length + 1), memberId: 'mina', text: input.text, input }
    if (!known) state.taken.push(row)
    return { groupId: input.groupId, channelId: input.channelId, clientMessageId: input.clientMessageId, messageId: row.messageId, sequence: row.sequence }
  }
  async function usual(method: string, input: Send & { clientMessageIds?: string[] }): Promise<unknown> {
    if (state.offline) throw { code: 'offline' }
    if (method === 'groups.list') return { groups: structuredClone(state.groups) }
    const found = state.groups.find(({ groupId }) => groupId === input.groupId)
    if (!found) throw { code: 'access_denied' }
    if (method === 'groups.info') return structuredClone(found)
    const channel = found.channels.find(({ channelId }) => channelId === input.channelId)
    if (!channel) throw { code: 'not_found' }
    if (method === 'groups.send') return take(input)
    if (method === 'groups.open') {
      const messages = state.taken.filter(message => message.input.channelId === input.channelId).map(({ input: sent, ...message }) =>
        ({ ...message, ...(input.clientMessageIds?.includes(sent.clientMessageId) ? { clientMessageId: sent.clientMessageId } : {}) }))
      return { groupId: 'atlas', channelId: input.channelId, head: String(state.taken.length), messages }
    }
    return { ...channel, groupId: found.groupId, revision: found.revision, memberIds: found.members.map(({ memberId }) => memberId), botIds: [], canManage: false, adminsOnly: state.adminsOnly, muted: false }
  }
  const request = ((method: string, input: Send) => {
    if (method === 'groups.send') {
      sends.push(structuredClone(input))
      phone.did.push('sent')
    }
    const planned = next[method]?.shift()
    return planned ? planned(input, () => usual(method, input)) : usual(method, input)
  }) as unknown as Request
  let changed!: (event: Changed) => void, reset!: () => void
  const source: GroupsSource = {
    async session() {
      if (!state.owner) throw { code: 'closed' }
      const { session } = state
      // A request of a sign-in that ended has no answer but this.
      return { profileId: state.owner, sessionId: session, owner: state.owner, writable: true, chat: true,
        request: ((method: string, input: never) => (state.session === session ? request(method as never, input) : Promise.reject({ code: 'closed' }))) as Request }
    },
    listen: async (notify, signedIn) => { changed = notify; reset = signedIn; return () => {} },
  }
  return { state, sends, next, source, listAgain: () => changed({ groupId: '', reason: 'discovery' } as Changed), signInChanged: () => reset() }
}
type World = ReturnType<typeof world>

/** The app starts, with nothing in memory. */
async function start({ source, listAgain, signInChanged, state }: World) {
  vi.resetModules()
  const rtl = await import('@testing-library/react')
  const { GroupsTree } = await import('../../src/ui/groups/GroupsTree')
  const { useGroups } = await import('../../src/ui/groups/useGroups')
  await import('../../src/ui/groups/ChannelScreen')
  function Groups() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  rtl.render(<Groups />)
  const { act, fireEvent, screen, waitFor } = rtl
  const settle = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 5)) })
  const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
  end = async () => { rtl.cleanup(); await new Promise(resolve => setTimeout(resolve, 0)) }
  await settle()
  return {
    screen, waitFor, settle, box, press, act,
    async open(name = 'general') {
      await waitFor(() => expect(screen.getAllByLabelText(`Open #${name}`)[0]).toBeVisible())
      await act(async () => { fireEvent.click(screen.getAllByLabelText(`Open #${name}`)[0]) })
      await settle()
    },
    type: (text: string) => { fireEvent.change(box(), { target: { value: text } }) },
    async send(text: string) {
      fireEvent.change(box(), { target: { value: text } })
      await press('Send')
      await settle()
    },
    rows: () => [...document.querySelectorAll('.mg-msg__text')].map(row => row.textContent),
    listAgain: async () => { await act(async () => listAgain()); await settle() },
    /** Signs out, or in as `owner`. */
    async signIn(owner?: string, at?: 'now') {
      state.owner = owner
      state.session += '+'
      await act(async () => signInChanged())
      if (!at) await settle()
    },
  }
}
let end: (() => Promise<void>) | undefined
const lose = (code: string) => async () => { throw { code } }
const never = () => new Promise(() => {})
function gate() {
  let go!: () => void
  const until = new Promise<void>(resolve => { go = resolve })
  return { until, go }
}
/** The app ends while the send is on its way (`never`), or after it failed. */
const restart = async (server: World) => { await end!(); return start(server) }

let server: World
beforeEach(() => {
  phone.disk.clear(); phone.plain.clear(); phone.did.length = 0; phone.slow = undefined
  Object.assign(phone.broken, { set: false, settle: false, remove: false, read: false })
  server = world()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => { await end?.(); localStorage.clear(); vi.restoreAllMocks() })

describe('before the first attempt', () => {
  it('saves the whole message on the disk, and only then empties the box and sends it', async () => {
    const app = await start(server), save = gate()
    await app.open()
    phone.slow = save.until
    server.next['groups.send'] = [never]
    await app.send('See you at ten')
    expect(app.box()).toHaveValue('See you at ten')
    expect(phone.did).toEqual([])
    save.go()
    await app.settle()
    expect(phone.did).toEqual(['saved', 'settled', 'sent'])
    expect(app.box()).toHaveValue('')
    expect(saved().map(({ input }) => input)).toEqual(server.sends)
    expect(server.sends[0]).toEqual({ groupId: 'atlas', channelId: 'g', clientMessageId: expect.stringMatching(/^[0-9a-f]{32}$/), createdAt: expect.any(Number), text: 'See you at ten', mentions: [] })
  })

  it('has its words nowhere but in secure storage', async () => {
    const app = await start(server)
    await app.open()
    server.next['groups.send'] = [never]
    await app.send('See you at ten')
    expect([...phone.disk.keys()]).toEqual([`${PREFIX}one.${server.sends[0].clientMessageId}`])
    expect(JSON.stringify([...phone.plain, ...Object.entries(localStorage), ...Object.entries(sessionStorage)])).not.toContain('See you')
  })

  it.each(['set', 'settle'] as const)('says so when it can not be saved (%s), sends nothing and leaves the words in the box', async step => {
    const app = await start(server)
    await app.open()
    phone.broken[step] = true
    await app.send('See you at ten')
    expect(app.screen.getByText('Couldn’t save this message on your phone, so it wasn’t sent. Try again.')).toBeVisible()
    expect(app.box()).toHaveValue('See you at ten')
    expect(server.sends).toEqual([])
    // Nor later: nothing of it stays behind.
    phone.broken[step] = false
    expect(saved()).toEqual([])
    const again = await restart(server)
    await again.open()
    expect(server.sends).toEqual([])
    expect(again.rows()).toEqual([])
  })

  it('sends one message for two taps while it is saved, and keeps what is written meanwhile', async () => {
    const app = await start(server), save = gate()
    await app.open()
    phone.slow = save.until
    app.type('First')
    await app.press('Send')
    await app.press('Send')
    app.type('First and then')
    save.go()
    await app.settle()
    expect(server.sends.map(({ text }) => text)).toEqual(['First'])
    expect(app.box()).toHaveValue('and then')
  })

  it('does not send what was saved while the person signed out, until they are back', async () => {
    const app = await start(server), save = gate()
    await app.open()
    phone.slow = save.until
    app.type('Mine')
    await app.press('Send')
    await app.signIn('two')
    save.go()
    await app.settle()
    await app.open()
    expect(app.rows()).toEqual([])
    expect(app.box()).toHaveValue('')
    expect(server.sends).toEqual([])
    await app.signIn('one')
    expect(server.sends.map(({ text }) => text)).toEqual(['Mine'])
  })

  it('holds what was saved while the channel was taken away', async () => {
    const app = await start(server), save = gate()
    await app.open('plans')
    phone.slow = save.until
    app.type('Too late')
    await app.press('Send')
    server.state.groups[0].channels.pop()
    server.next['groups.open'] = [lose('access_denied')]
    await app.listAgain()
    save.go()
    await app.settle()
    expect(server.sends).toEqual([])
    expect(saved()).toHaveLength(1)
    await restart(server)
    expect(server.sends).toEqual([])
  })
})

describe('after the app ended', () => {
  it.each([['the request was lost', async () => never()], ['the answer was lost', async (_: Send, usual: () => Promise<unknown>) => { await usual(); return never() }]] as const)(
    'sends the same message again by itself, and the channel has it once: %s', async (_, answer) => {
      const app = await start(server)
      await app.open()
      server.next['groups.send'] = [answer]
      await app.send('On my way')
      const again = await restart(server)
      await again.open()
      expect(server.sends).toHaveLength(2)
      expect(server.sends[1]).toEqual(server.sends[0])
      expect(server.state.taken).toHaveLength(1)
      expect(again.rows()).toEqual(['On my way'])
      expect(again.screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      expect(saved()).toEqual([])
      // Nothing is left to send.
      await restart(server)
      expect(server.sends).toHaveLength(2)
    })

  it('waits for the list of the Groups, and tries again with the next one when the send does not get through', async () => {
    const input = leave('On my way')
    server.state.offline = true
    const app = await start(server)
    expect(server.sends).toEqual([])
    server.state.offline = false
    server.next['groups.send'] = [lose('timeout')]
    await app.listAgain()
    expect(server.sends).toEqual([input])
    expect(saved()).toEqual([expect.objectContaining({ input })])
    await app.listAgain()
    expect(server.sends).toEqual([input, input])
    expect(saved()).toEqual([])
  })

  it('sends those of a channel in their order, each after the one before, and other channels at the same time', async () => {
    // In storage in another order than they were written.
    const [third, first, other, second] = [leave('Three', { order: 3 }), leave('One', { order: 1 }), leave('Plans', { channelId: 'p', order: 4 }), leave('Two', { order: 2 })]
    const answer = gate()
    server.next['groups.send'] = [async (_, usual) => { await answer.until; return usual() }]
    const app = await start(server)
    expect(server.sends).toEqual([first, other])
    answer.go()
    await app.settle()
    expect(server.sends).toEqual([first, other, second, third])
    expect(server.state.taken.map(({ text }) => text)).toEqual(['Plans', 'One', 'Two', 'Three'])
    expect(saved()).toEqual([])
  })

  it('does not go on to the next one while the one before did not get through', async () => {
    leave('One', { order: 1 }); leave('Two', { order: 2 })
    server.next['groups.send'] = [lose('timeout')]
    await start(server)
    expect(server.sends.map(({ text }) => text)).toEqual(['One'])
    expect(saved()).toHaveLength(2)
  })

  it('takes a match in the history for the receipt', async () => {
    const app = await start(server)
    await app.open()
    server.next['groups.send'] = [async (_, usual) => { await usual(); return never() }]
    await app.send('Seen')
    expect(saved()).toHaveLength(1)
    await app.act(async () => server.listAgain())
    const { fireEvent } = await import('@testing-library/react')
    await app.act(async () => { fireEvent.click(app.screen.getAllByRole('button', { name: /^(Back|Close)/ })[0]) })
    await app.open()
    expect(app.rows()).toEqual(['Seen'])
    expect(saved()).toEqual([])
    expect(server.sends).toHaveLength(1)
  })

  it('keeps the same words another of their devices sent apart', async () => {
    const input = leave('OK')
    server.state.taken.push({ messageId: 'other', sequence: '1', memberId: 'mina', text: 'OK', input: { ...input, clientMessageId: 'f'.repeat(32) } })
    server.next['groups.send'] = [never]
    const app = await start(server)
    await app.open()
    expect(app.rows()).toEqual(['OK', 'OK'])
    expect(saved()).toHaveLength(1)
  })
})

describe('a refused message', () => {
  it.each(['id_conflict', 'invalid_input', 'too_large'])('waits for its writer, also after a restart, and Retry sends it as it was: %s', async code => {
    const app = await start(server)
    await app.open()
    server.next['groups.send'] = [lose(code)]
    await app.send('Hold this')
    expect(saved()[0].held).toBe(true)
    const again = await restart(server)
    await again.open()
    expect(server.sends).toHaveLength(1)
    expect(again.rows()).toEqual(['Hold this'])
    await again.press('Retry')
    await again.settle()
    expect(server.sends[1]).toEqual(server.sends[0])
    expect(saved()).toEqual([])
  })

  it('goes by itself again after a restart once its writer pressed Retry', async () => {
    leave('Hold this', { held: true })
    const app = await start(server)
    await app.open()
    server.next['groups.send'] = [never]
    await app.press('Retry')
    await app.settle()
    expect(saved()[0].held).toBeUndefined()
    await restart(server)
    expect(server.sends).toHaveLength(2)
  })

  it('is gone from the phone once removed, and stays with the reason when that fails', async () => {
    leave('Hold this', { held: true })
    const app = await start(server)
    await app.open()
    phone.broken.remove = true
    await app.press('Remove')
    await app.settle()
    expect(app.screen.getByRole('alert')).toHaveTextContent('Couldn’t remove it')
    expect(app.rows()).toEqual(['Hold this'])
    phone.broken.remove = false
    await app.press('Remove')
    await app.settle()
    expect(app.rows()).toEqual([])
    expect(saved()).toEqual([])
  })

  it('sends nothing where only admins post now, and offers Copy', async () => {
    leave('For all')
    Object.assign(server.state.groups[0], { role: 'member', members: [{ memberId: 'mina', name: 'Mina', role: 'member' }, { memberId: 'jo', name: 'Jo', role: 'owner' }] })
    server.state.adminsOnly = true
    const app = await start(server)
    await app.open()
    expect(server.sends).toEqual([])
    expect(app.rows()).toEqual(['For all'])
    expect(app.screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(app.screen.getByRole('button', { name: 'Copy' })).toBeVisible()
    server.state.adminsOnly = false
    await app.listAgain()
    expect(server.sends).toHaveLength(1)
  })
})

describe('whose it is', () => {
  it('is neither shown nor sent for another account, and goes on once its own is back', async () => {
    const input = leave('From one')
    server.state.owner = 'two'
    const app = await start(server)
    await app.open()
    expect(app.rows()).toEqual([])
    expect(app.screen.queryByText('Unsent messages')).toBeNull()
    expect(server.sends).toEqual([])
    await app.signIn('one')
    expect(server.sends).toEqual([input])
  })

  it('is not sent when the person signs out while access is checked', async () => {
    leave('From one')
    const access = gate()
    server.next['groups.channels.info'] = [async (_, usual) => { await access.until; return usual() }]
    const app = await start(server)
    await app.signIn('two', 'now')
    access.go()
    await app.settle()
    expect(server.sends).toEqual([])
    expect(saved()).toHaveLength(1)
    // Nor does the one who signed in see any of it.
    await app.open()
    expect(app.box()).toHaveValue('')
    expect(app.rows()).toEqual([])
  })

  it('is not sent once the channel refuses the person, and is theirs to copy or remove there', async () => {
    leave('Kept words')
    server.next['groups.channels.info'] = Array(4).fill(lose('access_denied'))
    server.next['groups.open'] = Array(4).fill(lose('access_denied'))
    const app = await start(server)
    await app.open()
    expect(server.sends).toEqual([])
    expect(app.screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('Kept words')
    phone.broken.remove = true
    await app.press('Remove')
    await app.settle()
    expect(app.screen.getByText('Couldn’t remove the message from this phone. Try again.')).toBeVisible()
    expect(saved()).toHaveLength(1)
    phone.broken.remove = false
    await app.press('Remove')
    await app.settle()
    expect(saved()).toEqual([])
    expect(app.screen.queryByRole('textbox')).toBeNull()
  })

  it.each(['channel', 'Group'])('is not sent once its %s is not listed any more, and is theirs to copy or remove below the Groups', async gone => {
    leave('Kept words', { channelId: 'p' })
    if (gone === 'channel') server.state.groups[0].channels.pop()
    else server.state.groups.pop()
    const app = await start(server)
    expect(server.sends).toEqual([])
    expect(saved()).toHaveLength(1)
    await app.act(async () => { app.screen.getByRole('button', { name: /^Unsent messages/ }).click() })
    expect(app.screen.getByText('Kept words')).toBeVisible()
    expect(app.screen.getByText('Atlas · #plans')).toBeVisible()
    expect(app.screen.getByRole('button', { name: 'Copy' })).toBeVisible()
    phone.broken.remove = true
    await app.press('Remove')
    await app.settle()
    expect(app.screen.getByText('Couldn’t remove the message from this phone. Try again.')).toBeVisible()
    expect(app.screen.getByText('Kept words')).toBeVisible()
    phone.broken.remove = false
    await app.press('Remove')
    await app.settle()
    expect(app.screen.queryByText('Kept words')).toBeNull()
    expect(saved()).toEqual([])
  })

  it('never goes under a new membership, nor holds back what is written there', async () => {
    leave('Under the old one', { myMemberId: 'before' })
    const app = await start(server)
    await app.open()
    expect(app.rows()).toEqual([])
    await app.send('Under the new one')
    expect(server.sends.map(({ text }) => text)).toEqual(['Under the new one'])
    expect(app.rows()).toEqual(['Under the new one'])
    expect(saved().map(({ input }) => input.text)).toEqual(['Under the old one'])
    const again = await restart(server)
    expect(server.sends).toHaveLength(1)
    expect(again.screen.getByRole('button', { name: /^Unsent messages/ })).toHaveTextContent('1')
  })

  it('stays while its Group can not be reached, and is not called lost', async () => {
    leave('Later')
    server.state.groups[0].unreachable = 'timeout'
    const app = await start(server)
    expect(app.screen.queryByText('Unsent messages')).toBeNull()
    expect(server.sends).toEqual([])
    expect(saved()).toHaveLength(1)
  })
})

it('says so of a message that does not open, sends the others, and lets go of it only when asked', async () => {
  const input = leave('Whole')
  phone.disk.set(`${PREFIX}one.broken`, '{"input":')
  const app = await start(server)
  expect(server.sends).toEqual([input])
  await app.act(async () => { app.screen.getByRole('button', { name: /^Unsent messages/ }).click() })
  expect(app.screen.getByText('A message can’t be read right now. Restart the phone, then look again.')).toBeVisible()
  expect(phone.disk.has(`${PREFIX}one.broken`)).toBe(true)
  await app.press('Remove')
  await app.settle()
  expect(phone.disk.has(`${PREFIX}one.broken`)).toBe(false)
})
