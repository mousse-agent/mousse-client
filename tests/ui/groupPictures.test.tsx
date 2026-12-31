/**
 * People's pictures wherever a Group draws a person, and what one can do with one's own.
 * What goes wrong silently: a place that still shows the letter; a hundred pictures asked for at once while a message
 * waits; a letter that flashes when a picture changes; a card that offers what the Group's server can't do.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { groupsCache, openGroupsScope, pictureKey, type GroupsCacheScope } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend, ThreadCache } from '../../src/connection/threadCache'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { GroupInfo, GroupsSource, GroupSummary, Method, Session } from '../../src/ui/groups/contract'
import { GroupChip } from '../../src/ui/groups/GroupChip'
import { useGroupCard } from '../../src/ui/groups/GroupCard'
import { signedIn } from '../../src/ui/groups/groupPictures'
import { PeopleOf } from '../../src/ui/groups/GroupWho'
import { choose, picturesFor, picturesIn } from '../../src/ui/groups/ownPicture'
import { PersonFace } from '../../src/ui/groups/PersonFace'
import { ReaderList } from '../../src/ui/groups/Readers'
import { Faces } from '../../src/ui/groups/ReplyBranch'
import { Roster, roster } from '../../src/ui/groups/Roster'
import { useGroups, type Directory } from '../../src/ui/groups/useGroups'
import { useToasts } from '../../src/ui/toast/toastStore'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'
import { MadeUpId, nameOf, PictureWorld, turn, url } from './pictureWorld'

let seen: IntersectionObserverCallback
const faces = new Set<Element>()
/** These faces come into sight, or all. */
const see = (which: Iterable<Element> = [...faces], isIntersecting = true) => act(async () => {
  seen([...which].map(target => ({ target, isIntersecting }) as IntersectionObserverEntry), undefined as never)
  await turn()
})
beforeEach(() => {
  faces.clear()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(on: IntersectionObserverCallback) { seen = on }
    observe(face: Element) { faces.add(face) }
    unobserve(face: Element) { faces.delete(face) }
  })
})
afterEach(() => { cleanup(); picturesFor(); forgetUnconfirmedSends(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const canvas = (type = 'image/webp', data = 'made') => {
  const drawn = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: drawn } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:${type};base64,${data}`)
  return drawn
}
const shown = (face: Element | null) => face?.querySelector('img')?.getAttribute('src') ?? face?.textContent
const all = () => [...document.querySelectorAll('.mg-face')].map(shown)
const show = (group: GroupInfo, ...ids: string[]) =>
  <PeopleOf group={group}>{(ids.length ? ids : group.members.map(member => member.memberId)).map(id => <PersonFace key={id} id={id} name={group.members.find(member => member.memberId === id)?.name ?? '?'} />)}</PeopleOf>

it('asks the Group only for faces in sight, one after the other, the one seen last first', async () => {
  const world = new PictureWorld().add('atlas', ['Jo', 'Sam', 'Lee', 'Kim', 'Ada'])
  for (const who of ['sam', 'lee', 'kim', 'ada']) world.put('atlas', who, who + '-picture')
  let answer!: () => void
  world.before = method => (method === 'groups.picture.read' ? new Promise<void>(go => { answer = go }) : undefined)
  picturesFor(world.session('jo'), 'hosted')
  render(show(world.info('atlas', 'jo')))
  const [sam, lee, kim, ada] = [...faces] as [Element, Element, Element, Element]
  const reads = () => world.asked('groups.picture.read').map(input => input.memberId)
  await act(turn)
  expect(reads()).toEqual([])
  await see([sam, lee])
  expect(reads()).toEqual(['sam'])
  await see([ada])
  await see([kim])
  await see([ada], false)
  expect(reads()).toEqual(['sam'])
  expect(all()).toEqual(['J', 'S', 'L', 'K', 'A'])
  await act(async () => { answer(); await turn() })
  expect(reads()).toEqual(['sam', 'kim'])
  await act(async () => { answer(); await turn() })
  expect(reads()).toEqual(['sam', 'kim', 'lee'])
  await act(async () => { answer(); await turn() })
  // Ada is out of sight again.
  expect(reads()).toEqual(['sam', 'kim', 'lee'])
  expect(all()).toEqual(['J', url('sam-picture'), url('lee-picture'), url('kim-picture'), 'A'])
})

it('asks once for all faces of a person, and again with the next list after a failure', async () => {
  const world = new PictureWorld().add('atlas', ['Jo', 'Sam']).put('atlas', 'sam', 'cat')
  world.before = method => { if (method === 'groups.picture.read') throw { code: 'unavailable' } }
  picturesFor(world.session('jo'), 'hosted')
  render(<>{show(world.info('atlas', 'jo'), 'sam')}{show(world.info('atlas', 'jo'), 'sam')}</>)
  await see()
  await see()
  expect(world.asked('groups.picture.read')).toHaveLength(1)
  world.before = undefined
  await act(async () => { picturesIn(world.list('jo')); await turn() })
  expect(world.asked('groups.picture.read')).toHaveLength(2)
  expect(all()).toEqual([url('cat'), url('cat')])
})

it('keeps the picture from before until the new one is there, and shows the letter once there is none', async () => {
  const world = new PictureWorld().add('atlas', ['Jo', 'Sam']).put('atlas', 'sam', 'cat')
  picturesFor(world.session('jo'), 'hosted')
  const { rerender } = render(show(world.info('atlas', 'jo'), 'sam'))
  await see()
  world.put('atlas', 'sam', 'dog')
  rerender(show(world.info('atlas', 'jo'), 'sam'))
  expect(all()).toEqual([url('cat')])
  await see()
  expect(all()).toEqual([url('dog')])
  world.put('atlas', 'sam', null)
  rerender(show(world.info('atlas', 'jo'), 'sam'))
  expect(all()).toEqual(['S'])
  // One that was taken away does not come back while the next is on its way.
  world.put('atlas', 'sam', 'bird')
  rerender(show(world.info('atlas', 'jo'), 'sam'))
  expect(all()).toEqual(['S'])
})

it('shows what one just chose on one’s own face alone, until the Group says what there is', async () => {
  const world = new PictureWorld().add('atlas', ['Jo', 'Sam']).put('atlas', 'sam', 'cat')
  picturesFor(world.session('jo'), 'hosted')
  const { rerender } = render(show(world.info('atlas', 'jo')))
  await see()
  await act(async () => { await choose('atlas', { data: 'hat' }) })
  expect(all()).toEqual([url('hat'), url('cat')])
  // On another device one chose another one since.
  world.put('atlas', 'jo', 'scarf')
  rerender(show(world.info('atlas', 'jo')))
  await see()
  expect(all()).toEqual([url('scarf'), url('cat')])
})

it('fades a picture in only over a letter that was seen', async () => {
  const world = new PictureWorld().add('atlas', ['Jo', 'Sam', 'Lee']).put('atlas', 'sam', 'cat').put('atlas', 'lee', 'dog')
  picturesFor(world.session('jo'), 'hosted')
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  render(show(world.info('atlas', 'jo'), 'sam', 'lee'))
  now.mockReturnValue(50)
  const [sam, lee] = [...faces] as [Element, Element]
  await see([sam])
  now.mockReturnValue(500)
  await see([lee])
  expect([...document.querySelectorAll('.mg-face img')].map(img => img.className)).toEqual(['', 'is-late'])
})

it('has them from the phone after a restart, and only for the same person', async () => {
  const world = new PictureWorld().add('atlas', ['Jo', 'Sam']).put('atlas', 'sam', 'cat')
  const disk = memoryThreadCacheBackend()
  const start = (me = 'jo') => {
    // Nothing is in memory any more.
    picturesFor()
    const kind = { format: 1, parse: (value: Record<string, unknown>) => value as { data: string; savedAt: number } }
    const scope: GroupsCacheScope = openGroupsScope('hosted', 'p-' + me, groupsCache(memoryThreadCacheBackend()), new ThreadCache(disk, { kind, memoryThreads: 1 }))
    picturesFor(world.session(me), 'hosted', scope)
  }
  const face = async () => { cleanup(); faces.clear(); render(show(world.info('atlas', 'jo'), 'sam')); await see(); await act(() => new Promise(go => setTimeout(go, 5))) }
  start()
  await face()
  expect([all(), world.asked('groups.picture.read').length]).toEqual([[url('cat')], 1])
  start()
  await face()
  expect([all(), world.asked('groups.picture.read').length]).toEqual([[url('cat')], 1])
  // Nobody has it any more: the phone forgets it.
  world.put('atlas', 'sam', 'dog')
  await face()
  expect((await disk.rows()).map(row => JSON.parse(row.threadId)[2])).toEqual([nameOf('dog')])
  start('mina')
  await act(turn)
  expect(await disk.rows()).toEqual([])
})

it('has the 40 shown last at hand after a restart, before any face is on the page', async () => {
  const names = Array.from({ length: 42 }, (_, i) => 'P' + i), world = new PictureWorld().add('atlas', names)
  const disk = memoryThreadCacheBackend(), kind = { format: 1, parse: (value: Record<string, unknown>) => value as { data: string; savedAt: number } }
  let now = 0
  const open = (who: string) => openGroupsScope('hosted', who, groupsCache(memoryThreadCacheBackend()), new ThreadCache(disk, { kind, memoryThreads: 1, now: () => ++now }))
  const { pictures } = open('p-p0')
  for (const name of names) {
    world.put('atlas', name.toLowerCase(), name)
    pictures!.write(pictureKey('atlas', nameOf(name)), { data: name, savedAt: 1 })
  }
  await vi.waitFor(async () => expect(await disk.rows()).toHaveLength(42))
  picturesFor(world.session('p0'), 'hosted', open('p-p0'))
  await act(() => new Promise(go => setTimeout(go, 20)))
  render(show(world.info('atlas', 'p0')))
  expect(all()).toEqual(names.map((name, at) => (at < 2 ? 'P' : url(name))))
  expect(world.asked('groups.picture.read')).toEqual([])
})

/** #design as Jo reads it, everybody with a picture. */
function sample() {
  const made = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told', reactions: true }))), ask = made.session.request
  for (const member of made.group.members) member.picture = nameOf(member.name)
  made.session.request = (async (method: Method, input: { memberId: string }) =>
    method === 'groups.picture.read' ? { data: made.group.members.find(member => member.memberId === input.memberId)!.name } : ask(method, input as never)) as typeof ask
  const directory = () => ({
    session: made.session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [made.group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  } as unknown as Directory)
  picturesFor(made.session as Session, 'hosted')
  return { ...made, directory }
}

it('shows it in every place that draws a person', async () => {
  const { group, directory } = sample()
  render(<ChannelScreen directory={directory()} summary={{ ...group }} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />)
  await waitFor(() => expect(document.querySelector('.mg-msg__side .mg-face')).not.toBeNull())
  await see()
  const sides = () => [...document.querySelectorAll('.mg-msg__side .mg-face')].map(shown)
  await waitFor(() => { expect(sides().length).toBeGreaterThan(2); expect(sides().every(face => face?.startsWith('data:'))).toBe(true) })
  fireEvent.click(document.querySelector('.mg-msg__side .mg-who')!)
  const card = await screen.findByRole('dialog', { name: /Sam|Lee|Kim|Jo/ })
  await see()
  expect(shown(card.querySelector('.mg-profile > .mg-face'))).toMatch(/^data:/)
})

it('shows it in chips, lists, readers and the faces of replies', async () => {
  const { group } = sample()
  const readers = group.members.map(({ memberId, name }) => ({ memberId, name, why: 'member' as const }))
  render(
    <PeopleOf group={group}>
      <GroupChip id="sam" people={group} />
      <Roster title="People" entries={roster(group).people} />
      <ReaderList audience={{ version: 1, everyone: true, laterReadEarlier: true, bots: [], readers }} />
      <Faces of={[{ memberId: 'sam' }, { memberId: 'lee' }]} group={group} />
    </PeopleOf>,
  )
  await see()
  expect(all()).toHaveLength(1 + 2 * group.members.length + 2)
  expect(all().every(face => face?.startsWith('data:'))).toBe(true)
})

/** The card of somebody in `atlas`, as Jo sees it. */
function openCard(world: PictureWorld, session: Session, { id = 'jo', offers = true, reread = () => {} } = {}) {
  let toasts: readonly { message: string }[] = []
  const directory = { session, sessionVersion: 1, version: 1, groups: [], status: 'ready', current: () => true, reread } as unknown as Directory
  const features = { known: true, has: () => offers, had: (method: string) => offers && method === 'groups.picture.set' }
  function Card() {
    const { cardOf, card } = useGroupCard({ directory, features, group: world.info('atlas', 'jo'), message: () => undefined })
    toasts = useToasts()
    return <><button onClick={cardOf(id)}>open</button>{card}</>
  }
  picturesFor(session, 'hosted')
  const view = render(<Card />)
  fireEvent.click(screen.getByText('open'))
  return { again: () => view.rerender(<Card />), toasts: () => toasts.map(toast => toast.message) }
}
const dialog = () => screen.getByRole('dialog')
const says = () => [...dialog().querySelectorAll('.mg-own-picture > :is(button, p)')].map(one => one.textContent)
const face = () => shown(dialog().querySelector('.mg-profile > .mg-face'))
const pick = () => act(async () => {
  // This page's files can't be read.
  const file = Object.assign(new File(['x'], 'photo.png', { type: 'image/png' }), { slice: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }) })
  fireEvent.change(dialog().querySelector('input[type=file]')!, { target: { files: [file] } })
  await turn()
})
const press = (label: string) => act(async () => { fireEvent.click(within(dialog()).getByText(label)); await turn() })
const photo = (width = 900, height = 400) => vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width, height, close() {} })))
const atlas = () => new PictureWorld().add('atlas', ['Mina', 'Jo'])

it.each<[string, (world: PictureWorld) => unknown, MadeUpId | undefined, string[]]>([
  ['none, and none of the Mousse ID', () => {}, new MadeUpId('jo-id'), ['Add a picture for this Group']],
  ['none, without a Mousse ID', () => {}, undefined, ['Add a picture for this Group']],
  ['the main one', world => world.put('atlas', 'jo', 'cat', 'jo-id'), new MadeUpId('jo-id', 'cat'), ['Another picture for this Group']],
  ['a chosen one, with a main one', world => world.put('atlas', 'jo', 'hat'), new MadeUpId('jo-id', 'cat'), ['Another picture for this Group', 'Back to my main picture']],
  ['that of another Mousse ID', world => world.put('atlas', 'jo', 'work', 'work-id'), new MadeUpId('jo-id', 'cat'), ['Another picture for this Group', 'Back to my main picture']],
  ['a chosen one, without a main one', world => world.put('atlas', 'jo', 'hat'), new MadeUpId('jo-id'), ['Another picture for this Group', 'Remove picture']],
  ['a chosen one, without a Mousse ID', world => world.put('atlas', 'jo', 'hat'), undefined, ['Another picture for this Group', 'Remove picture']],
])('offers what can be done on one’s own card: %s', async (_, has, id, words) => {
  canvas()
  const world = atlas()
  has(world)
  openCard(world, world.session('jo', id))
  await act(turn)
  expect(says()).toEqual(words)
})

it('offers nothing on somebody else’s card, nor in a Group whose server is from before pictures', async () => {
  canvas()
  const world = atlas()
  openCard(world, world.session('jo'), { id: 'mina' })
  expect(dialog().querySelector('.mg-own-picture')).toBeNull()
  cleanup()
  openCard(world, world.session('jo'), { offers: false })
  expect(dialog().querySelector('.mg-own-picture')).toBeNull()
})

it('does not say which way back there is while Mousse ID gives no answer', async () => {
  canvas()
  const world = atlas().put('atlas', 'jo', 'hat'), id = new MadeUpId('jo-id', 'cat')
  id.offline = true
  openCard(world, world.session('jo', id))
  await act(turn)
  expect(says()).toEqual(['Another picture for this Group'])
})

it('takes the middle square of a photo, shows it at once and goes back to the main one', async () => {
  const drawn = canvas('image/webp', 'square'), reread = vi.fn()
  photo()
  const world = atlas().put('atlas', 'jo', 'cat', 'jo-id')
  let answer!: () => void
  world.before = method => (method === 'groups.picture.set' ? new Promise<void>(go => { answer = go }) : undefined)
  const { again } = openCard(world, world.session('jo', new MadeUpId('jo-id', 'cat')), { reread })
  await see()
  await act(turn)
  expect(face()).toBe(url('cat'))
  await pick()
  expect(drawn).toHaveBeenCalledWith(expect.anything(), 250, 0, 400, 400, 0, 0, 256, 256)
  expect([face(), ...says()]).toEqual([url('square'), 'Another picture for this Group', 'Back to my main picture'])
  expect([world.has('atlas', 'jo'), reread.mock.calls.length]).toEqual(['cat', 0])
  await act(async () => { answer(); await turn() })
  expect([world.has('atlas', 'jo'), reread.mock.calls.length]).toEqual(['square', 1])
  // The Group's details say it from here on.
  again()
  expect(face()).toBe(url('square'))
  await press('Back to my main picture')
  expect([face(), ...says()]).toEqual([url('cat'), 'Another picture for this Group'])
  await act(async () => { answer(); await turn() })
  expect([world.has('atlas', 'jo'), world.row('atlas', 'jo').follows]).toEqual(['cat', 'jo-id'])
})

it.each([
  ['limit', 'That picture is too large for this Group. Choose another one.'],
  ['invalid_request', 'That file can’t be read as a picture. Choose a PNG, JPEG or WebP.'],
  ['unavailable', 'Your picture could not be changed. Try again.'],
])('says why a Group did not take it (%s), and what was there is back', async (code, words) => {
  canvas()
  photo()
  const world = atlas().put('atlas', 'jo', 'cat', 'jo-id')
  world.before = method => { if (method === 'groups.picture.set') throw { code } }
  const { toasts } = openCard(world, world.session('jo', new MadeUpId('jo-id', 'cat')))
  await see()
  await pick()
  expect(screen.getByRole('alert')).toHaveTextContent(words)
  expect([face(), says()[0]]).toEqual([url('cat'), 'Another picture for this Group'])
  expect(toasts()).toEqual([])
})

it('puts the picture of the Mousse ID into the Groups that were read, and knows nobody after a sign-out', async () => {
  vi.useFakeTimers()
  try {
    const world = atlas(), jo = world.session('jo', new MadeUpId('jo-id', 'cat')), ask = jo.request as (method: string, input: object) => Promise<unknown>
    const groups = world.list('jo').map(group => ({ ...group, channels: [{ channelId: 'g', name: 'general', isGeneral: true, unread: 0 }] }))
    let session: Session | undefined = { ...jo, request: (async (method: string, input: object) => (method === 'groups.list' ? { groups } : ask(method, input))) as Session['request'] }
    let again!: () => void
    const source: GroupsSource = { session: async () => session, listen: async (_, reset) => { again = reset; return () => {} } }
    renderHook(() => useGroups(true, source))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect([world.has('atlas', 'jo'), world.row('atlas', 'jo').follows]).toEqual(['cat', 'jo-id'])
    session = undefined
    await act(async () => { again(); await vi.advanceTimersByTimeAsync(100) })
    expect(signedIn()).toBeUndefined()
  } finally {
    vi.useRealTimers()
  }
})

it('leaves the choice of a photo out where the phone can write no WebP, and keeps the way back', async () => {
  canvas('image/png')
  // That is asked once in the life of the app.
  vi.resetModules()
  const { OwnPicture } = await import('../../src/ui/groups/OwnPicture'), own = await import('../../src/ui/groups/ownPicture')
  const world = atlas().put('atlas', 'jo', 'hat')
  own.picturesFor(world.session('jo', new MadeUpId('jo-id', 'cat')), 'hosted')
  render(<OwnPicture group={world.info('atlas', 'jo')} changed={() => {}} />)
  await act(turn)
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Back to my main picture'])
  expect(document.querySelector('input')).toBeNull()
})

it('says so when the file is no picture', async () => {
  canvas()
  vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('no picture') }))
  const world = atlas()
  openCard(world, world.session('jo'))
  await pick()
  expect(screen.getByRole('alert')).toHaveTextContent('That file can’t be read as a picture.')
  expect(world.asked('groups.picture.set')).toEqual([])
})

it('says it over the app once the card is closed', async () => {
  canvas()
  photo()
  const world = atlas()
  let refuse!: () => void
  world.before = method => (method === 'groups.picture.set' ? new Promise<void>((_, no) => { refuse = () => no({ code: 'limit' }) }) : undefined)
  const { toasts } = openCard(world, world.session('jo'))
  await pick()
  fireEvent.keyDown(document, { key: 'Escape' })
  await waitFor(() => expect(document.querySelector('.mg-own-picture')).toBeNull())
  await act(async () => { refuse(); await turn() })
  expect(toasts()).toContain('That picture is too large for this Group. Choose another one.')
})
