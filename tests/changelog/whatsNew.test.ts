import { describe, expect, it } from 'vitest'
import { decideWhatsNew, lastStableBefore, releasesSince, WhatsNew, type ChangelogRelease, type WhatsNewStore } from '../../src/ui/lib/changelog'

const CHANGELOG: ChangelogRelease[] = [
  { version: '0.4.9-rc.2', date: '2026-12-13', items: ['Rc two.'] },
  { version: '0.4.9-rc.1', date: '2026-12-13', items: ['Rc one.'] },
  { version: '0.4.8', date: '2026-12-12', items: ['Eight.'] },
  { version: '0.4.7', date: '2026-12-11', items: ['Seven.'] },
  { version: '0.4.6', date: '2026-12-11', items: ['Six.'] }
]

describe('when "What\'s new" shows', () => {
  // seen: the version whose changes were last shown; usedBefore: an earlier version left data behind.
  it.each([
    { name: 'fresh install', input: { current: '0.4.8' }, show: undefined, remember: '0.4.8' },
    { name: 'fresh install of a version with an earlier release', input: { previous: '0.4.7', current: '0.4.8' }, show: undefined, remember: '0.4.8' },
    { name: 'update to a newer stable', input: { seen: '0.4.7', current: '0.4.8' }, show: { since: '0.4.7', current: '0.4.8' } },
    { name: 'update to a newer pre-release', input: { seen: '0.4.9-rc.1', current: '0.4.9-rc.2' }, show: { since: '0.4.9-rc.1', current: '0.4.9-rc.2' } },
    { name: 'pre-release to its stable', input: { seen: '0.4.9-rc.2', current: '0.4.9' }, show: { since: '0.4.9-rc.2', current: '0.4.9' } },
    { name: 'several versions skipped', input: { seen: '0.4.6', current: '0.4.9-rc.2' }, show: { since: '0.4.6', current: '0.4.9-rc.2' } },
    { name: 'same version reopened', input: { seen: '0.4.8', current: '0.4.8' }, show: undefined },
    { name: 'downgrade', input: { seen: '0.4.8', current: '0.4.7' }, show: undefined },
    { name: 'stable to an older pre-release', input: { seen: '0.4.9', current: '0.4.9-rc.2' }, show: undefined },
    { name: 'first run after an update from a version without this', input: { usedBefore: true, previous: '0.4.8', current: '0.4.9-rc.3' }, show: { since: '0.4.8', current: '0.4.9-rc.3' }, remember: '0.4.8' },
    { name: 'earlier data but no older release known', input: { usedBefore: true, current: '0.4.8' }, show: undefined, remember: '0.4.8' },
    { name: 'unreadable seen version', input: { seen: 'garbage', current: '0.4.8' }, show: undefined, remember: '0.4.8' },
    { name: 'development version', input: { current: '0.0.0-dev' }, show: undefined },
    { name: 'version that is not one', input: { seen: '0.4.7', current: '1.0' }, show: undefined }
  ])('$name', ({ input, show, remember }) => {
    const decision = decideWhatsNew(input)
    expect(decision.show).toEqual(show)
    expect(decision.remember).toBe(remember)
  })

  it('lists the versions after the last seen one, up to the running one, newest first', () => {
    expect(releasesSince(CHANGELOG, '0.4.6', '0.4.9-rc.1').map((release) => release.version)).toEqual(['0.4.9-rc.1', '0.4.8', '0.4.7'])
  })

  it('takes the last stable release before the running version as the one an update came from', () => {
    expect(lastStableBefore(CHANGELOG, '0.4.9-rc.3')).toBe('0.4.8')
    expect(lastStableBefore(CHANGELOG, '0.4.9')).toBe('0.4.8')
    expect(lastStableBefore(CHANGELOG, '0.4.8')).toBe('0.4.7')
    expect(lastStableBefore(CHANGELOG, '0.4.6')).toBeUndefined()
  })
})

/** The phone's saved settings, kept across launches; `failWrites` acts as a full disk. */
function memoryStore(initial: { seen?: string; usedBefore?: boolean } = {}) {
  const state = { seen: initial.seen, usedBefore: initial.usedBefore ?? false, failWrites: false, failReads: false }
  const store: WhatsNewStore = {
    read: async () => {
      if (state.failReads) throw new Error('unreadable')
      return state.seen
    },
    write: async (seen) => {
      if (state.failWrites) throw new Error('disk full')
      state.seen = seen
      state.usedBefore = true
    },
    usedBefore: async () => state.usedBefore
  }
  return { store, state }
}

const launch = (store: WhatsNewStore, current: string) => new WhatsNew({ store, current, changelog: CHANGELOG })

describe('the record across launches', () => {
  it('a fresh install shows nothing and remembers its version', async () => {
    const { store, state } = memoryStore()
    expect(await launch(store, '0.4.8').get()).toBeNull()
    expect(state.seen).toBe('0.4.8')
  })

  it('an update shows once: closing it remembers the version, and a reopen shows nothing', async () => {
    const { store, state } = memoryStore({ seen: '0.4.7' })
    const first = launch(store, '0.4.9-rc.2')
    expect(await first.get()).toEqual({ since: '0.4.7', current: '0.4.9-rc.2' })
    await first.dismiss()
    expect(state.seen).toBe('0.4.9-rc.2')
    expect(await launch(store, '0.4.9-rc.2').get()).toBeNull()
  })

  it('shows again next launch when the app closed before it was closed', async () => {
    const { store, state } = memoryStore({ seen: '0.4.7' })
    expect(await launch(store, '0.4.8').get()).not.toBeNull()
    expect(state.seen).toBe('0.4.7')
    expect(await launch(store, '0.4.8').get()).toEqual({ since: '0.4.7', current: '0.4.8' })
  })

  it('a downgrade shows nothing and keeps the newer record, so the upgrade back shows nothing either', async () => {
    const { store, state } = memoryStore({ seen: '0.4.8' })
    expect(await launch(store, '0.4.7').get()).toBeNull()
    expect(state.seen).toBe('0.4.8')
    expect(await launch(store, '0.4.8').get()).toBeNull()
  })

  it('the first version with this feature shows what changed since the last stable release when the app was used before', async () => {
    const { store, state } = memoryStore({ usedBefore: true })
    const whatsNew = launch(store, '0.4.9-rc.2')
    expect(await whatsNew.get()).toEqual({ since: '0.4.8', current: '0.4.9-rc.2' })
    expect(state.seen).toBe('0.4.8')
    await whatsNew.dismiss()
    expect(state.seen).toBe('0.4.9-rc.2')
  })

  it('a failed write keeps the old record, so the changes show again next launch', async () => {
    const { store, state } = memoryStore({ seen: '0.4.7' })
    const whatsNew = launch(store, '0.4.8')
    expect(await whatsNew.get()).not.toBeNull()
    state.failWrites = true
    await expect(whatsNew.dismiss()).resolves.toBeUndefined()
    expect(state.seen).toBe('0.4.7')
    state.failWrites = false
    expect(await launch(store, '0.4.8').get()).not.toBeNull()
  })

  it('an unreadable record shows nothing and writes nothing', async () => {
    const { store, state } = memoryStore({ seen: '0.4.7' })
    state.failReads = true
    expect(await launch(store, '0.4.8').get()).toBeNull()
    expect(state.seen).toBe('0.4.7')
  })

  it('with nothing listed between the two versions, it remembers the new one without showing', async () => {
    const { store, state } = memoryStore({ seen: '0.4.9-rc.2' })
    expect(await launch(store, '0.4.9-rc.3').get()).toBeNull()
    expect(state.seen).toBe('0.4.9-rc.3')
  })
})
