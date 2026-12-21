import { describe, expect, it, vi } from 'vitest'
import { ProvedCandidates } from '../../src/connection/provedCandidates'

describe('ProvedCandidates', () => {
  it('hands the proved client to the session once, without another hello, and closes dropped ones', () => {
    const proved = new ProvedCandidates<{ close: () => void }, { features: string[] }>()
    const kept = { close: vi.fn() }
    const dropped = { close: vi.fn() }
    proved.keep('g2', kept, { features: [] })
    proved.keep('g3', dropped, { features: [] })
    proved.retain(new Set(['g2']))
    expect(dropped.close).toHaveBeenCalledOnce()
    expect(proved.take('g2')?.client).toBe(kept)
    expect(proved.take('g2')).toBeUndefined()
    expect(kept.close).not.toHaveBeenCalled()
  })
})
