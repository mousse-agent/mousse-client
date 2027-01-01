import { beforeEach, describe, expect, it, vi } from 'vitest'
import { APPLET_SAVE_EVERY_MS, appletState, changeAppletState, dropAppletStates, refreshAppletState, type AppletPlace } from '../../src/ui/applets/appletStates'

/** An applet's computer: what it holds, and whether it can be reached. */
function computer(held: unknown = null) {
  const at = { held, away: false, saves: [] as unknown[] }
  const reach = async () => { if (at.away) throw new Error('The computer is not connected.') }
  const place: AppletPlace = {
    key: 'pc\nthread\napplet/rev',
    read: async () => { await reach(); return at.held },
    save: async (state) => { await reach(); at.saves.push(state); at.held = state },
  }
  return { at, place }
}
const settle = () => vi.advanceTimersByTimeAsync(5 * APPLET_SAVE_EVERY_MS)

describe('what was done in an applet, kept on its computer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    dropAppletStates(() => true)
    return () => vi.useRealTimers()
  })

  it('starts from what the computer has, whichever device did it', async () => {
    const { place } = computer({ turn: 7 })
    expect(await refreshAppletState(place)).toBe(true)
    expect(appletState(place.key)).toEqual({ turn: 7 })
    expect(await refreshAppletState(place)).toBe(false)
  })

  it('saves the first change at once and, of a burst, the last one', async () => {
    const { at, place } = computer()
    await refreshAppletState(place)
    for (const value of [1, 2, 3, 4]) changeAppletState(place.key, { value }, place)
    await settle()
    expect(at.saves).toEqual([{ value: 1 }, { value: 4 }])
  })

  it('sends what the computer missed while it was away once the applet starts again', async () => {
    const { at, place } = computer({ turn: 1 })
    await refreshAppletState(place)
    at.away = true
    changeAppletState(place.key, { turn: 2 }, place)
    await settle()
    at.away = false
    expect(await refreshAppletState(place)).toBe(false)
    await settle()
    expect([at.held, appletState(place.key)]).toEqual([{ turn: 2 }, { turn: 2 }])
  })

  it('takes what was done on another device since, over what never got there', async () => {
    const { at, place } = computer({ turn: 1 })
    await refreshAppletState(place)
    at.away = true
    changeAppletState(place.key, { turn: 2 }, place)
    await settle()
    Object.assign(at, { away: false, held: { turn: 9 } })
    expect(await refreshAppletState(place)).toBe(true)
    await settle()
    expect([at.held, appletState(place.key)]).toEqual([{ turn: 9 }, { turn: 9 }])
  })

  it('never writes over what the computer has when the applet started without seeing it', async () => {
    const { at, place } = computer({ turn: 30 })
    at.away = true
    await expect(refreshAppletState(place)).rejects.toThrow()
    at.away = false
    changeAppletState(place.key, { turn: 1 }, place)
    await settle()
    expect(at.held).toEqual({ turn: 30 })
  })

  it('keeps what the person does while the computer is being asked', async () => {
    const { at, place } = computer({ turn: 1 })
    await refreshAppletState(place)
    let answer!: (state: unknown) => void
    const asked = refreshAppletState({ ...place, read: () => new Promise((resolve) => (answer = resolve)) })
    changeAppletState(place.key, { turn: 2 }, place)
    answer({ turn: 1 })
    expect(await asked).toBe(false)
    await settle()
    expect(at.held).toEqual({ turn: 2 })
  })
})
