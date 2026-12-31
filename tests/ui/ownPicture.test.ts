/**
 * This person's own picture in their Groups: that of their Mousse ID by itself, or one they chose for a Group.
 * What goes wrong silently: a device puts back what another one just changed; a picture chosen for one Group is lost; a
 * phone that was off for long brings an old picture back; everybody without a picture gets the same swirl.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MadeUpId, PictureWorld, url } from './pictureWorld'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The app on one phone: its own memory, as each phone has it. */
async function phone(world: PictureWorld, id?: MadeUpId, me = 'jo') {
  vi.resetModules()
  const own = await import('../../src/ui/groups/ownPicture'), pictures = await import('../../src/ui/groups/groupPictures')
  own.picturesFor(world.session(me, id), 'hosted')
  return {
    ...own, ...pictures,
    /** The Groups are listed, and what follows from that is done. */
    async lists() { own.picturesIn(world.list(me)); await vi.advanceTimersByTimeAsync(5_000) },
    async comesBack() { own.picturesFor(world.session(me, id), 'hosted'); await this.lists() },
  }
}
const both = () => new PictureWorld().add('atlas', ['Mina', 'Jo']).add('bakery', ['Jo'])
const theirs = (world: PictureWorld) => [world.has('atlas', 'jo'), world.has('bakery', 'jo')]

it('puts the picture of the Mousse ID into every Group by itself, with its mark, and leaves it there', async () => {
  const world = both(), jo = await phone(world, new MadeUpId('jo-id', 'cat'))
  await jo.lists()
  expect(theirs(world)).toEqual(['cat', 'cat'])
  expect(world.row('atlas', 'jo').follows).toBe('jo-id')
  expect(world.asked('groups.picture.set')).toHaveLength(2)
  world.calls.length = 0
  await jo.lists()
  expect(world.calls).toEqual([])
})

it('changes only what follows this Mousse ID', async () => {
  const world = new PictureWorld()
  for (const group of ['none', 'behind', 'chosen', 'other', 'same']) world.add(group, ['Jo'])
  world.put('behind', 'jo', 'old', 'jo-id').put('chosen', 'jo', 'hat').put('other', 'jo', 'work', 'work-id').put('same', 'jo', 'cat', 'jo-id')
  await (await phone(world, new MadeUpId('jo-id', 'cat'))).lists()
  expect([...world.groups.keys()].map(group => world.has(group, 'jo'))).toEqual(['cat', 'cat', 'hat', 'work', 'cat'])
  expect(world.asked('groups.picture.set').map(input => input.groupId)).toEqual(['none', 'behind'])
})

it('takes its own picture away once the Mousse ID has none, and no other', async () => {
  const world = both().put('atlas', 'jo', 'cat', 'jo-id').put('bakery', 'jo', 'hat')
  await (await phone(world, new MadeUpId('jo-id'))).lists()
  expect(theirs(world)).toEqual([undefined, 'hat'])
})

it('changes nothing while Mousse ID gives no answer, and does it with the next list', async () => {
  const world = both().put('atlas', 'jo', 'old', 'jo-id'), id = new MadeUpId('jo-id', 'cat')
  id.offline = true
  const jo = await phone(world, id)
  await jo.lists()
  expect(theirs(world)).toEqual(['old', undefined])
  id.offline = false
  await jo.lists()
  expect(theirs(world)).toEqual(['cat', 'cat'])
})

it('without a Mousse ID it changes nothing by itself', async () => {
  const world = both()
  await (await phone(world)).lists()
  expect(world.calls).toEqual([])
})

it('asks Mousse ID once more right before it changes a Group', async () => {
  const world = both().put('atlas', 'jo', 'old', 'jo-id').add('club', ['Jo']).add('den', ['Jo']), id = new MadeUpId('jo-id', 'old')
  // Atlas has it, and was looked at. Then somebody changes it, and another device puts it into the club.
  world.before = (method, { groupId }) => {
    if (method !== 'groups.info' || groupId !== 'bakery' || id.data === 'new') return
    id.data = 'new'
    world.put('club', 'jo', 'new', 'jo-id')
  }
  await (await phone(world, id)).lists()
  expect(world.asked('groups.picture.set').map(input => input.groupId)).toEqual(['bakery', 'den'])
  await vi.advanceTimersByTimeAsync(5_000)
  expect(world.asked('groups.picture.set').map(input => [input.groupId, (input.picture as { data: string }).data])).toEqual([['bakery', 'new'], ['den', 'new'], ['atlas', 'new']])
})

it('starts again with a Group that changed meanwhile, and leaves what somebody chose there', async () => {
  const world = both(), first = new Set(['atlas', 'bakery'])
  world.before = (method, input) => {
    if (method !== 'groups.picture.set' || !first.delete(input.groupId as string)) return
    // Somebody else came or went in the other one.
    if (input.groupId === 'atlas') world.put('atlas', 'jo', 'hat')
    else world.groups.get('bakery')!.revision++
  }
  await (await phone(world, new MadeUpId('jo-id', 'cat'))).lists()
  expect(theirs(world)).toEqual(['hat', 'cat'])
})

it('two devices of one person do not undo each other', async () => {
  const world = both(), id = new MadeUpId('jo-id', 'cat')
  const a = await phone(world, id), b = await phone(world, id)
  await Promise.all([a.lists(), b.lists()])
  expect(theirs(world)).toEqual(['cat', 'cat'])
  // On one of them a hat for Atlas, and back at once. The other hears of each change.
  await a.choose('atlas', { data: 'hat' })
  await Promise.all([a.lists(), b.lists(), b.comesBack()])
  expect(theirs(world)).toEqual(['hat', 'cat'])
  id.data = 'dog'
  await Promise.all([a.comesBack(), b.comesBack()])
  expect(theirs(world)).toEqual(['hat', 'dog'])
  await b.choose('atlas', 'main')
  await Promise.all([a.comesBack(), b.lists()])
  expect(theirs(world)).toEqual(['dog', 'dog'])
  const sets = world.asked('groups.picture.set').length
  await Promise.all([a.comesBack(), b.comesBack()])
  expect(world.asked('groups.picture.set')).toHaveLength(sets)
})

it('leaves a Group alone whose server is from before pictures, and asks it again after a return', async () => {
  const world = both(), jo = await phone(world, new MadeUpId('jo-id', 'cat'))
  world.groups.get('atlas')!.old = true
  await jo.lists()
  expect(theirs(world)).toEqual([undefined, 'cat'])
  world.calls.length = 0
  await jo.lists()
  expect(world.calls).toEqual([])
  world.groups.get('atlas')!.old = false
  await jo.comesBack()
  expect(theirs(world)).toEqual(['cat', 'cat'])
})

it('goes on with a Group that is new here, or gave no answer', async () => {
  const world = both(), jo = await phone(world, new MadeUpId('jo-id', 'cat'))
  world.before = (_, { groupId }) => { if (groupId === 'atlas') throw { code: 'unavailable' } }
  await jo.lists()
  expect(theirs(world)).toEqual([undefined, 'cat'])
  world.before = undefined
  world.add('club', ['Jo'])
  await jo.lists()
  expect([...theirs(world), world.has('club', 'jo')]).toEqual(['cat', 'cat', 'cat'])
})

it('does not try a picture again that a Group refused', async () => {
  const world = both(), jo = await phone(world, new MadeUpId('jo-id', 'cat'))
  world.before = method => { if (method === 'groups.picture.set') throw { code: 'limit' } }
  await jo.lists()
  await jo.lists()
  expect(world.asked('groups.picture.set')).toHaveLength(2)
})

it('follows a change that comes while it is at work', async () => {
  const world = both(), id = new MadeUpId('jo-id', 'cat'), jo = await phone(world, id)
  world.before = (method, { groupId }) => {
    if (method !== 'groups.picture.set' || groupId !== 'bakery' || id.data === 'dog') return
    id.data = 'dog'
    jo.askMousseId()
  }
  await jo.lists()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(theirs(world)).toEqual(['dog', 'dog'])
})

it('does nothing more for somebody who signed out or for the one before', async () => {
  const world = both(), jo = await phone(world, new MadeUpId('jo-id', 'cat'))
  world.before = method => { if (method === 'groups.info') jo.picturesFor(world.session('mina', undefined, 's2'), 'hosted') }
  await jo.lists()
  expect(world.asked('groups.picture.set')).toEqual([])
})

it('goes by nothing that Mousse ID said of the one who was signed in before', async () => {
  const world = both().put('atlas', 'mina', 'sun', 'mina-id'), id = new MadeUpId('jo-id', 'cat'), jo = await phone(world, id)
  let answer!: () => void
  const slow = new Promise<void>(go => { answer = go }), now = id.now.bind(id)
  id.now = () => slow.then(now)
  await jo.lists()
  jo.picturesFor(world.session('mina', new MadeUpId('mina-id', 'moon'), 's2'), 'hosted')
  jo.picturesIn([world.info('atlas', 'mina')])
  answer()
  await vi.advanceTimersByTimeAsync(5_000)
  expect([world.has('atlas', 'mina'), world.has('atlas', 'jo')]).toEqual(['moon', undefined])
})

it('a press wins over whatever is there, in the order of the presses', async () => {
  const world = both(), jo = await phone(world, new MadeUpId('jo-id', 'cat'))
  let stale = 2
  world.before = method => { if (method === 'groups.picture.set' && stale-- > 0) world.groups.get('atlas')!.revision++ }
  await jo.choose('atlas', { data: 'hat' })
  expect(world.has('atlas', 'jo')).toBe('hat')
  expect(world.row('atlas', 'jo').follows).toBeUndefined()
  await jo.choose('atlas', 'main')
  expect([world.has('atlas', 'jo'), world.row('atlas', 'jo').follows]).toEqual(['cat', 'jo-id'])
  await jo.choose('atlas', 'none')
  expect(world.has('atlas', 'jo')).toBeUndefined()
})

it('the last of two presses counts, however long the first one takes', async () => {
  const world = both(), jo = await phone(world)
  let go!: () => void
  world.before = method => { if (!go && method === 'groups.info') return new Promise<void>(answer => { go = answer }) }
  const hat = jo.choose('atlas', { data: 'hat' }), scarf = jo.choose('atlas', { data: 'scarf' })
  await vi.advanceTimersByTimeAsync(0)
  go()
  await hat
  expect(jo.ownNow('atlas')?.url).toBe(url('scarf'))
  await scarf
  expect(world.has('atlas', 'jo')).toBe('scarf')
})

it('shows a press at once, until the Group says it, and what was there when it refuses', async () => {
  const world = both(), jo = await phone(world, new MadeUpId('jo-id', 'cat'))
  const chosen = jo.choose('atlas', { data: 'hat' })
  await vi.advanceTimersByTimeAsync(0)
  expect(jo.ownNow('atlas')?.url).toBe(url('hat'))
  await chosen
  expect(jo.ownNow('atlas')).toEqual({ main: false, url: url('hat'), revision: '2' })
  world.before = method => { if (method === 'groups.picture.set') throw { code: 'limit' } }
  await expect(jo.choose('bakery', 'none')).rejects.toEqual({ code: 'limit' })
  expect(jo.ownNow('bakery')).toBeUndefined()
})

it('gives up on a Group that changes each time, and says why without Mousse ID', async () => {
  const world = both(), id = new MadeUpId('jo-id', 'cat'), jo = await phone(world, id)
  world.before = method => { if (method === 'groups.picture.set') world.groups.get('atlas')!.revision++ }
  await expect(jo.choose('atlas', { data: 'hat' })).rejects.toEqual({ code: 'stale_revision' })
  expect(world.asked('groups.picture.set')).toHaveLength(5)
  id.offline = true
  await expect(jo.choose('atlas', 'main')).rejects.toEqual({ code: 'unreachable' })
})
