// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseGitHubPageUrl } from '../../src/ui/lib/pullRequestLinks'

describe('GitHub pull request and issue links', () => {
  it('reads the repository and number of a pull request’s page, or one of its tabs', () => {
    expect(parseGitHubPageUrl('https://github.com/mousse-agent/mousse/pull/2931')).toEqual({ host: 'github.com', nameWithOwner: 'mousse-agent/mousse', number: 2931 })
    expect(parseGitHubPageUrl('https://GitHub.com/o/r/pull/7/files#diff-1')).toEqual({ host: 'github.com', nameWithOwner: 'o/r', number: 7 })
    expect(parseGitHubPageUrl('http://github.com/o/r/pull/7?w=1')).toEqual({ host: 'github.com', nameWithOwner: 'o/r', number: 7 })
  })

  it('reads an issue’s page as an issue', () => {
    expect(parseGitHubPageUrl('https://github.com/o/r/issues/7#issuecomment-1')).toEqual({ host: 'github.com', nameWithOwner: 'o/r', number: 7, kind: 'issue' })
  })

  it('leaves other addresses to the browser', () => {
    for (const href of [
      'https://github.com/o/r/issues',
      'https://github.com/o/r/issues/new',
      'https://github.com/o/r/discussions/7',
      'https://github.com/o/r/pull/0',
      'https://github.com/o/r/pull/x',
      'https://github.com/o/r/pulls',
      'https://github.com/o/pull/7',
      'https://gitlab.com/o/r/pull/7',
      'https://github.example.com/o/r/pull/7',
      'https://user:pw@github.com/o/r/pull/7',
      'mailto:someone@github.com',
      'github.com/o/r/pull/7',
      undefined,
    ]) expect(parseGitHubPageUrl(href)).toBeUndefined()
  })
})
