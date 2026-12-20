import { afterEach, expect, it, vi } from 'vitest'
import { followNetwork } from '../../src/connection/followNetwork'

const mobile = { connected: true, connectionType: 'cellular' }
const lost = { connected: false, connectionType: 'none' }
afterEach(() => { vi.useRealTimers() })

it('redials once on a cellular handoff even when the replacement has the same kind', () => {
  vi.useFakeTimers()
  const redial = vi.fn()
  const network = followNetwork(redial)
  network.seed(mobile)
  network.changed(mobile)
  network.changed(lost)
  vi.advanceTimersByTime(300)
  expect(redial).not.toHaveBeenCalled()
  network.changed(mobile)
  expect(redial).toHaveBeenCalledOnce()
  vi.runAllTimers()
  expect(redial).toHaveBeenCalledOnce()
})

it('reports sustained loss and restores connectivity immediately despite a late status read', () => {
  vi.useFakeTimers()
  const redial = vi.fn()
  const network = followNetwork(redial)
  network.changed(lost)
  network.seed(mobile)
  network.changed({ ...lost, connectionType: 'unknown' })
  vi.advanceTimersByTime(750)
  expect(redial).toHaveBeenCalledOnce()
  network.changed(mobile)
  expect(redial).toHaveBeenCalledTimes(2)
})
