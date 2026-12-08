import { describe, expect, it } from 'vitest'
import { projectBranches } from '../../src/connection/computerSession'

describe('projectBranches', () => {
  it('keeps local branches, as the desktop picker lists them', () => {
    expect(projectBranches({ current: 'main', branches: ['main', 'dev', 'remotes/origin/main', 'mousse/f198cede', 'Mousse/x'] })).toEqual({ current: 'main', branches: ['main', 'dev'] })
  })
  it('reads a detached checkout and refuses an answer it does not know', () => {
    expect(projectBranches({ current: null, branches: [] })).toEqual({ current: null, branches: [] })
    expect(projectBranches({ nope: true })).toBeNull()
  })
})
