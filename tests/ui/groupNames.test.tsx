/**
 * Whom a Group's message names, and how a Group's bots look, by the desktop's rules (mousse/tests/renderer/
 * groupMessageText.test.ts and tests/shared/groupBotFace.test.ts).
 * What goes wrong silently: a chip for somebody the message did not name, or for the wrong one of two; a sentence that
 * copies without its names; and one bot with two faces, on the phone and on the computer, or here and there on the phone.
 */
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Named } from '../../src/ui/groups/GroupChip'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import { GroupSheet } from '../../src/ui/groups/GroupSheet'
import { GroupMessages } from '../../src/ui/groups/GroupMessages'
import { GroupMessageText } from '../../src/ui/groups/GroupMessageText'
import { faceFromBotId, groupBotLook } from '../../src/ui/groups/groupLooks'
import { useBoxNames } from '../../src/ui/groups/groupMentions'
import { ReaderList } from '../../src/ui/groups/Readers'
import { GroupPeople } from '../../src/ui/groups/GroupWho'
import { Roster, roster } from '../../src/ui/groups/Roster'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import { atlas, design } from './atlas'
import { atlasChat } from './atlasChat'
import { atlasPrivate } from './atlasPrivate'
import type { Directory } from '../../src/ui/groups/useGroups'

/** In the Group: bots and people by ID, some with one name or with names that begin alike. */
const NAMES = { t: 'tester', t2: 'tester 2', dev: 'R&D v2.0 (old)', under: 'my_bot_*2*', twin: 'Twin', twin2: 'Twin' }
const GROUP = {
  myMemberId: 'nobody',
  bots: Object.entries(NAMES).map(([botId, name]) => ({ botId, name, ownerMemberId: 'jo', online: true })),
  members: [{ memberId: 'jo', name: 'Jo', role: 'owner' as const }, { memberId: 'mina', name: 'Mína 🌿', role: 'member' as const }],
}
let host: HTMLElement
let draw: ReturnType<typeof render>['rerender']
const view = (text: string, by: 'me' | 'person' | 'bot', ids: readonly string[], people: typeof GROUP) =>
  <Named text={text} by={{ mentions: [...ids] }} people={people}><div className="mg-msg__text"><GroupMessageText text={text} by={by} messageId="m" /></div></Named>
function show(text: string, ids: readonly string[], by: 'me' | 'person' | 'bot' = 'person') {
  cleanup()
  const drawn = render(view(text, by, ids, GROUP))
  host = drawn.container
  draw = drawn.rerender
}
/** What shows, each chip in the words as `<name>` and those after them as `+name`. */
function withChips() {
  const copy = host.cloneNode(true) as HTMLElement
  for (const chip of copy.querySelectorAll('.mg-tag')) {
    const name = chip.querySelector('.mg-tag__name')!.textContent
    chip.replaceWith(chip.closest('.mg-mentions') ? ` +${name}` : `<${name}>`)
  }
  for (const head of copy.querySelectorAll('.m-code__header')) head.remove()
  return copy.textContent!.replace(/\s+/g, ' ').trim()
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it.each<[string, string[], string]>([
  ['@tester hello', ['t'], '<tester> hello'],
  ['hi @tester, (@tester) **@tester** and @tester!', ['t'], 'hi <tester>, (<tester>) <tester> and <tester>!'],
  ['@tester 2 and @tester', ['t', 't2'], '<tester 2> and <tester>'],
  // The bot "tester 2" is here too, but this message does not name it.
  ['@tester 2 and @tester', ['t'], '@tester 2 and <tester>'],
  ['@Jo and @Mína 🌿: ask @R&D v2.0 (old)', ['jo', 'mina', 'dev'], '<Jo> and <Mína 🌿>: ask <R&D v2.0 (old)>'],
  ['- @tester\n- [ETA]: @tester\n\n| a |\n|---|\n| @tester |', ['t'], '<tester>[ETA]: <tester>a<tester>'],
  // Nobody is named, or somebody else.
  ['@tester hello', [], '@tester hello'],
  ['@tester @nobody', ['jo'], '@tester @nobody +Jo'],
  // Renamed since, in another app's words, and more than one with that name.
  ['@helper hello', ['t'], '@helper hello +tester'],
  ['hello', ['t', 'jo'], 'hello +tester +Jo'],
  ['@Twin hello', ['twin', 'twin2'], '@Twin hello +Twin +Twin'],
  ['@Twin hello', ['twin2'], '<Twin> hello'],
  // Not a name, or not only one.
  ['a@tester @testers @tester-x @tester_1 me/@tester', ['t'], 'a@tester @testers @tester-x @tester_1 me/@tester +tester'],
  ['`@tester` ``a @tester``', ['t'], '@tester a @tester +tester'],
  ['```\n@tester\n```\n[@tester](https://a.example/@tester) https://a.example/?@tester', ['t'], '@tester@tester https://a.example/?@tester +tester'],
  ['[@tester](https://a.example/b_(c))', ['t'], '@tester +tester'],
  ['`@tester` is @tester', ['t'], '@tester is <tester>'],
  ['[@tester](https://a.example) is @tester', ['t'], '@tester is <tester>'],
  // Gone from the Group: nothing says who it was.
  ['@old hello', ['0123456789abcdef'], '@old hello'],
  ['@tester hello', ['0123456789abcdef', 't'], '<tester> hello'],
])('draws who %j names (%j)', (text, ids, expected) => {
  for (const by of ['me', 'person', 'bot'] as const) {
    show(text, ids, by)
    expect(withChips(), by).toBe(expected)
  }
})

it('draws a name in a quote and in a heading of a bot’s Markdown', () => {
  show('> @tester\n\n# for @Jo\n\n1. **~~@tester~~**', ['t', 'jo'], 'bot')
  expect(withChips()).toBe('<tester>for <Jo><tester>')
})

it('gives a bot in the words its face, a person their letter, and the sentence as it was written to who copies it', () => {
  show('ask @tester and @Jo', ['t', 'jo'])
  const [bot, person] = host.querySelectorAll('.mg-tag')
  expect([!!bot!.querySelector('.bot-face'), bot!.querySelector('.m-chat-avatar')]).toEqual([true, null])
  expect([person!.querySelector('.bot-face'), person!.querySelector('.m-chat-avatar')!.textContent]).toEqual([null, 'J'])
  person!.querySelector('.mg-tag__face')!.remove()
  expect(host.textContent).toBe('ask @tester and @Jo')
})

it('follows who is in the Group while a message is on screen', () => {
  const text = 'ask **@tester**', now = (name: string) => ({ ...GROUP, members: [], bots: [{ ...GROUP.bots[0]!, name }] })
  show(text, ['t'])
  draw(view(text, 'person', ['t'], now('checker')))
  expect(withChips()).toBe('ask @tester +checker')
  draw(view(text, 'person', ['t'], now('tester')))
  expect(withChips()).toBe('ask <tester>')
})

// Each chip is a drawn face, and a message has room for thousands.
it('names each once after the words of a message that is nothing but names', () => {
  for (const between of [' ', '\n\n', '`` ']) {
    show(('@tester' + between).repeat(1600), ['t'])
    expect(host.querySelectorAll('.mg-tag')).toHaveLength(1)
    expect(host.querySelector('.mg-mentions')!.textContent).toBe('@tester')
  }
})

/** Fixed for good: the desktop works the same faces out by itself, and a bot must not change its face with an update. */
it.each([
  ['00000000000000000000000000000000', 'coral', 'none'],
  ['0102ffffffffffffffffffffffffffff', 'orange', 'glasses'],
  ['070b0000000000000000000000000000', 'pink', 'hood'],
  ['080c0000000000000000000000000000', 'coral', 'none'],
  ['9c5e31aa02f7c4d8b6e0137f5a2c8e94', 'teal', 'chef_hat'],
  ['c8e0b19d4f6a2357ce810d9af43b7c26', 'coral', 'bow_tie'],
  ['ffff0000000000000000000000000000', 'pink', 'beret'],
])('gives the bot %s a mouse in %s with %s, unless its Group says how it looks', (botId, colour, accessory) => {
  expect(faceFromBotId(botId)).toEqual({ colour, accessory })
  expect(groupBotLook({ botId, look: 'v1|nonsense' })).toEqual({ colour, accessory })
  expect(groupBotLook({ botId, look: 'v1|teal|scarf|mousse|round|black' })).toEqual({ colour: 'teal', accessory: 'scarf', kind: 'mousse', eyes: 'round', eyeColour: 'black' })
})

const faces = (place: HTMLElement) => [...place.querySelectorAll<HTMLElement>('.bot-face')].map(face => `${face.dataset.colour} ${face.dataset.accessory}`)
const directoryOf = (session: object, group: object) => ({
  session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group], status: 'ready',
  current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
}) as unknown as Directory

it('shows one bot with one face in every list of the Group, and people and roles without one', async () => {
  const group = atlas()
  group.bots = [{ ...group.bots[0]!, look: 'v1|teal|scarf|mousse|round|black' }, { ...group.bots[1]!, botId: '0102ffffffffffffffffffffffffffff' }]
  const { people, bots } = roster(group)
  const readers = group.members.map(({ memberId, name }) => ({ memberId, name, why: 'group' as const }))
  const audience = { version: 1, everyone: true, readers: readers as never, bots: group.bots.map(({ botId, name }) => ({ botId, name })), laterReadEarlier: true }
  const tagged = renderHook(() => useBoxNames(group, { botIds: group.bots.map(bot => bot.botId) }, 'bots', [])).result.current.all()
  const request = (method: string) => (method === 'groups.features' ? Promise.resolve({ methods: ['groups.rights.read'] }) : new Promise(() => {}))
  const directory = directoryOf({ profileId: 'mina', sessionId: 's', writable: true, request }, group)
  render(
    <GroupPeople.Provider value={group}>
      <Roster title="People" entries={people} />
      <Roster title="Bots" entries={bots} />
      <Roster title="Bots" entries={bots} selection={{ ids: [], set() {} }} />
      <section aria-label="Readers"><ReaderList audience={audience} /></section>
      <section aria-label="Messages"><GroupMessages messages={group.bots.map(({ botId, ownerMemberId }, i) => ({ messageId: botId, sequence: `${i + 1}`, memberId: ownerMemberId, botId, text: 'Hi' }))} people={group} /></section>
      <section aria-label="Named with @">{tagged.map(one => <div key={one.id} className="mg-row">{one.face}</div>)}</section>
      <RolesAndBots directory={directory} group={group} />
    </GroupPeople.Provider>,
  )
  await screen.findByRole('region', { name: 'What bots can do' })
  const lists = [...screen.getAllByRole('region', { name: 'Bots' }), ...['Messages', 'Named with @'].map(name => screen.getByRole('region', { name })), screen.getByRole('region', { name: 'What bots can do' })]
  expect(lists).toHaveLength(6)
  for (const list of lists) {
    expect(faces(list), list.getAttribute('aria-label')!).toEqual(['teal scarf', 'orange glasses'])
    expect(list.querySelector('.m-chat-avatar')).toBeNull()
  }
  for (const list of screen.getAllByRole('region', { name: 'People' })) expect(faces(list)).toEqual([])
  expect(within(screen.getAllByRole('region', { name: 'People' })[0]!).getByText('M')).toHaveClass('m-chat-avatar')
})

// Who can read is told without how a bot looks, and a private conversation is a page over its channel.
it('has the bots of its Group among who can read a channel, and a private conversation', async () => {
  const { group, session } = atlasPrivate(atlasChat({ readers: 'told' }))
  group.bots.forEach((bot, i) => { bot.look = ['v1|teal|scarf|mousse|round|black', 'v1|orange|none|mouse|round|black'][i] })
  const readers = async (page: string) => {
    fireEvent.click(await within(await screen.findByRole('dialog', { name: page })).findByRole('button', { name: /^Can read/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Who can read' })
    return waitFor(() => { const shown = faces(sheet); expect(shown).not.toEqual([]); return shown })
  }
  // A channel's, in its info.
  render(<GroupSheet directory={directoryOf(session, group)} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} create={vi.fn()} />)
  expect(await readers('Channel info')).toEqual(['teal scarf', 'orange none'])
  cleanup()
  render(<ChannelScreen directory={directoryOf(session, group)} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />)
  await screen.findByText('They look lovely.')
  fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
  await screen.findByRole('dialog', { name: 'Private conversation' })
  expect(await readers('Private conversation')).toEqual(['teal scarf'])
})
