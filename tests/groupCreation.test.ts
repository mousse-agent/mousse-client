import { expect, it } from 'vitest'
import { trusted, type ServerCandidate } from '../src/ui/groups/creation'

const candidate: ServerCandidate = {
  host: 'team.example:443', candidateId: 'server', fingerprint: 'AABB CCDD',
  trust: 'verified', capabilities: ['create'],
}

it('requires a reviewed server identity with Group creation rights', () => {
  expect(trusted(candidate)).toBe(true)
  for (const change of [
    { trust: 'unverified' }, { trust: 'mismatch' }, { capabilities: ['join'] },
    { host: 'https://team.example/link' }, { fingerprint: ' ' }, { candidateId: '' },
  ] satisfies Partial<ServerCandidate>[]) {
    expect(trusted({ ...candidate, ...change })).toBe(false)
  }
})
