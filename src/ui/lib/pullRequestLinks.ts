// GitHub pull request links, read with the desktop's rules (src/renderer/utils/chatLinks.ts parseGitHubPullRequestUrl,
// src/shared/pullRequests.ts parsePullRequestReference), so a link a thread's computer finds in the thread's messages
// is the same pull request here.
import type { PullRequestIdentity } from '../../connection/threadPanels'

const MAX_REFERENCE = 2048
const POSITIVE_INTEGER = /^[1-9]\d{0,14}$/

/** The pull request a `https://github.com/<owner>/<repo>/pull/<number>[/...]` address names, else undefined. */
export function parseGitHubPullRequestUrl(href: string | undefined): PullRequestIdentity | undefined {
  const value = href?.trim()
  if (!value || value.length > MAX_REFERENCE || !/^https?:\/\//i.test(value)) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.username || url.password || url.host.toLowerCase() !== 'github.com') return undefined
  const [owner, repository, kind, number] = url.pathname.split('/').filter((segment, index) => index > 0 || segment !== '').map((segment) => {
    try {
      return decodeURIComponent(segment)
    } catch {
      return ''
    }
  })
  if (!owner || !repository || kind !== 'pull' || number === undefined || !POSITIVE_INTEGER.test(number)) return undefined
  if ([owner, repository].some((segment) => /[\s\\/]/.test(segment))) return undefined
  return { host: 'github.com', nameWithOwner: `${owner}/${repository}`, number: Number(number) }
}
