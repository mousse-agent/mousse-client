import { beforeEach, describe, expect, it, vi } from 'vitest'
import { APPLET_SAVE_EVERY_MS, appletState, changeAppletState, dropAppletStates, followAppletState, syncAppletState, type AppletPlace } from '../../src/ui/applets/appletStates'

/** An applet's computer: what it holds, and whether it can be reached. */
function computer(held: unknown = null) {
  const at = { held, away: false, saves: [] as unknown[] }
  const reach = async () => { if (at.away) throw new Error('The computer is not connected.') }
  const place: AppletPlace = {
    key: 'pc\nthread\napplet/rev',
    read: async () => { await reach(); return at.held },
    save: async (state) => { await reach(); at.saves.push(state); at.held = state },
  }
  /** The link goes: reads wait for it, and what comes back is what the computer has then. */
  const linkGoes = () => {
    let back!: () => void
    const link = new Promise<void>((resolve) => (back = resolve))
    const reading = place.read
    at.away = true
    place.read = async () => { await link; return at.held }
    return () => { Object.assign(at, { away: false }); place.read = reading; back() }
  }
  return { at, place, linkGoes }
}
const settle = () => vi.advanceTimersByTimeAsync(5 * APPLET_SAVE_EVERY_MS)

describe('what was done in an applet, kept on its computer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    dropAppletStates(() => true)
    return () => vi.useRealTimers()
  })

  it('starts from what the computer has, whichever device did it, and tells an applet that runs', async () => {
    const { at, place } = computer({ turn: 7 })
    const changed = vi.fn()
    const unfollow = followAppletState(place.key, changed)
    await syncAppletState(place)
    await syncAppletState(place)
    expect([appletState(place.key), changed.mock.calls.length]).toEqual([{ turn: 7 }, 1])
    at.held = { turn: 8 }
    await syncAppletState(place)
    expect([appletState(place.key), changed.mock.calls.length]).toEqual([{ turn: 8 }, 2])
    unfollow()
  })

  it('saves the newest of a burst, and what comes while that is on its way', async () => {
    const { at, place } = computer()
    await syncAppletState(place)
    for (const value of [1, 2, 3]) changeAppletState(place.key, { value }, place)
    await vi.advanceTimersByTimeAsync(10)
    for (const value of [4, 5]) changeAppletState(place.key, { value }, place)
    await settle()
    expect(at.saves).toEqual([{ value: 3 }, { value: 5 }])
  })

  it('sends what the computer missed while it was away once it is asked again', async () => {
    const { at, place } = computer({ turn: 1 })
    await syncAppletState(place)
    at.away = true
    changeAppletState(place.key, { turn: 2 }, place)
    await settle()
    at.away = false
    void syncAppletState(place)
    await settle()
    expect([at.held, appletState(place.key)]).toEqual([{ turn: 2 }, { turn: 2 }])
  })

  it('takes what was done on another device while a save waited for the link', async () => {
    const { at, place, linkGoes } = computer({ turn: 1 })
    await syncAppletState(place)
    const back = linkGoes()
    changeAppletState(place.key, { turn: 2 }, place)
    await settle()
    at.held = { turn: 9 }
    back()
    await settle()
    expect([at.held, appletState(place.key), at.saves]).toEqual([{ turn: 9 }, { turn: 9 }, []])
  })

  it('takes what was done on another device since it last looked, over a change made without seeing that', async () => {
    const { at, place } = computer({ turn: 1 })
    await syncAppletState(place)
    at.held = { turn: 9 }
    changeAppletState(place.key, { turn: 2 }, place)
    await settle()
    expect([at.held, appletState(place.key)]).toEqual([{ turn: 9 }, { turn: 9 }])
  })

  it('goes on from its own save when the answer to that was lost', async () => {
    const { at, place } = computer({ turn: 0 })
    await syncAppletState(place)
    const save = place.save
    place.save = async (state) => {
      place.save = save
      await save(state)
      changeAppletState(place.key, { turn: 2 }, place)
      throw new Error('The link dropped.')
    }
    changeAppletState(place.key, { turn: 1 }, place)
    await settle()
    expect([at.saves, appletState(place.key)]).toEqual([[{ turn: 1 }, { turn: 2 }], { turn: 2 }])
  })

  it('keeps what was done in an applet opened without the computer: saved when nothing is there, else the computer’s stays', async () => {
    for (const [held, want] of [[null, { turn: 1 }], [{ turn: 30 }, { turn: 30 }]]) {
      dropAppletStates(() => true)
      const { at, place } = computer(held)
      at.away = true
      await expect(syncAppletState(place)).rejects.toThrow()
      changeAppletState(place.key, { turn: 1 }, place)
      await settle()
      at.away = false
      void syncAppletState(place)
      await settle()
      expect([at.held, appletState(place.key)]).toEqual([want, want])
    }
  })

  it('looks again on the new link when the look begun on the old one fails', async () => {
    const { at, place } = computer()
    await syncAppletState(place)
    let fail!: (error: Error) => void
    const old = { ...place, read: () => new Promise<unknown>((_resolve, reject) => (fail = reject)) }
    changeAppletState(place.key, { turn: 1 }, old)
    void syncAppletState(place)
    fail(new Error('The link dropped.'))
    await settle()
    expect(at.held).toEqual({ turn: 1 })
  })

  it('keeps on the phone what one save can’t carry', async () => {
    const { at, place } = computer({ strokes: '' })
    await syncAppletState(place)
    const drawing = { strokes: '→'.repeat(14 * 1024) }
    changeAppletState(place.key, drawing, place)
    await settle()
    await syncAppletState(place)
    expect([at.saves, appletState(place.key)]).toEqual([[], drawing])
  })
})
