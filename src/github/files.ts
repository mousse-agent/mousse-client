export type PullRequestFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'typechange' | 'untracked'

/** One side of a file; null means the file is absent there. */
export type PullRequestFileSide =
  | { content: string; size: number }
  | { tooLarge: true; size: number }
  | { binary: true; size: number }
  | null

/** A part of a file's diff: its first line and how many it has, on the old side and on the new one. */
export type DiffPart = readonly [oldStart: number, oldLines: number, newStart: number, newLines: number]

/** One changed file, as the Changes tab lists them, with what tells its contents apart from an earlier push's. */
export interface PullRequestFile {
  path: string
  /** Set for a rename: the path on the original side. */
  oldPath?: string
  status: PullRequestFileStatus
  additions: number
  deletions: number
  binary: boolean
  /** The host's hash of the file as changed (of the one removed, for a deleted file): a viewed mark holds only for this one. */
  version: string
  /** The parts the host's own diff shows, and takes comments on; absent where it gives none, as for a very large change. */
  parts?: DiffPart[]
}

/** What a pull request, or one of its commits, changes. */
export interface PullRequestFiles {
  /** The commit whose files these are. A file is read for this one only, so what is shown never mixes two pushes. */
  headSha: string
  files: PullRequestFile[]
  /** The host lists no more than 3,000. */
  truncated: boolean
}

/** Both sides of one file. A picture's sides are `binary`, and `images` is where the host serves them. */
export interface PullRequestFileContent {
  original: PullRequestFileSide
  modified: PullRequestFileSide
  /** Addresses that work for a few minutes, so they are read again rather than kept; null where a side has none. */
  images?: { original: string | null; modified: string | null }
}

export type CommitChecks = 'passing' | 'failing' | 'pending'

export interface PullRequestCommit {
  sha: string
  /** The first line of its message. */
  title: string
  /** The rest of its message; empty for one that is only a line. */
  body: string
  author: string
  committedAt: string
  /** Null for a commit nothing checked. */
  checks: CommitChecks | null
}

/** Commits of a pull request, newest first. */
export interface PullRequestCommits {
  commits: PullRequestCommit[]
  total: number
  /** Asks for the ones before these; null when there are none. */
  before: string | null
}

/** Pictures an `<img>` draws. SVG is text, and shows as a diff. */
const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i

export function isPicturePath(path: string): boolean {
  return PICTURE.test(path)
}
