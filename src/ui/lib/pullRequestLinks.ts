// GitHub pull request and issue links, read with the desktop's rules (src/renderer/utils/chatLinks.ts,
// src/shared/pullRequests.ts parsePullRequestReference), so a link a thread's computer finds in the thread's messages
// is the same page here.
import type { GitHubTarget } from '../../connection/github'

const MAX_REFERENCE = 2048
const POSITIVE_INTEGER = /^[1-9]\d{0,14}$/

/** What a `https://github.com/<owner>/<repo>/pull/<number>[/...]` address, or an `/issues/` one, names, else undefined. */
export function parseGitHubPageUrl(href: string | undefined): GitHubTarget | undefined {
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
  if (!owner || !repository || (kind !== 'pull' && kind !== 'issues') || number === undefined || !POSITIVE_INTEGER.test(number)) return undefined
  if ([owner, repository].some((segment) => /[\s\\/]/.test(segment))) return undefined
  return { host: 'github.com', nameWithOwner: `${owner}/${repository}`, number: Number(number), ...(kind === 'issues' ? { kind: 'issue' as const } : {}) }
}
