import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The phone app's changelog, read from CHANGELOG.md at build time and bundled into the web bundle (vite.config.ts), so
 * "What's new" and Settings work offline.
 *
 * CHANGELOG.md has a `## Unreleased` section and one `## <version> (<yyyy-mm-dd>)` section per release. A line under
 * Unreleased belongs to the first release tag that contains the commit that added it (git blame), or to the version
 * being built when no tag does yet. So a pull request only adds a line under Unreleased, and each build files it under
 * the right version without anyone editing the file at release time.
 *
 * A pre-release build (`0.4.9-rc.2`) lists every version. A stable build lists stable versions only: a pre-release's
 * lines fold into the stable version it led to (`0.4.9-rc.*` into `0.4.9`).
 */

const HEADING = /^##\s+(.+?)\s*$/
const RELEASE_HEADING = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\s+\((\d{4}-\d{2}-\d{2})\))?$/
const ITEM = /^[-*]\s+(.+?)\s*$/

/**
 * The sections of CHANGELOG.md. `line` is 1-based, for git blame. A line that continues the item above (indented)
 * joins it.
 * @param {string} text
 */
export function parseChangelog(text) {
  /** @type {{ text: string, line: number }[]} */
  const unreleased = []
  /** @type {{ version: string, date?: string, items: string[] }[]} */
  const releases = []
  /** @type {{ text: string, line: number }[] | string[] | null} */
  let target = null
  const lines = text.split(/\r?\n/)
  lines.forEach((raw, index) => {
    const heading = HEADING.exec(raw)
    if (heading) {
      const title = heading[1]
      if (/^unreleased$/i.test(title)) {
        target = unreleased
        return
      }
      const release = RELEASE_HEADING.exec(title)
      if (!release) throw new Error(`CHANGELOG.md line ${index + 1}: "${title}" is not "Unreleased" or "<version> (<yyyy-mm-dd>)"`)
      const section = { version: release[1], ...(release[2] ? { date: release[2] } : {}), items: [] }
      releases.push(section)
      target = section.items
      return
    }
    if (!target) return
    const item = ITEM.exec(raw)
    if (item) {
      if (target === unreleased) unreleased.push({ text: item[1], line: index + 1 })
      else target.push(item[1])
      return
    }
    // An indented line continues the item above it.
    if (/^\s+\S/.test(raw) && target.length) {
      const last = target.length - 1
      if (target === unreleased) unreleased[last].text += ` ${raw.trim()}`
      else target[last] += ` ${raw.trim()}`
    }
  })
  return { unreleased, releases }
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/** -1, 0 or 1 by SemVer precedence; a prerelease sorts before its release. */
export function compareVersions(a, b) {
  const left = VERSION.exec(a),
    right = VERSION.exec(b)
  if (!left || !right) throw new Error(`Not a version: ${!left ? a : b}`)
  for (let index = 1; index <= 3; index++) {
    const diff = Number(left[index]) - Number(right[index])
    if (diff) return diff < 0 ? -1 : 1
  }
  const lp = left[4]?.split('.') ?? [],
    rp = right[4]?.split('.') ?? []
  if (!lp.length || !rp.length) return lp.length === rp.length ? 0 : lp.length ? -1 : 1
  for (let index = 0; index < Math.max(lp.length, rp.length); index++) {
    const l = lp[index],
      r = rp[index]
    if (l === undefined) return -1
    if (r === undefined) return 1
    if (l === r) continue
    const ln = /^\d+$/.test(l),
      rn = /^\d+$/.test(r)
    if (ln && rn) return Number(l) < Number(r) ? -1 : 1
    if (ln !== rn) return ln ? -1 : 1
    return l < r ? -1 : 1
  }
  return 0
}

export const isPrerelease = (version) => version.includes('-')
const stableOf = (version) => version.replace(/-.*$/, '')

/**
 * Where each Unreleased line belongs: the oldest release tag containing the commit that added the line, whichever
 * build asks, so a build never files a newer release's line under itself.
 * @param {{ git: (args: string[]) => string, file: string, lines: number[] }} options
 * @returns {Map<number, { version: string, date: string }>} by line; lines no tag contains are absent
 */
function releasedLines({ git, file, lines }) {
  const commitByLine = new Map()
  let commit = ''
  let at = 0
  for (const row of git(['blame', '--line-porcelain', '--', file]).split('\n')) {
    const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(row)
    if (header) {
      commit = header[1]
      at = Number(header[2])
    } else if (row.startsWith('\t')) {
      // A line not committed yet blames to the all-zero commit: no tag has it.
      if (!/^0+$/.test(commit)) commitByLine.set(at, commit)
    }
  }
  const byCommit = new Map()
  const result = new Map()
  for (const line of lines) {
    const sha = commitByLine.get(line)
    if (!sha) continue
    if (!byCommit.has(sha)) {
      const tags = git(['tag', '--list', 'v*', '--contains', sha])
        .split('\n')
        .map((tag) => tag.trim().replace(/^v/, ''))
        .filter((version) => VERSION.test(version))
        .sort(compareVersions)
      const version = tags[0]
      byCommit.set(sha, version ? { version, date: releaseDate(git, version) } : null)
    }
    const found = byCommit.get(sha)
    if (found) result.set(line, found)
  }
  return result
}

/** A release's day is its tagged commit's day. */
function releaseDate(git, version) {
  return git(['log', '-1', '--format=%cs', `v${version}`]).trim()
}

function runGit(cwd) {
  return (args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

/**
 * The changelog a build of `version` bundles: newest version first, only versions up to `version`, each with its date
 * when known and its lines. `strict` refuses to guess when git history is missing (release builds).
 * @param {{ root: string, version: string, today?: string, strict?: boolean, git?: (args: string[]) => string }} options
 * @returns {{ version: string, date?: string, items: string[] }[]}
 */
export function buildChangelog({ root, version, today = new Date().toISOString().slice(0, 10), strict = false, git = runGit(root) }) {
  const file = 'CHANGELOG.md'
  const { unreleased, releases } = parseChangelog(readFileSync(resolve(root, file), 'utf8'))
  const prerelease = isPrerelease(version)
  // A release this build lists: up to its own version, and for a stable build a pre-release counts as its stable version.
  const listed = (candidate) => compareVersions(prerelease ? candidate : stableOf(candidate), version) <= 0

  let placed = new Map()
  let builtBefore = false
  if (unreleased.length) {
    let history = false
    try {
      history = git(['rev-parse', '--is-shallow-repository']).trim() === 'false'
      // A full clone made without tags (`--no-tags`), or with no tag that is a version, has no releases to file lines under.
      if (strict && history && !git(['tag', '--list', 'v*']).split('\n').some((tag) => VERSION.test(tag.trim()))) history = false
    } catch {
      history = false
    }
    if (history) {
      try {
        placed = releasedLines({ git, file, lines: unreleased.map((item) => item.line) })
        // Built again from a later checkout after its own tag: a line that tag lacks came after this release.
        builtBefore = git(['tag', '--list', `v${version}`]).trim() !== ''
      } catch (error) {
        // A CHANGELOG.md not committed yet has nothing to blame: its lines are this build's.
        if (strict) throw error
      }
    } else if (strict) throw new Error('CHANGELOG.md: a release build needs the full git history and its release tags (fetch-depth: 0)')
  }

  // A stable build dates a pre-release's lines (from Unreleased or under its own heading) by the stable tag when that
  // tag exists: the day the stable version came out.
  const stableDates = new Map()
  const foldedDate = (found) => {
    if (prerelease || !isPrerelease(found.version)) return found.date
    const stable = stableOf(found.version)
    if (!stableDates.has(stable)) {
      let date
      try {
        if (git(['tag', '--list', `v${stable}`]).trim()) date = releaseDate(git, stable)
      } catch {
        date = undefined
      }
      stableDates.set(stable, date)
    }
    return stableDates.get(stable) ?? found.date
  }

  /** @type {Map<string, { version: string, date?: string, items: string[] }>} */
  const byVersion = new Map()
  const section = (key, date) => {
    let entry = byVersion.get(key)
    if (!entry) byVersion.set(key, (entry = { version: key, items: [] }))
    if (date && (!entry.date || date > entry.date)) entry.date = date
    return entry
  }
  // Unreleased lines first: they are newer than anything written under a version heading for the same version.
  for (const item of unreleased) {
    const found = placed.get(item.line)
    // A line a newer release first had, or one added after this version's own tag, is not this build's.
    if (found ? !listed(found.version) : builtBefore) continue
    const key = found ? found.version : version
    section(prerelease ? key : stableOf(key), found ? foldedDate(found) : today).items.push(item.text)
  }
  for (const release of releases) {
    if (compareVersions(release.version, version) > 0) continue
    if (!prerelease && isPrerelease(release.version) && compareVersions(stableOf(release.version), version) > 0) continue
    section(prerelease ? release.version : stableOf(release.version), foldedDate(release)).items.push(...release.items)
  }
  // Newer pre-releases come first within a folded stable version because `releases` is newest first.
  return [...byVersion.values()].filter((entry) => entry.items.length).sort((a, b) => compareVersions(b.version, a.version))
}
