// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseGitHubPullRequestUrl } from '../../src/ui/lib/pullRequestLinks'

describe('GitHub pull request links', () => {
  it('reads the repository and number of a pull request’s page, or one of its tabs', () => {
    expect(parseGitHubPullRequestUrl('https://github.com/mousse-agent/mousse/pull/2931')).toEqual({ host: 'github.com', nameWithOwner: 'mousse-agent/mousse', number: 2931 })
    expect(parseGitHubPullRequestUrl('https://GitHub.com/o/r/pull/7/files#diff-1')).toEqual({ host: 'github.com', nameWithOwner: 'o/r', number: 7 })
    expect(parseGitHubPullRequestUrl('http://github.com/o/r/pull/7?w=1')).toEqual({ host: 'github.com', nameWithOwner: 'o/r', number: 7 })
  })

  it('leaves other addresses to the browser', () => {
    for (const href of [
      'https://github.com/o/r/issues/7',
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
    ]) expect(parseGitHubPullRequestUrl(href)).toBeUndefined()
  })
})
