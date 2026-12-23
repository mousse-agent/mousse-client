import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineNotice } from '../../src/net/engine/contract'
import { EngineNotices } from '../../src/ui/components/EngineNotices'
import { currentToasts, resetToasts } from '../../src/ui/toast/toastStore'

afterEach(() => {
  resetToasts()
  vi.restoreAllMocks()
})

function source(first: EngineNotice[] = []) {
  let notices = first
  const listeners = new Set<() => void>()
  return {
    engineNotices: () => notices,
    noticeSeen: vi.fn((id: string) => { notices = notices.filter((notice) => notice.id !== id) }),
    onPeerStatesChange: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    tell: (next: EngineNotice[]) => act(() => { notices = next; for (const listener of listeners) listener() }),
  }
}

const said = () => currentToasts().map((toast) => toast.message)

describe('what the engine tells the person', () => {
  it('shows each sentence once, and tells the engine so', () => {
    const engine = source([{ id: 'a', text: 'After this update, pair your computers with this phone once more.' }])
    render(<EngineNotices source={engine} />)
    expect(said()).toEqual(['After this update, pair your computers with this phone once more.'])
    expect(engine.noticeSeen.mock.calls).toEqual([['a']])
    const again = { id: 'b', text: 'Studio removed this phone. Pair them again to use it.' }
    engine.tell([again])
    engine.tell([again])
    expect(engine.noticeSeen.mock.calls).toEqual([['a'], ['b']])
    expect(said()).toHaveLength(2)
  })

  it('waits with one that comes while the app is away until the person is back', () => {
    const away = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    const engine = source([{ id: 'a', text: 'Studio left your Mousse ID.' }])
    render(<EngineNotices source={engine} />)
    expect(said()).toEqual([])
    expect(engine.noticeSeen).not.toHaveBeenCalled()
    away.mockReturnValue('visible')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(said()).toEqual(['Studio left your Mousse ID.'])
    expect(engine.noticeSeen).toHaveBeenCalledWith('a')
  })
})
