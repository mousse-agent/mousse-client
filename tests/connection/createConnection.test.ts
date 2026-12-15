import { describe, expect, it } from 'vitest'
import { noEngineFailure } from '../../src/connection'

describe('createMousseConnection', () => {
  it('tells a build without the engine from an engine that failed to start', () => {
    expect(noEngineFailure(Object.assign(new Error('not bundled'), { code: 'UNAVAILABLE' }))).toBe(true)
    expect(noEngineFailure(Object.assign(new Error('no method'), { code: 'UNIMPLEMENTED' }))).toBe(true)
    expect(noEngineFailure(Object.assign(new Error('Address already in use'), { code: 'io' }))).toBe(false)
    expect(noEngineFailure(new Error('boom'))).toBe(false)
  })
})
